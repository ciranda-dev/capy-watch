const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')
const { performance } = require('perf_hooks')
const b4a = require('b4a')
const Watch = require('..')
const { serve } = require('../app/rpc')
const { startNet, device, synced, until } = require('./helpers/net')

const fetch = globalThis.fetch || require('bare-fetch')
const SLOW = { timeout: 600000 }
const fixture = (name) => fs.readFileSync(path.join(__dirname, '..', 'vectors', 'fixtures', name))
const recorded = JSON.parse(fixture('voice-desktop.json')).pieces.map((p) => b4a.from(p, 'base64'))
const { duration, waveform } = JSON.parse(fixture('voice-watch.meta.json'))

function app(t, open) {
  const ipc = new EventEmitter()
  const replies = new Map()
  const events = []
  let next = 0
  ipc.write = (line) => {
    const message = JSON.parse(line)
    if (message.event) events.push(message)
    else replies.get(message.id)(message)
  }
  const server = serve(ipc, open)
  return {
    server,
    events,
    close: () => server.close(),
    async call(method, params) {
      const id = ++next
      const reply = await new Promise((resolve) => {
        replies.set(id, resolve)
        ipc.emit('data', b4a.from(JSON.stringify({ id, method, params }) + '\n'))
      })
      if (reply.error) throw new Error(method + ': ' + reply.error)
      return reply.result
    }
  }
}

// as Client.swift asks: a page of 50, then 50 more each time the top of the room comes into sight
async function scrolled(watch, room) {
  let limit = 50
  let page = await watch.call('page', { room, limit })
  const pages = [page]
  while (page.more) {
    limit += 50
    page = await watch.call('page', { room, limit })
    pages.push(page)
  }
  return { page, pages, limit }
}

test(
  'should read everything a room holds over the rpc, scrolled back with every other device off',
  SLOW,
  async (t) => {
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
    const other = await bruno.account.addRoom('Other', { at: Date.now() })

    const storage = path.join(root, 'watch')
    const options = { relay: net.relay, fetch, blindPeers: [net.blindPeer], members: false }
    let watch = app(t, () => new Watch(storage, options))
    const code = await watch.call('startLink')
    bruno.session.on('watch-link', (view) => {
      if (view.state === 'asking') bruno.account.answerWatchLink(true)
    })
    bruno.account.createWatchLink({ nameplate: code.nameplate, secret: code.secret })
    await until(() => watch.events.some((e) => e.data?.state === 'linked'), 'linked')
    const writer = watch.server.watch.room(brunoRoom).writer.key
    await until(
      () => ana.account._room(roomId).base.view.get('@capy/prekeys', { writer }),
      'Ana takes its prekey'
    )

    const said = []
    for (let i = 0; i < 130; i++) {
      said.push('Ana ' + i)
      await ana.account.addMessage(roomId, 'Ana ' + i, { at: Date.now() })
    }
    const photo = await ana.account.addFilePath(
      roomId,
      path.join(__dirname, '..', 'vectors', 'fixtures', 'photo.jpg')
    )
    await ana.account.addFiles(roomId, { text: 'the board', files: [photo] })
    const clip = await ana.account.startClip(roomId, { kind: 'voice' })
    for (const piece of recorded) await ana.account.addClipChunk(roomId, clip, piece)
    await ana.account.endClip(roomId, clip, { duration, waveform })
    const pinned = await ana.account.addMessage(roomId, 'The review moved to 15:00', {
      at: Date.now()
    })
    await ana.account.messages.pin(roomId, pinned, true)
    await ana.account.renameRoom(roomId, 'Design team')
    await ana.account.roomSettings.setRoomPhoto(roomId, fixture('room.webp'))
    await bruno.account.readState.setRoomPrefs(brunoRoom, { pinned: true })
    for (const person of [ana, bruno]) {
      await until(() => synced(person), person.name + ' on the blind peer')
    }
    await watch.close()
    await Promise.all([ana.close(), bruno.close()])

    watch = app(t, () => new Watch(storage, options))
    t.teardown(() => watch.close())
    const room = watch.server.watch
    await watch.call('state')
    const first = await watch.call('page', { room: brunoRoom, limit: 50 })
    t.is(first.messages.filter((m) => m.kind !== 'line').length, 50, '1. the first page')
    t.ok(first.more, '1. older history than the first page')
    const { page, pages } = await scrolled(watch, brunoRoom)
    const texts = page.messages
      .filter((m) => m.kind !== 'line' && !m.files && m.kind !== 'voice')
      .map((m) => m.text)
    t.ok(
      said.every((text) => texts.includes(text)),
      '1. scrolled back: all ' +
        said.length +
        ' old messages, Ana 0 too, in ' +
        pages.length +
        ' pages'
    )
    t.absent(
      page.messages.some((m) => m.locked),
      '1. none locked'
    )

    const withPhoto = page.messages.find((m) => m.files)
    t.is(withPhoto.text, 'the board')
    t.alike(
      b4a.from(
        (await watch.call('file', { room: brunoRoom, message: withPhoto.id })).data,
        'base64'
      ),
      fixture('photo.jpg'),
      '2. the photo, byte for byte'
    )
    const voice = page.messages.find((m) => m.kind === 'voice')
    t.alike(
      voice.voice,
      { duration, waveform, bytes: b4a.concat(recorded).byteLength, state: 'ready' },
      '3. the voice message, whole'
    )
    t.alike(
      b4a.from((await watch.call('voice', { room: brunoRoom, message: voice.id })).data, 'base64'),
      b4a.concat(recorded),
      '3. its WebM'
    )

    await until(() => !room.room(brunoRoom).scanning, 'the history read')
    const rooms = await watch.call('rooms')
    const listed = rooms.find((r) => r.id === brunoRoom)
    t.is(listed.name, 'Design team', "4. the group's new name")
    t.alike(b4a.from(listed.photo, 'base64'), fixture('room.webp'), "4. the group's picture")
    t.is(listed.members, 2, '4. both members')
    const pin = page.messages.find((m) => m.text === 'The review moved to 15:00')
    t.ok(pin.pinned > 0, '5. the pinned message, pinned')
    // as Client.swift does: the list again once a pin is said as a change of it
    await until(() => watch.events.some((e) => e.event === 'rooms'), 'a change of the list')
    let again = null
    await until(
      async () => (again = await watch.call('rooms')).find((r) => r.id === brunoRoom).pinned > 0,
      'the pin read from the account'
    )
    t.ok(
      again.find((r) => r.id === brunoRoom).pinned,
      '5. the room Bruno pinned on his phone, pinned'
    )
    t.is(again.find((r) => r.id === other).pinned, null, '5. and not the other')
  }
)

