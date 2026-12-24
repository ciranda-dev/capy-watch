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
const { Room, once } = require('../lib/room')
const state = require('../lib/state')
const { Identity, generateWords, signable } = require('capy-worker/lib/identity')
const { seal, newSecret, editKeyId } = require('capy-worker/lib/shred')

const READ_AHEAD = 32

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
  room.whole = true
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
  t.alike(kept, [[[id, b4a.toString(secret, 'hex'), author, null]]], 'kept for the next start')
})

test('should ask and take no key before the history is read whole, nor once out of the room', async (t) => {
  const room = roomOf(null)
  room.data.secure = false
  room.givenLog = { append: resolved }
  const given = lockedIn(room, 0)
  await room.addKeys([given])
  t.ok(given.message.locked, 'none before the history is read')
  room.whole = true
  Object.defineProperty(room, 'standing', { value: 'removed' })
  t.absent(room.asksKeys, 'none asked once out')
  await room.addKeys([given])
  t.ok(given.message.locked, 'and none taken')
})

test('should take no key for a message hidden, and drop one whose message is deleted since', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  room.whole = true
  const [first, second, third] = [lockedIn(room, 0), lockedIn(room, 1), lockedIn(room, 2)]
  room.hidden = (message) => message === first.message
  await room.addKeys([first, second, third])
  t.ok(first.message.locked, 'none for a message hidden')
  t.absent(second.message.locked)
  room.hidden = () => false
  await room.addKeys([first])
  room.hidden = (message) => message === first.message || message === third.message
  room.dirty = true
  await room._keep()
  t.alike(
    [...room.given.keys()],
    [second.id],
    'the ones hidden since dropped, by a ban as by a delete'
  )
  await room.close()

  const again = new Room(store, data, signer, resolved)
  await again.open()
  t.alike([...again.given.keys()], [second.id], 'and gone from its log')
  again.whole = true
  Object.defineProperty(again, 'standing', { value: 'removed' })
  again.dirty = true
  await again._keep()
  t.is(again.given.size, 0, 'every one, once out of the room')
  await again.close()
  const last = new Room(store, data, signer, resolved)
  await last.open()
  t.teardown(() => last.close())
  t.is(last.given.size, 0, 'and none read again')
  t.is(await last.givenLog.get(0, { wait: false }), null, 'their block gone from the disk')
})

test('should take no key once out of the room, nor after a restart', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  room.whole = true
  Object.defineProperty(room, 'standing', { value: 'removed' })
  room.dirty = true
  await room._keep()
  const given = lockedIn(room, 0)
  await room.addKeys([given])
  t.ok(given.message.locked, 'a late answer opens nothing')
  t.is(room.givenLog.length, 0, 'and keeps nothing')
  await room.close()
  const again = new Room(store, data, signer, resolved)
  await again.open()
  t.teardown(() => again.close())
  t.is(again.given.size, 0, 'nor after a restart')
})

test('should take a key again whose log failed to keep it, and drop again what failed to go', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  room.whole = true
  const [first, second] = [lockedIn(room, 0), lockedIn(room, 1)]
  const append = room.givenLog.append.bind(room.givenLog)
  room.givenLog.append = () => Promise.reject(new Error('disk full'))
  await t.exception(room.addKeys([first]), /disk full/)
  t.ok(first.message.locked, 'locked again, so it is asked for again')
  t.alike(room.wanted(), [first.id, second.id].sort().reverse())
  room.givenLog.append = append
  await room.addKeys([first, second])
  t.absent(first.message.locked, 'taken the next time it comes')

  room.hidden = (message) => message === first.message
  room.givenLog.append = () => Promise.reject(new Error('disk full'))
  room.dirty = true
  const failed = []
  room.on('error', (err) => failed.push(err.message))
  await room._keep()
  t.alike(failed, ['disk full'], 'said, and the save goes on')
  t.is(room.given.size, 2, 'both kept while the log isn’t rewritten')
  room.givenLog.append = append
  room.dirty = true
  await room._keep()
  t.alike([...room.given.keys()], [second.id], 'dropped once it is')
  await room.close()
  const again = new Room(store, data, signer, resolved)
  await again.open()
  t.teardown(() => again.close())
  t.alike([...again.given.keys()], [second.id])
})

