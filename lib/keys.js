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
// a member reads 128 ids a message and 64 messages a channel in 10 s, and asks 4 of them a round (keyrounds.js)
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
    this.channels = new Set()
    this.sockets = new Set()
    this.later = null
  }

  // a room not known to keep history opens no channel: met again once it asks
  meet(socket) {
    if (this.room.closing) return
    if (!this.sockets.has(socket)) {
      this.sockets.add(socket)
      socket.once('close', () => this.sockets.delete(socket))
    }
    if (!this.room.keepsHistory) return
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
    clearTimeout(this.later)
    this.sockets.clear()
    for (const channel of this.channels) {
      Protomux.from(channel.userData).unpair({ protocol: PROTOCOL, id: this.room.discoveryKey })
      channel.close()
    }
  }

  // a round a minute a channel at most, whatever asks: the longest unasked first, newest first among them, each again a minute later
  ask(now = Date.now()) {
    if (!this.room.asksKeys) return
    if (this.asked.size === 0) for (const socket of this.sockets) this.meet(socket)
    const wanted = this.room.wanted()
    for (const [channel, asked] of this.asked) {
      let recent = 0
      // a stamp past now is a clock set back: taken as long ago, so asking never stalls
      for (const at of asked.values()) if (at > now - AGAIN && at <= now) recent++
      const fresh = wanted
        .filter((id) => !asked.has(id) || asked.get(id) <= now - AGAIN || asked.get(id) > now)
        .sort((a, b) => (asked.get(a) ?? -1) - (asked.get(b) ?? -1))
        .slice(0, Math.max(0, ROUND - recent))
      for (const id of fresh) asked.set(id, now)
      for (let i = 0; i < fresh.length; i += BATCH) {
        this._send(channel, { want: fresh.slice(i, i + BATCH) })
      }
      // what the minute held back is asked once it has passed, with no page or tail to ask it
      if (fresh.length < wanted.length && !this.later) {
        this.later = setTimeout(() => {
          this.later = null
          if (!this.room.closing) this.ask()
        }, AGAIN)
        this.later.unref?.()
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
      // at once: a member closes a channel that hasn't said who it is in 30 s (presence-budgets.js)
      const proof = this.room._sign(socket.handshakeHash)
      this._send(channel, { key: hex(this.room.signer.identity), proof: hex(proof) })
      this.ask()
      return
    }
    if (!this.asked.has(channel) || !Array.isArray(message.keys) || !this.room.asksKeys) return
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
