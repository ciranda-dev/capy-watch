const path = require('path')
const b4a = require('b4a')
const state = require('../lib/state')
const { open } = require('../lib/push')

// The notification extension's worklet: one push, opened on the watch with what the app's
// worklet keeps (Bare.argv: that folder, in the App Group's container). Swift writes the push's
// payload (base64) and a newline; the reply is one line of JSON, { roomId, room, author, text }
// or null for a push of no room of this watch.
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
