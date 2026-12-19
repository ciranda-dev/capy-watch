// The watch, headless, under Bare with QuickJS-NG (the engine of the watch's build): capy-watch
// with no network but the relay, through bare-fetch. Commands come as JSON lines on stdin, answers
// go as JSON lines on stdout, each with this process's time, CPU and memory.
//   bare proof/watch.js <storage> <relay url> <blind peer key>
const process = require('bare-process')
const os = require('bare-os')
const fs = require('bare-fs')
const path = require('bare-path')
const b4a = require('b4a')
const fetch = require('bare-fetch')
const Watch = require('..')

const [storage, relay, blindPeer, members] = Bare.argv.slice(2)
const T0 = Date.now()

function say(line) {
  const cpu = os.cpuUsage()
  const mem = os.memoryUsage()
  const usage = {
    t: Date.now() - T0,
    now: Date.now(),
    cpu: Math.round((cpu.user + cpu.system) / 1000)
  }
  usage.rss = mem.rss
  usage.heap = mem.heapUsed
  process.stdout.write(JSON.stringify({ ...line, ...usage }) + '\n')
}

// Requests and bytes over HTTP, the relay's only road
let requests = 0
let sent = 0
let received = 0
async function counted(url, opts) {
  requests++
  if (opts.body) sent += opts.body.byteLength
  const res = await fetch(url, opts)
  const body = await res.arrayBuffer()
  received += body.byteLength
  return { status: res.status, arrayBuffer: () => Promise.resolve(body) }
}
const traffic = () => ({ requests, sent, received })

const watch = new Watch(storage, {
  relay,
  fetch: counted,
  blindPeers: [blindPeer],
  members: members === 'members'
})

const sha = (bytes) =>
  b4a.toString(require('bare-crypto').createHash('sha256').update(bytes).digest(), 'hex')

const commands = {
  async open() {
    await watch.ready()
    say({ opened: watch.linked, rooms: [...watch.rooms.keys()], traffic: traffic() })
  },

  async link() {
    const { code, done } = watch.startLink()
    say({ code })
    const result = await done
    const room = [...watch.rooms.values()][0]
    say({
      linked: result.statuses,
      wrong: result.wrong || false,
      gone: result.gone || null,
      rooms: [...watch.rooms.keys()],
      writer: room && b4a.toString(room.writer.key, 'hex'),
      traffic: traffic()
    })
  },

  // The newest page of the first room, every message opened
  async page({ limit = 50 }) {
    const room = [...watch.rooms.values()][0]
    const started = Date.now()
    const page = await room.page({ limit })
    const locked = page.filter((m) => m.locked).length
    say({
      page: page.length,
      locked,
      newest: page
        .slice(0, 3)
        .map((m) => ({ id: m.id, author: m.author.slice(0, 8), text: m.text })),
      kinds: count(page.map((m) => (m.files ? 'files' : m.kind))),
      took: Date.now() - started,
      blocks: room.blocks,
      traffic: traffic()
    })
  },

  async photo() {
    const room = [...watch.rooms.values()][0]
    const message = [...room.messages.values()].find((m) => m.files)
    const started = Date.now()
    const bytes = await room.file(message.id, 0)
    say({
      photo: {
        id: message.id,
        bytes: bytes.byteLength,
        sha: sha(bytes),
        took: Date.now() - started
      },
      traffic: traffic()
    })
  },

  // The next message someone writes, said as it opens
  next() {
    const room = [...watch.rooms.values()][0]
    room.once('message', (m) => {
      say({
        received: { id: m.id, text: m.text, locked: m.locked, at: Date.now() },
        traffic: traffic()
      })
    })
    say({ waiting: true })
    return Promise.resolve()
  },

  async send({ text }) {
    const room = [...watch.rooms.values()][0]
    const started = Date.now()
    await room.publish()
    const id = await room.send(text)
    const appended = Date.now()
    await room.held()
    say({
      sent: { id, appended, held: Date.now(), took: Date.now() - started },
      traffic: traffic()
    })
  },

  async voice() {
    const room = [...watch.rooms.values()][0]
    const webm = fs.readFileSync(
      path.join(__dirname, '..', 'vectors', 'fixtures', 'voice-watch.webm')
    )
    const meta = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'vectors', 'fixtures', 'voice-watch.meta.json'))
    )
    const started = Date.now()
    await room.publish()
    const id = await room.sendVoice(webm, {
      duration: meta.duration,
      waveform: meta.waveform
    })
    const appended = Date.now()
    await room.held()
    say({
      voiced: {
        id,
        bytes: webm.byteLength,
        sha: sha(webm),
        appended,
        held: Date.now(),
        took: Date.now() - started
      },
      traffic: traffic()
    })
  },

  async close() {
    const connections = watch.swarm.connections.size // the swarm's: members, and the link's
    await watch.close()
    say({ closed: true, connections, traffic: traffic() })
    Bare.exit(0)
  }
}

function count(list) {
  const out = {}
  for (const item of list) out[item] = (out[item] || 0) + 1
  return out
}

let buffered = ''
process.stdin.on('data', (data) => {
  buffered += b4a.toString(data)
  let at = buffered.indexOf('\n')
  while (at !== -1) {
    const line = buffered.slice(0, at)
    buffered = buffered.slice(at + 1)
    at = buffered.indexOf('\n')
    const { cmd, ...args } = JSON.parse(line)
    commands[cmd](args).catch((err) => say({ error: cmd, message: String(err?.stack || err) }))
  }
})
say({ started: true })
