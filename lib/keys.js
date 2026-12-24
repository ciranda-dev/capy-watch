const Protomux = require('protomux')
const c = require('compact-encoding')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const { performance } = require('perf_hooks')
const { Budget } = require('capy-worker/lib/budget')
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
const TRIES = 6
// as a member meets a channel opened again on one connection (presence-budgets.js)
const OPENS = { count: 8, window: 10 * 1000 }

// asks the members' devices online, as they ask each other, for keys no copy for this watch holds
class Keys {
  constructor(room) {
    this.room = room
    this.secret = crypto.hash([KEYS_SECRET, room.encryptionKey])
    this.channels = new Map() // each channel's asks once it proved the room's key, else null
    this.sockets = new Map() // each connection's budget of channels opened again
    this.paired = new Set()
    this.later = null
  }

  // a room not known to keep history opens no channel: met again once it asks
  meet(socket) {
    if (this.room.closing) return
    if (!this.sockets.has(socket)) {
      this.sockets.set(socket, new Budget(OPENS))
      socket.once('close', () => {
        this.sockets.delete(socket)
        this.paired.delete(socket)
      })
    }
    if (!this.room.keepsHistory) return
    if (this._channelOn(socket)) return
    const mux = Protomux.from(socket)
    const pair = { protocol: PROTOCOL, id: this.room.discoveryKey }
    // a member's device that opens its channel again on this connection is met again, OPENS at most
    if (!this.paired.has(socket)) {
      this.paired.add(socket)
      mux.pair(pair, () => {
        if (this.sockets.get(socket)?.take()) this.meet(socket)
      })
    }
    const messages = []
    for (let i = 0; i < KEYS; i++) messages.push({ encoding: c.raw })
    messages.push({ encoding: jsonUpTo(MAX_KEYS), onmessage: (m) => this._onkeys(m, channel) })
    const channel = mux.createChannel({
      ...pair,
      userData: socket,
      messages,
      onopen: () => this._send(channel, { cap: keyCapOf(this.secret, socket, socket.isInitiator) }),
      onclose: () => this.channels.delete(channel)
    })
    if (!channel) return
    this.channels.set(channel, null)
    channel.open()
  }

  close() {
    clearTimeout(this.later)
    this.later = null
    for (const socket of this.paired) {
      Protomux.from(socket).unpair({ protocol: PROTOCOL, id: this.room.discoveryKey })
    }
    this.paired.clear()
    this.sockets.clear()
    for (const channel of this.channels.keys()) channel.close()
  }

  // a round a minute a channel at most, whatever asks: the longest unasked first, newest first among them;
  // an id not given is asked again after a minute, then twice as long each time, at most TRIES times on a channel
  ask(now = performance.now()) {
    if (!this.room.asksKeys) return
    // a connection a member's device left without a channel, as often as a member opens one again
    for (const [socket, opens] of this.sockets) {
      if (!this._channelOn(socket) && opens.take()) this.meet(socket)
    }
    const wanted = this.room.wanted()
    const still = new Set(wanted)
    let next = Infinity
    for (const [channel, asked] of this.channels) {
      if (!asked) continue
      // one given or gone is forgotten once it no longer counts in the minute
      for (const [id, { at }] of asked) if (!still.has(id) && at <= now - AGAIN) asked.delete(id)
      const due = wanted.filter((id) => dueAt(asked.get(id)) <= now)
      const fresh = due
        .sort((a, b) => (asked.get(a)?.at ?? -1) - (asked.get(b)?.at ?? -1))
        .slice(0, Math.max(0, ROUND - recentOf(asked, now).length))
      for (const id of fresh) asked.set(id, { at: now, tries: (asked.get(id)?.tries ?? 0) + 1 })
      for (let i = 0; i < fresh.length; i += BATCH) {
        this._send(channel, { want: fresh.slice(i, i + BATCH) })
      }
      // asked again with no page or tail to ask it: once due, and what the minute held back once it has passed
      for (const [id, one] of asked) {
        if (still.has(id) && dueAt(one) > now) next = Math.min(next, dueAt(one))
      }
      if (fresh.length < due.length) next = Math.min(next, recentOf(asked, now)[0] + AGAIN)
    }
    this._later(next, now)
  }

  _channelOn(socket) {
    for (const channel of this.channels.keys()) if (channel.userData === socket) return true
    return false
  }

  _later(at, now) {
    clearTimeout(this.later)
    this.later = null
    if (at === Infinity) return
    this.later = setTimeout(
      () => {
        this.later = null
        if (!this.room.closing) this.ask()
      },
      Math.max(0, at - now)
    )
    this.later.unref?.()
  }

  // only from a device that proves the room's key; a key is taken only if it opens its message
  _onkeys(message, channel) {
    if (!message || typeof message !== 'object' || this.room.closing) return
    const socket = channel.userData
    if (typeof message.cap === 'string') {
      if (this.channels.get(channel)) return
      if (message.cap !== keyCapOf(this.secret, socket, !socket.isInitiator)) return
      this.channels.set(channel, new Map())
      // at once: a member closes a channel that hasn't said who it is in 30 s (presence-budgets.js)
      const proof = this.room._sign(socket.handshakeHash)
      this._send(channel, { key: hex(this.room.signer.identity), proof: hex(proof) })
      this.ask()
      return
    }
    if (!this.channels.get(channel) || !Array.isArray(message.keys) || !this.room.asksKeys) return
    const entries = message.keys.slice(0, BATCH).map(keyEntryOf).filter(Boolean)
    this.room.addKeys(entries).catch((err) => this.room._failed(err))
  }

  _send(channel, message) {
    if (!channel.closed) channel.messages[KEYS].send(message)
  }
}

function dueAt(asked) {
  if (!asked) return -Infinity
  return asked.tries >= TRIES ? Infinity : asked.at + AGAIN * 2 ** (asked.tries - 1)
}

// the stamps of the minute before now, the oldest first
function recentOf(asked, now) {
  const recent = []
  for (const { at } of asked.values()) if (at > now - AGAIN) recent.push(at)
  return recent.sort((a, b) => a - b)
}

function hex(key) {
  return b4a.toString(key, 'hex')
}

module.exports = { Keys }
