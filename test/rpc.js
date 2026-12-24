const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const Watch = require('..')
const { serve } = require('../app/rpc')
const { topics } = require('../lib/push')
const { startNet, startRelay, device, synced, until } = require('./helpers/net')

const fetch = globalThis.fetch || require('bare-fetch')
const SLOW = { timeout: 300000 }

function app(t, open, opts) {
  const ipc = new EventEmitter()
  const replies = new Map()
  const events = []
  let next = 0
  ipc.write = (line) => {
    const message = JSON.parse(line)
    if (message.event) events.push(message)
    else replies.get(message.id)(message)
  }
  const server = serve(ipc, open, opts)
  t.teardown(() => server.close())
  return {
    server,
    events,
    send: (text) => ipc.emit('data', b4a.from(text)),
    split(request, inside) {
      const id = ++next
      const bytes = b4a.from(JSON.stringify({ id, ...request }) + '\n')
      const at = bytes.indexOf(b4a.from(inside)) + 2
      return new Promise((resolve) => {
        replies.set(id, resolve)
        ipc.emit('data', bytes.subarray(0, at))
        ipc.emit('data', bytes.subarray(at))
      })
    },
    call(method, params) {
      const id = ++next
      return new Promise((resolve) => {
        replies.set(id, resolve)
        ipc.emit('data', b4a.from(JSON.stringify({ id, method, params }) + '\n'))
      })
    }
  }
}

