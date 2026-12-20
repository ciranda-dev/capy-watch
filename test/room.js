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
  sent.prekeys.set('other', { prekey: other.publicKey, at: Date.now(), identity: null })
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
