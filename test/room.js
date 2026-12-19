const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const IdEnc = require('hypercore-id-encoding')
const Corestore = require('corestore')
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
  await state.write(file, data) // as the link kept it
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

// A writer's core whose first `late` reads of a block time out, as a block from a slow relay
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
  const start = Date.now()
  while (!fn() && Date.now() - start < ms) await new Promise((resolve) => setTimeout(resolve, 10))
}