test('should link, list, read, write and erase over the rpc', SLOW, async (t) => {
  const root = await t.tmp()
  const net = await startNet(root)
  t.teardown(() => net.close(), { order: Infinity })
  const ana = await device(net, 'ana')
  t.teardown(() => ana.close())
  await ana.session.create({ name: 'Ana', look: 1 })
  const roomId = await ana.account.addRoom('Design', { at: Date.now() })
  await ana.account.addMessage(roomId, 'Before the watch', { at: Date.now() })

  const storage = path.join(root, 'watch')
  const options = { relay: net.relay, fetch, blindPeers: [net.blindPeer], members: false }
  const pushed = []
  const push = (relay, token, topics) => pushed.push([relay, token, topics])
  const watch = app(t, () => new Watch(storage, options), { push })

  t.alike(await watch.call('state'), { id: 1, result: { linked: false } })
  t.is((await watch.call('nope')).error, 'No such method: nope')
  watch.send('not json\n')
  t.is(watch.events.pop().data.message, 'A request that isn’t JSON')

  const token = 'ab'.repeat(32)
  t.alike((await watch.call('registerPush', { token })).result, {})
  t.alike(pushed.pop(), [net.relay, token, []], 'no topics before the link')

  const odd = await watch.call('startLink', { nameplate: '12', secret: 'QK7M3X' })
  t.is(odd.error, 'Type the four digits your watch shows', 'a code from the iPhone that isn’t one')
  await watch.call('startLink')
  t.alike((await watch.call('cancelLink')).result, {})
  await until(() => watch.events.some((e) => e.data?.state === 'cancelled'), 'cancelled')
  watch.events.length = 0

  const { result: code } = await watch.call('startLink')
  t.ok(/^\d{4}$/.test(code.nameplate) && code.secret.length === 6, 'a code to show')
  ana.session.on('watch-link', (view) => {
    if (view.state === 'asking') ana.account.answerWatchLink(true)
  })
  ana.account.createWatchLink({ nameplate: code.nameplate, secret: code.secret })
  await until(() => watch.events.some((e) => e.data?.state === 'linked'), 'linked')
  const steps = watch.events.filter((e) => e.event === 'link').map((e) => e.data.state)
  t.alike(steps, ['dialed', 'matched', 'asked', 'welcome', 'adding', 'linked'])
  t.alike(watch.events.find((e) => e.data?.state === 'linked').data.data, {
    label: code.label,
    rooms: 1
  })

  await until(() => pushed.length > 0, 'the topics told')
  const [topic] = topics(watch.server.watch.state).map((t) => t.topic)
  t.alike(pushed.pop(), [net.relay, token, [topic]])

  const { result: rooms } = await watch.call('rooms')
  t.alike(rooms, [
    {
      id: roomId,
      name: 'Design',
      photo: null,
      standing: 'in',
      muted: false,
      members: 1,
      org: null,
      pinned: null
    }
  ])
  t.alike((await watch.call('orgs')).result, [], 'no organization before the iPhone’s map')
  t.alike(
    (await watch.call('contacts')).result,
    { people: [], requests: 0, reached: true },
    'no contacts yet, read from the account'
  )
  const anaRoom = ana.account._room(roomId)
  const writer = watch.server.watch.room(roomId).writer.key
  await until(() => anaRoom.base.view.get('@capy/prekeys', { writer }), 'Ana takes its prekey')
  await ana.account.addMessage(roomId, 'After the link', { at: Date.now() })
  await until(() => synced(ana), 'Ana on the blind peer')
  const { result: page } = await watch.call('page', { room: roomId, limit: 10 })
  t.absent(page.more, 'all of it in one page')
  const { result: before } = await watch.call('page', {
    room: roomId,
    limit: 10,
    before: page.messages[0].id
  })
  t.alike(
    before.messages.filter((m) => m.kind !== 'line').map((m) => m.id),
    [page.messages[1].id],
    'only what is older than the message it is asked before'
  )
  t.alike(
    page.messages.map((m) => [m.text, m.locked, m.name, m.mine]),
    [
      ['After the link', false, 'Ana', true],
      ['Before the watch', false, 'Ana', true]
    ],
    'what came before the watch too, with the keys its link brought'
  )

  const text = 'Já vou 👋'
  const request = { method: 'send', params: { room: roomId, text, local: 'local-1' } }
  const { result: sent } = await watch.split(request, '👋')
  t.ok(sent.held, 'held by a blind peer')
  const heard = watch.events.find((e) => e.event === 'message' && e.data.message.id === sent.id)
  t.is(heard?.data.message.local, 'local-1', 'its record names the row the watch showed it as')
  const { result: shown } = await watch.call('page', { room: roomId, limit: 10 })
  t.is(shown.messages.find((m) => m.id === sent.id)?.local, 'local-1', 'and so does a page')
  t.alike((await watch.call('held', { room: roomId })).result, { held: true }, 'and says so after')
  await until(
    async () =>
      (await anaRoom.getMessages({ limit: 10 })).some((m) => m.id === sent.id && m.text === text),
    'Ana reads it whole, though its chunk ended inside a character'
  )

  const fixtures = path.join(__dirname, '..', 'vectors', 'fixtures')
  const webm = fs.readFileSync(path.join(fixtures, 'voice-watch.webm'))
  const { duration, waveform } = JSON.parse(
    fs.readFileSync(path.join(fixtures, 'voice-watch.meta.json'))
  )
  const voice = { room: roomId, webm: b4a.toString(webm, 'base64'), duration, waveform }
  const { result: spoken } = await watch.call('sendVoice', voice)
  const { result: newest } = await watch.call('page', { room: roomId, limit: 1 })
  t.ok(newest.more, 'older messages than the page')
  const whole = { duration, waveform, bytes: webm.byteLength, state: 'ready' }
  t.alike(newest.messages[0].voice, whole, 'its voice message, whole')
  const { result: played } = await watch.call('voice', { room: roomId, message: spoken.id })
  t.is(played.data, voice.webm, 'and its WebM, to play')

  const own = await startRelay(net)
  t.teardown(() => own.close())
  const discoveryKey = b4a.toString(watch.server.watch.room(roomId).discoveryKey, 'hex')
  const acme = { id: 'acme', name: 'Acme' }
  const gateways = {
    orgs: [
      {
        ...acme,
        gateway: own.relay,
        blindPeers: [],
        rooms: [discoveryKey],
        hosts: { [discoveryKey]: 'Globex' }
      }
    ],
    others: [{ id: 'beta', name: 'Beta Studio', rooms: [] }]
  }
  pushed.length = 0
  t.alike((await watch.call('setGateways', gateways)).result, {})
  t.alike(
    (await watch.call('rooms')).result[0].org,
    { ...acme, host: 'Globex' },
    'a room shared with its organization, named by its host'
  )
  t.alike((await watch.call('orgs')).result, [acme, { id: 'beta', name: 'Beta Studio' }])
  await until(() => pushed.length === 2, 'each gateway told')
  t.alike(
    pushed.splice(0).sort(),
    [
      [net.relay, token, []],
      [own.relay, token, [topic]]
    ].sort(),
    'the room’s topic to its organization’s gateway, none left at the build’s'
  )
  t.alike((await watch.call('setGateways', { orgs: [] })).result, {})
  await until(() => pushed.length === 2, 'each gateway told again')
  t.alike(
    pushed.splice(0).sort(),
    [
      [net.relay, token, [topic]],
      [own.relay, token, []]
    ].sort(),
    'back at the build’s, and the organization’s cleared'
  )
  t.is(
    (await watch.call('setGateways', { orgs: [{ gateway: 'http://example.com/', rooms: [] }] }))
      .error,
    'A gateway is an https address'
  )

  t.alike((await watch.call('reconnect')).result, {}, 'nothing to do while its session lives')
  const later = await ana.account.addRoom('Later', { at: Date.now() })
  const second = { nameplate: '4821', secret: 'QK7M3X' }
  t.is((await watch.call('startLink', second)).error, 'Already linked')
  pushed.length = 0
  ana.account.createWatchLink(second, { again: true })
  t.alike(
    (await watch.call('linkAgain', second)).result,
    { joined: [later], ended: 'linked' },
    'linked again by its iPhone: the room joined since'
  )
  await until(() => pushed.length > 0, 'its topic told')
  t.is(pushed.pop()[2].length, 2)
  t.is((await watch.call('rooms')).result.length, 2)

  t.alike((await watch.call('erase')).result, {})
  t.alike((await watch.call('state')).result, { linked: false })
  t.alike(pushed.pop(), [net.relay, token, []], 'no topics once erased')
})

