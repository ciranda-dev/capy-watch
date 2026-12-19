// The headless proof: a watch linked to Bo's account, then every other device of Bo's off (and
// Ana's too, while the watch reads), the watch alone under Bare with QuickJS-NG through the relay.
//   node proof/run.js [--n 200] [--members] [--ecores] [--delay <ms>] [--bare <bare>] [--out <file>]
// Each watch process runs under /usr/bin/time -l (peak memory footprint is what watchOS acts on).
const { spawn } = require('child_process')
const readline = require('readline')
const path = require('path')
const fs = require('fs')
const os = require('os')

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const at = argv.indexOf('--' + name)
  return at === -1 ? fallback : argv[at + 1]
}
const N = Number(flag('n', '200'))
const MEMBERS = argv.includes('--members')
const ECORES = argv.includes('--ecores') // the watch alone at background QoS: macOS's E-cores
const DELAY = Number(flag('delay', '0')) // ms each HTTP request waits at the relay: a far relay, emulated
const BARE = flag('bare', path.join(__dirname, 'bare/build/bin/bare'))
const OUT = flag('out', null)

const result = {
  n: N,
  members: MEMBERS,
  ecores: ECORES,
  delay: DELAY,
  bare: BARE,
  steps: {},
  checks: []
}
const check = (ok, what, detail = '') => {
  result.checks.push({ ok: !!ok, what, detail })
  console.log((ok ? 'ok   ' : 'FAIL ') + what + (detail ? ' (' + detail + ')' : ''))
}

// A child that speaks JSON lines: send(cmd) and next(predicate) for the line that matches
function child(cmd, args, name) {
  const proc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = []
  const waiting = []
  let stderr = ''
  proc.stderr.on('data', (data) => {
    if (process.env.DEBUG) process.stdout.write(name + ' ! ' + data)
    stderr += data
  })
  readline.createInterface({ input: proc.stdout }).on('line', (line) => {
    let value = null
    try {
      value = JSON.parse(line)
    } catch {
      return console.log(name + ': ' + line)
    }
    if (process.env.DEBUG) console.log(name + ' > ' + line.slice(0, 300))
    if (value.error) console.log(name + ' error: ' + value.error + ' ' + value.message)
    lines.push(value)
    for (const w of [...waiting]) {
      if (w.match(value)) {
        waiting.splice(waiting.indexOf(w), 1)
        w.resolve(value)
      }
    }
  })
  const exited = new Promise((resolve) => proc.on('exit', resolve))
  return {
    proc,
    exited,
    get stderr() {
      return stderr
    },
    send: (line) => proc.stdin.write(JSON.stringify(line) + '\n'),
    next(match, ms = Number(process.env.WAIT || 180000)) {
      const found = lines.find(match)
      if (found) {
        lines.splice(lines.indexOf(found), 1)
        return Promise.resolve(found)
      }
      return new Promise((resolve, reject) => {
        const entry = {
          match,
          resolve: (value) => {
            clearTimeout(timer)
            lines.splice(lines.indexOf(value), 1)
            resolve(value)
          }
        }
        const timer = setTimeout(() => reject(new Error(name + ' never said it')), ms)
        waiting.push(entry)
      })
    }
  }
}

function watchProcess(storage, ready, { ecores = false } = {}) {
  const pre = ecores ? ['taskpolicy', '-c', 'background'] : []
  const args = [
    '-l',
    ...pre,
    BARE,
    path.join(__dirname, 'watch.js'),
    storage,
    ready.relay,
    ready.blindPeer
  ]
  if (MEMBERS) args.push('members')
  return child('/usr/bin/time', args, 'watch')
}

// What /usr/bin/time -l said of a process
function timeOf(stderr) {
  const out = {}
  const real = stderr.match(/([\d.]+) real\s+([\d.]+) user\s+([\d.]+) sys/)
  if (real) Object.assign(out, { real: +real[1], user: +real[2], sys: +real[3] })
  for (const [, v, name] of stderr.matchAll(/^\s*(\d+)\s+([a-z][a-z ]+[a-z])\s*$/gm)) {
    if (
      ['peak memory footprint', 'maximum resident set size', 'instructions retired'].includes(name)
    ) {
      out[name] = Number(v)
    }
  }
  return out
}

const MiB = (bytes) => Math.round((bytes / 1048576) * 10) / 10

