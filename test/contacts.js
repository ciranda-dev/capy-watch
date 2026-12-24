const test = require('brittle')
const path = require('path')
const { EventEmitter } = require('events')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const Dispatch = require('capy-worker/spec/dispatch')
const { Identity, generateWords, signable } = require('capy-worker/lib/identity')
const Watch = require('..')
const { Contacts } = require('../lib/contacts')
const { serve } = require('../app/rpc')
const state = require('../lib/state')
const { startNet, device, synced, until } = require('./helpers/net')

const fetch = globalThis.fetch || require('bare-fetch')
const SLOW = { timeout: 300000 }

async function person(net, name) {
  const one = await device(net, name.toLowerCase())
  await one.session.create({ name, look: 1 })
  return one
}

const linkOf = async (one) => (await one.account.contactBook.getContactCard()).link
const offersOf = (one) => one.account.contactBook.getOffers()

async function befriend(asker, answerer) {
  await asker.account.contactBook.saveContact(await linkOf(answerer))
  await until(() => offersOf(answerer).some((o) => o.from.key === asker.account.me), 'the request')
  const { id } = offersOf(answerer).find((o) => o.from.key === asker.account.me)
  await answerer.account.contactBook.answerOffer(id, true)
  await until(() => asker.account.contacts.get(answerer.account.me)?.mutual, 'mutual')
}

test(
  'should list the account’s mutual contacts, their direct rooms and the requests',
  SLOW,
  async (t) => {
    const root = await t.tmp()
    const net = await startNet(root)
    t.teardown(() => net.close(), { order: Infinity })
    const [ana, bruno, carla, dora] = await Promise.all(
      ['Ana', 'Bruno', 'Carla', 'Dora'].map((name) => person(net, name))
    )
    t.teardown(() => Promise.all([ana, bruno, carla, dora].map((one) => one.close())))

    await befriend(bruno, ana)
    await befriend(dora, bruno)
    await bruno.account.contactBook.setContact(ana.account.me, { nickname: 'Aninha' })
    const direct = await ana.account.contactBook.directRoom(bruno.account.me)
    await ana.account.addMessage(direct, 'Oi', { at: Date.now() })
    await until(
      async () => (await bruno.account.getRooms()).some((room) => room.info?.direct),
      'Bruno joins the direct room'
    )
    await bruno.account.contactBook.saveContact(await linkOf(carla))
    await until(() => offersOf(carla).length === 1, 'Carla is asked')
    const eva = await person(net, 'Eva')
    t.teardown(() => eva.close())
    await eva.account.contactBook.saveContact(await linkOf(bruno))
    await until(() => offersOf(bruno).some((o) => o.from.key === eva.account.me), 'Eva asks Bruno')

    const storage = path.join(root, 'watch')
    const open = () =>
      new Watch(storage, { relay: net.relay, fetch, blindPeers: [net.blindPeer], members: false })
    const watch = open()
    await watch.ready()
    const { code, done } = watch.startLink()
    bruno.session.on('watch-link', (view) => {
      if (view.state === 'asking') bruno.account.answerWatchLink(true)
    })
    bruno.account.createWatchLink(code)
    await done
    await until(() => synced(bruno), 'Bruno’s account on the blind peer')

    const room = [...bruno.account.rooms.keys()].find((id) => watch.rooms.has(id))
    const list = await watch.contactList()
    t.ok(list.reached)
    const byName = Object.fromEntries(list.people.map((one) => [one.name, one]))
    t.alike(
      Object.keys(byName).sort(),
      ['Aninha', 'Dora'],
      'only the mutual ones, by their nickname'
    )
    t.absent(
      list.people.some((one) => one.key === carla.account.me),
      'not one who hasn’t said yes'
    )
    t.is(byName.Aninha.key, ana.account.me)
    t.is(byName.Aninha.room, room, 'the direct room with Ana')
    t.is(byName.Dora.room, null, 'no room with Dora yet')
    t.is(list.requests, 1, 'Eva’s request waits')
    await watch.close()

    await bruno.account.contactBook.setContact(dora.account.me, { blocked: true })
    const eve = offersOf(bruno).find((o) => o.from.key === eva.account.me)
    await bruno.account.contactBook.answerOffer(eve.id, false)
    // records the account's apply refuses, though they sit in its writer
    const { identity, base } = bruno.account
    const forged = (by) => {
      const record = {
        key: crypto.randomBytes(32),
        verified: false,
        blocked: false,
        name: 'Mallory'
      }
      Object.assign(record, {
        at: Date.now(),
        by,
        saved: true,
        mutual: true,
        nickname: '',
        note: ''
      })
      record.proof = identity.sign(signable.contact(bruno.account.hex, record))
      return record
    }
    await base.append(
      Dispatch.encode('@capy/set-contact', { ...forged(identity.key), name: 'Mal' })
    )
    await base.append(Dispatch.encode('@capy/set-contact', forged(crypto.randomBytes(32))))

    const again = open()
    t.teardown(() => again.close())
    await again.ready()
    t.ok(
      again.state.contacts.writers.some((w) => w.read > 0),
      'what it read kept across a restart'
    )
    t.absent(
      again.state.contacts.writers.some((w) => b4a.equals(w.key, again.state.writer)),
      'not its own entry in the account, which nobody writes'
    )
    let after = null
    await until(async () => {
      after = await again.contactList()
      return again.state.contacts.writers[0].read === base.local.length
    }, 'read to the end after the restart')
    t.is(after.requests, 0, 'Eva’s request answered')
    t.alike(
      after.people.map((one) => one.name),
      ['Aninha'],
      'not a blocked contact, nor one the account didn’t sign'
    )
  }
)