test('should lose no key kept when it stops as it drops one', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  room.whole = true
  const [first, second] = [lockedIn(room, 0), lockedIn(room, 1)]
  await room.addKeys([first, second])
  // the first change to the log is the last: a stop right after it
  let stopped = false
  for (const name of ['append', 'truncate', 'clear']) {
    const op = room.givenLog[name].bind(room.givenLog)
    room.givenLog[name] = (...args) => {
      if (stopped) return Promise.reject(new Error('stopped'))
      stopped = true
      return op(...args)
    }
  }
  room.hidden = (message) => message === first.message
  room.dirty = true
  await room._keep().catch(noop)
  await room.close()
  const again = new Room(store, data, signer, resolved)
  await again.open()
  t.teardown(() => again.close())
  t.alike([...again.given.keys()], [second.id], 'the one kept, read again')
})

test('should clear the blocks a failed clear left, without opening the room again', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  t.teardown(() => room.close())
  room.whole = true
  const only = lockedIn(room, 0)
  await room.addKeys([only])
  const clear = room.givenLog.clear.bind(room.givenLog)
  room.givenLog.clear = () => Promise.reject(new Error('disk full'))
  room.hidden = (message) => message === only.message
  room.dirty = true
  await room._keep().catch(noop)
  t.is(room.given.size, 0, 'the key dropped')
  t.ok(await room.givenLog.get(0, { wait: false }), 'its block still on the disk')
  room.givenLog.clear = clear
  room.dirty = true
  await room._keep()
  t.is(await room.givenLog.get(0, { wait: false }), null, 'cleared by the next keep')
})

test('should open, and save, when the log of given keys can’t be cleared', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  room.whole = true
  const [first, second] = [lockedIn(room, 0), lockedIn(room, 1)]
  await room.addKeys([first])
  await room.addKeys([second])
  room.givenLog.clear = () => Promise.reject(new Error('disk full'))
  room.hidden = (message) => message === first.message
  room.dirty = true
  await room._keep()
  t.ok(await room.givenLog.get(0, { wait: false }), 'what the drop left still on the disk')
  await room.close()

  const Hypercore = require('hypercore')
  const clear = Hypercore.prototype.clear
  Hypercore.prototype.clear = () => Promise.reject(new Error('disk full'))
  let saves = 0
  const again = new Room(store, data, signer, () => Promise.resolve(saves++))
  t.teardown(() => again.close())
  try {
    await again.open()
    t.alike([...again.given.keys()], [second.id], 'opened, its kept key read')
    again.dirty = true
    await again._keep()
    t.is(saves, 1, 'and saved though the clear failed')
  } finally {
    Hypercore.prototype.clear = clear
  }
  again.dirty = true
  await again._keep()
  t.is(await again.givenLog.get(0, { wait: false }), null, 'cleared by a later keep')
})

test('should drop a key given for a message no page holds once its author is refused', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  t.teardown(() => room.close())
  room.whole = true
  const [first, second] = [lockedIn(room, 0), lockedIn(room, 1)]
  await room.addKeys([first, second])
  room.messages.delete(first.id) // as after a restart, before any page reads it again
  room.records.hides = (author, at) => author === first.message.author && at === 1700000000000
  room.dirty = true
  await room._keep()
  t.alike([...room.given.keys()], [second.id], 'its author banned or purged: its key goes')
})

test('should write when every peer of a writer has told it has less than the watch already read', async (t) => {
  const core = lateCore(2, { late: 0 })
  core.peers = [{ remoteSynced: true, remoteLength: 1 }]
  core.update = () => Promise.resolve(false)
  const room = roomOf(storeOf(core))
  gated(room)
  room._follow(core.key, crypto.randomBytes(32), 0).scanned = 2
  room.whole = true
  await t.exception(room.send('Hello'), /past the gate/, 'no peer could have more of it')
})

