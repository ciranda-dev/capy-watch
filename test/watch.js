const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const Hyperblobs = require('hyperblobs')
const Corestore = require('corestore')
const Watch = require('..')
const { Room } = require('../lib/room')
const { newCode } = require('../lib/link')
const { editKeyId } = require('capy-worker/lib/shred')
const { startNet, device, synced, until } = require('./helpers/net')

const fetch = globalThis.fetch || require('bare-fetch')
const SLOW = { timeout: 300000 }
const fixture = (name) => fs.readFileSync(path.join(__dirname, '..', 'vectors', 'fixtures', name))
const recorded = JSON.parse(fixture('voice-desktop.json')).pieces.map((piece) =>
  b4a.from(piece, 'base64')
)
const { duration, waveform } = JSON.parse(fixture('voice-watch.meta.json'))
const measured = { duration, waveform }

async function linked(t, { members = false, before = noop, keep } = {}) {
  const root = await t.tmp()
  const net = await startNet(root)
  t.teardown(() => net.close(), { order: Infinity })
  const ana = await device(net, 'ana')
  await ana.session.create({ name: 'Ana', look: 1 })
  const bruno = await device(net, 'bruno')
  await bruno.session.create({ name: 'Bruno', look: 3 })
  const roomId = await ana.account.addRoom('Design', { at: Date.now() })
  const [{ invite }] = await ana.account.getRooms()
  const brunoRoom = await bruno.account.joinRoom(invite)
  await before({ ana, bruno, roomId, brunoRoom })

  const storage = path.join(root, 'watch')
  const watch = new Watch(storage, {
    relay: net.relay,
    fetch,
    blindPeers: [net.blindPeer],
    members,
    keep: keep && path.join(root, 'own', 'store')
  })
  await watch.ready()
  const states = []
  const { code, label, done } = watch.startLink({ onstate: (state) => states.push(state) })
  bruno.session.on('watch-link', (view) => {
    if (view.state === 'asking') bruno.account.answerWatchLink(true)
  })
  bruno.account.createWatchLink(code)
  const result = await done
  return { net, ana, bruno, roomId, brunoRoom, watch, storage, result, states, label }
}

test(
  'should take the rooms the account joined after the link, when its iPhone links it again',
  SLOW,
  async (t) => {
    const { net, ana, bruno, brunoRoom, watch, storage } = await linked(t)
    t.teardown(() => Promise.all([ana.close(), bruno.close()]))
    const later = await bruno.account.addRoom('Later', { at: Date.now() })
    const states = []
    bruno.session.on('watch-link', (view) => states.push(view.state))
    const { device, writer } = watch.state

    const code = newCode()
    const { done } = watch.startLink({ code })
    bruno.account.createWatchLink(code, { again: true })
    const result = await done
    t.alike(result.joined, [later], 'only the room it wasn’t in')
    t.absent(states.includes('asking'), 'nobody is asked')
    t.alike(watch.state.device, device, 'the same watch of the account')
    t.alike(watch.state.writer, writer)
    t.alike([...watch.rooms.keys()].sort(), [brunoRoom, later].sort())

    const room = bruno.account._room(later)
    await until(
      () => room.base.view.get('@capy/prekeys', { writer: watch.room(later).writer.key }),
      'Bruno takes its prekey there'
    )
    await bruno.account.addMessage(later, 'In the new room', { at: Date.now() })
    await until(() => synced(bruno), 'Bruno on the blind peer')
    const [newest] = await watch.room(later).page({ limit: 1 })
    t.is(newest.text, 'In the new room', 'and reads it')

    const none = newCode()
    const idle = watch.startLink({ code: none })
    bruno.account.createWatchLink(none, { again: true })
    t.alike((await idle.done).joined, [], 'nothing new, nothing changes')

    await watch.close()
    const again = new Watch(storage, {
      relay: net.relay,
      fetch,
      blindPeers: [net.blindPeer],
      members: false
    })
    t.teardown(() => again.close())
    await again.ready()
    t.is(again.room(later).name, 'Later', 'kept across a restart')
  }
)

test(
  'should open the messages written before a link that brought no keys, with the keys of the members online',
  SLOW,
  async (t) => {
    const ids = []
    const before = async ({ ana, bruno, roomId }) => {
      // as a device from before the link gave history links it
      bruno.session.on('watch-link', (view) => {
        if (view.state === 'asking') bruno.account._watchLink.history = null
      })
      for (let i = 0; i < 3; i++) {
        ids.push(await ana.account.addMessage(roomId, 'Before ' + i, { at: Date.now() }))
      }
      await until(() => synced(ana), 'Ana on the blind peer')
    }
    const { net, ana, bruno, watch, storage } = await linked(t, { members: true, before })
    t.teardown(() => Promise.all([ana.close(), bruno.close()]))
    const room = [...watch.rooms.values()][0]
    t.is(room.given.size, 0, 'no key came with this link')
    const opened = changed(room, () => ids.every((id) => room.messages.get(id)?.locked === false))
    const page = await room.page()
    t.ok(
      ids.every((id) => page.some((m) => m.id === id)),
      'read, with no copy of their keys for this watch'
    )
    t.ok(await opened, 'opened with the keys a member’s device gave, said as a change')
    t.alike(
      ids.map((id) => room.messages.get(id).text),
      ['Before 0', 'Before 1', 'Before 2']
    )
    await watch.close()
    await Promise.all([ana.close(), bruno.close()])

    const alone = new Watch(storage, { relay: net.relay, fetch, blindPeers: [net.blindPeer] })
    t.teardown(() => alone.close())
    await alone.ready()
    const again = await [...alone.rooms.values()][0].page()
    t.alike(
      ids.map((id) => again.find((m) => m.id === id)?.text),
      ['Before 0', 'Before 1', 'Before 2'],
      'kept, so they open again with every member off'
    )
  }
)

