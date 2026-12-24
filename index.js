const ReadyResource = require('ready-resource')
const fs = require('fs')
const path = require('path')
const crypto = require('hypercore-crypto')
const Corestore = require('corestore')
const b4a = require('b4a')
const z32 = require('z32')
const { STATUS, LINK_FOR, REACH_FOR, codeOf } = require('capy-worker/lib/watchlink')
const { link, newCode, linkChannel } = require('./lib/link')
const { Room, writerKey } = require('./lib/room')
const { Contacts } = require('./lib/contacts')
const { Network } = require('./lib/network')
const { gatewaysOf, orgOf, NONE } = require('./lib/gateways')
const state = require('./lib/state')

const ROTATE_CHECK = 60 * 60 * 1000
const HOLD_WAIT = 20 * 1000
const ERASING = 'erasing'

class Watch extends ReadyResource {
  constructor(
    storage,
    { relay, fetch, blindPeers = [], members = true, keep = path.join(storage, 'store') }
  ) {
    super()
    this.members = members
    this.storage = storage
    this.keep = keep
    this.failed = null
    try {
      // thrown here, not in the worklet, so every call is answered with why instead of none
      if (!keep) throw new Error('The worklet has no folder out of the App Group for its store')
      if (fs.existsSync(path.join(storage, ERASING))) erased(storage, keep) // one a stop cut short
      this.failed = moved(path.join(storage, 'store'), keep)
    } catch (err) {
      this.failed = err
    }
    this.file = path.join(storage, 'watch.json')
    this.gatewaysFile = path.join(storage, 'gateways.json')
    // never opened in the App Group: it starts once a later start moves it
    this.store = this.failed ? null : new Corestore(keep)
    this.relay = relay
    this.fetch = fetch
    this.blindPeers = blindPeers
    this.state = null
    this.gateways = NONE
    this.rooms = new Map()
    this.contacts = null
    this.linking = null
    this.rotating = null
    this.saving = Promise.resolve()
    this.placing = Promise.resolve()
    this.joining = Promise.resolve()
    this.network = this.store && this._networkOf(relay, blindPeers)
    this.networks = new Map(this.store ? [[keyOf(relay, blindPeers), this.network]] : [])
    this.placed = new Map()
  }

  // the build's gateway: the link and every room no organization names
  get dht() {
    return this.network.dht
  }

  get swarm() {
    return this.network.swarm
  }

  get peering() {
    return this.network.peering
  }

  _networkOf(relay, blindPeers) {
    return new Network(this.store, { relay, fetch: this.fetch, blindPeers, members: this.members })
  }

  reconnect() {
    for (const network of this.networks.values()) network.reconnect()
  }

  // the gateway of the room's organization, else the build's; a room two organizations name is the first's
  _gatewayOf(room) {
    const topic = b4a.toString(room.discoveryKey, 'hex')
    const org = this.gateways.orgs.find((org) => org.rooms.includes(topic))
    if (!org) return this.network
    const blindPeers = org.blindPeers.length > 0 ? org.blindPeers : this.blindPeers
    const key = keyOf(org.gateway, blindPeers)
    if (!this.networks.has(key)) this.networks.set(key, this._networkOf(org.gateway, blindPeers))
    return this.networks.get(key)
  }

  _join(room) {
    const network = this._gatewayOf(room)
    this.placed.set(room.id, network)
    network.join(room)
  }

  orgOf(roomId) {
    return orgOf(this.gateways, b4a.toString(this.room(roomId).discoveryKey, 'hex'))
  }

  orgs() {
    const { orgs, others } = this.gateways
    return [...orgs, ...others]
      .filter((org) => org.id !== null)
      .map(({ id, name }) => ({ id, name }))
  }

  relayOf(roomId) {
    return (this.placed.get(roomId) ?? this.network).relay
  }

  setGateways(gateways) {
    const checked = gatewaysOf(gateways)
    const placing = this.placing.then(async () => {
      if (this.closing) throw new Error('The watch is closed')
      await state.write(this.gatewaysFile, checked)
      this.gateways = checked
      await this._place()
    })
    this.placing = placing.catch(noop)
    return placing
  }