test('should refuse a write at once, never loop, when a reading ends with nothing new', async (t) => {
  const alone = lateCore(1, { late: 0 })
  const short = lateCore(2, { late: 0 })
  short.peers = [{ remoteSynced: false, remoteLength: 0 }]
  short.update = () => Promise.resolve(false)
  const cores = [alone, short]
  const room = roomOf({
    get: ({ key } = {}) => cores.find((c) => key && b4a.equals(key, c.key)) ?? alone
  })
  gated(room)
  room._follow(alone.key, crypto.randomBytes(32), 0)
  room._follow(short.key, crypto.randomBytes(32), 0).scanned = 2
  room.whole = true
  const started = Date.now()
  await t.exception(room.send('Hello'), /still reading this room/)
  t.ok(Date.now() - started < 1000, 'refused at once, the worklet free')
})

test('should read again a writer taken as read for having no peer, once a peer comes during the reading', async (t) => {
  const alone = lateCore(1, { late: 0 })
  const other = lateCore(1, { late: 0 })
  const cores = [alone, other]
  const room = roomOf({
    get: ({ key } = {}) => cores.find((c) => key && b4a.equals(key, c.key)) ?? alone
  })
  const a = room._follow(alone.key, crypto.randomBytes(32), 0)
  const b = room._follow(other.key, crypto.randomBytes(32), 0)
  const reads = []
  room._scanFrom = (w) => {
    reads.push(w)
    if (w === a) w.alone = alone.peers.length === 0
    else alone.peers = [{}] // a peer for the other writer comes while this one is read
    return Promise.resolve(w.core.length)
  }
  t.ok(await room._scanAll())
  t.is(reads.filter((w) => w === a).length, 2, 'read again once it has a peer')
  t.is(reads.filter((w) => w === b).length, 1)
})

test('should read again a writer a peer says has more, told while another is read', async (t) => {
  const first = lateCore(1, { late: 0 })
  const other = lateCore(1, { late: 0 })
  first.peers = other.peers = [{ remoteSynced: true, remoteLength: 1 }]
  const cores = [first, other]
  const room = roomOf({ get: ({ key }) => cores.find((c) => b4a.equals(key, c.key)) })
  const a = room._follow(first.key, crypto.randomBytes(32), 0)
  room._follow(other.key, crypto.randomBytes(32), 0)
  let reads = 0
  room._scanFrom = (w) => {
    if (w === a) return Promise.resolve(reads++ === 0 ? 1 : false)
    first.peers = [{ remoteSynced: true, remoteLength: 2 }]
    return Promise.resolve(1)
  }
  t.absent(await room._scanAll(), 'no write goes out on what was read before')
  t.is(reads, 2)
})

test(
  'should end a reading whose peer never answers, so the next one starts fresh',
  { timeout: 60000 },
  async (t) => {
    const core = lateCore(1, { late: 0 })
    core.peers = [{ remoteSynced: false, remoteLength: 0 }]
    core.update = () => new Promise(() => {}) // a half-open connection: never answers
    const room = roomOf(storeOf(core))
    room.data.scanned = {}
    room._follow(core.key, crypto.randomBytes(32), 0)
    t.is(await room._scan(), false, 'ended unconfirmed, not held for ever')
    t.absent(room.scanning, 'so the next write starts its own')
  }
)

test('should not take a writer as read while a peer has told it has more', async (t) => {
  const core = lateCore(2, { late: 0 })
  core.peers = [
    { remoteSynced: true, remoteLength: 2 },
    { remoteSynced: true, remoteLength: 3 }
  ]
  core.update = () => Promise.resolve(false) // that peer never sends the upgrade
  const room = roomOf(storeOf(core))
  room.data.scanned = {}
  room._follow(core.key, crypto.randomBytes(32), 0)
  t.is(await room._scan(), false, "the blocks past the watch's length are still unread")
})

test('should open a room whose log of given keys holds a block it can’t read', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  room.whole = true
  const given = lockedIn(room, 0)
  await room.givenLog.append(b4a.from('not json'))
  const author = b4a.toString(crypto.randomBytes(32), 'hex')
  const odd = [
    ['not an id!', 'ab'.repeat(32), author],
    ['001700000000005-0a0b0c0d', 'zz', author],
    ['001700000000006-0a0b0c0d', 'ab'.repeat(32), 'nobody'],
    'not an entry',
    ['001700000000007-0a0b0c0d', 'ab'.repeat(32), author]
  ]
  await room.givenLog.append(b4a.from(JSON.stringify(odd)))
  await room.addKeys([given])
  await room.close()
  await t.execution(
    room.addKeys([lockedIn(room, 1)]),
    'a key that comes once it closed is no error'
  )
  const again = new Room(store, data, signer, resolved)
  await again.open()
  t.teardown(() => again.close())
  t.alike(
    [...again.given.keys()].sort(),
    ['001700000000007-0a0b0c0d', given.id].sort(),
    'the entries it reads, each on its own'
  )
})

