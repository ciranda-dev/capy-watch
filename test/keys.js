const test = require('brittle')
const c = require('compact-encoding')
const crypto = require('hypercore-crypto')
const Protomux = require('protomux')
const NoiseSecretStream = require('@hyperswarm/secret-stream')
const { keyCapOf, provenKey } = require('capy-worker/lib/presence-proofs')
const { Identity, generateWords } = require('capy-worker/lib/identity')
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

test('should ask for the oldest asked first, a round at a time as a member reads them', (t) => {
  const ids = []
  for (let i = 599; i >= 0; i--) ids.push(String(i).padStart(3, '0'))
  const keys = new Keys({ ...roomOf(), wanted: () => ids })
  const sent = []
  const channel = {
    closed: false,
    userData: { handshakeHash: crypto.randomBytes(32) },
    messages: { 9: { send: (message) => sent.push(message) } }
  }
  keys.asked.set(channel, new Map())
  keys.ask(0)
  t.ok(
    sent.every((m) => m.want.length <= 128),
    'at most 128 a message, as a member reads them'
  )
  t.alike(
    sent.flatMap((m) => m.want),
    ids.slice(0, 512),
    'the newest 512 first'
  )
  sent.length = 0
  keys.ask(60 * 1000)
  const again = sent.flatMap((m) => m.want)
  t.is(again.length, 512)
  t.alike(again.slice(0, 88), ids.slice(512), 'then the older ones never asked')
  t.alike(again.slice(88), ids.slice(0, 424), 'and the newest again after them')
})

test('should ask a channel for a round a minute at most, whatever asks', (t) => {
  const ids = []
  const keys = new Keys({ ...roomOf(), wanted: () => ids })
  const sent = []
  const channel = {
    closed: false,
    userData: { handshakeHash: crypto.randomBytes(32) },
    messages: { 9: { send: (message) => sent.push(message) } }
  }
  keys.asked.set(channel, new Map())
  const asked = () => sent.flatMap((m) => m.want)
  for (let i = 0; i < 10; i++) {
    for (let j = 0; j < 100; j++) ids.unshift(String(i * 100 + j).padStart(4, '0'))
    keys.ask(i * 1000) // a page, a tail, a scan's end: each with new ids
  }
  t.is(asked().length, 512, 'at most 512 in a minute')
  keys.ask(60 * 1000)
  t.is(asked().length, 612, 'and as many again as were asked a minute before')
  t.ok(
    keys.later,
    'what is held back is asked again once the minute has passed, with nothing else to ask it'
  )
  const cleared = []
  const clear = globalThis.clearTimeout
  globalThis.clearTimeout = (timer) => cleared.push(timer) && clear(timer)
  const later = keys.later
  keys.close()
  globalThis.clearTimeout = clear
  t.ok(cleared.includes(later), 'and not once the room closes')
})

test('should say who it is once a member proves the room’s key, and ask only once its history is read', async (t) => {
  const [watch, member] = await connected(t)
  const ana = await Identity.from(generateWords())
  const room = {
    ...roomOf(),
    asksKeys: false,
    signer: { identity: ana.key },
    _sign: (data) => ana.sign(data)
  }
  const keys = new Keys(room)
  t.teardown(() => keys.close())
  keys.meet(watch)
  const other = channelOf(member, room)
  await until(() => other.said.length > 0)
  other.channel.messages[9].send({ cap: keyCapOf(keys.secret, member, member.isInitiator) })
  await until(() => other.said.some((m) => m.key))
  const said = other.said.find((m) => m.key)
  t.is(
    provenKey(said, member),
    ana.hex,
    'its identity, proven over the connection, as a member checks it'
  )
  t.absent(
    other.said.some((m) => m.want),
    'nothing asked before the history is read'
  )
  room.asksKeys = true
  keys.ask()
  await until(() => other.said.some((m) => m.want))
  t.alike(
    other.said.find((m) => m.want),
    { want: ['a'] },
    'then its keys'
  )
})

test('should say nothing to a member with a wrong capability, and take none of its keys', async (t) => {
  const [watch, member] = await connected(t)
  const room = roomOf()
  const added = []
  room.addKeys = (entries) => resolved(added.push(entries))
  const keys = new Keys(room)
  t.teardown(() => keys.close())
  keys.meet(watch)
  const other = channelOf(member, room)
  await until(() => other.said.length > 0)
  for (const cap of [
    keyCapOf(crypto.randomBytes(32), member, member.isInitiator),
    keyCapOf(keys.secret, member, !member.isInitiator)
  ]) {
    other.channel.messages[9].send({ cap })
  }
  other.channel.messages[9].send({
    keys: [{ id: '001700000000000-0a0b0c0d', key: 'ab'.repeat(32) }]
  })
  keys.ask()
  await new Promise((resolve) => setTimeout(resolve, 100))
  t.alike(
    other.said.map((m) => Object.keys(m)),
    [['cap']],
    'its own capability only: no identity and no request'
  )
  t.is(added.length, 0, 'and no key taken')
})

test('should meet its connections again when it has no channel to ask on', async (t) => {
  const [watch, member] = await connected(t)
  const room = roomOf({ secure: undefined })
  const keys = new Keys(room)
  t.teardown(() => keys.close())
  keys.meet(watch)
  const other = channelOf(member, room)
  await new Promise((resolve) => setTimeout(resolve, 50))
  t.is(other.said.length, 0, 'no channel before it knows the room keeps history')
  Object.assign(room, { data: { secure: false }, keepsHistory: true, asksKeys: true })
  keys.ask()
  await until(() => other.said.length > 0)
  t.ok(typeof other.said[0].cap === 'string', 'met again once it asks')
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
    keepsHistory: data.secure === false,
    asksKeys: data.secure === false,
    _failed() {},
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