  async _place() {
    const left = new Set()
    for (const room of this.rooms.values()) {
      const before = this.placed.get(room.id)
      const now = this._gatewayOf(room)
      if (now === before) continue
      before.rooms.delete(room)
      left.add(before)
      this._join(room)
    }
    for (const network of this.networks.values()) {
      if (network !== this.network && network.rooms.size === 0) left.add(network)
    }
    for (const network of left) {
      if (network === this.network || network.rooms.size > 0) {
        await network.restart()
        continue
      }
      this.networks.delete(keyOf(network.relay, network.blindPeers))
      await network.close()
    }
  }

  async _open() {
    try {
      if (this.failed) throw this.failed
      await this.store.ready()
      await fs.promises.mkdir(this.storage, { recursive: true })
      const gateways = await state.read(this.gatewaysFile)
      if (gateways) this.gateways = gatewaysOf(gateways)
      this.state = await state.read(this.file)
      if (this.state) await this._openRooms()
    } catch (err) {
      await this._close().catch(noop) // ReadyResource doesn't close what a failed open started
      throw err
    }
  }

  get linked() {
    return this.state !== null
  }

  // the iPhone it is the companion of can choose the code and type it itself; linked already, it is the same
  // watch again, for the rooms the account joined since
  startLink({ onstate, code: given = null } = {}) {
    const code = given ? phoneCode(given) : newCode()
    const again = this.linked
    const device = again ? this.state.device : crypto.keyPair()
    // its key in the account's list, which it never writes
    const account = again ? this.state.writer : crypto.randomBytes(32)
    const writerFor = (room) => writerKey(this.store, device, room)
    const historyFor = (one) => (this.rooms.has(one.id) ? this.rooms.get(one.id).historyFrom : '')
    const mailbox = linkChannel(this.swarm)
    let expired = false
    // no person answers a link made again: a code that came late is dropped soon
    const timer = setTimeout(
      () => {
        expired = true
        mailbox.close()
      },
      again ? REACH_FOR : LINK_FOR
    )
    this.linking = mailbox
    const identity = again ? this.state.identity : null
    const keep = (result) =>
      again ? this._joined(result) : this._linked(result, { device, account })
    // kept as soon as it is added: a stop while its history comes must not leave it unlinked
    let kept = null
    const onadded = (result) => {
      clearTimeout(timer) // added: only its history is left, which ends by itself
      kept = keep(result)
      kept.catch(noop)
    }
    const done = link(this.swarm, code, {
      device,
      account,
      identity,
      writerFor,
      historyFor,
      mailbox,
      onstate,
      onadded
    })
      .finally(() => {
        clearTimeout(timer)
        if (this.linking === mailbox) this.linking = null
      })
      .then(async (result) => {
        if (expired && !result.statuses) return { ...result, expired }
        try {
          return await (kept ?? keep(result))
        } finally {
          if (result.statuses) await this._given(result)
        }
      })
    return {
      code,
      label: 'Watch · ' + z32.encode(account).slice(0, 6),
      expires: Date.now() + (again ? REACH_FOR : LINK_FOR),
      done,
      cancel: () => mailbox.close()
    }
  }

  // one after another: two links again can add the same room
  _joined(result) {
    const done = this.joining.then(() => this._addJoined(result))
    this.joining = done.catch(noop)
    return done
  }

  // a room is kept only once it opened: one that can't open would stop every start of the watch
  async _addJoined(result) {
    if (!result.statuses) return result
    const joined = []
    try {
      for (const data of addedIn(result)) {
        if (this.closing) break
        if (this.rooms.has(data.id)) continue
        await this._openRoom(data)
        this.state.rooms.push(data)
        joined.push(data.id)
      }
    } finally {
      if (joined.length > 0) await this._save()
      await this._publish()
    }
    return { ...result, joined }
  }