test('should open an edit with a key a member gives, and drop it once its message is deleted', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  t.teardown(() => room.close())
  room.whole = true
  const { id, message } = lockedIn(room, 0)
  message.locked = false
  const secret = newSecret()
  const value = {
    id,
    n: 1,
    at: 1700000000001,
    box: seal({ text: 'Edited' }, secret, room._editAad(id, 1)),
    wrapped: -1
  }
  room.records.edit = (m) => (m.id === id ? { value, writer: 'nobody' } : null)
  const keyId = editKeyId(value)
  t.alike(room.wanted(), [keyId], 'its edit wanted')
  await room.addKeys([{ id: keyId, secret: newSecret() }])
  t.is(room.view(message).text, null, 'not with another key')
  await room.addKeys([{ id: keyId, secret }])
  t.is(room.view(message).text, 'Edited', 'opened with its own')
  t.alike([...room.given.keys()], [keyId], 'and kept')
  room.records.deleted = (m) => m.id === id
  room.dirty = true
  await room._keep()
  t.is(room.given.size, 0, 'dropped once its message is deleted')
  t.is(await room.givenLog.get(0, { wait: false }), null, 'from the disk too')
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

test('should write nothing before the room’s history is read whole, and nothing if it isn’t', async (t) => {
  const writes = {
    send: (room) => room.send('Hello'),
    react: (room) => room.react('one', '👍', true),
    edit: (room) => room.edit('one', 'Again'),
    vote: (room) => room.vote('one', [0]),
    sendVoice: (room) => room.sendVoice(b4a.alloc(4), { duration: 1000, waveform: [] })
  }
  for (const [name, write] of Object.entries(writes)) {
    for (const whole of [true, false]) {
      const room = roomOf(null)
      let read = null
      room.scanning = new Promise((resolve) => (read = resolve))
      const gate = gated(room)
      const written = write(room)
      await new Promise((resolve) => setTimeout(resolve, 20))
      t.is(gate.passed, null, name + ' waits while the history is read')
      read(whole)
      if (whole) {
        await t.exception(written, /past the gate/, name + ' once it is')
      } else {
        await t.exception(written, /still reading this room/, name + ' refused with some unread')
        t.is(gate.passed, null)
      }
    }
  }

  const room = roomOf(null)
  let read = null
  room.scanning = new Promise((resolve) => (read = resolve))
  let at = null
  room._wrap = (id, secret, now) => {
    at = now
    throw new Error('wrapped')
  }
  const sent = room.send('Hello')
  await new Promise((resolve) => setTimeout(resolve, 20))
  const released = Date.now()
  read(true)
  await t.exception(sent, /wrapped/)
  t.ok(at >= released, 'its time taken once the history is read')
})

test('should read the history again when a peer comes in the time a write waits', async (t) => {
  const core = lateCore(2, { late: 0 })
  const room = roomOf(storeOf(core))
  gated(room)
  room._follow(core.key, crypto.randomBytes(32), 0)
  const reads = [false, true]
  room._scan = () => {
    const whole = reads.shift()
    if (!whole) core.peers = [{}] // a peer comes after the first reading gave up
    return Promise.resolve(whole)
  }
  await t.exception(room.send('Hello'), /past the gate/, 'written once that peer had it read')
})

test('should refuse a write when a block doesn’t come, from a peer there or one that comes', async (t) => {
  for (const peers of [[{}], []]) {
    const core = lateCore(2, { late: Infinity })
    core.peers = peers
    core.update = () => Promise.resolve(true) // its length confirmed: only the blocks that don't come leave it unread
    const room = roomOf(storeOf(core))
    gated(room)
    room._follow(core.key, crypto.randomBytes(32), 0)
    const sent = room.send('Hello')
    // the peer that comes has no block to give either
    if (peers.length === 0) setTimeout(() => core.emit('peer-add', (core.peers = [{}])), 10)
    await t.exception(sent, /still reading this room/, peers.length + ' peers')
    t.absent(room.whole, 'and its history isn’t taken as read')
  }
  const core = lateCore(2, { late: 0 })
  const room = roomOf(storeOf(core))
  room.data.scanned = {}
  room._follow(core.key, crypto.randomBytes(32), 0).own = true
  t.ok(await room._scan(), 'read to its end')
  t.ok(room.whole)
})

test('should read again a writer that grows while another is still read, with no page read', async (t) => {
  const grows = lateCore(1, { late: 0 })
  const slow = lateCore(1, { late: 0 })
  let release = null
  slow.get = () => new Promise((resolve) => (release = resolve)).then(() => b4a.alloc(1))
  const room = roomOf({ get: ({ key }) => (b4a.equals(key, grows.key) ? grows : slow) })
  room.data.scanned = {}
  const a = room._follow(grows.key, crypto.randomBytes(32))
  const b = room._follow(slow.key, crypto.randomBytes(32))
  a.own = b.own = true
  const scan = room._scan()
  await until(() => a.scanned === 1 && release)
  grows.length = 2
  grows.emit('append')
  release()
  t.ok(await scan, 'read to its end')
  t.is(a.scanned, 2, 'with what came while the other was read')
  t.is(b.scanned, 1)
})

test('should take a writer a peer has as read only once a peer confirmed its length', async (t) => {
  const synced = { remoteSynced: true, remoteLength: 0 }
  for (const [peers, upgraded, whole] of [
    [[], false, true],
    [[{ remoteSynced: false, remoteLength: 0 }], false, false],
    [[synced], false, true],
    [[{}], true, true]
  ]) {
    const core = lateCore(0, { late: 0 })
    core.update = () => Promise.resolve(upgraded)
    const room = roomOf(storeOf(core))
    room.data.scanned = {}
    room._follow(core.key, crypto.randomBytes(32), 0)
    setTimeout(() => {
      core.peers = peers
      core.emit('peer-add')
    }, 10)
    t.is(await room._scan(), whole, JSON.stringify({ peers, upgraded }))
    t.is(room.whole, whole)
  }
})

test('should take a writer no peer has as read at its local length, and write in the room', async (t) => {
  const core = lateCore(2, { late: Infinity })
  core.update = () => Promise.resolve(false)
  const room = roomOf(storeOf(core))
  room.data.scanned = {}
  gated(room)
  room._follow(core.key, crypto.randomBytes(32), 0)
  setTimeout(() => core.emit('peer-add'), 10) // a peer that went again at once
  const started = Date.now()
  await t.exception(room.send('Hello'), /past the gate/, 'written though none of its blocks came')
  t.ok(Date.now() - started < 1000, 'within the wait')
  t.ok(room.whole, 'its history taken as read')
  t.is(room.data.scanned[b4a.toString(core.key, 'hex')], undefined, 'none of it taken as scanned')

  core.peers = [{ remoteSynced: false, remoteLength: 0 }]
  core.get = () => Promise.resolve(b4a.alloc(1))
  room.whole = false
  gated(room)
  await t.exception(room.send('Hello'), /still reading this room/, 'one a peer has is read first')
  t.absent(room.whole, 'to a length a peer confirmed')
})

test('should tell a removed or muted person at once, before the history is read', async (t) => {
  for (const [standing, error] of [
    ['removed', /no longer in this room/],
    ['muted', /muted in this room/]
  ]) {
    const room = roomOf(null)
    room.scanning = new Promise(noop)
    Object.defineProperty(room, 'standing', { value: standing })
    for (const write of [() => room.send('Hello'), () => room.react('one', '👍', true)]) {
      const started = Date.now()
      await t.exception(write(), error, standing)
      t.ok(Date.now() - started < 1000, 'at once')
    }
  }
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
    room.whole = true
    const given = lockedIn(room, 0)
    await room.addKeys([given])
    t.ok(given.message.locked, 'none before it knows')
    room._blocks = () => resolved().then(() => [null, { name: '@capy/add-room', value: { info } }])
    await room._created()
    t.is(room.data.secure, secure, JSON.stringify(info))
    await room.addKeys([given])
    t.is(given.message.locked, secure, secure ? 'none in a secure room' : 'taken in any other')
  }

  for (const length of [READ_AHEAD - 1, READ_AHEAD]) {
    const core = lateCore(length, { late: 0 })
    const room = roomOf(storeOf(core))
    room.key = core.key
    room.hex = b4a.toString(core.key, 'hex')
    room._follow(core.key, crypto.randomBytes(32), 0).own = true
    await room._created()
    t.is(
      room.data.secure,
      length === READ_AHEAD ? true : undefined,
      length +
        ' blocks with no add-room: ' +
        (length === READ_AHEAD ? 'taken as secure' : 'read again')
    )
  }
})

