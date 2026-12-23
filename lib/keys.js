const Protomux = require('protomux')
const c = require('compact-encoding')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const { keyCapOf } = require('capy-worker/lib/presence-proofs')
const { jsonUpTo } = require('capy-worker/lib/presence-inbound')
const { keyEntryOf } = require('capy-worker/lib/shred')

// the keys message of a room's presence channel (capy-worker's presence.js and presence-keys.js)
const PROTOCOL = 'capy/presence'
const KEYS = 9
const KEYS_SECRET = b4a.from('capy/message-keys')
const BATCH = 128
const ROUND = 4 * BATCH
const MAX_KEYS = 64 * 1024
const AGAIN = 60 * 1000

// asks the members' devices online, as they ask each other, for keys no copy for this watch holds
class Keys {
  constructor(room) {
    this.room = room
    this.secret = crypto.hash([KEYS_SECRET, room.encryptionKey])
    this.asked = new Map()
    this.told = new WeakSet()
    this.channels = new Set()
  }

  meet(socket) {
    if (this.room.closing || this.room.data.secure === true) return
    const mux = Protomux.from(socket)
    const pair = { protocol: PROTOCOL, id: this.room.discoveryKey }
    // a member's device that opens its channel again on this connection is met again
    mux.pair(pair, () => this.meet(socket))
    const messages = []
    for (let i = 0; i < KEYS; i++) messages.push({ encoding: c.raw })
    messages.push({ encoding: jsonUpTo(MAX_KEYS), onmessage: (m) => this._onkeys(m, channel) })
    const channel = mux.createChannel({
      ...pair,
      userData: socket,
      messages,
      onopen: () => this._send(channel, { cap: keyCapOf(this.secret, socket, socket.isInitiator) }),
      onclose: () => {
        this.asked.delete(channel)
        this.channels.delete(channel)
      }
    })
    if (!channel) return
    this.channels.add(channel)
    channel.open()
  }

  close() {
    for (const channel of this.channels) {
      Protomux.from(channel.userData).unpair({ protocol: PROTOCOL, id: this.room.discoveryKey })
      channel.close()
    }
  }

  // newest first, each again a minute after it was last asked on that channel
  // never in a secure room, nor in one not yet known not to be: it keeps no history, so nothing old opens there
  ask(now = Date.now()) {
    if (this.room.closing || this.room.data.secure !== false) return
    const wanted = this.room.wanted()
    for (const [channel, asked] of this.asked) {
      if (!this.told.has(channel)) {
        this.told.add(channel)
        const proof = this.room._sign(channel.userData.handshakeHash)
        this._send(channel, { key: hex(this.room.signer.identity), proof: hex(proof) })
      }
      const fresh = wanted
        .filter((id) => (asked.get(id) ?? -Infinity) <= now - AGAIN)
        .slice(0, ROUND)
      for (const id of fresh) asked.set(id, now)
      for (let i = 0; i < fresh.length; i += BATCH) {
        this._send(channel, { want: fresh.slice(i, i + BATCH) })
      }
    }
  }

  // only from a device that proves the room's key; a key is taken only if it opens its message
  _onkeys(message, channel) {
    if (!message || typeof message !== 'object' || this.room.closing) return
    const socket = channel.userData
    if (typeof message.cap === 'string') {
      if (this.asked.has(channel)) return
      if (message.cap !== keyCapOf(this.secret, socket, !socket.isInitiator)) return
      this.asked.set(channel, new Map())
      this.ask()
      return
    }
    if (!this.asked.has(channel) || !Array.isArray(message.keys)) return
    if (this.room.data.secure !== false) return
    const entries = message.keys.slice(0, BATCH).map(keyEntryOf).filter(Boolean)
    this.room.addKeys(entries).catch((err) => this.room._failed(err))
  }

  _send(channel, message) {
    if (!channel.closed) channel.messages[KEYS].send(message)
  }
}

function hex(key) {
  return b4a.toString(key, 'hex')
}

module.exports = { Keys }
