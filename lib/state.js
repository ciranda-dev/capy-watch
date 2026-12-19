const fs = require('fs')
const b4a = require('b4a')

// What a watch keeps (watch.json, written whole, this user's only), JSON with every buffer as
// { hex }: read by the app's worklet and by the notification extension's

// null when there is none yet: not linked
async function read(file) {
  let text = null
  try {
    text = await fs.promises.readFile(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  return parse(text)
}

// A temporary file of its own renamed over it
async function write(file, state) {
  const tmp = file + '.' + Math.random().toString(16).slice(2) + '.tmp'
  await fs.promises.writeFile(tmp, JSON.stringify(serialize(state)), { mode: 0o600 })
  await fs.promises.rename(tmp, file)
}

function serialize(value) {
  if (b4a.isBuffer(value)) return { hex: b4a.toString(value, 'hex') }
  if (Array.isArray(value)) return value.map(serialize)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) out[key] = serialize(value[key])
    return out
  }
  return value
}

function parse(text) {
  return JSON.parse(text, (key, value) =>
    value &&
    typeof value === 'object' &&
    typeof value.hex === 'string' &&
    Object.keys(value).length === 1
      ? b4a.from(value.hex, 'hex')
      : value
  )
}

module.exports = { read, write }