test(
  'should open the messages written before its link with every other device off, and no secure room’s',
  SLOW,
  async (t) => {
    const ids = []
    let sealed = null
    const before = async ({ ana, bruno, roomId, brunoRoom }) => {
      for (let i = 0; i < 3; i++) {
        ids.push(await ana.account.addMessage(roomId, 'Before ' + i, { at: Date.now() }))
      }
      const cabinet = await bruno.account.addRoom(
        'Cabinet',
        { at: Date.now() },
        { secure: true, capacity: 2 }
      )
      sealed = await bruno.account.addMessage(cabinet, 'Only here', { at: Date.now() })
      await ana.account.messages.editMessage(roomId, ids[0], 'Edited 0')
      const room = bruno.account._room(brunoRoom)
      const edited = async () => {
        const edit = await room.messages._editOf(ids[0])
        return edit && room.keys.has(editKeyId(edit))
      }
      await until(() => ids.slice(1).every((id) => room.keys.has(id)), 'Bruno opens them')
      await until(edited, 'and the edit')
      await until(() => synced(ana), 'Ana on the blind peer')
    }
    const { net, ana, bruno, watch, storage } = await linked(t, { before })
    await Promise.all([ana.close(), bruno.close()])
    t.is(watch.rooms.size, 1, 'never the secure room')
    const room = [...watch.rooms.values()][0]
    t.is(room.historyFrom, null, 'its device read the room to its start for it')
    t.absent(room.given.has(sealed), 'nor a key of the secure room’s')
    const texts = async (one) => {
      const page = await one.page()
      return ids.map((id) => one.view(page.find((m) => m.id === id)).text)
    }
    t.alike(await texts(room), ['Edited 0', 'Before 1', 'Before 2'], 'opened, nobody online')
    await watch.close()

    const alone = new Watch(storage, { relay: net.relay, fetch, blindPeers: [net.blindPeer] })
    t.teardown(() => alone.close())
    await alone.ready()
    const again = [...alone.rooms.values()][0]
    t.alike(await texts(again), ['Edited 0', 'Before 1', 'Before 2'], 'and after a restart')
    t.is(again.historyFrom, null, 'its place kept')
  }
)

test(
  'should take the history of a room joined since when its iPhone links it again, and none it has whole',
  SLOW,
  async (t) => {
    const { ana, bruno, watch } = await linked(t)
    t.teardown(() => Promise.all([ana.close(), bruno.close()]))
    const later = await bruno.account.addRoom('Later', { at: Date.now() })
    const ids = []
    for (let i = 0; i < 2; i++) {
      ids.push(await bruno.account.addMessage(later, 'Later ' + i, { at: Date.now() }))
    }
    await until(() => synced(bruno), 'Bruno on the blind peer')
    t.is([...watch.rooms.values()][0].historyFrom, null, 'the first room’s came whole')

    const code = newCode()
    const { done } = watch.startLink({ code })
    bruno.account.createWatchLink(code, { again: true })
    const result = await done
    t.alike(
      result.given.map((batch) => result.welcome.rooms[batch.room].id),
      [later],
      'only the new room’s history'
    )
    await Promise.all([ana.close(), bruno.close()])
    const page = await watch.room(later).page()
    t.alike(
      ids.map((id) => page.find((m) => m.id === id)?.text),
      ['Later 0', 'Later 1'],
      'opened with every other device off'
    )
    await watch.close()
  }
)

test(
  'should keep its link and the history that came when the link is cut, and ask the rest at the next',
  SLOW,
  async (t) => {
    const ids = []
    const before = async ({ ana, bruno, roomId, brunoRoom }) => {
      for (let i = 0; i < 3; i++) {
        ids.push(await ana.account.addMessage(roomId, 'Before ' + i, { at: Date.now() }))
      }
      const room = bruno.account._room(brunoRoom)
      await until(() => ids.every((id) => room.keys.has(id)), 'Bruno opens them')
      await until(() => synced(ana), 'Ana on the blind peer')
      // two messages a batch, and the link cut once the first went
      bruno.session.on('watch-link', (view) => {
        if (view.state !== 'asking') return
        const link = bruno.account._watchLink
        const all = link.history
        let calls = 0
        link.history = (entry, from) => {
          if (calls++ === 0) return all(entry, from, 2)
          link.cancel()
          return null
        }
      })
    }
    const { ana, bruno, watch, result } = await linked(t, { before })
    t.teardown(() => Promise.all([ana.close(), bruno.close()]))
    t.ok(result.statuses, 'linked though cut')
    const room = [...watch.rooms.values()][0]
    t.is(room.historyFrom, ids[1], 'its place: the oldest it got')
    t.alike([...room.given.keys()].sort(), [ids[1], ids[2]])

    const code = newCode()
    const { done } = watch.startLink({ code })
    bruno.account.createWatchLink(code, { again: true })
    const again = await done
    t.alike(
      again.given.flatMap((batch) => batch.keys.map((key) => key.id)),
      [ids[0]],
      'only what the first left'
    )
    t.is(room.historyFrom, null)
    await Promise.all([ana.close(), bruno.close()])
    const page = await room.page()
    t.alike(
      ids.map((id) => page.find((m) => m.id === id)?.text),
      ['Before 0', 'Before 1', 'Before 2'],
      'all of it, nobody online'
    )
    await watch.close()
  }
)

// false if no change event finds it so in time
function changed(room, fn, ms = 60000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => done(false), ms)
    room.on('changed', check)
    function check() {
      if (fn()) done(true)
    }
    function done(result) {
      clearTimeout(timer)
      room.off('changed', check)
      resolve(result)
    }
  })
}

