// What blind-pairing through the relay gives the watch next: a relayed candidate (non-custodial, as
// the watch is) joins an open Capy room by its invite, Ana's device letting it in as any member's
// does (Room#_onrequest: an add-writer with the join it signed over the invite's topic)
//   node proof/join.js
const os = require('os'),
  fs = require('fs'),
  path = require('path')
const b4a = require('b4a')
const z32 = require('z32')
const crypto = require('hypercore-crypto')
const Hyperswarm = require('hyperswarm')
const BlindPairing = require('blind-pairing')
const RelayedDHT = require('@ciranda/dht-relay')
const Stream = require('@ciranda/dht-relay-http')
const { encodeOpenJoin } = require('capy-worker/lib/trust')
const { Identity, generateWords, signable } = require('capy-worker/lib/identity')
const { startNet, device, until } = require('../test/helpers/net')
;(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'join-'))
  const net = await startNet(root)
  const ana = await device(net, 'ana')
  await ana.session.create({ name: 'Ana', look: 1 })
  const roomId = await ana.account.addRoom('Design', { at: Date.now() })
  const [{ invite }] = await ana.account.getRooms()
  const room = ana.account._room(roomId)
  const dht = new RelayedDHT(new Stream(net.relay, { fetch }), { custodial: false })
  const swarm = new Hyperswarm({ dht })
  const pairing = new BlindPairing(swarm)
  const bytes = z32.decode(invite)
  const { discoveryKey } = BlindPairing.decodeInvite(bytes)
  const identity = await Identity.from(generateWords())
  const writer = crypto.randomBytes(32)
  const proof = identity.sign(signable.join(b4a.toString(discoveryKey, 'hex'), { writer }))
  const started = Date.now()
  const result = await new Promise((resolve) =>
    pairing.addCandidate({
      invite: bytes,
      userData: encodeOpenJoin({ writer, identity: identity.key, proof }),
      onadd: resolve
    })
  )
  const paired = Date.now() - started
  console.log(
    'paired in',
    paired,
    'ms; the room key',
    b4a.equals(result.key, room.base.key),
    'its encryption key',
    b4a.equals(result.encryptionKey, room.base.encryptionKey)
  )
  await until(() => room.base.view.get('@capy/writers', { key: writer }), 'the add-writer')
  console.log(
    'Ana added its writer with its signed join',
    Date.now() - started,
    'ms after it asked'
  )
  await pairing.close()
  await swarm.destroy()
  await ana.close()
  await net.close()
  fs.rmSync(root, { recursive: true, force: true })
  process.exit(0)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
