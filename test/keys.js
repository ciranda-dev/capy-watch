const test = require('brittle')
const c = require('compact-encoding')
const crypto = require('hypercore-crypto')
const Protomux = require('protomux')
const NoiseSecretStream = require('@hyperswarm/secret-stream')
const { keyCapOf } = require('capy-worker/lib/presence-proofs')
const { Keys } = require('../lib/keys')

test('should meet a member that opens its channel again, and close what it opened', async (t) => {
  const [watch, member] = await connected(t)
  const room = roomOf()
  const keys = new Keys(room)
  keys.meet(watch)
  const first = channelOf(member, room)
  await until(() => first.said.length > 0)
  t.ok(typeof first.said[0].cap === 'string', 'its capability')
  first.channel.close()
  await until(() => first.closed)
  const again = channelOf(member, room)
  await until(() => again.said.length > 0)
  t.ok(typeof again.said[0].cap === 'string', 'said again on the channel opened again')

  room.closing = true
  keys.close()
  await until(() => again.closed)
  t.ok(again.closed, 'closed with the room')
  keys.meet(watch)
  const late = channelOf(member, room)
  await new Promise((resolve) => setTimeout(resolve, 100))
  t.is(late.said.length, 0, 'nothing once the room is closing')
})

test('should ask for a key again a minute after it last asked', (t) => {
  const keys = new Keys({ ...roomOf(), wanted: () => ['b', 'a'] })
  const sent = []
  const channel = {
    closed: false,
    userData: { handshakeHash: crypto.randomBytes(32) },
    messages: { 9: { send: (message) => sent.push(message) } }
  }
  keys.asked.set(channel, new Map())
  keys.ask(0)
  keys.ask(30 * 1000)
  const wants = () => sent.filter((message) => message.want)
  t.alike(wants(), [{ want: ['b', 'a'] }], 'once in a minute')
  keys.ask(60 * 1000)
  t.is(wants().length, 2, 'and again after it')
})

test('should ask for no key in a secure room, nor in one not known yet, and take none there', async (t) => {
  for (const secure of [true, undefined]) {
    const [watch, member] = await connected(t)
    const room = roomOf({ secure })
    const added = []
    room.addKeys = (entries) => resolved(added.push(entries))
    const keys = new Keys(room)
    keys.meet(watch)
    const other = channelOf(member, room)
    const cap = keyCapOf(keys.secret, member, member.isInitiator)
    other.channel.messages[9].send({ cap })
    other.channel.messages[9].send({
      keys: [{ id: '001700000000000-0a0b0c0d', key: 'ab'.repeat(32) }]
    })
    keys.ask()
    await new Promise((resolve) => setTimeout(resolve, 100))
    t.absent(
      other.said.some((message) => message.key || message.want),
      'no identity and no request (' + secure + ')'
    )
    t.is(added.length, 0, 'and no key taken')
    keys.close()
  }
})

function resolved(value) {
  return Promise.resolve(value)
}

function roomOf(data = { secure: false }) {
  return {
    encryptionKey: crypto.randomBytes(32),
    discoveryKey: crypto.randomBytes(32),
    data,
    signer: { identity: crypto.randomBytes(32) },
    _sign: () => crypto.randomBytes(64),
    closing: false,
    wanted: () => ['a']
  }
}

// the member's side of the room's presence channel, as capy-worker's presence.js opens it
function channelOf(socket, room) {
  const said = []
  const messages = []
  for (let i = 0; i < 9; i++) messages.push({ encoding: c.raw })
  messages.push({ encoding: c.json, onmessage: (message) => said.push(message) })
  const out = { said, closed: false, channel: null }
  out.channel = Protomux.from(socket).createChannel({
    protocol: 'capy/presence',
    id: room.discoveryKey,
    messages,
    onclose: () => (out.closed = true)
  })
  out.channel.open()
  return out
}

async function connected(t) {
  const a = new NoiseSecretStream(true)
  const b = new NoiseSecretStream(false)
  a.rawStream.pipe(b.rawStream).pipe(a.rawStream)
  t.teardown(() => {
    a.destroy()
    b.destroy()
  })
  await Promise.all([a.opened, b.opened])
  return [a, b]
}

async function until(fn, ms = 2000) {
  const start = Date.now()
  while (!fn() && Date.now() - start < ms) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