// the map as Capy on the iPhone builds it: each room by its discovery key, some before the watch has them
test(
  'should list each room with its organization from the iPhone’s map, a room linked later too',
  SLOW,
  async (t) => {
    const root = await t.tmp()
    const net = await startNet(root)
    t.teardown(() => net.close(), { order: Infinity })
    const acme = await startRelay(net)
    t.teardown(() => acme.close())
    const ana = await device(net, 'ana')
    t.teardown(() => ana.close())
    await ana.session.create({ name: 'Ana', look: 1 })
    const ids = {}
    for (const name of ['Design', 'Sales', 'Notes']) {
      ids[name] = await ana.account.addRoom(name, { at: Date.now() })
    }
    const options = { relay: net.relay, fetch, blindPeers: [net.blindPeer], members: false }
    const watch = app(t, () => new Watch(path.join(root, 'watch'), options))
    const topic = (id) => b4a.toString(crypto.discoveryKey(ana.account._room(id).base.key), 'hex')
    const mapOf = (acmeRooms) => ({
      orgs: [
        {
          id: 'acme',
          name: 'Acme',
          gateway: acme.relay,
          blindPeers: [net.blindPeer],
          rooms: acmeRooms.map((name) => topic(ids[name]))
        }
      ],
      others: [{ id: 'beta', name: 'Beta Studio', rooms: [topic(ids.Sales)] }]
    })
    t.alike(
      (await watch.call('setGateways', mapOf(['Design']))).result,
      {},
      'sent as the watch app is installed, before it is linked'
    )
    const { result: code } = await watch.call('startLink')
    ana.session.on('watch-link', (view) => {
      if (view.state === 'asking') ana.account.answerWatchLink(true)
    })
    ana.account.createWatchLink({ nameplate: code.nameplate, secret: code.secret })
    await until(() => watch.events.some((e) => e.data?.state === 'linked'), 'linked')

    const orgsOf = async () =>
      Object.fromEntries((await watch.call('rooms')).result.map((room) => [room.name, room.org]))
    const Acme = { id: 'acme', name: 'Acme', host: null }
    const Beta = { id: 'beta', name: 'Beta Studio', host: null }
    t.alike(
      await orgsOf(),
      { Design: Acme, Sales: Beta, Notes: null },
      'each room with its organization'
    )
    t.alike(
      (await watch.call('orgs')).result,
      [
        { id: 'acme', name: 'Acme' },
        { id: 'beta', name: 'Beta Studio' }
      ],
      'its organizations'
    )

    ids.Launch = await ana.account.addRoom('Launch', { at: Date.now() })
    t.alike(
      (await watch.call('setGateways', mapOf(['Design', 'Launch']))).result,
      {},
      'a room Acme lists since'
    )
    t.alike(await orgsOf(), { Design: Acme, Sales: Beta, Notes: null }, 'not on the watch yet')
    const again = { nameplate: '4821', secret: 'QK7M3X' }
    ana.account.createWatchLink(again, { again: true })
    t.alike(
      (await watch.call('linkAgain', again)).result,
      { joined: [ids.Launch], ended: 'linked' },
      'linked again by its iPhone'
    )
    t.alike(
      await orgsOf(),
      { Design: Acme, Sales: Beta, Notes: null, Launch: Acme },
      'the room made after the link, with its organization'
    )
    t.is(watch.server.watch.relayOf(ids.Launch), acme.relay, 'through its organization’s gateway')

    const launch = ana.account._room(ids.Launch)
    const writer = watch.server.watch.room(ids.Launch).writer.key
    await until(() => launch.base.view.get('@capy/prekeys', { writer }), 'Ana takes its prekey')
    await ana.account.renameRoom(ids.Launch, 'Launch team')
    await ana.account.addMessage(ids.Launch, 'Launch day', { at: Date.now() })
    await until(() => synced(ana), 'Ana on the blind peer')
    const { result: page } = await watch.call('page', { room: ids.Launch, limit: 1 })
    t.is(page.messages[0]?.text, 'Launch day', 'and read there')
    t.absent(page.more, 'its only message')
    t.alike(
      page.messages.map((m) => m.kind),
      ['text', 'line'],
      'and the rename before it, though the page is full'
    )
  }
)