async function speak(person, roomId, { end = true } = {}) {
  const clipId = await person.account.startClip(roomId, { kind: 'voice' })
  for (const piece of recorded) await person.account.addClipChunk(roomId, clipId, piece)
  if (end) await person.account.endClip(roomId, clipId, measured)
  return clipId
}

test(
  'should read, hear and write in a room with every other device of the account off',
  SLOW,
  async (t) => {
    const { net, ana, bruno, roomId, brunoRoom, watch, storage, result, states, label } =
      await linked(t)
    t.alike(result.statuses, [0], 'its writer in the room')
    t.ok(watch.linked)
    t.ok(fs.existsSync(path.join(storage, 'watch.json')), 'kept where the app looks at launch')
    t.alike(states, ['dialed', 'matched', 'asked', 'welcome', 'adding'], 'each step of the link')
    t.ok(/^Watch · [a-z0-9]{6}$/.test(label), 'how the account lists it')
    const writer = [...watch.rooms.values()][0].writer.key
    t.alike(
      [...watch.rooms.values()][0].data.head.key,
      bruno.account._room(brunoRoom).base.local.key,
      'its first block links the block of Bruno’s that added its writer'
    )
    for (const [person, id] of [
      [ana, roomId],
      [bruno, brunoRoom]
    ]) {
      const room = person.account._room(id)
      await until(
        () => room.base.view.get('@capy/prekeys', { writer }),
        person.name + ' takes its prekey'
      )
    }

    for (let i = 0; i < 5; i++) await ana.account.addMessage(roomId, 'Ana ' + i, { at: Date.now() })
    const file = await ana.account.addFilePath(
      roomId,
      path.join(__dirname, '..', 'vectors', 'fixtures', 'photo.jpg')
    )
    await ana.account.addFiles(roomId, { text: 'the board', files: [file] })
    await speak(ana, roomId)
    await bruno.account.addMessage(brunoRoom, 'Bruno from his Mac', { at: Date.now() })
    for (const person of [ana, bruno]) {
      await until(() => synced(person), person.name + ' on the blind peer')
    }
    await watch.close()
    await bruno.close()
    await ana.close()

    const alone = new Watch(storage, {
      relay: net.relay,
      fetch,
      blindPeers: [net.blindPeer],
      members: false
    })
    t.teardown(() => alone.close())
    await alone.ready()
    const room = [...alone.rooms.values()][0]
    t.is(room.name, 'Design')
    t.absent(room.muted)
    const page = await room.page({ limit: 6 })
    t.alike(
      page.map((m) => m.text),
      ['Bruno from his Mac', 'Voice message', 'the board', 'Ana 4', 'Ana 3', 'Ana 2'],
      'the newest page, each opened with its copy for this watch'
    )
    t.alike(
      page.map((m) => m.name),
      ['Bruno', 'Ana', 'Ana', 'Ana', 'Ana', 'Ana'],
      'each by its author’s name in the room'
    )
    const photo = page.find((m) => m.files)
    t.alike(await room.file(photo.id), fixture('photo.jpg'), 'the photo, from its own core')
    const spoken = page.find((m) => m.kind === 'voice')
    t.alike(
      room.voiceOf(spoken),
      { ...measured, bytes: b4a.concat(recorded).byteLength, state: 'ready' },
      'the voice message, whole, as every device holds it'
    )
    t.alike(await room.voice(spoken.id), b4a.concat(recorded), 'and its WebM, from its own core')

    const back = await device(net, 'ana')
    t.teardown(() => back.close())
    const heard = new Promise((resolve) => room.once('message', resolve))
    await until(() => back.account._live.get(roomId), 'Ana opens the room')
    await back.account.addMessage(roomId, 'Are you on your way?', { at: Date.now() })
    t.is((await heard).text, 'Are you on your way?', 'heard and opened')

    const anaRoom = back.account._room(roomId)
    const listed = async (id) => (await anaRoom.getMessages({ limit: 20 })).find((m) => m.id === id)
    const { id, held } = await alone.send(room.id, 'On the train')
    t.ok(held, 'a blind peer has it before it says sent')
    await until(async () => (await listed(id))?.text === 'On the train', 'Ana lists it')
    const voice = fixture('voice-watch.webm')
    const meta = JSON.parse(fixture('voice-watch.meta.json'))
    const { id: voiceId } = await alone.sendVoice(room.id, voice, meta)
    let parts = null
    await until(
      async () => (parts = await anaRoom.clipParts(voiceId)).parts.length > 0,
      'its pieces'
    )
    const bytes = []
    for (const part of parts.parts) {
      const blobs = new Hyperblobs(part.core.session())
      bytes.push(await blobs.get(part.blob, { timeout: 30000 }))
      await blobs.close()
    }
    t.alike(b4a.concat(bytes), voice, 'Ana has the voice message as the watch recorded it')
    t.is((await anaRoom.getClip(voiceId)).meta.duration, meta.duration)

    await alone.erase()
    t.alike(fs.readdirSync(storage), [], 'erased, its folder left as the app made it')
    const again = new Watch(storage, { relay: net.relay, fetch, blindPeers: [net.blindPeer] })
    t.teardown(() => again.close())
    await again.ready()
    t.absent(again.linked, 'and to be linked again')
  }
)