function noop() {}

function served(t, open, opts = { readEvery: 0 }) {
  const ipc = new EventEmitter()
  const replies = new Map()
  const changed = new Set()
  const errors = []
  const lists = []
  let next = 0
  ipc.write = (line) => {
    const message = JSON.parse(line)
    if (message.event === 'changed') changed.add(message.data.room)
    else if (message.event === 'rooms') lists.push(message.data)
    else if (message.event === 'error') errors.push(message.data.message)
    else if (message.event) return
    else if (message.error) replies.get(message.id)(Promise.reject(new Error(message.error)))
    else replies.get(message.id)(message.result)
  }
  const server = serve(ipc, open, opts)
  t.teardown(() => server.close())
  return {
    server,
    changed,
    errors,
    lists,
    call(method, params) {
      const id = ++next
      return new Promise((resolve) => {
        replies.set(id, resolve)
        ipc.emit('data', b4a.from(JSON.stringify({ id, method, params }) + '\n'))
      })
    }
  }
}

// a watch with two rooms whose account read changes the prefs as it is told to
function fake(pins, readAccount, mutes = {}) {
  const room = (id) => ({
    id,
    shownName: id,
    photo: null,
    standing: 'in',
    muted: false,
    data: { members: [] },
    on: noop
  })
  const done = (value) => () => Promise.resolve(value)
  const identity = crypto.randomBytes(32)
  const ids = ['design', 'family']
  return {
    linked: true,
    closing: false,
    relay: 'https://relay.example',
    state: { identity, rooms: ids.map((id) => ({ id, encryptionKey: crypto.randomBytes(32) })) },
    rooms: new Map(ids.map((id) => [id, room(id)])),
    ready: done(),
    room(id) {
      return this.rooms.get(id)
    },
    orgOf: () => null,
    relayOf: () => 'https://relay.example',
    pinnedAt: (id) => pins[id] ?? null,
    mutedOf: (id) => mutes[id] ?? false,
    readAccount,
    contactList: done({ people: [], requests: 0, reached: true }),
    erase: done(),
    close: done()
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

const listedOf = (app) => async () =>
  Object.fromEntries((await app.call('rooms')).map((room) => [room.id, room.pinned]))

test('should say the list changed once a listing’s read changes a pin, not that the room did', async (t) => {
  const pins = {}
  const app = served(t, () =>
    fake(pins, () => {
      pins.design = 5
      return Promise.resolve(true)
    })
  )
  const listed = listedOf(app)
  t.alike(await listed(), { design: null, family: null })
  await tick()
  t.is(app.lists.length, 1, 'the list to read again')
  t.is(app.changed.size, 0, 'and no room’s page')
  t.alike(await listed(), { design: 5, family: null }, 'and the next listing says it')
  await tick()
  t.is(app.lists.length, 1, 'a read that changes nothing says nothing')
})

test('should say nothing of a pin of a room the app hasn’t listed yet', async (t) => {
  const pins = {}
  let late = null
  const app = served(t, () => fake(pins, () => new Promise((resolve) => (late = resolve))))
  await listedOf(app)()
  const { rooms } = app.server.watch
  rooms.set('later', { ...rooms.get('family'), id: 'later' })
  pins.later = 7
  late(true)
  await tick()
  t.is(app.lists.length, 0)
})

test('should say a read of the account for the list that failed', async (t) => {
  const app = served(t, () => fake({}, () => Promise.reject(new Error('boom'))))
  await listedOf(app)()
  await tick()
  t.alike(app.errors, ['Reading the account for the list: boom'])
})

test('should say no error of a read that fails as the watch closes', async (t) => {
  let fail = null
  const app = served(t, () => fake({}, () => new Promise((resolve, reject) => (fail = reject))))
  await listedOf(app)()
  app.server.watch.closing = true
  fail(new Error('closed'))
  await tick()
  t.alike(app.errors, [])
})

test('should say nothing of a read that ends once the watch is erased', async (t) => {
  const pins = {}
  let late = null
  const app = served(t, () => fake(pins, () => new Promise((resolve) => (late = resolve))))
  await listedOf(app)()
  const first = late
  await app.call('erase')
  pins.family = 9
  first(true)
  await tick()
  t.is(app.lists.length, 0, 'the erased watch’s read says nothing of the new one')
})

test('should read the account for the list again only a while after the last read', async (t) => {
  let reads = 0
  const read = () => {
    reads++
    return Promise.resolve(true)
  }
  const app = served(t, () => fake({}, read), { readEvery: 60 * 1000 })
  for (let i = 0; i < 3; i++) await listedOf(app)()
  await tick()
  t.is(reads, 1, 'once for listings that come one after another')
  await app.call('erase')
  await listedOf(app)()
  t.is(reads, 2, 'and at once for the watch an erase starts again')
})

test('should list a room muted as the account last set it, and tell its gateway', async (t) => {
  const mutes = {}
  const pushed = []
  const push = (relay, token, topics) => pushed.push(topics.length)
  const app = served(
    t,
    () =>
      fake(
        {},
        () => {
          mutes.design = true
          return Promise.resolve(true)
        },
        mutes
      ),
    { readEvery: 0, push }
  )
  await app.call('registerPush', { token: 'ab'.repeat(32) })
  t.alike(pushed, [2], 'both rooms’ topics')
  const muted = async () =>
    Object.fromEntries((await app.call('rooms')).map((room) => [room.id, room.muted]))
  t.alike(await muted(), { design: false, family: false })
  await tick()
  t.is(app.lists.length, 1, 'the list to read again')
  t.alike(await muted(), { design: true, family: false }, 'muted on a phone since the link')
  t.alike(pushed, [2, 1], 'and no more pushes for it')
})

test('should tell a gateway again a mute it could not take', async (t) => {
  const mutes = {}
  const pushed = []
  let down = false
  const push = (relay, token, topics) => {
    if (down) return Promise.reject(new Error('no gateway'))
    pushed.push(topics.length)
  }
  const app = served(t, () => fake({}, () => Promise.resolve(true), mutes), { readEvery: 0, push })
  await app.call('registerPush', { token: 'ab'.repeat(32) })
  await app.call('rooms')
  mutes.design = true
  down = true
  await app.call('rooms')
  await tick()
  down = false
  await app.call('rooms')
  await tick()
  t.is(pushed.at(-1), 1, 'its pushes stop once the gateway answers')
})

test('should tell the gateways a mute a listing saw before the read that found it ended', async (t) => {
  const mutes = {}
  const pushed = []
  const push = (relay, token, topics) => pushed.push(topics.length)
  let late = null
  const app = served(t, () => fake({}, () => new Promise((resolve) => (late = resolve)), mutes), {
    readEvery: 0,
    push
  })
  await app.call('registerPush', { token: 'ab'.repeat(32) })
  await app.call('rooms')
  mutes.design = true // the read in flight took it already
  await app.call('rooms')
  late(true)
  await tick()
  await tick()
  t.alike(pushed, [2, 1], 'its pushes stop all the same')
})

test('should keep the newest pin of a room, whichever device and order it is read in', (t) => {
  const kept = {
    account: crypto.randomBytes(32),
    accountEncryptionKey: crypto.randomBytes(32),
    identity: crypto.randomBytes(32),
    writer: crypto.randomBytes(32)
  }
  const contacts = new Contacts(null, kept, noop)
  const [phone, laptop] = ['a', 'b'].map((c) => c.repeat(64))
  const room = (info) => ({ name: '@capy/add-room', value: { id: 'design', info } })
  const pin = (on, at, by) => room({ prefs: { pin: { on, at, by } } })

  contacts._take(pin(false, 300, laptop))
  contacts._take(pin(true, 200, phone))
  t.is(kept.contacts.prefs.design.pin.on, false, 'the laptop’s newer unpin, read first, wins')
  contacts._take(pin(true, 300, phone))
  t.is(
    kept.contacts.prefs.design.pin.on,
    false,
    'at the same time, the device that sorts later wins'
  )
  contacts._take(room({ direct: true }))
  t.alike(
    kept.contacts.prefs.design.pin,
    { on: false, at: 300, by: laptop },
    'a listing with no pin keeps it'
  )
  t.alike(kept.contacts.direct, ['design'])
  contacts._take(pin(true, 'soon', phone))
  contacts._take(pin(true, 400, 'not a writer'))
  t.is(kept.contacts.prefs.design.pin.on, false, 'a pin that isn’t one is left out')
  contacts._take(pin(true, 400, phone))
  t.alike(Watch.prototype.pinnedAt.call({ state: kept }, 'design'), 400, 'pinned again, newest')

  const reading = { key: kept.account, read: 7 }
  const from = (contacts) => new Contacts(null, { ...kept, contacts }, noop).data
  t.is(
    from({ writers: [reading], people: {}, offers: {}, direct: [], prefs: {} }).writers[0].read,
    7,
    'a kept read goes on from where it was'
  )
  const before = from({ writers: [{ ...reading }], people: {}, offers: {}, direct: [] })
  t.alike(
    [before.writers[0].read, before.prefs],
    [0, {}],
    'one from before the rooms’ prefs reads the account from its start'
  )
})

test('should keep the same pin at the same time whichever device’s is read first', (t) => {
  const [phone, laptop] = ['a', 'b'].map((c) => c.repeat(64))
  const pin = (on, by) => ({
    name: '@capy/add-room',
    value: { id: 'design', info: { prefs: { pin: { on, at: 300, by } } } }
  })
  for (const order of [
    [pin(true, phone), pin(false, laptop)],
    [pin(false, laptop), pin(true, phone)]
  ]) {
    const kept = { account: crypto.randomBytes(32), identity: crypto.randomBytes(32) }
    const contacts = new Contacts(null, kept, noop)
    for (const block of order) contacts._take(block)
    t.alike(
      kept.contacts.prefs.design.pin,
      { on: false, at: 300, by: laptop },
      'the one that sorts later'
    )
  }
})

test('should keep a room muted as the account last set it, and as the link said before that', (t) => {
  const kept = { account: crypto.randomBytes(32), identity: crypto.randomBytes(32) }
  const contacts = new Contacts(null, kept, noop)
  const linked = { muted: true }
  const watch = { state: kept, room: () => linked }
  const mutedOf = (id) => Watch.prototype.mutedOf.call(watch, id)
  t.is(mutedOf('design'), true, 'as the link said')
  const mute = (on, at) => ({
    name: '@capy/add-room',
    value: { id: 'design', info: { prefs: { mute: { on, at, by: 'a'.repeat(64) } } } }
  })
  contacts._take(mute(false, 200))
  t.is(mutedOf('design'), false, 'unmuted on a phone since')
  contacts._take(mute(true, 100))
  t.is(mutedOf('design'), false, 'an older mute read later changes nothing')
})

// it reads each writer, not the account's order: what a device wrote can't be placed before or after its removal
test('should count the pins and direct rooms of a device the account removed since', async (t) => {
  const words = generateWords()
  const ana = await Identity.from(words)
  const phone = crypto.keyPair().publicKey
  const kept = {
    account: crypto.randomBytes(32),
    identity: ana.key,
    writer: crypto.randomBytes(32)
  }
  const contacts = new Contacts(null, kept, noop)
  const device = {
    key: phone,
    name: 'iPhone',
    platform: 'ios',
    origin: 'paired',
    at: 100,
    seen: 100
  }
  device.proof = ana.sign(signable.device(device))
  contacts._follow = noop
  contacts._take({ name: '@capy/set-device', value: device })
  t.ok(
    kept.contacts.writers.some((w) => b4a.equals(w.key, phone)),
    'its phone, followed'
  )
  const by = b4a.toString(phone, 'hex')
  const info = { direct: true, prefs: { pin: { on: true, at: 200, by } } }
  contacts._take({ name: '@capy/add-room', value: { id: 'design', info } })
  contacts._take({ name: '@capy/remove-device', value: { device: phone, at: 300 } })
  t.alike(kept.contacts.direct, ['design'], 'its direct room still counts')
  t.is(Watch.prototype.pinnedAt.call({ state: kept }, 'design'), 200, 'and its pin')
  t.ok(
    kept.contacts.writers.some((w) => b4a.equals(w.key, phone)),
    'and it is still read'
  )
})

test(
  'should show the rooms the account pins on its other devices, as they change',
  SLOW,
  async (t) => {
    const root = await t.tmp()
    const net = await startNet(root)
    t.teardown(() => net.close(), { order: Infinity })
    const bruno = await person(net, 'Bruno')
    t.teardown(() => bruno.close())
    const design = await bruno.account.addRoom('Design', { at: Date.now() })
    const family = await bruno.account.addRoom('Family', { at: Date.now() })
    await bruno.account.readState.setRoomPrefs(design, { pinned: true })

    const storage = path.join(root, 'watch')
    const open = () =>
      new Watch(storage, { relay: net.relay, fetch, blindPeers: [net.blindPeer], members: false })
    const linking = open()
    await linking.ready()
    const { code, done } = linking.startLink()
    bruno.session.on('watch-link', (view) => {
      if (view.state === 'asking') bruno.account.answerWatchLink(true)
    })
    bruno.account.createWatchLink(code)
    await done
    await linking.close()

    let app = served(t, open)
    const pins = async () =>
      Object.fromEntries((await app.call('rooms')).map((room) => [room.id, room.pinned]))
    const { watch } = app.server
    t.alike(await pins(), { [design]: null, [family]: null }, 'none before the account is read')
    await until(async () => {
      await watch.readAccount()
      return watch.pinnedAt(design) > 0
    }, 'its pin read from the account')
    const first = await pins()
    t.ok(first[design] > 0 && first[family] === null, 'the room pinned on the phone only')

    await watch.readAccount()
    app.lists.length = 0
    await bruno.account.readState.setRoomPrefs(design, { pinned: false })
    await bruno.account.readState.setRoomPrefs(family, { pinned: true })
    await until(async () => {
      await app.call('contacts')
      return watch.pinnedAt(design) === null && watch.pinnedAt(family) > 0
    }, 'one unpinned and the other pinned')
    t.ok(app.lists.length > 0, 'said as a change of the list')
    const now = await pins()
    t.ok(now[design] === null && now[family] > 0, 'and the next listing says them')

    // no listing's read left running: only the contacts' read finds the next pin
    await watch.readAccount()
    app.lists.length = 0
    await bruno.account.readState.setRoomPrefs(design, { pinned: true })
    await until(async () => {
      await app.call('contacts')
      return app.lists.length > 0 && watch.pinnedAt(design) > 0
    }, 'a pin the contacts’ read found')
    t.pass('said as a change of the list, though no listing read it')
    await bruno.account.readState.setRoomPrefs(family, { muted: true })
    await until(async () => {
      await app.call('contacts')
      return watch.mutedOf(family)
    }, 'a mute set on the phone since the link')
    t.ok((await app.call('rooms')).find((room) => room.id === family).muted, 'listed muted')
    t.is(app.changed.size, 0, 'no room’s page read again for a pin or a mute')
    t.absent(
      app.errors.some((message) => message.startsWith('Reading the account')),
      'no read of the account failed'
    )

    await app.server.close()
    const file = path.join(storage, 'watch.json')
    const kept = await state.read(file)
    app = served(t, open)
    const reopened = await pins()
    t.ok(reopened[design] > 0 && reopened[family] > 0, 'kept across a restart, shown at once')
    await app.server.close()

    // a watch that read the account before it kept pins
    t.ok(kept.contacts.writers[0].read > 0)
    delete kept.contacts.prefs
    await state.write(file, kept)
    app = served(t, open)
    const { watch: again } = app.server
    const others = ({ prefs, writers, ...rest }) => ({
      ...rest,
      writers: writers.map((w) => w.key)
    })
    await until(
      async () =>
        (await pins())[family] > 0 &&
        again.state.contacts.writers.every((w, i) => w.read >= kept.contacts.writers[i].read),
      'its account read again from its start, to its end'
    )
    t.alike(others(again.state.contacts), others(kept.contacts), 'what else it read the same')
  }
)
