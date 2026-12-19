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

const ROTATE_CHECK = 60 * 60 * 1000
const HOLD_WAIT = 20 * 1000
const RETRY = 5000

class Watch extends ReadyResource {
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
    this.linking = null
    this.rotating = null
    this.retrying = null
    this.saving = Promise.resolve()
    this._connect()
  }

  // the relay ends an idle session (a watch asleep), so a new one is made, its rooms joined and cores filed again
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

  reconnect() {
    if (this.closing || !this.dht.destroyed) return
    clearTimeout(this.retrying)
    this.retrying = null
    this._connect()
    for (const room of this.rooms.values()) this._join(room)
  }

  _join(room) {
    room.keepWith(this.peering)
    // as a client of the room's topic: the relay can't take connections
    if (this.members) this.swarm.join(room.discoveryKey, { server: false, client: true })
  }

  async _open() {
    try {
      await this.store.ready()
      await fs.promises.mkdir(this.storage, { recursive: true })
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

  // a new prekey in each room once a day, sending or not: senders wrap only to recent ones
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

  // reads the others' prekeys when none is known: a cold start from a notification's reply reads no page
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
