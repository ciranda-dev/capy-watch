const ReadyResource = require('ready-resource')
const fs = require('fs')
const path = require('path')
const crypto = require('hypercore-crypto')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const BlindPeering = require('blind-peering')
const RelayedDHT = require('@ciranda/dht-relay')
const Stream = require('@ciranda/dht-relay-http')
const z32 = require('z32')
const { STATUS, LINK_FOR } = require('capy-worker/lib/watchlink')
const { LinkChannel } = require('capy-worker/lib/watchchannel')
const { link, newCode } = require('./lib/link')
const { Room, writerKey } = require('./lib/room')
const state = require('./lib/state')

const ROTATE_CHECK = 60 * 60 * 1000 // ms between checks for a prekey to rotate while it runs
const HOLD_WAIT = 20 * 1000 // ms a sent message may take to reach a blind peer
const RETRY = 5000 // ms before a new session through the relay, once the last one went

// Capy on an Apple Watch: a light device of the person's account. It has no UDP, so its only
// network is @ciranda/dht-relay over HTTP (@ciranda/dht-relay-http), always non-custodial: its
// keys stay here, Noise runs end to end, the relay forwards ciphertext. It never runs Autobase's
// apply: it reads each room's writers from the blind peers that keep the room (and from members
// online, on the room's topic), and writes as a light writer that the members' devices take in.
// What it keeps (watch.json, lib/state.js): the account as the link gave it,
// its device key pair, and per room the keys, the writers and the private halves of its prekeys.
// The key pairs of its own cores come from its device key, so nothing else is kept for them.

class Watch extends ReadyResource {
  // relay: the relay's URL; fetch(url, { method, headers, body }) its HTTP client (URLSession on
  // a watch, bare-fetch here); blindPeers: the keys of the blind peers that keep the rooms;
  // members: also look each room's members up on its topic (the relay then learns the topics)
  constructor(storage, { relay, fetch, blindPeers = [], members = true }) {
    super()
    this.members = members
    this.storage = storage
    this.file = path.join(storage, 'watch.json')
    this.store = new Corestore(path.join(storage, 'store'))
    this.relay = relay
    this.fetch = fetch
    this.blindPeers = blindPeers
    this.state = null
    this.rooms = new Map()
    this.linking = null // the mailbox of the link that runs
    this.rotating = null
    this.retrying = null
    this.saving = Promise.resolve()
    this._connect()
  }

  // A session through the relay, and the swarm and blind peering over it. The relay ends a
  // session it hasn't heard from for a while (a watch asleep), and then everything over it is
  // gone: a new one is made, its rooms joined and its cores filed again
  _connect() {
    const relay = new Stream(this.relay, { fetch: this.fetch })
    this.dht = new RelayedDHT(relay, { custodial: false })
    this.swarm = new Hyperswarm({ dht: this.dht })
    this.swarm.on('connection', (socket) => {
      socket.on('error', noop)
      this.store.replicate(socket)
    })
    this.peering = new BlindPeering(this.dht, this.store, {
      keys: this.blindPeers,
      pick: this.blindPeers.length,
      skipConnectionMetadata: true
    })
    relay.on('error', noop).on('close', () => {
      if (this.closing) return
      this._disconnect().catch(noop)
      this.retrying = setTimeout(() => this.reconnect(), RETRY)
    })
  }

  async _disconnect() {
    await this.peering.close()
    await this.swarm.destroy()
  }

  // Again through the relay now if the last session went (the app back on screen)
  reconnect() {
    if (this.closing || !this.dht.destroyed) return
    clearTimeout(this.retrying)
    this.retrying = null
    this._connect()
    for (const room of this.rooms.values()) this._join(room)
  }

  _join(room) {
    room.keepWith(this.peering)
    // members online too, as a client of the room's topic (the relay can't take connections)
    if (this.members) this.swarm.join(room.discoveryKey, { server: false, client: true })
  }

  async _open() {
    try {
      await this.store.ready()
      await fs.promises.mkdir(this.storage, { recursive: true })
      this.state = await state.read(this.file) // null: not linked yet
      if (this.state) await this._openRooms()
    } catch (err) {
      await this._close().catch(noop) // ReadyResource doesn't close what a failed open started
      throw err
    }
  }

