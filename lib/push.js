const b4a = require('b4a')
const c = require('compact-encoding')
const crypto = require('hypercore-crypto')
const sodium = require('sodium-universal')
const Autobase = require('autobase')
const blindPush = require('blind-push')
const remote = require('hypercore/lib/fully-remote-proof')
const Verifier = require('hypercore/lib/verifier')
const Dispatch = require('capy-worker/spec/dispatch')
const { pushKey, topicOf } = require('capy-worker/lib/push')
const { openExtra, secretIn } = require('capy-worker/lib/watchpush')
const { open: openBox } = require('capy-worker/lib/shred')
const { isMessage } = require('./room')

// A watch's push, opened on the watch alone (capy-worker's docs/watch-push.md): the room found by
// the push's topic, the blind-push box opened with that topic's key, the proof checked against a
// writer of the room before anything in it is read, the block decoded as Autobase stores it, the
// record checked as a message signed by that writer's person, and its text opened with the copy of
// its secret sealed to one of this watch's prekeys. What it can't open says only which room it is
// for.

const [NS_BLINDING] = crypto.namespace('blind-push', 1)

// Every room's push topic for this watch, hex, as the gateway registers them
function topics(state) {
  return state.rooms.map((room) => ({ roomId: room.id, topic: topicOf(keyOf(state, room)) }))
}

// { roomId, room, author, text }: text null when the push carries no message this watch opens;
// null when the push is for none of its rooms
async function open(state, base64) {
  let push = null
  try {
    push = blindPush.decode(b4a.from(base64, 'base64'))
  } catch {
    return null
  }
  for (const room of state.rooms) {
    const key = keyOf(state, room)
    if (topicOf(key) !== b4a.toString(push.discoveryKey, 'hex')) continue
    const found = { roomId: room.id, room: room.name, author: null, text: null }
    // a push that doesn't verify or open still says its room
    const message = await messageIn(room, unseal(key, push.payload)).catch(() => null)
    return message ? { ...found, ...message } : found
  }
  return null
}

async function messageIn(room, sealed) {
  if (!sealed) return null
  const { proof, extra } = sealed
  const { discoveryKey, proof: data } = remote.decode(proof)
  const writer = room.writers.find((w) => b4a.equals(crypto.discoveryKey(w.key), discoveryKey))
  if (!writer || !data.manifest || !data.block) return null
  if (!b4a.equals(Verifier.manifestHash(data.manifest), writer.key)) return null
  const checked = await remote.verify(storageOf(writer.key, data.manifest), proof)
  if (!checked) return null

  const { index, value } = checked.block
  let block = null
  try {
    const raw = await Autobase.decodeValue(value, {
      autobase: room.key,
      encryptionKey: room.encryptionKey,
      key: writer.key,
      manifest: data.manifest,
      index
    })
    block = Dispatch.decode(raw)
  } catch {
    return null
  }
  const person = room.members[writer.member]
  if (!person || !isMessage(b4a.toString(room.key, 'hex'), block, person.identity)) return null

  const boxes = openExtra(extra)
  if (!boxes || boxes.index !== index) return null
  const secret = secretIn(boxes, room.mine.prekeys)
  if (!secret) return null
  const aad = `capy/box\n${b4a.toString(room.key, 'hex')}\n${block.value.id}`
  const content = openBox(block.value.box, secret, aad)
  if (!content || typeof content.text !== 'string') return null
  return { author: person.name, text: content.text }
}

function keyOf(state, room) {
  return pushKey(room.encryptionKey, b4a.toString(state.identity, 'hex'), 'watch')
}

// blind-push's box, opened with the blinding key of the push key: { proof, extra } or null
function unseal(key, payload) {
  const blinding = b4a.alloc(sodium.crypto_secretbox_KEYBYTES)
  sodium.crypto_generichash(blinding, b4a.concat([NS_BLINDING, key]))
  const nonce = payload.subarray(0, sodium.crypto_secretbox_NONCEBYTES)
  const box = payload.subarray(nonce.byteLength)
  if (box.byteLength < sodium.crypto_secretbox_MACBYTES) return null
  const plain = b4a.alloc(box.byteLength - sodium.crypto_secretbox_MACBYTES)
  if (!sodium.crypto_secretbox_open_easy(plain, box, nonce, blinding)) return null
  try {
    const state = { start: 0, end: plain.byteLength, buffer: plain }
    const proof = c.buffer.decode(state)
    const flags = c.uint.decode(state)
    return { proof, extra: flags & 1 ? c.buffer.decode(state) : null }
  } catch {
    return null
  }
}

// What hypercore's fully remote proof reads of a core it has never stored: its key and manifest,
// with no head, so the proof must carry the whole tree up to the length it signs
function storageOf(key, manifest) {
  const reader = {
    getAuth: () => Promise.resolve({ key, manifest }),
    getHead: () => Promise.resolve(null),
    getUserData: () => Promise.resolve(null),
    getTreeNode: () => Promise.resolve(null),
    tryFlush() {}
  }
  return { resumeCore: () => Promise.resolve({ read: () => reader }) }
}

module.exports = { open, topics }
