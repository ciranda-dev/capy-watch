const path = require('path')
const b4a = require('b4a')
const state = require('../lib/state')
const { open } = require('../lib/push')

const [storage] = Bare.argv

let pending = ''
Bare.IPC.on('data', async (chunk) => {
  pending += b4a.toString(chunk)
  const end = pending.indexOf('\n')
  if (end === -1) return
  // unreadable is not linked: Swift waits for a reply line
  const kept = await state.read(path.join(storage, 'watch.json')).catch(() => null)
  const shown = kept && (await open(kept, pending.slice(0, end)).catch(() => null))
  Bare.IPC.write(JSON.stringify(shown ?? null) + '\n')
})