test(
  'should show a page before the whole history is read, then say what that reading found',
  SLOW,
  async (t) => {
    const { ana, bruno, roomId, watch, storage } = await linked(t)
    t.teardown(() => Promise.all([watch.close(), ana.close(), bruno.close()]))
    const picture = fixture('room.webp')
    await ana.account.roomSettings.setRoomPhoto(roomId, picture)
    for (let i = 0; i < 200; i++) {
      await ana.account.addMessage(roomId, 'Ana ' + i, { at: Date.now() })
    }
    await until(() => synced(ana), 'Ana on the blind peer')
    const room = [...watch.rooms.values()][0]
    let changes = 0
    room.on('changed', () => changes++)

    const release = held(room)
    const page = await room.page({ limit: 1 })
    t.is(page.length, 1, 'the newest message')
    t.ok(room.scanning, 'the history before it is still being read')
    release()
    await until(() => !room.scanning, 'the whole history read')
    t.alike(room.photo, picture, 'the picture, from the history')
    t.ok(changes > 0, 'said as a change, so the app lists the room again')
    const kept = JSON.parse(fs.readFileSync(path.join(storage, 'watch.json'), 'utf8')).rooms[0]
    const anaWriter = b4a.toString(ana.account._room(roomId).base.local.key, 'hex')
    t.ok(kept.scanned[anaWriter] > 200, 'where the reading got to, kept')
  }
)

test(
  'should reach every message of a long room a page at a time, as the watch scrolls back',
  SLOW,
  async (t) => {
    const { ana, bruno, roomId, watch } = await linked(t)
    t.teardown(() => Promise.all([watch.close(), ana.close(), bruno.close()]))
    const anaRoom = ana.account._room(roomId)
    const room = [...watch.rooms.values()][0]
    await until(
      () => anaRoom.base.view.get('@capy/prekeys', { writer: room.writer.key }),
      'Ana takes its prekey'
    )
    const said = []
    for (let i = 0; i < 200; i++) {
      said.push('Ana ' + i)
      await ana.account.addMessage(roomId, 'Ana ' + i, { at: Date.now() })
    }
    await until(() => synced(ana), 'Ana on the blind peer')

    // no scan, which would read the history by itself: only the pages read it
    let limit = 50
    let page = await room.read({ limit, scan: false })
    t.is(page.messages.length, 50, 'the first page')
    t.ok(page.more, 'its writer not read back to its start')
    while (page.more && limit < 400) {
      limit += 50
      page = await room.read({ limit, scan: false })
    }
    t.is(limit, 200, 'a page more each time')
    t.alike(page.messages.map((m) => m.text).sort(), said.sort(), 'every message, the first too')
  }
)

test('should name the row a send was shown as, after a restart too', SLOW, async (t) => {
  const { net, ana, bruno, roomId, watch, storage } = await linked(t)
  t.teardown(() => Promise.all([ana.close(), bruno.close()]))
  const room = [...watch.rooms.values()][0]
  await until(
    () => ana.account._room(roomId).base.view.get('@capy/prekeys', { writer: room.writer.key }),
    'Ana takes its prekey'
  )
  const { id } = await watch.send(room.id, 'On my way', { local: 'local-7' })
  t.is(room.sentAs.get(id), 'local-7')
  await watch.close()
  const again = new Watch(storage, {
    relay: net.relay,
    fetch,
    blindPeers: [net.blindPeer],
    members: false
  })
  t.teardown(() => again.close())
  await again.ready()
  t.is(
    again.room(room.id).sentAs.get(id),
    'local-7',
    'kept with the room, for a worklet started again'
  )
})

test('should answer a page though a writer’s peer never answers its update', SLOW, async (t) => {
  const { ana, bruno, roomId, watch } = await linked(t)
  t.teardown(() => Promise.all([watch.close(), ana.close(), bruno.close()]))
  const room = [...watch.rooms.values()][0]
  const anaWriter = b4a.toString(ana.account._room(roomId).base.local.key, 'hex')
  await ana.account.addMessage(roomId, 'Hello', { at: Date.now() })
  await until(() => synced(ana), 'Ana on the blind peer')
  // a peer that is connected but never answers, as a stalled relay session leaves it
  const core = room.writers.get(anaWriter).core
  const update = core.update.bind(core)
  let answer = null
  core.update = (opts) => new Promise((resolve) => (answer = () => resolve(update(opts))))
  let timer = null
  const read = await Promise.race([
    room.read({ limit: 1, scan: false }),
    new Promise((resolve) => (timer = setTimeout(() => resolve(null), 60000)))
  ])
  clearTimeout(timer)
  t.ok(read, 'the page comes, with what was there')
  t.ok(read?.more, 'and that writer is still to be read, by the next page')
  const changed = new Promise((resolve) => room.once('changed', resolve))
  answer()
  await changed
  t.pass('said as a change once its peer answers, so the app reads it again')
})

test(
  'should answer a page though a writer’s keys core never answers its update',
  SLOW,
  async (t) => {
    const { ana, bruno, roomId, watch } = await linked(t)
    t.teardown(() => Promise.all([watch.close(), ana.close(), bruno.close()]))
    const room = [...watch.rooms.values()][0]
    const anaRoom = ana.account._room(roomId)
    await until(
      () => anaRoom.base.view.get('@capy/prekeys', { writer: room.writer.key }),
      'Ana takes its prekey'
    )
    await ana.account.addMessage(roomId, 'Hello', { at: Date.now() })
    await until(() => synced(ana), 'Ana on the blind peer')
    const anaWriter = b4a.toString(anaRoom.base.local.key, 'hex')
    // its copy for this watch is past what the watch has of her keys core, and that core's peer never answers
    const w = room.writers.get(anaWriter)
    const update = room._backFrom.bind(room)
    room._backFrom = async (writer, limit) => {
      await update(writer, limit)
      if (writer === w && w.keys) w.keys.update = () => new Promise(() => {})
    }
    let timer = null
    const page = await Promise.race([
      room.page({ limit: 1, scan: false }),
      new Promise((resolve) => (timer = setTimeout(() => resolve(null), 90000)))
    ])
    clearTimeout(timer)
    t.ok(page, 'the page comes, its message still locked or opened')
  }
)