test('should keep the keys its link gives for messages no page read, and none in a secure room', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = dataOf()
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  t.is(room.historyFrom, '', 'from the newest at its first link')
  const id = '001700000000000-0a0b0c0d'
  const secret = newSecret()
  const author = crypto.randomBytes(32)
  const writer = crypto.randomBytes(32)
  const key = { id, secret, author, writer }
  const odd = { ...key, id: 'Not An Id', secret: newSecret() }
  await room.takeHistory({ before: id, last: false, keys: [key, odd] })
  t.alike([...room.given.keys()], [id], 'kept, though no page holds its message')
  t.is(room.historyFrom, id, 'the next link asks from there')
  await room.takeHistory({ before: '', last: true, keys: [{ ...key, secret: newSecret() }] })
  t.alike(room.given.get(id).secret, secret, 'one given already stays')
  t.is(room.historyFrom, null, 'and nothing is asked once all came')
  await room.close()

  const again = new Room(store, data, signer, resolved)
  await again.open()
  const box = seal({ text: 'Before the link' }, secret, again._aad(id))
  const message = { id, author: b4a.toString(author, 'hex'), info: {}, box, locked: true }
  again.messages.set(id, message)
  await again._open(message)
  t.is(message.text, 'Before the link', 'opened from its log after a restart')
  again.data.secure = true
  again.dirty = true
  await again._keep()
  t.is(again.given.size, 0, 'dropped once the room is known as secure')
  await again.takeHistory({ before: '', last: false, keys: [key] })
  t.is(again.given.size, 0, 'and none taken in one')
  t.is(again.historyFrom, null)
  await again.close()
})

