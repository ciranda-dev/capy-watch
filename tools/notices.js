const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const Bundle = require('bare-bundle')

const ROOT = path.join(__dirname, '..')
const OUT = path.join(ROOT, 'app', 'Watch', 'Notices.txt')
const BUNDLES = ['app/worklet.bundle', 'app/notification.bundle']
const LICENSE = /^(licen[cs]e|copying|notice|patents|apache|mit)/i
const CODE = /\.(c?js|mjs|ts|json)$/i

function packagesOf(file) {
  const bundle = Bundle.from(fs.readFileSync(path.join(ROOT, file)))
  const dirs = new Set()
  for (const key of bundle.keys()) {
    const first = key.indexOf('/node_modules/')
    const at = key.lastIndexOf('/node_modules/')
    if (at === -1) continue
    const rest = key.slice(at + 14).split('/')
    // from this tree's node_modules, wherever a link to it took the bundle's paths
    const name = rest.slice(0, rest[0].startsWith('@') ? 2 : 1)
    dirs.add(path.join(ROOT, key.slice(first, at + 14), ...name))
  }
  return dirs
}

function filesIn(dir) {
  if (!fs.existsSync(dir)) return []
  const files = []
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name)
    if (/^licenses$/i.test(name) && fs.statSync(file).isDirectory()) files.push(...filesIn(file))
    else if (LICENSE.test(name) && !CODE.test(name) && fs.statSync(file).isFile()) {
      files.push(fs.readFileSync(file, 'utf8'))
    }
  }
  return files
}

function notices() {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const project = fs.readFileSync(path.join(ROOT, 'app', 'project.yml'), 'utf8')
  // the source offer in Settings names the app's version, this one package.json's
  if (!project.includes('MARKETING_VERSION: "' + app.version + '"')) {
    throw new Error('app/project.yml MARKETING_VERSION is not package.json version ' + app.version)
  }
  const native = JSON.parse(fs.readFileSync(path.join(ROOT, 'notices', 'native.json'), 'utf8'))
  const texts = new Map()
  const textOf = (text) => {
    const clean = text.replace(/\r\n/g, '\n').trim()
    const id = crypto.createHash('sha256').update(clean).digest('hex').slice(0, 12)
    texts.set(id, clean)
    return id
  }
  const lines = [
    'Open-source software in Capy for Apple Watch ' + app.version,
    '',
    'Capy for Apple Watch is open-source software under the ' + app.license + '. The source code of this version is at',
    'https://github.com/ciranda-dev/capy-watch/releases/tag/v' + app.version + '.',
    '',
    'Native code',
    ''
  ]
  for (const lib of native.libraries) {
    const dir = path.join(ROOT, 'notices', 'native', lib.id)
    const ids = filesIn(dir).map(textOf)
    if (ids.length === 0) throw new Error('No license file for ' + lib.name + ' in notices/native/' + lib.id)
    lines.push(lib.name + ', ' + lib.by + ', ' + lib.license + ': ' + lib.in + ' [' + ids.join(', ') + ']')
  }
  for (const font of native.fonts) {
    const id = textOf(fs.readFileSync(path.join(ROOT, font.file), 'utf8'))
    lines.push(font.name + ' (font), ' + font.license + ' [' + id + ']')
  }
  lines.push('', 'JavaScript modules in the worklets', '')
  const dirs = new Set(BUNDLES.flatMap((file) => [...packagesOf(file)]))
  const modules = [...dirs].map((dir) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    let ids = filesIn(dir).map(textOf)
    if (ids.length === 0) ids = filesIn(path.join(ROOT, 'notices', 'npm', pkg.name)).map(textOf)
    if (ids.length === 0) throw new Error('No license file for ' + pkg.name + ': add one to notices/npm/' + pkg.name)
    return pkg.name + ' ' + pkg.version + ', ' + (pkg.license || 'no license declared') + ' [' + ids.join(', ') + ']'
  })
  lines.push(...[...new Set(modules)].sort())
  lines.push('', 'License texts')
  for (const [id, text] of [...texts].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    lines.push('', '[' + id + ']', '', text)
  }
  return lines.join('\n') + '\n'
}

const text = notices()
if (process.argv.includes('--check')) {
  if (!fs.existsSync(OUT) || fs.readFileSync(OUT, 'utf8') !== text) {
    console.error('app/Watch/Notices.txt is not what the bundles hold: run npm run notices')
    process.exit(1)
  }
} else {
  fs.writeFileSync(OUT, text)
}
