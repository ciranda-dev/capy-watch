// The runs in proof/runs as a table: medians of each kind of run
//   node proof/summarize.js
const fs = require('fs')
const path = require('path')

const dir = path.join(__dirname, 'runs')
const runs = fs
  .readdirSync(dir)
  .filter((name) => name.endsWith('.json'))
  .map((name) => ({ name, ...JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) }))

const MiB = (bytes) => (bytes / 1048576).toFixed(1)
const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)]
}

const kinds = new Map()
for (const run of runs) {
  const kind =
    `n ${run.n}, ${run.members ? 'blind peer + members' : 'blind peer only'}` +
    (run.ecores ? ', E-cores' : '') +
    (run.delay ? `, relay +${run.delay} ms` : '')
  if (!kinds.has(kind)) kinds.set(kind, [])
  kinds.get(kind).push(run)
}

const rows = [
  ['checks passed', (r) => r.checks.filter((c) => c.ok).length + '/' + r.checks.length, false],
  ['link, ms', (r) => r.steps.link.ms],
  ['link, peak footprint MiB', (r) => +MiB(r.steps.link.time['peak memory footprint'])],
  ['link, HTTP requests', (r) => r.steps.link.traffic.requests],
  ['prekey taken by Ana, ms', (r) => r.steps.prekey.ana],
  ['cold start to open, ms', (r) => r.steps.page.opened],
  ['newest 50, ms', (r) => r.steps.page.ms],
  ['newest 50, blocks read', (r) => r.steps.page.blocks],
  ['newest 50, HTTP requests', (r) => r.steps.page.traffic.requests],
  ['newest 50, bytes down', (r) => r.steps.page.traffic.received],
  ['photo 295,042 B, ms', (r) => r.steps.photo.took],
  ['Ana writes → watch opens, ms', (r) => r.steps.receive.ms],
  ['watch text → blind peer holds it, ms', (r) => r.steps.send.held],
  ['watch text → Ana lists it, ms', (r) => r.steps.send.ms],
  ['watch text → Ana opens it, ms', (r) => r.steps.send.opened ?? r.steps.send.ms],
  ['watch voice → Ana lists it, ms', (r) => r.steps.voice.ms],
  ['watch alone, peak footprint MiB', (r) => +MiB(r.steps.alone.time['peak memory footprint'])],
  ['watch alone, max RSS MiB', (r) => +MiB(r.steps.alone.time['maximum resident set size'])],
  [
    'watch alone, CPU ms',
    (r) => Math.round((r.steps.alone.time.user + r.steps.alone.time.sys) * 1000)
  ],
  ['watch alone, HTTP requests', (r) => r.steps.alone.traffic.requests],
  [
    'watch alone, bytes up / down',
    (r) => r.steps.alone.traffic.sent + ' / ' + r.steps.alone.traffic.received,
    false
  ]
]

const head = ['', ...[...kinds.keys()].map((kind) => kind + ' (' + kinds.get(kind).length + ')')]
console.log('| ' + head.join(' | ') + ' |')
console.log('| ' + head.map(() => '---').join(' | ') + ' |')
for (const [label, fn, numeric = true] of rows) {
  const cells = [...kinds.values()].map((list) => {
    const values = list.map(fn)
    return numeric
      ? String(median(values)) +
          (list.length > 1 ? ' (' + Math.min(...values) + '–' + Math.max(...values) + ')' : '')
      : values.join(', ')
  })
  console.log('| ' + [label, ...cells].join(' | ') + ' |')
}
