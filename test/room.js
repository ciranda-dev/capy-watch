const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')
const { performance } = require('perf_hooks')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const IdEnc = require('hypercore-id-encoding')
const Corestore = require('corestore')
const c = require('compact-encoding')
const { OplogMessage } = require('autobase/lib/messages')
const { Room } = require('../lib/room')
const state = require('../lib/state')
const { Identity, generateWords, signable } = require('capy-worker/lib/identity')
const { seal, newSecret } = require('capy-worker/lib/shred')

const fixture = (name) => fs.readFileSync(path.join(__dirname, '..', 'vectors', 'fixtures', name))

test('should read again a block that came too late as it tails, and say no error', async (t) => {
  const core = lateCore(2, { late: 1 })
  const room = roomOf(storeOf(core))
  const errors = []
  room.on('error', (err) => errors.push(err))
  const w = room._follow(core.key, crypto.randomBytes(32), 0)
  core.emit('append')
  await until(() => w.read === core.length || errors.length > 0)
  t.is(w.read, core.length, 'read to its end')
  t.alike(errors, [])
})

test('should let go of the blocks it asked for when they come too late', async (t) => {
  for (const limit of [10, 0]) {
    const core = lateCore(2, { late: Infinity })
    const room = roomOf(storeOf(core))
    const w = room._follow(core.key, crypto.randomBytes(32))
    w.own = true
    await room._back(w, limit)
    t.ok(core.ranges > 0, 'asked for (limit ' + limit + ')')
    t.is(core.destroyed, core.ranges, 'and let go')
  }
})

test('should show a person’s status from their own signed profile, the newest', async (t) => {
  const room = roomOf(null)
  const [ana, bo] = await Promise.all([
    Identity.from(generateWords()),
    Identity.from(generateWords())
  ])
  const profile = (status, at, by = ana) => {
    const value = { key: ana.key, name: 'Ana', look: 1, status, at, photo: null, clears: 0 }
    value.proof = by.sign(signable.profile(value))
    return { name: '@capy/set-profile', value }
  }
  const w = { identity: ana.key }
  t.is(room.statusOf(ana.hex), null, 'none before a profile')
  t.is(room._take(w, profile('🍜 Lunch', 5)), null, 'a profile is no message')
  t.is(room.statusOf(ana.hex)?.text, '🍜 Lunch')
  room._take(w, profile('Older', 4))
  t.is(
    room.statusOf(ana.hex)?.text,
    '🍜 Lunch',
    'an older one, read from history, never replaces it'
  )
  room._take(w, profile('Forged', 9, bo))
  room._take({ identity: bo.key }, profile('Forged', 9))
  t.is(room.statusOf(ana.hex)?.text, '🍜 Lunch', 'only one Ana signed, from her own writer')
})

test(
  'should hide a status when it clears, from its own proof',
  { skip: !signable.profileExtra },
  async (t) => {
    const room = roomOf(null)
    const ana = await Identity.from(generateWords())
    const profile = (status, at, clears = 0, by = ana) => {
      const value = { key: ana.key, name: 'Ana', look: 1, status, at, photo: null, clears }
      value.proof = by.sign(signable.profile(value))
      value.extraProof = by.sign(signable.profileExtra(value))
      return { name: '@capy/set-profile', value }
    }
    const w = { identity: ana.key }
    const clears = Date.now() + 60000
    room._take(w, profile('🚌 Commuting', 6, clears))
    t.alike(
      room.statusOf(ana.hex),
      { text: '🚌 Commuting', clears },
      'shown until it clears, which the watch is told'
    )
    room._take(w, profile('🤒 Out sick', 7, Date.now() - 1))
    t.is(room.statusOf(ana.hex), null, 'and hidden after')
    const bare = profile('🎧 Focus', 10, Date.now() + 60000)
    bare.value.extraProof = null
    room._take(w, bare)
    t.is(room.statusOf(ana.hex), null, 'a time without its proof: refused, as the worker does')
    const untimed = profile('🎧 Focus', 11)
    room._take(w, untimed)
    const timed = profile('🎧 Focus', 11, Date.now() + 60000)
    room._take(w, timed)
    t.is(room.statusOf(ana.hex).clears, timed.value.clears, 'the same profile with its time wins')
  }
)

test('should keep a change to save until it is saved', async (t) => {
  const room = roomOf(null, () => Promise.reject(new Error('disk full')))
  room.dirty = true
  await t.exception(room._keep(), /disk full/)
  t.ok(room.dirty, 'saved the next time')
})