test('should take a writer whose peers all left as it was updated as one no peer has', async (t) => {
  const core = lateCore(2, { late: 0 })
  core.peers = [{}]
  core.update = () => {
    core.peers = [] // its only peer goes before it answers
    return Promise.resolve(false)
  }
  const room = roomOf(storeOf(core))
  room.data.scanned = {}
  const w = room._follow(core.key, crypto.randomBytes(32), 0)
  t.ok(await room._scan(), 'read at its local length, so it never holds a write')
  t.ok(w.alone, 'and known to have no peer, so a peer that comes reads it again')
})

test('should show a page without waiting for its room’s first blocks', async (t) => {
  const room = roomOf(storeOf(lateCore(0, { late: 0 })))
  room.data.scanned = {}
  let created = null
  room._created = () => new Promise((resolve) => (created = resolve))
  const page = room.page()
  const shown = await Promise.race([
    page.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 1000))
  ])
  t.ok(shown, 'the page, while the first writer’s first blocks are still asked for')
  let asked = 0
  room.asker.ask = () => asked++
  room.data.secure = false
  created()
  const closed = room.close()
  await closed
  t.is(asked, 1, 'and keys asked once they are read, before the room closes')
})

test('should keep where its reading got to every 256 blocks and at its end, not every 32', async (t) => {
  const core = lateCore(320, { late: 0 })
  const room = roomOf(storeOf(core))
  room.data.scanned = {}
  let saves = 0
  room.save = () => {
    saves++
    return resolved()
  }
  room._blocks = (w, start, end) => Promise.resolve(new Array(end - start).fill(null))
  room._follow(core.key, crypto.randomBytes(32), 0).own = true
  t.ok(await room._scan())
  t.is(saves, 2, 'at 256 and at 320')
  t.is(room.data.scanned[b4a.toString(core.key, 'hex')], 320)
})

test('should end a wait for an event once its emitter closes, and leave no listener', async (t) => {
  const core = new EventEmitter()
  const waited = once(core, 'peer-add', 60 * 1000)
  core.emit('close')
  const ended = await Promise.race([
    waited.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 1000))
  ])
  t.ok(ended, 'ended by the close, not its wait')
  t.is(core.listenerCount('peer-add') + core.listenerCount('close'), 0)
})

