const b4a = require('b4a')
const c = require('compact-encoding')
const crypto = require('hypercore-crypto')
const IdentityKey = require('keet-identity-key')
const sodium = require('sodium-universal')
const { LinkChannel } = require('capy-worker/lib/watchchannel')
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
  transportOf
} = require('capy-worker/lib/watchlink')

// The watch's side of the link (capy-worker's watchlink.js is the words device's): the code it
// shows, SPAKE2 from its six characters, Noise XXpsk0 with its own device key as the static, then
// the welcome (the identity, the lineage the words made for this watch's key, the rooms) and a
// writer of its own for each room, signed by that lineage. The mailbox is a channel of the
// connection it dials through its relay to the words device (watchchannel.js), which announced the
// four digits' topic once the person typed them there.

// Four digits and six characters of Crockford's base32, as the watch shows them: { nameplate, secret }
function newCode() {
  const [low, high] = crypto.randomBytes(2)
  const digits = (low | (high << 8)) % 10000
  const secret = [...crypto.randomBytes(6)].map((byte) => ALPHABET[byte & 31]).join('')
  return { nameplate: String(digits).padStart(4, '0'), secret: secret.toUpperCase() }
}

// The whole link, once the person typed the code on the device that keeps the words: resolves with
// { welcome, asked, writers: [{ room, key }], statuses } once it ended (refused: { why }, wrong:
// true, gone: why the channel went: 'closed' once mailbox.close() stopped it). device: this
// watch's key pair (the handshake's static, which the lineage attests); account: its key in the
// account's list of devices; writerFor(room, index) gives the key of its writer in that room;
// onstate(state, data) hears where it stands: 'dialed' (the words device has the code), 'matched'
// (the code matched), 'asked' (the person is asked there: data is that device's { name, code }),
// 'welcome' (data: the rooms' count), 'adding' (its writers went: data, their count)
async function link(
  swarm,
  { nameplate, secret },
  {
    device,
    account,
    writerFor,
    platform = 'watchos',
    mailbox = new LinkChannel(swarm),
    onstate = noop
  }
) {
  const result = { welcome: null, asked: null, writers: null, statuses: null }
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
            onstate('welcome', result.welcome.rooms.length)
            result.writers = await joinsOf(result.welcome, device, writerFor)
            const list = result.writers.map(({ room, key, proof }) => ({ room, key, proof }))
            for (const part of partsOf(TYPE.writers, c.encode(encodings.joins, list))) {
              await mailbox.post('noise', transport.send.encrypt(part))
            }
            onstate('adding', list.length)
          }
          if (message.type === TYPE.added) {
            result.statuses = c.decode(encodings.added, message.body)
            await mailbox.post('done')
            return result
          }
        }
      }
    }
  } catch (err) {
    if (err.code !== 'gone') throw err
    return { ...result, gone: err.state }
  } finally {
    await mailbox.close()
  }
}

// A writer of its own for each room of the welcome, and its join, signed by the lineage over the
// room's topic (identity.signable.join)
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

function noop() {}

module.exports = { link, newCode }