test('should file a voice message sent with the blind peers again after a restart', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const file = path.join(await t.tmp(), 'watch.json')
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const data = dataOf()
  await state.write(file, data)
  const sent = new Room(store, data, signer, () => state.write(file, data))
  await sent.open()
  const other = crypto.encryptionKeyPair()
  sent.prekeys.set('other', {
    prekey: other.publicKey,
    at: Date.now(),
    identity: crypto.randomBytes(32)
  })
  sent.keepWith({ addCore: resolved, addCoreBackground() {} })
  const { duration, waveform } = JSON.parse(fixture('voice-watch.meta.json'))
  const id = await sent.sendVoice(fixture('voice-watch.webm'), { duration, waveform })
  const media = sent.messages.get(id).info.media
  await sent.close()

  const again = new Room(store, await state.read(file), signer, resolved)
  await again.open()
  t.teardown(() => again.close())
  const filed = []
  again.keepWith({ addCoreBackground: (core) => filed.push(IdEnc.encode(core.key)) })
  t.ok(filed.includes(media), 'its core, until a blind peer holds it')
})

test('should link its first block in a room to the one that added its writer, and no other', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const device = crypto.keyPair()
  const head = { key: crypto.randomBytes(32), length: 4 }
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, { ...dataOf(), head }, signer, resolved)
  await room.open()
  t.teardown(() => room.close())
  t.ok(await room.publish())
  t.ok(await room.publish(Date.now() + 2 * 24 * 60 * 60 * 1000))
  t.alike(await headsAt(room, 0), [head])
  t.alike(await headsAt(room, 1), [])
})

async function headsAt(room, index) {
  const block = await room.writer.get(index)
  return c.decode(OplogMessage, block).node.heads
}

test('should take a key a member gives only if it opens its own message', async (t) => {
  const room = roomOf(null)
  room.data.secure = false
  const kept = []
  room.givenLog = { append: (data) => resolved(kept.push(JSON.parse(b4a.toString(data)))) }
  const id = '001700000000000-0a0b0c0d'
  const secret = newSecret()
  const box = seal({ text: 'Before the link' }, secret, room._aad(id))
  const author = b4a.toString(crypto.randomBytes(32), 'hex')
  const message = { id, author, info: {}, box, locked: true, text: null }
  room.messages.set(id, message)
  await room.addKeys([
    { id, secret: newSecret() },
    { id: '001700000000001-0a0b0c0d', secret }
  ])
  t.ok(message.locked, 'not with another key, nor with its key given for another id')
  t.is(kept.length, 0, 'and nothing kept')
  await room.addKeys([{ id, secret }])
  t.is(message.text, 'Before the link')
  t.alike(kept, [[[id, b4a.toString(secret, 'hex'), author]]], 'kept for the next start')
})

test('should take no key for a message hidden, and drop one whose message is deleted since', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  const [first, second] = [lockedIn(room, 0), lockedIn(room, 1)]
  room.hidden = (message) => message === first.message
  await room.addKeys([first, second])
  t.ok(first.message.locked, 'none for a message hidden')
  t.absent(second.message.locked)
  room.hidden = () => false
  await room.addKeys([first])
  room.records.deleted = (message) => message.id === first.id
  room.dirty = true
  await room._keep()
  t.alike([...room.given.keys()], [second.id], 'the deleted one dropped')
  await room.close()

  const again = new Room(store, data, signer, resolved)
  await again.open()
  t.alike([...again.given.keys()], [second.id], 'and gone from its log')
  Object.defineProperty(again, 'standing', { value: 'removed' })
  again.dirty = true
  await again._keep()
  t.is(again.given.size, 0, 'every one, once out of the room')
  t.is(again.givenLog.length, 0)
  await again.close()
})

test('should open a room whose log of given keys holds a block it can’t read', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  const given = lockedIn(room, 0)
  await room.givenLog.append(b4a.from('not json'))
  await room.addKeys([given])
  await room.close()
  await t.execution(
    room.addKeys([lockedIn(room, 1)]),
    'a key that comes once it closed is no error'
  )
  const again = new Room(store, data, signer, resolved)
  await again.open()
  t.teardown(() => again.close())
  t.alike([...again.given.keys()], [given.id], 'the blocks it reads')
})