test('should keep its place in a history it reads on from part way', SLOW, async (t) => {
  const { ana, bruno, roomId, watch, storage } = await linked(t)
  t.teardown(() => Promise.all([watch.close(), ana.close(), bruno.close()]))
  for (let i = 0; i < 400; i++) {
    await ana.account.addMessage(roomId, 'Ana ' + i, { at: Date.now() })
  }
  await until(() => synced(ana), 'Ana on the blind peer')
  const room = [...watch.rooms.values()][0]
  const anaWriter = b4a.toString(ana.account._room(roomId).base.local.key, 'hex')
  await room.page({ limit: 1, scan: false })
  await until(() => !room.scanning, 'no other reading of the history')
  // read before to a length that is no multiple of a read: a core that had 37 blocks then
  const w = room.writers.get(anaWriter)
  w.scanned = 37
  room.data.scanned[anaWriter] = 37
  const STOP = 37 + 8 * 32
  const keeps = []
  const keep = room._keep.bind(room)
  room._keep = () => {
    keeps.push(w.scanned)
    return keep()
  }
  const blocks = room._blocks.bind(room)
  let release = null
  const held = new Promise((resolve) => (release = resolve))
  room._blocks = (core, start, end) =>
    room.scanning && core === w && start >= STOP + 64
      ? held.then(() => blocks(core, start, end))
      : blocks(core, start, end)
  room._scan()
  await until(() => w.scanned >= STOP + 64, 'read past it')
  release()
  t.ok(keeps.includes(STOP), 'its place kept part way, as a stop there would need')
})

test(
  'should show a long room’s newest page at once and read its history on across a kill',
  SLOW,
  async (t) => {
    const { net, ana, bruno, roomId, watch, storage } = await linked(t)
    t.teardown(() => Promise.all([ana.close(), bruno.close()]))
    const picture = fixture('room.webp')
    await ana.account.roomSettings.setRoomPhoto(roomId, picture)
    const anaRoom = ana.account._room(roomId)
    const room = [...watch.rooms.values()][0]
    await until(
      () => anaRoom.base.view.get('@capy/prekeys', { writer: room.writer.key }),
      'Ana takes its prekey'
    )
    for (let i = 0; i < 300; i++) {
      await ana.account.addMessage(roomId, 'Ana ' + i, { at: Date.now() })
    }
    await until(() => synced(ana), 'Ana on the blind peer')
    const anaWriter = b4a.toString(anaRoom.base.local.key, 'hex')
    const length = anaRoom.base.local.length
    const STOP = 8 * 32 // where a reading keeps its place

    // the scan held past its first blocks until the watch closes, as a kill would leave it
    const blocks = room._blocks.bind(room)
    let release = null
    const held = new Promise((resolve) => (release = resolve))
    room._blocks = (w, start, end) =>
      room.scanning && hex(w.key) === anaWriter && start >= STOP
        ? held.then(() => blocks(w, start, end))
        : blocks(w, start, end)
    const close = room.close.bind(room)
    room.close = () => {
      const closed = close()
      release()
      return closed
    }

    const page = await room.page()
    t.is(page[0].text, 'Ana 299', 'the newest page')
    t.ok(room.scanning, 'before the history is read')
    await until(() => scannedIn(storage, anaWriter) === STOP, 'some of the history read and kept')
    await watch.close()
    const kept = scannedIn(storage, anaWriter)
    t.is(kept, STOP, 'closed in the middle of the history')

    const again = new Watch(storage, {
      relay: net.relay,
      fetch,
      blindPeers: [net.blindPeer],
      members: false
    })
    t.teardown(() => again.close())
    await again.ready()
    const back = again.room(room.id)
    t.is(back.writers.get(anaWriter).scanned, kept, 'reads on from where it stopped')
    t.alike(back.photo, picture, 'the photo it read before, kept')
    await back.page()
    await until(() => !back.scanning, 'the rest of the history read')
    t.ok(
      back.blocks < length - kept + 200,
      back.blocks + ' blocks read again, not the whole history'
    )
    t.is(scannedIn(storage, anaWriter), length, 'all of it read')
    t.alike(back.photo, picture, 'and the photo shown')
  }
)

test('should say no error of the readings an erase cuts short, in two rooms', SLOW, async (t) => {
  const before = async ({ ana, bruno, roomId }) => {
    const later = await bruno.account.addRoom('Later', { at: Date.now() })
    for (const [person, id] of [
      [ana, roomId],
      [bruno, later]
    ]) {
      for (let i = 0; i < 200; i++) {
        await person.account.addMessage(id, 'Hi ' + i, { at: Date.now() })
      }
      await until(() => synced(person), 'on the blind peer')
    }
  }
  const { ana, bruno, watch } = await linked(t, { before })
  t.teardown(() => Promise.all([ana.close(), bruno.close()]))
  const rooms = [...watch.rooms.values()]
  t.is(rooms.length, 2)
  const errors = []
  for (const room of rooms) room.on('error', (err) => errors.push(err))
  const releases = rooms.map(held)
  await Promise.all(rooms.map((room) => room.page({ limit: 1 })))
  t.ok(
    rooms.every((room) => room.scanning),
    'both still reading their history'
  )
  for (const release of releases) release()
  await watch.erase()
  t.alike(errors, [], 'no error')
})

function hex(key) {
  return b4a.toString(key, 'hex')
}

// a room's history reading held at its first blocks until released, so a test sees it still reading
function held(room) {
  const blocks = room._blocks.bind(room)
  let release = null
  const gate = new Promise((resolve) => (release = resolve))
  room._blocks = (w, start, end) =>
    room.scanning ? gate.then(() => blocks(w, start, end)) : blocks(w, start, end)
  return release
}

function scannedIn(storage, writer) {
  const kept = JSON.parse(fs.readFileSync(path.join(storage, 'watch.json'), 'utf8'))
  return kept.rooms[0].scanned?.[writer] ?? 0
}

