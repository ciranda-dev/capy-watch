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

// asks the members' devices online, as they ask each other, for keys no copy for this watch holds
class Keys {
  constructor(room) {
    this.room = room
    this.secret = crypto.hash([KEYS_SECRET, room.encryptionKey])
    this.asked = new Map()
  }

  meet(socket) {
    const messages = []
    for (let i = 0; i < KEYS; i++) messages.push({ encoding: c.raw })
    messages.push({ encoding: jsonUpTo(MAX_KEYS), onmessage: (m) => this._onkeys(m, channel) })
    const channel = Protomux.from(socket).createChannel({
      protocol: PROTOCOL,
      id: this.room.discoveryKey,
      userData: socket,
      messages,
      onopen: () => this._send(channel, { cap: keyCapOf(this.secret, socket, socket.isInitiator) }),
      onclose: () => this.asked.delete(channel)
    })
    if (channel) channel.open()
  }

  // newest first, each once on each channel
  ask() {
    const wanted = this.room.wanted()
    for (const [channel, asked] of this.asked) {
      const fresh = wanted.filter((id) => !asked.has(id)).slice(0, ROUND)
      for (const id of fresh) asked.add(id)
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
      this.asked.set(channel, new Set())
      const proof = this.room._sign(socket.handshakeHash)
      this._send(channel, { key: hex(this.room.signer.identity), proof: hex(proof) })
      this.ask()
      return
    }
    if (!this.asked.has(channel) || !Array.isArray(message.keys)) return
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
