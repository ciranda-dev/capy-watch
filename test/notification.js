const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')
const b4a = require('b4a')
require('../lib/push') // loaded as the runtime is, before Bare is stubbed below

test('should answer a push even when watch.json can’t be read', async (t) => {
  const storage = await t.tmp()
  fs.writeFileSync(path.join(storage, 'watch.json'), 'not json')
  const ipc = new EventEmitter()
  const replies = []
  ipc.write = (line) => replies.push(line)
  stubBare(t, storage, ipc)
  require('../app/notification')
  ipc.emit('data', b4a.from('AAAA\n'))
  const start = Date.now()
  while (replies.length === 0 && Date.now() - start < 2000) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  t.alike(replies, ['null\n'], 'no room it can say')
})

// What bare-kit gives the extension's worklet: Bare.argv (its folder first) and Bare.IPC
function stubBare(t, storage, ipc) {
  if (!globalThis.Bare) {
    globalThis.Bare = { argv: [storage], IPC: ipc }
    t.teardown(() => delete globalThis.Bare)
    return
  }
  const { argv, IPC } = Bare
  const first = argv[0]
  argv[0] = storage
  Bare.IPC = ipc
  t.teardown(() => {
    argv[0] = first
    Bare.IPC = IPC
  })
}
