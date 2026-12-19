// Everything but the watch, on a local hyperdht testnet: a real blind peer, the relay
// (dht-relay-http over @ciranda/dht-relay, which the watch uses without custody) and people's
// devices as capy-worker runs them, each wired as its main.js wires one: the store replicated and
// the one protomux-wakeup on every connection, the blind peers' client on the same wakeup
const fs = require('fs')
const path = require('path')
const http = require('http')
const createTestnet = require('hyperdht/testnet')
const DHT = require('hyperdht')
const Hyperswarm = require('hyperswarm')
const Corestore = require('corestore')
const ProtomuxWakeup = require('protomux-wakeup')
const BlindPeer = require('blind-peer')
const IdEnc = require('hypercore-id-encoding')
const { relay: relayTo } = require('@ciranda/dht-relay')
const RelayServer = require('@ciranda/dht-relay-http/server')
const Session = require('capy-worker/lib/session')
const Mirror = require('capy-worker/lib/blind')
const { wordsHash } = require('capy-worker/lib/erase')

// delay: ms each HTTP request waits at the relay before it is handled (a far relay, emulated);
// port: the relay's (any free one by default)
async function startNet(root, { delay = 0, port = 0 } = {}) {
  const testnet = await createTestnet(3, { host: '127.0.0.1' })
  const { bootstrap } = testnet
  const blindSwarm = new Hyperswarm({ dht: dhtOf(bootstrap) })
  const peer = new BlindPeer(path.join(root, 'blind-peer'), { swarm: blindSwarm })
  await peer.listen()
  const relayDht = dhtOf(bootstrap)
  await relayDht.ready()
  let server = new RelayServer((stream) => relayTo(relayDht, stream))
  const httpServer = http.createServer((req, res) => {
    if (delay) setTimeout(() => server.handle(req, res), delay)
    else server.handle(req, res)
  })
  await new Promise((resolve) => httpServer.listen(port, '127.0.0.1', resolve))
  return {
    root,
    bootstrap,
    blindPeer: IdEnc.normalize(peer.publicKey),
    relay: 'http://127.0.0.1:' + httpServer.address().port,
    // the relay restarted: every session through it gone, as when it ends an idle one
    restartRelay() {
      server.destroy()
      server = new RelayServer((stream) => relayTo(relayDht, stream))
    },
    async close() {
      server.destroy()
      httpServer.close()
      await relayDht.destroy()
      await peer.close()
      await blindSwarm.destroy()
      await testnet.destroy()
    }
  }
}

// Reachable on loopback from the start (a node that finds out later moves its streams)
function dhtOf(bootstrap) {
  return new DHT({ bootstrap, host: '127.0.0.1', ephemeral: false, firewalled: false })
}

// A person's device; its storage stays, so the same person opens it again
async function device(net, name) {
  const dir = path.join(net.root, name)
  await fs.promises.mkdir(dir, { recursive: true })
  const swarm = new Hyperswarm({ dht: dhtOf(net.bootstrap) })
  const store = new Corestore(path.join(dir, 'store'))
  const wakeup = new ProtomuxWakeup()
  swarm.on('connection', (connection) => {
    connection.on('error', noop)
    if (store.closing) return
    store.replicate(connection)
    wakeup.addStream(connection)
  })
  const mirror = new Mirror(swarm.dht, store.namespace('blind-peering'), {
    keys: [net.blindPeer],
    wakeup
  })
  const words = wordsFile(path.join(dir, 'words.json'))
  const session = new Session(store, swarm, words, {
    mirror,
    wakeup,
    device: { platform: 'darwin' },
    keysDir: path.join(dir, 'keys'),
    secureDir: path.join(dir, 'secure')
  })
  await session.ready()
  if (!(await words.read())) session.newWords()
  return {
    name,
    session,
    mirror,
    get account() {
      return session.requireAccount()
    },
    async close() {
      await mirror.close()
      await session.close()
      await swarm.destroy()
      await store.close()
    }
  }
}

// The words file capy-worker's main.js keeps, plain, in the device's folder
function wordsFile(file) {
  const read = async () => {
    try {
      return JSON.parse(await fs.promises.readFile(file, 'utf8'))
    } catch {
      return null
    }
  }
  return {
    read,
    hash: async () => {
      const words = await read()
      return words === null ? null : wordsHash(words)
    },
    write: (words) => fs.promises.writeFile(file, JSON.stringify(words)),
    remove: () => fs.promises.rm(file, { force: true })
  }
}

// Whether the blind peer holds every core this device gave it, whole
function synced(person) {
  const [status] = person.mirror.status()
  return !!status && status.connected && status.bytes > 0 && status.mirrored === status.bytes
}

async function until(fn, what, ms = 60000) {
  const start = Date.now()
  while (!(await fn())) {
    if (Date.now() - start > ms) throw new Error('timed out: ' + what)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return Date.now() - start
}

function noop() {}

module.exports = { startNet, device, synced, until }
