const test = require('brittle')
const b4a = require('b4a')
const c = require('compact-encoding')
const crypto = require('hypercore-crypto')
const sodium = require('sodium-universal')
const Autobase = require('autobase')
const Dispatch = require('capy-worker/spec/dispatch')
const remote = require('hypercore/lib/fully-remote-proof')
const blindPush = require('blind-push')
const { verify, signable } = require('capy-worker/lib/identity')
const { pushKey, topicOf } = require('capy-worker/lib/push')
const { open, topics } = require('../lib/push')
const vectors = require('../vectors/watch-push.json')

const { room, prekeys, watchOwner, rows } = vectors.pushes
const buf = (hex) => b4a.from(hex, 'hex')

test('opens each push the watch has the keys for, and says only the room for the others', async (t) => {
  const state = await stateOf()
  t.alike(topics(state), [{ roomId: 'room', topic: vectors.pushes.topic }])

  for (const row of rows) {
    const opened = await open(state, row.base64)
    if (row.blockKept) {
      t.alike(opened, { roomId: 'room', room: 'Ana and Bo', author: 'Ana', text: row.text })
    } else {
      t.alike(opened, { roomId: 'room', room: 'Ana and Bo', author: null, text: null })
    }
  }
})

test('opens no text whose writer, signer, prekey or box is not the room’s', async (t) => {
  const kept = rows.find((row) => row.blockKept).base64
  const unopened = { roomId: 'room', room: 'Ana and Bo', author: null, text: null }

  const stranger = await stateOf()
  stranger.rooms[0].members[0].identity = b4a.alloc(32, 7)
  t.alike(await open(stranger, kept), unopened, 'signed by someone else than the writer’s person')

  const unknown = await stateOf()
  unknown.rooms[0].writers = unknown.rooms[0].writers.slice(1)
  t.alike(await open(unknown, kept), unopened, 'from a writer the watch doesn’t know')

  const noPrekey = await stateOf()
  noPrekey.rooms[0].mine.prekeys = []
  t.alike(await open(noPrekey, kept), unopened, 'sealed to no prekey of this watch')

  const push = blindPush.decode(b4a.from(kept, 'base64'))
  push.payload[push.payload.byteLength - 1] ^= 1
  t.alike(
    await open(await stateOf(), b4a.toString(blindPush.encode(push), 'base64')),
    unopened,
    'a box changed on the way'
  )

  const other = await stateOf()
  other.identity = b4a.alloc(32, 9)
  t.is(await open(other, kept), null, 'a push for no room of this watch')
  t.is(await open(other, 'not base64 of a push'), null)
})

test('says a room by the name it was given since the link', async (t) => {
  const kept = rows.find((row) => row.blockKept).base64
  const state = await stateOf()
  state.rooms[0].shownName = 'Ana, Bo and Carla'
  t.is((await open(state, kept)).room, 'Ana, Bo and Carla')
})

test('opens no text of someone the room banned, muted or let go, nor from a removed device’s writer', async (t) => {
  const kept = rows.find((row) => row.blockKept).base64
  const unopened = { roomId: 'room', room: 'Ana and Bo', author: null, text: null }
  const banned = await stateOf()
  const ana = b4a.toString(banned.rooms[0].members[0].identity, 'hex')
  banned.rooms[0].refused = { people: [ana], lineages: [], writers: [] }
  t.alike(await open(banned, kept), unopened)
  const removed = await stateOf()
  removed.rooms[0].refused = { people: [], lineages: [], writers: room.writers }
  t.alike(await open(removed, kept), unopened)
  const others = await stateOf()
  others.rooms[0].refused = { people: ['00'.repeat(32)], lineages: [], writers: [] }
  t.is((await open(others, kept)).author, 'Ana', 'someone else refused takes nothing from hers')
})

async function stateOf() {
  const state = {
    identity: buf(watchOwner),
    rooms: [
      {
        id: 'room',
        name: 'Ana and Bo',
        key: buf(room.bootstrap),
        encryptionKey: buf(room.encryptionKey),
        members: [{ identity: await signerOf(rows[0]), name: 'Ana' }],
        writers: room.writers.map((key) => ({ key: buf(key), member: 0 })),
        mine: {
          prekeys: prekeys.map((p) => ({
            publicKey: buf(p.publicKey),
            secretKey: buf(p.secretKey)
          }))
        }
      }
    ]
  }
  const key = pushKey(state.rooms[0].encryptionKey, watchOwner, 'watch')
  if (topicOf(key) !== vectors.pushes.topic) throw new Error('the vectors are for another watch')
  return state
}

async function signerOf(row) {
  const push = blindPush.decode(b4a.from(row.base64, 'base64'))
  const [ns] = crypto.namespace('blind-push', 1)
  const blinding = b4a.alloc(32)
  sodium.crypto_generichash(blinding, b4a.concat([ns, buf(vectors.pushes.pushKey)]))
  const plain = b4a.alloc(push.payload.byteLength - 40)
  sodium.crypto_secretbox_open_easy(
    plain,
    push.payload.subarray(24),
    push.payload.subarray(0, 24),
    blinding
  )
  const { proof } = remote.decode(c.decode(c.buffer, plain))
  const value = await Autobase.decodeValue(proof.block.value, {
    autobase: buf(room.bootstrap),
    encryptionKey: buf(room.encryptionKey),
    key: buf(room.anaWriter.key),
    manifest: proof.manifest,
    index: proof.block.index
  })
  const { value: message } = Dispatch.decode(value)
  const signed = signable.sealed(room.bootstrap, message.id, message.info || {}, message.box)
  return buf(verify(message.proof, signed))
}
