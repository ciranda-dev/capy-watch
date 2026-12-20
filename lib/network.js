const Hyperswarm = require('hyperswarm')
const BlindPeering = require('blind-peering')
const RelayedDHT = require('@ciranda/dht-relay')
const Stream = require('@ciranda/dht-relay-http')
const IdEnc = require('hypercore-id-encoding')

const RETRY = 5000
const MAX_ORGS = 64
const MAX_ROOMS = 4096
const MAX_URL = 2048
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']

// One gateway's session: the relay ends an idle one (a watch asleep), so a new one is made and its rooms joined again
class Network {
  constructor(store, { relay, fetch, blindPeers, members }) {
    this.store = store
    this.relay = relay
    this.fetch = fetch
    this.blindPeers = blindPeers
    this.members = members
    this.rooms = new Set()
    this.closing = false
    this.retrying = null
    this._connect()
  }

  _connect() {
    const relay = new Stream(this.relay, { fetch: this.fetch })
    const dht = new RelayedDHT(relay, { custodial: false })
    const swarm = new Hyperswarm({ dht })
    swarm.on('connection', (socket) => {
      socket.on('error', noop)
      this.store.replicate(socket)
    })
    this.dht = dht
    this.swarm = swarm
    this.peering = new BlindPeering(dht, this.store, {
      keys: this.blindPeers,
      pick: this.blindPeers.length,
      skipConnectionMetadata: true
    })
    relay.on('error', noop).on('close', () => {
      if (this.closing || this.dht !== dht) return
      this._disconnect(this).catch(noop)
      this.retrying = setTimeout(() => this.reconnect(), RETRY)
    })
  }

  async _disconnect({ peering, swarm }) {
    await peering.close()
    await swarm.destroy()
  }

  reconnect() {
    if (this.closing || !this.dht.destroyed) return
    clearTimeout(this.retrying)
    this.retrying = null
    this._connect()
    for (const room of this.rooms) this._keep(room)
  }

  join(room) {
    this.rooms.add(room)
    this._keep(room)
  }

  // blind-peering can't drop a core: a room that left is dropped with the session it was filed on
  async restart() {
    if (this.closing) return
    const old = { peering: this.peering, swarm: this.swarm }
    clearTimeout(this.retrying)
    this._connect()
    for (const kept of this.rooms) this._keep(kept)
    await this._disconnect(old)
  }

  _keep(room) {
    room.keepWith(this.peering)
    // as a client of the room's topic: the relay can't take connections
    if (this.members) this.swarm.join(room.discoveryKey, { server: false, client: true })
  }

  async close() {
    this.closing = true
    clearTimeout(this.retrying)
    await this._disconnect(this)
  }
}

// { orgs: [{ gateway, blindPeers, rooms }] }, each room named by its discovery key in hex
function gatewaysOf(value) {
  const orgs = value?.orgs
  if (!Array.isArray(orgs) || orgs.length > MAX_ORGS) {
    throw new Error('Gateways are { orgs: [...] }')
  }
  let rooms = 0
  return {
    orgs: orgs.map((org) => {
      const blindPeers = org?.blindPeers ?? []
      if (!Array.isArray(blindPeers) || !Array.isArray(org?.rooms)) {
        throw new Error('An organization has a gateway, its blind peers and its rooms')
      }
      rooms += org.rooms.length
      if (rooms > MAX_ROOMS) throw new Error('More rooms than a watch keeps')
      return {
        gateway: gatewayOf(org.gateway),
        blindPeers: blindPeers.map(keyOf),
        rooms: org.rooms.map(roomOf)
      }
    })
  }
}

// http only to this device, as a Debug build's relay
function gatewayOf(text) {
  let url = null
  try {
    url = typeof text === 'string' && text.length <= MAX_URL ? new URL(text) : null
  } catch {}
  const loopback = url?.protocol === 'http:' && LOOPBACK.includes(url.hostname)
  if (!url || (url.protocol !== 'https:' && !loopback) || url.username || url.password) {
    throw new Error('A gateway is an https address')
  }
  return url.href
}

function keyOf(key) {
  try {
    return IdEnc.normalize(key)
  } catch {
    throw new Error('A blind peer is a key')
  }
}

function roomOf(topic) {
  if (typeof topic !== 'string' || !/^[0-9a-f]{64}$/i.test(topic)) {
    throw new Error('A room is named by its discovery key in hex')
  }
  return topic.toLowerCase()
}

function noop() {}

module.exports = { Network, gatewaysOf }