  get linked() {
    return this.state !== null
  }

  // A new code to show: { code, label, expires, done, cancel }. done resolves with the link's
  // result once it ended (expired: true when LINK_FOR went by first), label is how the account
  // lists this watch, cancel() stops it; onstate hears its steps (lib/link.js)
  startLink({ onstate } = {}) {
    const code = newCode()
    const device = crypto.keyPair()
    const account = crypto.randomBytes(32) // its key in the account's list, which it never writes
    const writerFor = (room) => writerKey(this.store, device, room)
    const mailbox = new LinkChannel(this.swarm)
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      mailbox.close()
    }, LINK_FOR)
    this.linking = mailbox
    const done = link(this.swarm, code, { device, account, writerFor, mailbox, onstate })
      .finally(() => {
        clearTimeout(timer)
        if (this.linking === mailbox) this.linking = null
      })
      .then((result) =>
        expired && !result.statuses
          ? { ...result, expired }
          : this._linked(result, { device, account })
      )
    return {
      code,
      label: 'Watch · ' + z32.encode(account).slice(0, 6),
      expires: Date.now() + LINK_FOR,
      done,
      cancel: () => mailbox.close()
    }
  }

  async _linked(result, { device, account }) {
    if (!result.statuses) return result
    const { welcome } = result
    const rooms = []
    result.statuses.forEach((status, i) => {
      if (status !== STATUS.added) return
      const room = welcome.rooms[result.writers[i].room]
      rooms.push({ ...room, mine: { prekeys: [] } })
    })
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
      this.state = null
      await fs.promises.rm(this.file, { force: true })
      throw err
    }
    await this._publish()
    return result
  }

  // A new prekey in each room once a day, sending or not: senders wrap only to recent ones
  async _publish() {
    for (const room of this.rooms.values()) {
      // said only to the app's listeners: an 'error' nobody hears throws (before a link's end)
      await room
        .publish()
        .catch((err) => room.listenerCount('error') > 0 && room.emit('error', err))
    }
  }

  async _openRooms() {
    const signer = {
      device: this.state.device,
      lineage: this.state.lineage,
      identity: this.state.identity
    }
    for (const data of this.state.rooms) {
      const room = new Room(this.store, data, signer, () => this._save())
      await room.open()
      this.rooms.set(room.id, room)
      this._join(room)
    }
    this.rotating = setInterval(() => this._publish(), ROTATE_CHECK)
    this._publish()
  }

  room(id) {
    const room = this.rooms.get(id)
    if (!room) throw new Error('No such room')
    return room
  }

  // { id, held }: held once a blind peer has it, so it goes out even if the watch sleeps now;
  // otherwise it goes the next time the watch runs
  async send(roomId, text) {
    const room = await this._ready(roomId)
    const id = await room.send(text)
    return { id, held: await room.held({ wait: HOLD_WAIT }) }
  }

  async sendVoice(roomId, webm, meta) {
    const room = await this._ready(roomId)
    const id = await room.sendVoice(webm, meta)
    return { id, held: await room.held({ wait: HOLD_WAIT }) }
  }

  // A room to send in: its own prekey current, and the others' read when none it has is
  // (a cold start from a notification's reply reads no page)
  async _ready(roomId) {
    const room = this.room(roomId)
    await room.publish()
    if (!room.readable()) await room.page({ limit: 1 })
    return room
  }

  // One write at a time, each of the state as it is then
  _save() {
    if (this.closing) return Promise.reject(new Error('The watch is closed'))
    const saved = this.saving.then(() => state.write(this.file, this.state))
    this.saving = saved.catch(noop)
    return saved
  }

  // Forgets the account: closed, then everything it kept is erased, and it can be linked again
  async erase() {
    await this.close()
    await fs.promises.rm(this.storage, { recursive: true, force: true })
  }

  async _close() {
    clearInterval(this.rotating)
    clearTimeout(this.retrying)
    if (this.linking) await this.linking.close()
    for (const room of this.rooms.values()) await room.close()
    await this.saving // nothing written after an erase
    await this._disconnect()
    await this.store.close()
  }
}

function noop() {}

module.exports = Watch
