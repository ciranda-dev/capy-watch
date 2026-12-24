const b4a = require('b4a')
const z32 = require('z32')
const { performance } = require('perf_hooks')
const { STATUS } = require('capy-worker/lib/watchlink')
const { topics } = require('../lib/push')
const { PAGE } = require('../lib/room')

// the app lists the rooms on every change it hears: the account is read for them once in this long at most
const READ_EVERY = 30 * 1000

function serve(stream, open, { push = null, readEvery = READ_EVERY } = {}) {
  let watch = null
  let ready = null
  let linking = null
  let token = null
  let registered = new Set()
  const heard = new Set()
  const shown = new Map() // each room's pin and mute as the app was last told
  let readAt = -Infinity
  let heardMutes = null // the rooms muted as the gateways were last told

  const say = (message) => stream.write(JSON.stringify(message) + '\n')
  const emit = (event, data) => say({ event, data })

  function start() {
    watch = open()
    ready = watch.ready().then(listen)
    // a store it can't move out of the App Group is the app's to log as a fault
    ready.catch((err) => emit(err.code === 'STORE_UNMOVED' ? 'fault' : 'error', { message: err.message }))
  }

  function listen() {
    for (const room of watch.rooms.values()) {
      if (heard.has(room)) continue
      heard.add(room)
      room.on('message', (m) => emit('message', { room: room.id, message: messageOf(m, room) }))
      room.on('changed', () => emit('changed', { room: room.id }))
      room.on('error', (err) => emit('error', { message: err.message }))
    }
  }

  // each gateway its rooms' topics, and none to one that has no room left
  async function register() {
    if (!token || !push) return
    heardMutes = mutesOf()
    const by = new Map([[watch.relay, []]])
    for (const relay of registered) by.set(relay, [])
    const heard = (room) => !watch.mutedOf(room.id) && room.standing !== 'removed'
    const listened = watch.linked ? topics(watch.state).filter((t) => heard(watch.room(t.roomId))) : []
    for (const { roomId, topic } of listened) {
      const relay = watch.relayOf(roomId)
      if (!by.has(relay)) by.set(relay, [])
      by.get(relay).push(topic)
    }
    const sent = await Promise.allSettled([...by].map(([relay, list]) => push(relay, token, list)))
    registered = new Set([...by.keys()].filter((relay, i) => by.get(relay).length > 0 || sent[i].status === 'rejected'))
    const failed = sent.find((result) => result.status === 'rejected')
    if (failed) {
      heardMutes = null // the next listing tries again
      throw failed.reason
    }
  }

  // a listing reads the account again; a pin or a mute the app wasn't told of, whichever read found it, comes as a change of the list
  function readPrefs() {
    const now = performance.now()
    if (now - readAt < readEvery) return
    readAt = now
    const reading = watch
    reading.readAccount().then(
      () => prefsSaid(reading),
      (err) => {
        if (!reading.closing) emit('error', { message: 'Reading the account for the list: ' + err.message })
      }
    )
  }

  function prefsOf(id) {
    return { pinned: watch.pinnedAt(id), muted: watch.mutedOf(id) }
  }

  function prefsSaid(reading) {
    if (reading !== watch) return
    let listed = false
    for (const room of watch.rooms.values()) {
      const told = shown.get(room.id)
      const now = prefsOf(room.id)
      if (!told || (told.pinned === now.pinned && told.muted === now.muted)) continue
      listed = true
      shown.set(room.id, now)
    }
    if (listed) emit('rooms', null)
    mutesHeard()
  }

  // the gateways' topics follow a mute, whichever read or listing saw it, so a muted room's pushes stop
  function mutesHeard() {
    if (token && push && mutesOf() !== heardMutes) {
      register().catch((err) => emit('error', { message: err.message }))
    }
  }

  function mutesOf() {
    if (!watch.linked) return ''
    return [...watch.rooms.keys()].filter((id) => watch.mutedOf(id)).join(',')
  }

  function roomOf(id) {
    return watch.room(id)
  }

  function messageOf(message, room) {
    const m = room.view(message)
    const status = room.statusOf(m.author)
    return {
      ...personOf(m.author, m.name),
      id: m.id,
      at: m.at,
      status: status?.text ?? null,
      clears: status?.clears ?? null,
      kind: m.kind,
      locked: m.locked,
      text: m.text,
      files: m.files && m.files.map(fileOf),
      voice: m.kind === 'voice' ? room.voiceOf(m) : null,
      edited: m.edited,
      mayEdit: m.mayEdit && room.standing === 'in',
      reactions: m.reactions,
      pinned: m.pinned,
      poll: m.poll,
      local: room.sentAs.get(m.id) ?? null
    }
  }

  function personOf(author, name) {
    return {
      author,
      name,
      tag: z32.encode(b4a.from(author, 'hex')).slice(0, 4),
      mine: author === b4a.toString(watch.state.identity, 'hex')
    }
  }

  // a rename, a new picture or someone leaving, as a line between the messages of their time
  function lineOf(line, room) {
    return {
      ...personOf(line.by, room.names.get(line.by) ?? null),
      id: 'line-' + line.at + '-' + line.kind + '-' + line.by,
      at: line.at,
      kind: 'line',
      locked: false,
      line: { kind: line.kind, name: line.name ?? null }
    }
  }

  const methods = {
    state() {
      return { linked: watch.linked }
    },

    startLink({ nameplate, secret }) {
      if (watch.linked) throw new Error('Already linked')
      const code = nameplate === undefined ? null : { nameplate, secret }
      if (linking) cancel(linking)
      const onstate = (state, data) => {
        if (state === 'asked') data = { name: data.name, code: data.code }
        emit('link', { state, data })
      }
      const run = watch.startLink({ onstate, code })
      linking = run
      run.done.then(
        (result) => {
          if (linking === run) linking = null
          listen()
          emit('link', endOf(result, run))
          register().catch((err) => emit('error', { message: err.message }))
        },
        (err) => {
          if (linking === run) linking = null
          emit('link', { state: 'failed', data: err.message })
        }
      )
      return { ...run.code, label: run.label, expires: run.expires }
    },

    // linked, its iPhone links it again with a code it chose: it answers once the rooms joined since are here
    async linkAgain({ nameplate, secret }) {
      if (!watch.linked) throw new Error('Not linked')
      if (linking) cancel(linking) // the newest code is the one its iPhone still waits on
      const run = watch.startLink({ code: { nameplate, secret } })
      linking = run
      try {
        const result = await run.done
        return { joined: result.joined ?? [], ended: endOf(result, run).state }
      } finally {
        if (linking === run) linking = null
        // also for the rooms opened before one failed
        listen()
        register().catch((err) => emit('error', { message: err.message }))
      }
    },

    async cancelLink() {
      if (linking) await cancel(linking)
      return {}
    },

    rooms() {
      const rooms = [...watch.rooms.values()].map((room) => ({
        id: room.id,
        name: room.shownName,
        photo: room.photo && b4a.toString(room.photo, 'base64'),
        standing: room.standing,
        muted: watch.mutedOf(room.id),
        members: room.data.members.length,
        org: watch.orgOf(room.id),
        pinned: watch.pinnedAt(room.id)
      }))
      for (const { id, pinned, muted } of rooms) shown.set(id, { pinned, muted })
      mutesHeard()
      readPrefs()
      return rooms
    },

    orgs() {
      return watch.orgs()
    },

    async contacts() {
      const list = await watch.contactList()
      prefsSaid(watch)
      return list
    },

    async page({ room: id, limit }) {
      const room = roomOf(id)
      const { messages: page, more } = await room.read({ limit })
      // the lines before a full page wait for the page that shows them
      const full = page.length > 0 && page.length === (limit ?? PAGE)
      const since = more && full ? page[page.length - 1].at : 0
      const lines = room.lines(since).map((line) => lineOf(line, room))
      return { messages: [...page.map((m) => messageOf(m, room)), ...lines], more }
    },

    async file({ room, message, index = 0 }) {
      const bytes = await roomOf(room).file(message, index)
      return { data: b4a.toString(bytes, 'base64') }
    },

    async voice({ room, message }) {
      const bytes = await roomOf(room).voice(message)
      return { data: b4a.toString(bytes, 'base64') }
    },

    send({ room, text, local }) {
      return watch.send(room, text, { local: typeof local === 'string' ? local : null })
    },

    sendVoice({ room, webm, duration, waveform }) {
      return watch.sendVoice(room, b4a.from(webm, 'base64'), { duration, waveform })
    },

    react({ room, message, emoji, on }) {
      return watch.write(room, (r) => r.react(message, emoji, on))
    },

    edit({ room, message, text }) {
      return watch.write(room, (r) => r.edit(message, text))
    },

    vote({ room, message, choices }) {
      return watch.write(room, (r) => r.vote(message, choices))
    },

    async held({ room }) {
      return { held: await roomOf(room).held({ wait: 0 }) }
    },

    reconnect() {
      watch.reconnect()
      return {}
    },

    async setGateways(params) {
      await watch.setGateways(params)
      register().catch((err) => emit('error', { message: err.message }))
      return {}
    },

    async registerPush(params) {
      token = params.token
      await register()
      return {}
    },

    async erase() {
      if (linking) await cancel(linking)
      heard.clear()
      shown.clear()
      readAt = -Infinity
      await ready.catch(noop)
      await watch.erase()
      start()
      await ready
      // erased whatever the gateway says: a failure here is its own, not the erase's
      register().catch((err) => emit('error', { message: err.message }))
      return {}
    }
  }

  async function handle({ id, method, params }) {
    try {
      if (!Object.hasOwn(methods, method)) throw new Error('No such method: ' + method)
      if (method !== 'erase') await ready // erase also mends a watch that didn't open
      say({ id, result: (await methods[method](params || {})) ?? null })
    } catch (err) {
      say({ id, error: err.message, code: err.code ?? null })
    }
  }

  // bytes until a whole line: a chunk can end inside a character
  let pending = b4a.alloc(0)
  stream.on('data', (chunk) => {
    pending = b4a.concat([pending, chunk])
    let end
    while ((end = pending.indexOf(0x0a)) !== -1) {
      const line = b4a.toString(pending.subarray(0, end))
      pending = pending.subarray(end + 1)
      if (!line) continue
      let request = null
      try {
        request = JSON.parse(line)
      } catch {
        emit('error', { message: 'A request that isn’t JSON' })
        continue
      }
      if (typeof request !== 'object' || request === null) {
        emit('error', { message: 'A request that isn’t an object' })
        continue
      }
      handle(request)
    }
  })

  start()
  return {
    get watch() {
      return watch
    },
    close: async () => {
      if (linking) await cancel(linking)
      await watch.close()
    }
  }
}

// A link stopped here, which ends as 'cancelled', not as one whose connection went
function cancel(run) {
  run.cancelled = true
  return run.cancel()
}

function endOf(result, run) {
  if (result.statuses) {
    const added = result.statuses.filter((status) => status === STATUS.added).length
    return { state: 'linked', data: { label: run.label, rooms: added } }
  }
  if (result.expired) return { state: 'expired' }
  if (run.cancelled) return { state: 'cancelled' }
  if (result.wrong || result.gone === 'burnt') return { state: 'wrong' }
  if (result.refused !== undefined) return { state: 'refused', data: result.refused }
  return { state: 'gone', data: result.gone || null }
}

// only well-typed fields, as Swift decodes them: one odd field must not hide the whole page
function fileOf(file, index) {
  const { name, type, size, width, height, preview, duration } = file || {}
  return {
    index,
    name: text(name),
    type: text(type),
    size: whole(size),
    width: whole(width),
    height: whole(height),
    preview: text(preview),
    duration: typeof duration === 'number' && Number.isFinite(duration) ? duration : null,
    fetchable: !!file?.blob?.key
  }
}

function text(value) {
  return typeof value === 'string' ? value : null
}

function whole(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function noop() {}

module.exports = { serve }