  async _linked(result, { device, account }) {
    if (!result.statuses) return result
    const { welcome } = result
    const rooms = addedIn(result)
    const linked = {
      identity: welcome.identity,
      lineage: welcome.lineage,
      account: welcome.account,
      accountEncryptionKey: welcome.encryptionKey,
      since: welcome.since,
      device,
      writer: account,
      rooms
    }
    await state.write(this.file, linked) // linked only once it is kept
    this.state = linked
    try {
      await this._openRooms()
    } catch (err) {
      // the link ends as failed: nothing of it stays, so it can start again
      for (const room of this.rooms.values()) await room.close()
      this.rooms.clear()
      this.placed.clear()
      for (const network of this.networks.values()) network.rooms.clear()
      this.state = null
      await fs.promises.rm(this.file, { force: true })
      throw err
    }
    await this._publish()
    return result
  }

  // a key that can't be kept is asked of the members, as one never given
  async _given({ welcome, given }) {
    const failed = new Set()
    for (const batch of given) {
      const room = this.rooms.get(welcome.rooms[batch.room]?.id)
      // its place stays at the last batch kept
      if (!room || failed.has(room)) continue
      await room.takeHistory(batch).catch((err) => {
        failed.add(room)
        room._failed(err)
      })
    }
  }

  // a new prekey in each room once a day, sending or not: senders wrap only to recent ones
  async _publish() {
    for (const room of this.rooms.values()) {
      // said only to the app's listeners: an 'error' nobody hears throws (before a link's end)
      await room.publish().catch((err) => {
        if (!this.closing) room._failed(err)
      })
    }
  }

  async _openRooms() {
    for (const data of this.state.rooms) await this._openRoom(data)
    this.rotating = setInterval(() => this._publish(), ROTATE_CHECK)
    this._publish()
  }

  async _openRoom(data) {
    const { device, lineage, identity } = this.state
    const room = new Room(this.store, data, { device, lineage, identity }, () => this._save())
    await room.open().catch(async (err) => {
      await room.close().catch(noop)
      throw err
    })
    this.rooms.set(room.id, room)
    this._join(room)
  }

  async contactList() {
    if (!this.linked) throw new Error('Not linked')
    const contacts = await this._contacts()
    const reached = await contacts.update()
    const me = b4a.toString(this.state.identity, 'hex')
    const { people, direct } = contacts.data
    const rooms = [...this.rooms.values()]
    const directs = new Map()
    for (const room of rooms) {
      if (!direct.includes(room.id)) continue
      const others = room.data.members
        .map((m) => b4a.toString(m.identity, 'hex'))
        .filter((key) => key !== me)
      if (others.length === 1) directs.set(others[0], room.id)
    }
    const list = []
    for (const [key, person] of Object.entries(people)) {
      if (!person.mutual || person.blocked) continue
      // their newest profile, as rooms the watch read less of can hold an older one
      const newest = rooms
        .filter((room) => room.profiles.has(key))
        .sort((a, b) => b.profiles.get(key).at - a.profiles.get(key).at)[0]
      const known = rooms.map((room) => room.names.get(key)).find(Boolean)
      list.push({
        key,
        name: person.nickname || person.name || known || contacts.askedAs(key),
        status: newest?.statusOf(key)?.text ?? null,
        room: directs.get(key) ?? null
      })
    }
    return { people: list, requests: contacts.requests(), reached }
  }

  // the stamp of the room's pin in the account, else null
  pinnedAt(roomId) {
    const pin = this.state?.contacts?.prefs?.[roomId]?.pin
    return pin?.on ? pin.at : null
  }

  // as a device of the account last set it, else as the link said
  mutedOf(roomId) {
    const mute = this.state?.contacts?.prefs?.[roomId]?.mute
    return mute ? mute.on : this.room(roomId).muted
  }

  // false when nobody had the account's writers, or one wasn't read to its end
  async readAccount() {
    if (!this.linked || this.closing) return false
    const contacts = await this._contacts()
    return contacts.update()
  }

  // opened once asked for, by the contacts or a listing of the rooms: what can't be read there must not stop the rooms
  _contacts() {
    this.contacts ??= (async () => {
      const contacts = new Contacts(this.store, this.state, () => this._save())
      await contacts.open()
      this.network.join(contacts)
      return contacts
    })().catch((err) => {
      this.contacts = null
      throw err
    })
    return this.contacts
  }

