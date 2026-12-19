// Everything but the watch, in Node (test/helpers/net.js): a testnet, a real blind peer, the relay,
// and two people as capy-worker runs them: Bruno, whose words device links the watch, and Ana, who
// owns the room. Commands come as JSON lines on stdin, answers go as JSON lines on stdout.
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const readline = require('readline')
const b4a = require('b4a')
const Hyperblobs = require('hyperblobs')
const { startNet, device, synced, until } = require('../test/helpers/net')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'capy-watch-net-'))
const say = (line) => process.stdout.write(JSON.stringify(line) + '\n')
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')

let net = null
const people = {} // name -> { device, roomId }

async function start({ delay = 0 }) {
  net = await startNet(root, { delay })
  const ana = (people.ana = { device: await device(net, 'ana') })
  await ana.device.session.create({ name: 'Ana', look: 1 })
  const bo = (people.bo = { device: await device(net, 'bo') })
  await bo.device.session.create({ name: 'Bruno', look: 3 })
  ana.roomId = await ana.device.account.addRoom('Design', { at: Date.now() })
  const [{ invite }] = await ana.device.account.getRooms()
  bo.roomId = await bo.device.account.joinRoom(invite)
  await ana.device.account.addMessage(ana.roomId, 'Welcome to Design', { at: Date.now() })
  await until(() => has(bo, 'Welcome to Design'), 'Bruno has the room')
  say({ ready: { relay: net.relay, blindPeer: net.blindPeer } })
}

const roomOf = (person) => person.device.account._room(person.roomId)

async function has(person, text) {
  return (await roomOf(person).getMessages({ limit: 100 })).some((m) => m.text === text)
}

// Bruno's words device links the code the watch shows, and Accept is pressed as soon as it asks
function link({ nameplate, secret }) {
  const { session, account } = people.bo.device
  const started = Date.now()
  session.on('watch-link', (view) => {
    say({ link: view.state, t: Date.now() - started })
    if (view.state === 'asking') account.answerWatchLink(true)
  })
  account.createWatchLink({ nameplate, secret })
  return Promise.resolve()
}

// Once Ana's and Bruno's rooms took the watch's prekey (so what they write is wrapped to it)
async function prekey({ writer }) {
  const key = b4a.from(writer, 'hex')
  const started = Date.now()
  const times = {}
  for (const name of ['ana', 'bo']) {
    const view = roomOf(people[name]).base.view
    await until(() => view.get('@capy/prekeys', { writer: key }), name + ' takes the prekey')
    times[name] = Date.now() - started
  }
  say({ prekey: times })
}

// Ana writes n messages and a photo, Bruno one from his Mac; then the blind peer holds all of it
async function write({ n }) {
  const { device: ana, roomId } = people.ana
  const started = Date.now()
  let last = null
  for (let i = 0; i < n; i++) {
    const text = 'Ana ' + i + ': about the review on Thursday'
    last = await ana.account.addMessage(roomId, text, { at: Date.now() })
  }
  const photo = path.join(__dirname, '..', 'vectors', 'fixtures', 'photo.jpg')
  const file = await ana.account.addFilePath(roomId, photo)
  const photoId = await ana.account.addFiles(roomId, { text: 'the board', files: [file] })
  const bo = people.bo
  await bo.device.account.addMessage(bo.roomId, 'Bruno from his Mac', { at: Date.now() })
  for (const name of ['ana', 'bo']) {
    await until(() => synced(people[name].device), name + ' on the blind peer', 120000)
  }
  const photoSha = sha(fs.readFileSync(photo))
  say({ wrote: { n, last, photo: { id: photoId, sha: photoSha }, t: Date.now() - started } })
}

// Every device of Bruno's goes, and Ana's: only the blind peer keeps the room
async function offline({ names = ['bo', 'ana'] } = {}) {
  for (const name of names) await people[name].device.close()
  say({ offline: names })
}

async function online({ name }) {
  const started = Date.now()
  const person = people[name]
  person.device = await device(net, name)
  await until(() => person.device.account._live.get(person.roomId), name + ' opens the room')
  say({ online: name, t: Date.now() - started })
}

async function post({ text }) {
  const { device: ana, roomId } = people.ana
  const at = Date.now()
  const id = await ana.account.addMessage(roomId, text, { at })
  say({ posted: { id, at, appended: Date.now() } })
}

// Ana's room lists the watch's message, then opens it (its secret from the watch's keys core,
// through the blind peer), or for a voice message reads its bytes
async function seen({ id, voice = false }) {
  const room = roomOf(people.ana)
  const started = Date.now()
  let message = null
  let listed = 0
  await until(
    async () => {
      const messages = await room.getMessages({ limit: 50 })
      message = messages.find((one) => one.id === id)
      if (message && !listed) listed = Date.now()
      return message && (voice || !message.locked)
    },
    'Ana opens ' + id,
    120000
  )
  const out = { id, listed, opened: Date.now(), waited: listed - started, text: message.text }
  if (voice) {
    let parts = null
    await until(async () => (parts = await room.clipParts(id)).parts.length > 0, 'its pieces')
    const bytes = []
    for (const { core, blob } of parts.parts) {
      const blobs = new Hyperblobs(core.session())
      bytes.push(await blobs.get(blob, { timeout: 60000 }))
      await blobs.close()
    }
    out.sha = sha(b4a.concat(bytes))
    out.meta = (await room.getClip(id)).meta
    out.read = Date.now() - listed
  }
  say({ seen: out })
}

async function stop() {
  for (const person of Object.values(people)) await person.device.close().catch(noop)
  await net?.close()
  fs.rmSync(root, { recursive: true, force: true })
  process.exit(0)
}

function noop() {}

const commands = { start, link, prekey, write, offline, online, post, seen, stop }
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { cmd, ...args } = JSON.parse(line)
  commands[cmd](args).catch((err) => say({ error: cmd, message: String(err?.stack || err) }))
})
process.stdin.on('end', stop)