test('should take an edit’s key again whose log failed to keep it', async (t) => {
  const store = new Corestore(await t.tmp())
  t.teardown(() => store.close())
  const data = { ...dataOf(), secure: false }
  const device = crypto.keyPair()
  const signer = { device, lineage: null, identity: device.publicKey }
  const room = new Room(store, data, signer, resolved)
  await room.open()
  t.teardown(() => room.close())
  room.whole = true
  const { id, message } = lockedIn(room, 0)
  message.locked = false
  const secret = newSecret()
  const value = {
    id,
    n: 1,
    at: 1700000000001,
    box: seal({ text: 'Edited' }, secret, room._editAad(id, 1)),
    wrapped: -1
  }
  room.records.edit = (m) => (m.id === id ? { value, writer: 'nobody' } : null)
  const keyId = editKeyId(value)
  const append = room.givenLog.append.bind(room.givenLog)
  room.givenLog.append = () => Promise.reject(new Error('disk full'))
  await t.exception(room.addKeys([{ id: keyId, secret }]), /disk full/)
  t.is(room.view(message).text, null, 'shown locked again')
  t.alike(room.wanted(), [keyId], 'so it is asked for again')
  room.givenLog.append = append
  await room.addKeys([{ id: keyId, secret }])
  t.is(room.view(message).text, 'Edited', 'and taken the next time it comes')
})

test(
  'should refuse a write once its room’s history is still unread after 20 s',
  { timeout: 60000 },
  async (t) => {
    const room = roomOf(null)
    room.scanning = new Promise(noop) // a reading that never ends
    const started = performance.now()
    await t.exception(room.send('Hello'), /still reading this room/)
    const waited = performance.now() - started
    t.ok(waited >= 19000 && waited < 30000, Math.round(waited / 1000) + ' s')
  }
)

test('should not take a writer as read whose peer said it has more and then left', async (t) => {
  const core = lateCore(2, { late: 0 })
  core.peers = [{}]
  core.update = () => {
    core.length = 4
    core.peers = []
    return Promise.resolve(true)
  }
  const room = roomOf(storeOf(core))
  room.data.scanned = {}
  const w = room._follow(core.key, crypto.randomBytes(32), 0)
  w.scanned = 2
  t.is(await room._scanFrom(w), false, 'the blocks it said it has are still unread')
  t.ok(w.alone, 'and it is read again once a peer comes')
})

test('should not take a writer as read at one peer’s length while another has more', async (t) => {
  const core = lateCore(2, { late: 0 })
  core.peers = [
    { remoteSynced: true, remoteLength: 2 },
    { remoteSynced: true, remoteLength: 3 }
  ]
  core.update = () => Promise.resolve(true)
  const room = roomOf(storeOf(core))
  room.data.scanned = {}
  const w = room._follow(core.key, crypto.randomBytes(32), 0)
  w.scanned = 2
  t.is(await room._scanFrom(w), false, 'the third is still to come')
  core.peers.pop()
  t.is(await room._scanFrom(w), 2)
})

test('should read on a writer that grows again as it is updated, so a write is not refused', async (t) => {
  const core = lateCore(1, { late: 0 })
  const peer = { remoteSynced: true, remoteLength: 2 }
  core.peers = [peer]
  core.update = () => {
    core.length = Math.min(core.length + 1, 3)
    peer.remoteLength = 3 // another message meanwhile
    return Promise.resolve(true)
  }
  const room = roomOf(storeOf(core))
  room.data.scanned = {}
  const w = room._follow(core.key, crypto.randomBytes(32), 0)
  t.is(await room._scanFrom(w), 3, 'read to all it has')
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

// the standing checked again once the history is read throws: the check before lets the write in
function gated(room) {
  const gate = { passed: null }
  let checks = 0
  room._mayWrite = () => {
    if (checks++ === 0) return
    gate.passed = Date.now()
    throw new Error('past the gate')
  }
  return gate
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

function noop() {}

async function until(fn, ms = 2000) {
  const start = performance.now()
  while (!fn() && performance.now() - start < ms) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
