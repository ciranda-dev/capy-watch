const b4a = require('b4a')
const c = require('compact-encoding')
const crypto = require('hypercore-crypto')
const IdentityKey = require('keet-identity-key')
const sodium = require('sodium-universal')
const { LinkChannel, MAX_MESSAGES } = require('capy-worker/lib/watchchannel')
const { Spake2, passwordScalar, aadOf, noisePsk, ALPHABET } = require('capy-worker/lib/spake2')
const { verifyDevice, signable } = require('capy-worker/lib/identity')
const {
  encodings,
  TYPE,
  Gather,
  payloadOf,
  readPayload,
  partsOf,
  handshakeOf,
  transportOf,
  HISTORY_PARTS
} = require('capy-worker/lib/watchlink')

const HISTORY_WAIT = 20 * 1000

function newCode() {
  const [low, high] = crypto.randomBytes(2)
  const digits = (low | (high << 8)) % 10000
  const secret = [...crypto.randomBytes(6)].map((byte) => ALPHABET[byte & 31]).join('')
  return { nameplate: String(digits).padStart(4, '0'), secret: secret.toUpperCase() }
}

async function link(
  swarm,
  { nameplate, secret },
  {
    device,
    account,
    identity = null,
    writerFor,
    platform = 'watchos',
    historyFor = () => '',
    mailbox = linkChannel(swarm),
    onstate = noop,
    onadded = noop
  }
) {
  const result = {
    welcome: null,
    asked: null,
    writers: null,
    statuses: null,
    heads: null,
    given: []
  }
  let history = null
  let quiet = null
  // a device that goes quiet once the watch is added holds the link no longer
  const hush = () => {
    clearTimeout(quiet)
    quiet = setTimeout(() => mailbox.close().catch(noop), HISTORY_WAIT)
  }
  try {
    await mailbox.dial(nameplate)
    onstate('dialed')
    const w = await passwordScalar(secret, nameplate)
    const spake = new Spake2('A', w, { aad: aadOf(nameplate) })
    sodium.sodium_memzero(w)
    await mailbox.post('pake', spake.start())
    let after = 0
    let hs = null
    let transport = null
    const gather = new Gather()
    for (;;) {
      const { messages } = await mailbox.poll(after)
      for (const { n, kind, body } of messages) {
        after = n
        if (kind === 'pake') {
          await mailbox.post('confirm', spake.finish(body))
        } else if (kind === 'confirm') {
          const Ke = spake.verify(body)
          if (!Ke) {
            await mailbox.post('burn')
            return { ...result, wrong: true }
          }
          hs = handshakeOf(false, device, noisePsk(Ke), nameplate)
          sodium.sodium_memzero(Ke)
          onstate('matched')
        } else if (hs) {
          const opened = readPayload(hs.recv(body))
          if (opened.type === TYPE.open) {
            const hello = { platform, device: device.publicKey, writer: account }
            await mailbox.post(
              'noise',
              hs.send(payloadOf(TYPE.hello, c.encode(encodings.hello, hello)))
            )
            continue
          }
          result.asked = c.decode(encodings.asked, opened.body)
          transport = transportOf(hs)
          hs = null
          onstate('asked', result.asked)
        } else if (transport) {
          const message = gather.add(transport.receive.decrypt(body))
          if (!message) continue
          if (message.type === TYPE.refuse) {
            await mailbox.post('done')
            return { ...result, refused: c.decode(encodings.refuse, message.body).why }
          }
          if (message.type === TYPE.welcome) {
            result.welcome = c.decode(encodings.welcome, message.body)
            // linked again: nothing is signed for another account's rooms
            if (identity && !b4a.equals(result.welcome.identity, identity)) {
              throw new Error('The link was with another account')
            }
            onstate('welcome', result.welcome.rooms.length)
            result.writers = await joinsOf(result.welcome, device, writerFor)
            const list = result.writers.map(({ room, key, proof }) => ({ room, key, proof }))
            // the capy-worker bundled here may predate the history: then only the joins
            if (encodings.writers) {
              history = { parts: HISTORY_PARTS, rooms: asksOf(result.welcome, historyFor) }
            }
            const body = history
              ? c.encode(encodings.writers, { joins: list, history })
              : c.encode(encodings.joins, list)
            for (const part of partsOf(TYPE.writers, body)) {
              await mailbox.post('noise', transport.send.encrypt(part))
            }
            onstate('adding', list.length)
          }
          if (message.type === TYPE.added) {
            const { statuses, heads } = c.decode(encodings.added, message.body)
            result.statuses = statuses
            result.heads = heads
            onadded(result)
            // the keys of what came before the link follow, then the device's done
            if (history?.rooms.length > 0) {
              hush()
              continue
            }
            await mailbox.post('done')
            return result
          }
          if (message.type === TYPE.keys) {
            result.given.push(c.decode(encodings.keys, message.body))
            hush()
          }
        }
      }
    }
  } catch (err) {
    // added already: it keeps what came of its history, and asks the rest at its next link
    if (result.statuses) return result
    if (err.code !== 'gone') throw err
    return { ...result, gone: err.state }
  } finally {
    clearTimeout(quiet)
    await mailbox.close()
  }
}

async function joinsOf(welcome, device, writerFor) {
  if (!verifyDevice(welcome.lineage, welcome.identity, device.publicKey)) {
    throw new Error('The lineage doesn’t attest this watch')
  }
  const writers = []
  for (let room = 0; room < welcome.rooms.length; room++) {
    const one = welcome.rooms[room]
    const key = await writerFor(one, room)
    const join = signable.join(b4a.toString(one.topic, 'hex'), { writer: key })
    writers.push({
      room,
      key,
      proof: IdentityKey.attestData(b4a.from(join), device, welcome.lineage)
    })
  }
  return writers
}

// each room it has no whole history of, from the message its last link got to
function asksOf(welcome, historyFor) {
  const rooms = []
  welcome.rooms.forEach((one, room) => {
    const before = historyFor(one)
    if (before !== null) rooms.push({ room, before })
  })
  return rooms
}

// the keys of a room's history come in parts of their own, past the link's other messages
function linkChannel(swarm) {
  return new LinkChannel(swarm, { maxMessages: MAX_MESSAGES + HISTORY_PARTS })
}

function noop() {}

module.exports = { link, newCode, linkChannel }