async function main() {
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'capy-watch-'))
  const net = child(process.execPath, [path.join(__dirname, 'net.js')], 'net')
  try {
    net.send({ cmd: 'start', delay: DELAY })
    const { ready } = await net.next((l) => l.ready)
    console.log('net ready: relay ' + ready.relay)

    // 1. The link, with Bo's words device online
    const a = watchProcess(storage, ready)
    a.send({ cmd: 'open' })
    await a.next((l) => 'opened' in l)
    a.send({ cmd: 'link' })
    const { code, t: shown } = await a.next((l) => l.code)
    console.log('the watch shows ' + code.nameplate + ' · ' + code.secret)
    net.send({ cmd: 'link', ...code })
    const linked = await a.next((l) => 'linked' in l)
    check(
      linked.linked && linked.linked[0] === 0,
      'the watch is linked and has its writer in the room'
    )
    result.steps.link = { ms: linked.t - shown, traffic: linked.traffic }
    net.send({ cmd: 'prekey', writer: linked.writer })
    const { prekey } = await net.next((l) => l.prekey)
    check(
      prekey.ana && prekey.bo,
      'Ana’s and Bo’s rooms took the watch’s prekey',
      JSON.stringify(prekey)
    )
    result.steps.prekey = prekey
    a.send({ cmd: 'close' })
    await a.exited
    result.steps.link.time = timeOf(a.stderr)

    // 2. Ana writes, Bo writes once, then every device but the blind peer goes
    net.send({ cmd: 'write', n: N })
    const { wrote } = await net.next((l) => l.wrote, 600000)
    result.steps.write = wrote
    net.send({ cmd: 'offline' })
    await net.next((l) => l.offline)
    console.log('Bo’s and Ana’s devices are off')

    // 3. The watch alone: a cold start, the newest page, a photo
    const b = watchProcess(storage, ready, { ecores: ECORES })
    b.send({ cmd: 'open' })
    const opened = await b.next((l) => 'opened' in l)
    b.send({ cmd: 'page', limit: 50 })
    const page = await b.next((l) => 'page' in l)
    check(
      page.page === 50 && page.locked === 0,
      'the newest 50 messages, every one opened',
      `${page.page} read, ${page.locked} locked`
    )
    check(
      page.newest.some((m) => m.text === 'Bruno from his Mac'),
      'Bruno’s own message from his Mac too'
    )
    result.steps.page = {
      ms: page.took,
      blocks: page.blocks,
      fromStart: page.t,
      opened: opened.t,
      kinds: page.kinds,
      traffic: page.traffic,
      heap: page.heap,
      rss: page.rss
    }
    b.send({ cmd: 'photo' })
    const { photo, t: photoAt } = await b.next((l) => l.photo)
    check(
      photo.sha === wrote.photo.sha,
      'the photo’s bytes, from the blind peer',
      `${photo.bytes} bytes in ${photo.took} ms`
    )
    result.steps.photo = { ...photo, t: photoAt }

    // 4. Ana comes back and writes: the watch hears it
    net.send({ cmd: 'online', name: 'ana' })
    await net.next((l) => l.online)
    b.send({ cmd: 'next' })
    await b.next((l) => l.waiting)
    net.send({ cmd: 'post', text: 'Are you on your way?' })
    const { posted } = await net.next((l) => l.posted)
    const { received } = await b.next((l) => l.received)
    check(
      received.text === 'Are you on your way?',
      'a new message from Ana, opened on the watch',
      `${received.at - posted.at} ms after she wrote it`
    )
    result.steps.receive = {
      ms: received.at - posted.at,
      sinceAppend: received.at - posted.appended
    }

    // 5. The watch answers, with Bo's Mac still off
    b.send({ cmd: 'send', text: 'On the train, 10 min' })
    const { sent } = await b.next((l) => l.sent)
    net.send({ cmd: 'seen', id: sent.id })
    const { seen } = await net.next((l) => l.seen)
    check(
      seen.text === 'On the train, 10 min',
      'Ana lists the watch’s text and opens it',
      `listed ${seen.listed - sent.appended} ms after the append, opened ${seen.opened - sent.appended}`
    )
    result.steps.send = {
      ms: seen.listed - sent.appended,
      opened: seen.opened - sent.appended,
      held: sent.held - sent.appended,
      took: sent.took
    }

    b.send({ cmd: 'voice' })
    const { voiced } = await b.next((l) => l.voiced)
    net.send({ cmd: 'seen', id: voiced.id, voice: true })
    const voiceSeen = (await net.next((l) => l.seen && l.seen.id === voiced.id)).seen
    check(
      voiceSeen.sha === voiced.sha,
      'Ana gets the watch’s voice message, bytes as recorded',
      `${voiced.bytes} bytes, listed ${voiceSeen.listed - voiced.appended} ms after the append`
    )
    check(voiceSeen.meta && voiceSeen.meta.duration === 8949, 'with its length and waveform')
    result.steps.voice = {
      ms: voiceSeen.listed - voiced.appended,
      read: voiceSeen.read,
      held: voiced.held - voiced.appended,
      took: voiced.took
    }

    b.send({ cmd: 'close' })
    const closed = await b.next((l) => l.closed)
    await b.exited
    result.steps.alone = { time: timeOf(b.stderr), traffic: closed.traffic, cpuMs: closed.cpu }
    if (!MEMBERS) check(closed.connections === 0, 'nothing but the blind peer: no swarm connection')
    const t = result.steps.alone.time
    console.log(
      `the watch alone: peak footprint ${MiB(t['peak memory footprint'])} MiB, max RSS ${MiB(t['maximum resident set size'])} MiB, CPU ${Math.round((t.user + t.sys) * 1000)} ms, ${closed.traffic.requests} requests`
    )
    const l = result.steps.link.time
    console.log(
      `the link: peak footprint ${MiB(l['peak memory footprint'])} MiB, ${result.steps.link.ms} ms`
    )
  } finally {
    net.send({ cmd: 'stop' })
    await net.exited
    fs.rmSync(storage, { recursive: true, force: true })
  }
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(result, null, 2))
  const failed = result.checks.filter((c) => !c.ok).length
  console.log(failed ? failed + ' failed' : 'all ' + result.checks.length + ' passed')
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