test('should say a request that isn’t an object is no request', async (t) => {
  const watch = { rooms: new Map(), linked: false, ready: resolved, close: resolved }
  const ipc = app(t, () => watch)
  ipc.send('null\n')
  await new Promise((resolve) => setTimeout(resolve, 10))
  t.is(ipc.events.pop()?.data.message, 'A request that isn’t an object')
  t.alike((await ipc.call('state')).result, { linked: false }, 'and answers the next')
})

test('should answer every call with the reason when it has no folder out of the App Group for its store', async (t) => {
  const storage = await t.tmp()
  const watch = app(t, () => new Watch(storage, { relay: 'http://127.0.0.1:1', fetch, keep: null }))
  const reason = 'The worklet has no folder out of the App Group for its store'
  t.is((await watch.call('state')).error, reason, 'answered, not left waiting')
  t.is((await watch.call('erase')).error, reason, 'and an erase, which mends the rest, says so too')
})

test('should say a store it can’t move out of the App Group as a fault, and answer with it', async (t) => {
  const storage = await t.tmp()
  fs.mkdirSync(path.join(storage, 'store'))
  fs.writeFileSync(path.join(storage, 'store', 'CORESTORE'), '')
  const blocked = path.join(storage, 'not-a-folder')
  fs.writeFileSync(blocked, '')
  const keep = path.join(blocked, 'store')
  const watch = app(t, () => new Watch(storage, { relay: 'http://127.0.0.1:1', fetch, keep }))
  const { error, code } = await watch.call('state')
  t.ok(error.startsWith('The store couldn’t move out of the App Group'), error)
  t.is(code, 'STORE_UNMOVED', 'with its code, for the app to say what to do')
  t.alike(
    watch.events.map((e) => e.event),
    ['fault'],
    'a fault for the app to log, not an error'
  )
  t.ok(fs.existsSync(path.join(storage, 'store', 'CORESTORE')), 'and the store left where it was')
})

function resolved() {
  return Promise.resolve()
}