// iOS kills a suspended app that holds a lock in an App Group (0xdead10cc), which a simulator never does
test(
  'should keep no store file or lock in the shared folder, nor hold any of its files open',
  SLOW,
  async (t) => {
    const { ana, bruno, roomId, watch, storage } = await linked(t, { keep: true })
    t.teardown(() => Promise.all([watch.close(), ana.close(), bruno.close()]))
    const room = [...watch.rooms.values()][0]
    await until(
      () => ana.account._room(roomId).base.view.get('@capy/prekeys', { writer: room.writer.key }),
      'Ana takes its prekey'
    )
    await ana.account.addMessage(roomId, 'Hello', { at: Date.now() })
    await until(() => synced(ana), 'Ana on the blind peer')
    await room.page()
    await watch.send(room.id, 'From the watch')
    await watch.contactList()
    await watch.setGateways({ orgs: [] })

    t.alike(filesIn(storage), ['gateways.json', 'watch.json'], 'only what the extension reads')
    const open = openFiles()
    if (open === null) return t.comment('no lsof here: what is held open is not checked')
    const shared = fs.realpathSync(storage)
    t.alike(
      open.filter((file) => file.startsWith(shared)),
      [],
      'none held open'
    )
  }
)

test('should leave no store in the App Group once one out of it is in use', async (t) => {
  const root = await t.tmp()
  const storage = path.join(root, 'group')
  const keep = path.join(root, 'support', 'store')
  fs.mkdirSync(path.join(storage, 'store'), { recursive: true })
  fs.writeFileSync(path.join(storage, 'store', 'old'), '')
  const before = new Corestore(keep)
  await before.get({ name: 'kept' }).append(b4a.from('in use'))
  await before.close()
  const watch = new Watch(storage, { relay: 'http://127.0.0.1:1', fetch, keep })
  t.absent(watch.failed, 'it opens')
  t.absent(fs.existsSync(path.join(storage, 'store')), 'the copy left in the App Group is gone')
  await watch.close()
  const after = new Corestore(keep)
  const kept = after.get({ name: 'kept' })
  await kept.ready()
  t.is(kept.length, 1, 'the one in use is kept')
  await after.close()
})

function filesIn(dir, base = dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const file = path.join(dir, entry.name)
      return entry.isDirectory()
        ? [path.relative(base, file) + '/', ...filesIn(file, base)]
        : [path.relative(base, file)]
    })
    .sort()
}