  room(id) {
    const room = this.rooms.get(id)
    if (!room) throw new Error('No such room')
    return room
  }

  async send(roomId, text, { local = null } = {}) {
    const room = await this._ready(roomId)
    const id = await room.send(text, { local })
    return { id, held: await room.held({ wait: HOLD_WAIT }) }
  }

  async sendVoice(roomId, webm, meta) {
    const room = await this._ready(roomId)
    const id = await room.sendVoice(webm, meta)
    return { id, held: await room.held({ wait: HOLD_WAIT }) }
  }

  // a reaction, an edit or a vote: sent, as a message is, once a blind peer holds it
  async write(roomId, change) {
    const room = await this._ready(roomId)
    await change(room)
    return { held: await room.held({ wait: HOLD_WAIT }) }
  }

  // reads the others' prekeys when none is known: a cold start from a notification's reply reads no page
  async _ready(roomId) {
    const room = this.room(roomId)
    await room.publish()
    if (!room.readable()) await room.page({ limit: 1, scan: false })
    return room
  }

  // One write at a time, each of the state as it is then
  _save() {
    if (this.closing) return Promise.reject(new Error('The watch is closed'))
    const saved = this.saving.then(() => state.write(this.file, this.state))
    this.saving = saved.catch(noop)
    return saved
  }

  async erase() {
    await this.close()
    erased(this.storage, this.keep)
  }

  async _close() {
    clearInterval(this.rotating)
    // closing at once: what they still read would save to a closed watch, which is no error of theirs
    for (const room of this.rooms.values()) room.closing = true
    if (this.linking) await this.linking.close()
    await this.joining // a room a link again is opening is closed with the rest
    // together: each waits for the blocks its reading asked for, which one after another would add up
    await Promise.all([...this.rooms.values()].map((room) => room.close()))
    const contacts = await this.contacts?.catch(noop)
    await contacts?.close()
    await this.saving // nothing written after an erase
    await this.placing
    for (const network of this.networks.values()) await network.close()
    await this.store?.close()
  }
}

// the rooms a link added this watch to, each with the block its first one links
function addedIn({ welcome, statuses, writers, heads }) {
  const rooms = []
  statuses.forEach((status, i) => {
    if (status !== STATUS.added) return
    const head = heads[i]?.key ? heads[i] : null
    rooms.push({ ...welcome.rooms[writers[i].room], head, mine: { prekeys: [] } })
  })
  return rooms
}

function phoneCode(code) {
  const { nameplate, secret } = codeOf(code)
  return { nameplate, secret: secret.toUpperCase() }
}

// the link first, so no start finds it linked with its store gone (that would fork its writers), and the mark last
function erased(storage, keep) {
  fs.mkdirSync(storage, { recursive: true })
  fs.writeFileSync(path.join(storage, ERASING), '')
  fs.rmSync(path.join(storage, 'watch.json'), { force: true })
  if (keep) fs.rmSync(keep, { recursive: true, force: true })
  for (const name of fs.readdirSync(storage)) {
    if (name !== ERASING) fs.rmSync(path.join(storage, name), { recursive: true, force: true })
  }
  // the folder itself stays: the app made it out of backups
  fs.rmSync(path.join(storage, ERASING), { force: true })
}

// iOS kills an app suspended with a lock in an App Group (0xdead10cc): a store kept there before moves out
function moved(from, to) {
  if (from === to || !fs.existsSync(from)) return null
  if (fs.existsSync(to)) {
    // the store out of the App Group is in use: a copy left in it is never opened again
    try {
      fs.rmSync(from, { recursive: true, force: true })
    } catch {
      // gone at a later start: it holds no lock, as nothing opens it
    }
    return null
  }
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.renameSync(from, to)
    return null
  } catch (err) {
    const message = 'The store couldn’t move out of the App Group: ' + err.code
    return Object.assign(new Error(message), { code: 'STORE_UNMOVED' })
  }
}

function keyOf(relay, blindPeers) {
  return relay + '\n' + blindPeers.join(',')
}

function noop() {}

module.exports = Watch
