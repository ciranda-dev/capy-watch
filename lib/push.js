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
const { verify, signable } = require('capy-worker/lib/identity')
const { isMessage } = require('./room')

const [NS_BLINDING] = crypto.namespace('blind-push', 1)

function topics(state) {
  return state.rooms.map((room) => ({ roomId: room.id, topic: topicOf(keyOf(state, room)) }))
}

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
    const found = { roomId: room.id, room: room.shownName ?? room.name, author: null, text: null }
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
  const roomHex = b4a.toString(room.key, 'hex')
  if (!person || !isMessage(roomHex, block, person.identity)) return null
  if (refused(room, roomHex, writer, person, block.value)) return null

  const boxes = openExtra(extra)
  if (!boxes || boxes.index !== index) return null
  const secret = secretIn(boxes, room.mine.prekeys)
  if (!secret) return null
  const aad = `capy/box\n${b4a.toString(room.key, 'hex')}\n${block.value.id}`
  const content = openBox(block.value.box, secret, aad)
  if (!content || typeof content.text !== 'string') return null
  return { author: person.name, text: content.text }
}

// banned, muted or gone, or a device the account removed, as the app last read the room
function refused({ refused }, roomHex, writer, person, value) {
  if (!refused) return false
  const id = b4a.toString(person.identity, 'hex')
  if (refused.people.includes(id) || refused.writers.includes(b4a.toString(writer.key, 'hex'))) {
    return true
  }
  const lineages = refused.lineages.filter((one) => one.key === id).map((one) => one.lineage)
  if (lineages.length === 0) return false
  const signed = signable.sealed(roomHex, value.id, value.info || {}, value.box)
  return verify(value.proof, signed, lineages) === null
}

function keyOf(state, room) {
  return pushKey(room.encryptionKey, b4a.toString(state.identity, 'hex'), 'watch')
}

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

// a core never stored has only its key and manifest, so the proof must carry the whole tree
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
