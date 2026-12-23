const Hyperswarm = require('hyperswarm')
const BlindPeering = require('blind-peering')
const RelayedDHT = require('@ciranda/dht-relay')
const Stream = require('@ciranda/dht-relay-http')

const RETRY = 5000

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
      for (const room of this.rooms) room.asker?.meet(socket)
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
    for (const socket of this.swarm.connections) room.asker?.meet(socket)
    // as a client of the room's topic: the relay can't take connections
    if (this.members) this.swarm.join(room.discoveryKey, { server: false, client: true })
  }

  async close() {
    this.closing = true
    clearTimeout(this.retrying)
    await this._disconnect(this)
  }
}

function noop() {}

module.exports = { Network }
