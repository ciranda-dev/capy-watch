const test = require('brittle')
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')
const { performance } = require('perf_hooks')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const state = require('../lib/state')
const vectors = require('../vectors/watch-push.json')
require('../lib/push') // loaded as the runtime is, before Bare is stubbed below

const ipc = new EventEmitter()
const replies = []
ipc.write = (line) => replies.push(line)

async function answer(push) {
  replies.length = 0
  ipc.emit('data', b4a.from(push + '\n'))
  const start = performance.now()
  while (replies.length === 0 && performance.now() - start < 5000) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return JSON.parse(replies[0])
}

test('should answer a push even when watch.json can’t be read, and with its room’s organization once the iPhone named it', async (t) => {
  const storage = await t.tmp()
  fs.writeFileSync(path.join(storage, 'watch.json'), 'not json')
  t.teardown(stubBare(storage, ipc))
  require('../app/notification')
  t.is(await answer('AAAA'), null, 'no room it can say')

  const { room, watchOwner, rows } = vectors.pushes
  const key = b4a.from(room.bootstrap, 'hex')
  await state.write(path.join(storage, 'watch.json'), {
    identity: b4a.from(watchOwner, 'hex'),
    rooms: [
      {
        id: 'room',
        name: 'Ana and Bo',
        key,
        encryptionKey: b4a.from(room.encryptionKey, 'hex'),
        members: [],
        writers: [],
        mine: { prekeys: [] }
      }
    ]
  })
  const [{ base64 }] = rows
  t.alike(
    await answer(base64),
    { roomId: 'room', room: 'Ana and Bo', author: null, text: null, org: null },
    'no map yet'
  )

  const gateways = path.join(storage, 'gateways.json')
  await state.write(gateways, {
    orgs: [],
    others: [{ id: 'acme', name: 'Acme', rooms: [b4a.toString(crypto.discoveryKey(key), 'hex')] }]
  })
  t.alike((await answer(base64)).org, { id: 'acme', name: 'Acme', host: null })

  const topic = b4a.toString(crypto.discoveryKey(key), 'hex')
  await state.write(gateways, {
    orgs: [],
    others: [{ id: 'beta', name: 'Beta Studio', rooms: [topic], hosts: { [topic]: 'Acme' } }]
  })
  t.alike(
    (await answer(base64)).org,
    { id: 'beta', name: 'Beta Studio', host: 'Acme' },
    'a shared room: its host’s name'
  )

  fs.writeFileSync(gateways, 'not json')
  const unread = await answer(base64)
  t.is(unread.org, null, 'a map it can’t read names none')
  t.ok(unread.orgError, 'and says so, for the log')
})

function stubBare(storage, ipc) {
  if (!globalThis.Bare) {
    globalThis.Bare = { argv: [storage], IPC: ipc }
    return () => delete globalThis.Bare
  }
  const { argv, IPC } = Bare
  const first = argv[0]
  argv[0] = storage
  Bare.IPC = ipc
  return () => {
    argv[0] = first
    Bare.IPC = IPC
  }
}