// what this process holds open, as lsof lists it; null in Bare, which has no child_process, or with no lsof
function openFiles() {
  if (globalThis.Bare) return null
  const { execFileSync } = require('child_process')
  let out = null
  try {
    out = execFileSync('lsof', ['-n', '-P', '-p', String(process.pid), '-F', 'n'], {
      encoding: 'utf8'
    })
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  return out
    .split('\n')
    .filter((line) => line.startsWith('n'))
    .map((line) => line.slice(1))
}

test('should stop a link that is cancelled', SLOW, async (t) => {
  const root = await t.tmp()
  const net = await startNet(root)
  t.teardown(() => net.close(), { order: Infinity })
  const watch = new Watch(path.join(root, 'watch'), { relay: net.relay, fetch })
  t.teardown(() => watch.close())
  await watch.ready()
  const { expires, done, cancel } = watch.startLink()
  t.ok(expires > Date.now() + 9 * 60 * 1000, 'for ten minutes')
  await cancel()
  t.is((await done).gone, 'closed')
  t.absent(watch.linked)
})

test('should end the link on a wrong code', SLOW, async (t) => {
  const root = await t.tmp()
  const net = await startNet(root)
  t.teardown(() => net.close(), { order: Infinity })
  const bruno = await device(net, 'bruno')
  t.teardown(() => bruno.close())
  await bruno.session.create({ name: 'Bruno', look: 3 })
  const watch = new Watch(path.join(root, 'watch'), {
    relay: net.relay,
    fetch,
    blindPeers: [net.blindPeer]
  })
  t.teardown(() => watch.close())
  await watch.ready()
  const { code, done } = watch.startLink()
  const wrong = new Promise((resolve) =>
    bruno.session.on('watch-link', (view) => view.state === 'wrong' && resolve())
  )
  const secret = code.secret[0] === 'A' ? 'B' + code.secret.slice(1) : 'A' + code.secret.slice(1)
  bruno.account.createWatchLink({ nameplate: code.nameplate, secret })
  const result = await done
  await wrong
  t.ok(result.wrong || result.gone === 'burnt', 'the watch hears it')
  t.absent(watch.linked, 'and keeps nothing')
})

test('should keep what changes after the link, and its own messages', SLOW, async (t) => {
  const { net, ana, bruno, roomId, brunoRoom, watch, storage } = await linked(t)
  t.teardown(() => ana.close())
  t.teardown(() => bruno.close())
  const room = [...watch.rooms.values()][0]
  const writer = room.writer.key
  await until(
    () => ana.account._room(roomId).base.view.get('@capy/prekeys', { writer }),
    'Ana takes its prekey'
  )
  const before = room.writers.size
  const keptBefore = room.data.writers.length
  const ids = []
  for (let i = 0; i < 3; i++) {
    ids.push(await ana.account.addMessage(roomId, 'Ana ' + i, { at: Date.now() }))
  }
  await until(async () => (await room.page()).length === 3, 'the watch reads them')

  const carla = await device(net, 'carla')
  t.teardown(() => carla.close())
  await carla.session.create({ name: 'Carla', look: 2 })
  const [{ invite }] = await ana.account.getRooms()
  const carlaRoom = await carla.account.joinRoom(invite)
  await until(() => room.writers.size === before + 1, 'the watch follows her writer')
  await until(
    () => carla.account._room(carlaRoom).base.view.get('@capy/prekeys', { writer }),
    'Carla takes its prekey'
  )
  const heard = new Promise((resolve) => room.once('message', resolve))
  await carla.account.addMessage(carlaRoom, 'Carla here', { at: Date.now() })
  t.is((await heard).text, 'Carla here', 'what she writes, heard and opened')

  const said = []
  room.on('message', (m) => m.kind === 'voice' && said.push(room.voiceOf(m).state))
  const clipId = await speak(ana, roomId, { end: false })
  await until(() => said.length === 1, 'her voice message heard as it records')
  await ana.account.endClip(roomId, clipId, measured)
  await until(() => said.length === 2, 'and again once it ends')
  t.alike(said, ['incomplete', 'ready'])

  await ana.account.deleteMessage(roomId, ids[0])
  // not his: the account refuses it, apply would too, and so must the watch
  await bruno.account._room(brunoRoom).deleteMessage(ids[1])
  const { id, held } = await watch.send(room.id, 'From the watch')
  t.ok(held, 'a blind peer has it before it says sent')
  t.ok(await room.publish(Date.now() + 2 * 24 * 60 * 60 * 1000), 'a new prekey a day')
  for (const person of [ana, bruno, carla]) {
    await until(() => synced(person), person.name + ' on the blind peer')
  }
  await until(() => room.held({ wait: 0 }), 'its prekey on the blind peer')
  await watch.close()

  const kept = JSON.parse(fs.readFileSync(path.join(storage, 'watch.json'), 'utf8')).rooms[0]
  t.is(kept.writers.length, keptBefore + 1, 'her writer kept')
  t.is(kept.mine.prekeys.length, 2, 'both its prekeys kept')

  const alone = new Watch(storage, { relay: net.relay, fetch, blindPeers: [net.blindPeer] })
  t.teardown(() => alone.close())
  await alone.ready()
  const dht = alone.dht
  net.restartRelay()
  await until(() => alone.dht !== dht && !alone.dht.destroyed, 'a new session through the relay')
  const page = await [...alone.rooms.values()][0].page()
  const texts = page.map((m) => m.text)
  t.ok(texts.includes('Carla here'), 'hers after a restart')
  t.ok(texts.includes('From the watch'), 'its own, opened after a restart')
  t.is(page.find((m) => m.id === id)?.locked, false)
  t.absent(texts.includes('Ana 0'), 'deleted by its author')
  t.ok(texts.includes('Ana 1'), 'not deleted by someone else')
})

test('should link with a code the iPhone chose and sent it', SLOW, async (t) => {
  const root = await t.tmp()
  const net = await startNet(root)
  t.teardown(() => net.close(), { order: Infinity })
  const bruno = await device(net, 'bruno')
  t.teardown(() => bruno.close())
  await bruno.session.create({ name: 'Bruno', look: 3 })
  await bruno.account.addRoom('Design', { at: Date.now() })
  const watch = new Watch(path.join(root, 'watch'), {
    relay: net.relay,
    fetch,
    blindPeers: [net.blindPeer]
  })
  t.teardown(() => watch.close())
  await watch.ready()
  t.exception(() => watch.startLink({ code: { nameplate: '12', secret: 'QK7M3X' } }), /four digits/)
  t.exception(() => watch.startLink({ code: { nameplate: '4821', secret: 'Q' } }), /six letters/)

  const chosen = { nameplate: '4821', secret: 'qk7m3x' }
  bruno.session.on('watch-link', (view) => {
    if (view.state === 'asking') bruno.account.answerWatchLink(true)
  })
  bruno.account.createWatchLink(chosen)
  const { code, done } = watch.startLink({ code: chosen })
  t.alike(
    code,
    { nameplate: '4821', secret: 'QK7M3X' },
    'the iPhone’s code, as the watch shows one'
  )
  t.alike((await done).statuses, [0])
  t.ok(watch.linked)
})

test('should end the link when the other device declines it', SLOW, async (t) => {
  const root = await t.tmp()
  const net = await startNet(root)
  t.teardown(() => net.close(), { order: Infinity })
  const bruno = await device(net, 'bruno')
  t.teardown(() => bruno.close())
  await bruno.session.create({ name: 'Bruno', look: 3 })
  await bruno.account.addRoom('Design', { at: Date.now() })
  const storage = path.join(root, 'watch')
  const watch = new Watch(storage, { relay: net.relay, fetch, blindPeers: [net.blindPeer] })
  t.teardown(() => watch.close())
  await watch.ready()
  const { code, done } = watch.startLink()
  bruno.session.on('watch-link', (view) => {
    if (view.state === 'asking') bruno.account.answerWatchLink(false)
  })
  bruno.account.createWatchLink(code)
  const result = await done
  t.is(result.refused, 'declined', 'the watch hears it')
  t.absent(watch.linked)
  t.absent(fs.existsSync(path.join(storage, 'watch.json')), 'and keeps nothing')
})

async function offline(t) {
  const storage = path.join(await t.tmp(), 'watch')
  const watch = new Watch(storage, { relay: 'http://127.0.0.1:1', fetch: () => new Promise(noop) })
  await watch.ready()
  return { watch, storage }
}

test('should keep a prekey that fails to publish from failing the link', async (t) => {
  const { watch } = await offline(t)
  t.teardown(() => watch.close())
  const room = new EventEmitter()
  room.publish = () => Promise.reject(new Error('disk full'))
  room.close = () => Promise.resolve()
  room._failed = Room.prototype._failed
  watch.rooms.set('room', room)
  await t.execution(watch._publish(), 'nobody listens yet')
  const heard = new Promise((resolve) => room.once('error', resolve))
  await watch._publish()
  t.is((await heard).message, 'disk full', 'and said once the app listens')
})

test('should say no room’s error once the watch is closing, as its link closes', async (t) => {
  const { watch } = await offline(t)
  const room = new EventEmitter()
  room.publish = () => Promise.reject(new Error('The watch is closed'))
  room.close = () => Promise.resolve()
  room._failed = Room.prototype._failed
  watch.rooms.set('room', room)
  const errors = []
  room.on('error', (err) => errors.push(err))
  watch.linking = {
    close: async () => {
      await watch._publish()
      room._failed(new Error('a save to a closed watch'))
    }
  }
  await watch.close()
  t.alike(errors, [], 'none reaches the app')
})

test('should keep nothing of a link whose rooms fail to open', async (t) => {
  const { watch, storage } = await offline(t)
  t.teardown(() => watch.close())
  const room = (id, members) => ({
    id,
    name: 'Design',
    key: crypto.randomBytes(32),
    encryptionKey: crypto.randomBytes(32),
    topic: crypto.randomBytes(32),
    members,
    writers: [],
    prekeys: []
  })
  const welcome = {
    identity: crypto.randomBytes(32),
    lineage: null,
    account: crypto.randomBytes(32),
    encryptionKey: crypto.randomBytes(32),
    since: Date.now(),
    rooms: [room('design', []), room('broken', null)]
  }
  const result = { statuses: [0, 0], heads: [], writers: [{ room: 0 }, { room: 1 }], welcome }
  const linking = { device: crypto.keyPair(), account: crypto.randomBytes(32) }
  await t.exception.all(watch._linked(result, linking))
  t.absent(watch.linked, 'not linked, as the link said')
  t.is(watch.rooms.size, 0, 'no room left open')
  t.absent(fs.existsSync(path.join(storage, 'watch.json')), 'and nothing kept')
})

test('should keep its store out of the shared folder, and move one kept there before', async (t) => {
  const root = await t.tmp()
  const storage = path.join(root, 'group', 'capy')
  const keep = path.join(root, 'own', 'capy', 'store')
  const options = { relay: 'http://127.0.0.1:1', fetch: () => new Promise(noop) }
  const before = new Watch(storage, options)
  await before.ready()
  const core = before.store.get({ name: 'kept' })
  await core.append(b4a.from('hello'))
  const key = core.key
  await before.close()

  const watch = new Watch(storage, { ...options, keep })
  await watch.ready()
  t.absent(fs.existsSync(path.join(storage, 'store')), 'no store, so no lock, in the shared folder')
  const again = watch.store.get({ name: 'kept' })
  await again.ready()
  t.alike(again.key, key, 'the same store')
  t.alike(await again.get(0), b4a.from('hello'), 'with what it kept')
  await watch.erase()
  t.absent(fs.existsSync(keep), 'erased with the rest')
  t.alike(fs.readdirSync(storage), [], 'its folder empty, as the app made it')
})

test('should refuse to start with a store it can’t move out of the shared folder, and leave it there', async (t) => {
  const root = await t.tmp()
  const storage = path.join(root, 'group', 'capy')
  const options = { relay: 'http://127.0.0.1:1', fetch: () => new Promise(noop) }
  const before = new Watch(storage, options)
  await before.ready()
  const core = before.store.get({ name: 'kept' })
  await core.append(b4a.from('hello'))
  const key = core.key
  await before.close()

  const own = path.join(root, 'own')
  await fs.promises.writeFile(own, 'in the way') // so its folder can't be made
  const keep = path.join(own, 'capy', 'store')
  const stuck = new Watch(storage, { ...options, keep })
  await t.exception(stuck.ready(), /couldn’t move out of the App Group/)
  t.is(stuck.store, null, 'no store opened in the shared folder')
  t.ok(fs.existsSync(path.join(storage, 'store')), 'and it is left there to move later')

  await fs.promises.rm(own)
  const watch = new Watch(storage, { ...options, keep })
  t.teardown(() => watch.close())
  await watch.ready()
  const again = watch.store.get({ name: 'kept' })
  await again.ready()
  t.alike(again.key, key, 'moved by a later start')
  t.alike(await again.get(0), b4a.from('hello'))
})

test('should finish at its next start an erase a stop cut short, never linked with its store gone', async (t) => {
  const root = await t.tmp()
  const storage = path.join(root, 'group', 'capy')
  const keep = path.join(root, 'own', 'capy', 'store')
  const options = { relay: 'http://127.0.0.1:1', fetch: () => new Promise(noop), keep }
  const watch = new Watch(storage, options)
  await watch.ready()
  await watch.store.get({ name: 'kept' }).append(b4a.from('hello'))
  await fs.promises.writeFile(path.join(storage, 'watch.json'), '{"rooms":[]}')

  const rm = fs.rmSync
  fs.rmSync = (file, opts) => {
    if (file === keep) throw new Error('stopped')
    return rm(file, opts)
  }
  try {
    await t.exception(watch.erase(), /stopped/)
  } finally {
    fs.rmSync = rm
  }
  t.absent(fs.existsSync(path.join(storage, 'watch.json')), 'the link gone before its store')
  t.ok(fs.existsSync(keep), 'the store still there')

  const again = new Watch(storage, options)
  t.teardown(() => again.close())
  await again.ready()
  t.absent(again.linked)
  const kept = again.store.get({ name: 'kept' })
  await kept.ready()
  t.is(kept.length, 0, 'the store erased at the next start')
  t.absent(fs.existsSync(path.join(storage, 'erasing')), 'and the erase finished')
})

test('should write nothing back once erased', async (t) => {
  const { watch, storage } = await offline(t)
  watch.state = { rooms: [] }
  const saves = []
  for (let i = 0; i < 200; i++) saves.push(watch._save().catch(noop))
  const erased = watch.erase()
  saves.push(watch._save().catch(noop)) // as a room's publish asks while it closes
  await erased
  await fs.promises.mkdir(storage, { recursive: true }) // as the next watch's open makes it again
  await Promise.all(saves)
  t.absent(fs.existsSync(path.join(storage, 'watch.json')))
})

function noop() {}
