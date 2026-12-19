const b4a = require('b4a')
const z32 = require('z32')
const { STATUS } = require('capy-worker/lib/watchlink')
const { topics } = require('../lib/push')

// The app's side of the watch, over a stream (Bare.IPC in the worklet): newline-delimited JSON.
// Requests { id, method, params }, replies { id, result } or { id, error }, events { event, data }.
// Bytes (a photo, a voice message) go as base64. open() makes the watch, again after an erase;
// push(token, topics) tells the gateway the push topics of the APNs token's watch.
function serve(stream, open, { push = null } = {}) {
  let watch = null
  let ready = null
  let linking = null
  let token = null
  const heard = new Set()

  const say = (message) => stream.write(JSON.stringify(message) + '\n')
  const emit = (event, data) => say({ event, data })

  function start() {
    watch = open()
    ready = watch.ready().then(listen)
    ready.catch((err) => emit('error', { message: err.message }))
  }

  // Each room's new and deleted messages, once
  function listen() {
    for (const room of watch.rooms.values()) {
      if (heard.has(room)) continue
      heard.add(room)
      room.on('message', (m) => emit('message', { room: room.id, message: messageOf(m, room) }))
      room.on('deleted', (id) => emit('deleted', { room: room.id, id }))
      room.on('error', (err) => emit('error', { message: err.message }))
    }
  }

  // Every room's but a muted one's; none once the watch is erased
  async function register() {
    if (!token || !push) return
    const listened = watch.linked ? topics(watch.state).filter((t) => !watch.room(t.roomId).muted) : []
    await push(token, listened.map((t) => t.topic))
  }

  function roomOf(id) {
    return watch.room(id)
  }

  function messageOf(m, room) {
    return {
      id: m.id,
      at: m.at,
      author: m.author,
      name: m.name,
      tag: z32.encode(b4a.from(m.author, 'hex')).slice(0, 4),
      mine: m.author === b4a.toString(watch.state.identity, 'hex'),
      kind: m.kind,
      locked: m.locked,
      text: m.text,
      files: m.files && m.files.map(fileOf),
      voice: m.kind === 'voice' ? room.voiceOf(m) : null
    }
  }

  const methods = {
    state() {
      return { linked: watch.linked }
    },

    // The code to show; the link's steps and its end come as 'link' events
    startLink() {
      if (watch.linked) throw new Error('Already linked')
      if (linking) cancel(linking)
      const onstate = (state, data) => {
        if (state === 'asked') data = { name: data.name, code: data.code }
        emit('link', { state, data })
      }
      const run = watch.startLink({ onstate })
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

    async cancelLink() {
      if (linking) await cancel(linking)
      return {}
    },

    rooms() {
      return [...watch.rooms.values()].map((room) => ({
        id: room.id,
        name: room.name,
        muted: room.muted,
        members: room.data.members.length
      }))
    },

    async page({ room: id, limit }) {
      const room = roomOf(id)
      const page = await room.page({ limit })
      return page.map((m) => messageOf(m, room))
    },

    async file({ room, message, index = 0 }) {
      const bytes = await roomOf(room).file(message, index)
      return { data: b4a.toString(bytes, 'base64') }
    },

    // A voice message's WebM, to play
    async voice({ room, message }) {
      const bytes = await roomOf(room).voice(message)
      return { data: b4a.toString(bytes, 'base64') }
    },

    // { id, held }: held false when no blind peer has it yet (it goes the next time the app runs)
    send({ room, text }) {
      return watch.send(room, text)
    },

    sendVoice({ room, webm, duration, waveform }) {
      return watch.sendVoice(room, b4a.from(webm, 'base64'), { duration, waveform })
    },

    // { held }: a blind peer has everything this watch wrote in the room (what "Not sent yet" waits for)
    async held({ room }) {
      return { held: await roomOf(room).held({ wait: 0 }) }
    },

    // The app back on screen: again through the relay if its session went while asleep
    reconnect() {
      watch.reconnect()
      return {}
    },

    async registerPush(params) {
      token = params.token
      await register()
      return {}
    },

    // "Remove this watch": everything it kept goes, and it can be linked again
    async erase() {
      if (linking) await cancel(linking)
      heard.clear()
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
      say({ id, error: err.message })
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

// How a link ended, as the app shows it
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

// Only well-typed fields, as Swift decodes them: one odd field must not hide the whole page
// index: its place in the message's files, what file() takes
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
