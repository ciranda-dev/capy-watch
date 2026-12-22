const path = require('path')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const state = require('../lib/state')
const { open } = require('../lib/push')
const { gatewaysOf, orgOf } = require('../lib/gateways')

const [storage] = Bare.argv

let pending = ''
Bare.IPC.on('data', async (chunk) => {
  pending += b4a.toString(chunk)
  const end = pending.indexOf('\n')
  if (end === -1) return
  const push = pending.slice(0, end)
  pending = pending.slice(end + 1)
  // unreadable is not linked: Swift waits for a reply line
  const kept = await state.read(path.join(storage, 'watch.json')).catch(() => null)
  const shown = kept && (await open(kept, push).catch(() => null))
  if (shown) {
    const room = kept.rooms.find((room) => room.id === shown.roomId)
    // the push is shown either way: a map that can't be read is said, and names no organization
    Object.assign(shown, await org(room).catch((err) => ({ org: null, orgError: err.message })))
  }
  Bare.IPC.write(JSON.stringify(shown ?? null) + '\n')
})

async function org(room) {
  const kept = await state.read(path.join(storage, 'gateways.json'))
  if (!kept) return { org: null }
  return { org: orgOf(gatewaysOf(kept), b4a.toString(crypto.discoveryKey(room.key), 'hex')) }
}