test('should keep records in the log before the place past them, and save none still unsaved', async (t) => {
  const core = lateCore(2, { late: 0 })
  const room = roomOf(storeOf(core))
  const appended = []
  let release = null
  const saved = []
  room.save = () => resolved(saved.push(room.unsaved.length))
  room.log = {
    append: (data) => {
      appended.push({
        records: JSON.parse(b4a.toString(data)).length,
        scanned: { ...room.data.scanned }
      })
      return release ? resolved() : new Promise((resolve) => (release = resolve))
    }
  }
  room.unsaved.push(['@capy/set-pin', 'a', ''])
  room.dirty = true
  const kept = room._keep()
  await until(() => release)
  room.unsaved.push(['@capy/set-pin', 'b', ''])
  release()
  await kept
  t.alike(saved, [0], 'a record taken as the log was written is saved before watch.json')

  room.data.scanned = {}
  const w = room._follow(core.key, crypto.randomBytes(32), 0)
  w.own = true
  room._blocks = () => resolved().then(() => [{}, {}])
  room._take = () => room.unsaved.push(['@capy/set-pin', 'c', ''])
  appended.length = 0
  await room._scan()
  t.alike(appended[0].scanned, {}, 'in the log before the place past them moves')
  t.is(room.data.scanned[b4a.toString(w.key, 'hex')], 2)
})

test('should wrap no key before the room’s history is read whole', async (t) => {
  const room = roomOf(null)
  let read = null
  room.scanning = new Promise((resolve) => (read = resolve))
  let wrapped = false
  room._copies = () => {
    wrapped = true
    throw new Error('wrapped')
  }
  const sent = room.send('Hello')
  await new Promise((resolve) => setTimeout(resolve, 20))
  t.absent(wrapped, 'not while the history is read')
  read()
  await t.exception(sent, /wrapped/)
  t.ok(wrapped, 'once it is')
})

test('should ask for keys again for a locked message it tails', async (t) => {
  const core = lateCore(1, { late: 0 })
  const room = roomOf(storeOf(core))
  let asks = 0
  room.asker = { ask: () => asks++ }
  room._take = () => ({ id: 'one', locked: true })
  room.hidden = () => false
  room._open = resolved
  room._openEdit = resolved
  const w = room._follow(core.key, crypto.randomBytes(32), 0)
  core.emit('append')
  await until(() => w.read === core.length)
  await until(() => asks > 0)
  t.is(asks, 1)
})

test('should ask for no key and take none in a secure room, nor before it knows the room isn’t one', async (t) => {
  for (const [info, secure] of [
    [{ secure: true }, true],
    [{ ephemeral: true }, true],
    [{}, false]
  ]) {
    const core = lateCore(2, { late: 0 })
    const room = roomOf(storeOf(core))
    room.key = core.key
    room.hex = b4a.toString(core.key, 'hex')
    room.givenLog = { append: resolved }
    const w = room._follow(core.key, crypto.randomBytes(32), 0)
    w.own = true
    const given = lockedIn(room, 0)
    await room.addKeys([given])
    t.ok(given.message.locked, 'none before it knows')
    room._blocks = () => resolved().then(() => [null, { name: '@capy/add-room', value: { info } }])
    await room._created()
    t.is(room.data.secure, secure, JSON.stringify(info))
    await room.addKeys([given])
    t.is(given.message.locked, secure, secure ? 'none in a secure room' : 'taken in any other')
  }
})

function lockedIn(room, n) {
  const id = '00170000000000' + n + '-0a0b0c0d'
  const secret = newSecret()
  const box = seal({ text: 'Before ' + n }, secret, room._aad(id))
  const author = b4a.toString(crypto.randomBytes(32), 'hex')
  const message = { id, author, info: {}, box, locked: true, text: null }
  room.messages.set(id, message)
  return { id, secret, message }
}

function dataOf() {
  return {
    id: 'room',
    name: 'Design',
    key: crypto.randomBytes(32),
    encryptionKey: crypto.randomBytes(32),
    topic: crypto.randomBytes(32),
    members: [],
    writers: [],
    prekeys: [],
    mine: { prekeys: [] }
  }
}

function roomOf(store, save = resolved) {
  const device = crypto.keyPair()
  return new Room(store, dataOf(), { device, lineage: null, identity: device.publicKey }, save)
}

function storeOf(core) {
  return { get: () => core }
}

function lateCore(length, { late }) {
  const core = new EventEmitter()
  core.key = crypto.randomBytes(32)
  core.manifest = null
  core.length = length
  core.peers = []
  core.ranges = 0
  core.destroyed = 0
  core.get = () => {
    if (late-- > 0) {
      return Promise.reject(
        Object.assign(new Error('Request timed out'), { code: 'REQUEST_TIMEOUT' })
      )
    }
    return Promise.resolve(b4a.alloc(1))
  }
  core.download = () => {
    core.ranges++
    return { destroy: () => core.destroyed++ }
  }
  core.ready = resolved
  core.close = resolved
  return core
}

function resolved() {
  return Promise.resolve()
}

async function until(fn, ms = 2000) {
  const start = performance.now()
  while (!fn() && performance.now() - start < ms) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