test(
  'should open the history from before its link with the phone alone online, then with every device off',
  SLOW,
  async (t) => {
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
    await until(() => bruno.account._live.get(brunoRoom), 'Bruno in')
    const said = []
    for (let i = 0; i < 80; i++) {
      said.push('Before ' + i)
      await ana.account.addMessage(roomId, 'Before ' + i, { at: Date.now() })
    }
    await until(() => synced(ana), 'Ana on the blind peer')
    await until(
      async () =>
        (await bruno.account._room(brunoRoom).getMessages({ limit: 100 })).filter((m) => m.text)
          .length >= 80,
      'Bruno has them'
    )
    await ana.close()

    const storage = path.join(root, 'watch')
    const options = { relay: net.relay, fetch, blindPeers: [net.blindPeer], members: true }
    let watch = app(t, () => new Watch(storage, options))
    const code = await watch.call('startLink')
    bruno.session.on('watch-link', (view) => {
      if (view.state === 'asking') bruno.account.answerWatchLink(true)
    })
    bruno.account.createWatchLink({ nameplate: code.nameplate, secret: code.secret })
    await until(() => watch.events.some((e) => e.data?.state === 'linked'), 'linked')
    const room = watch.server.watch.room(brunoRoom)
    const start = performance.now()
    await scrolled(watch, brunoRoom)
    await until(
      () => said.every((text) => [...room.messages.values()].some((m) => m.text === text)),
      "opened with the keys of Bruno's phone",
      120000
    )
    t.pass(
      '1. all ' +
        said.length +
        " from before the link opened with only Bruno's phone online, in " +
        Math.round(performance.now() - start) +
        ' ms'
    )
    await watch.close()
    await bruno.close()

    watch = app(t, () => new Watch(storage, { ...options, members: false }))
    t.teardown(() => watch.close())
    const { page, pages } = await scrolled(watch, brunoRoom)
    const texts = page.messages.map((m) => m.text)
    t.ok(
      said.every((text) => texts.includes(text)),
      '1. and with every device off, scrolled back in ' + pages.length + ' pages, Before 0 too'
    )
  }
)
