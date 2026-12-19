// The other side of a simulator run, on this Mac: a hyperdht testnet with a blind peer, the relay
// the app reaches over HTTP (port 49443, what a Debug build names), and Ana's device with a room
// and a message. Type the code the watch shows ("4821 QK7M3X"): Ana links the watch and accepts,
// then writes a message, a photo and a voice message the watch can open. Launch the app with
// `-blindPeers <the key printed>`.
//
//   node tools/member.js [port]
const os = require('os')
const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { startNet, device, synced, until } = require('../test/helpers/net')

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

async function main() {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'capy-watch-member-'))
  const net = await startNet(root, { port: Number(process.argv[2]) || 49443 })
  const ana = await device(net, 'ana')
  await ana.session.create({ name: 'Ana', look: 1 })
  const room = await ana.account.addRoom('Design', { at: Date.now() })
  await ana.account.addMessage(room, 'Before the watch', { at: Date.now() })
  await until(() => synced(ana), 'Ana on the blind peer')
  console.log('relay', net.relay)
  console.log('blind peer', net.blindPeer)

  ana.session.on('watch-link', (view) => {
    console.log('link', view.state)
    if (view.state === 'asking') ana.account.answerWatchLink(true)
    if (view.state === 'added') written(ana, room).catch((err) => console.error(err))
  })

  const input = readline.createInterface({ input: process.stdin })
  input.on('line', (line) => {
    const [nameplate, secret] = line.trim().split(/\s+/)
    if (nameplate && secret) ana.account.createWatchLink({ nameplate, secret })
  })

  const close = async () => {
    await ana.close()
    await net.close()
    await fs.promises.rm(root, { recursive: true, force: true })
    process.exit(0)
  }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}

// Once the watch's prekey is in the room, a message, a photo and a voice message wrapped to it too
async function written(ana, room) {
  const base = ana.account._room(room).base
  const prekeys = async () => (await base.view.find('@capy/prekeys', {}).toArray()).length
  await until(async () => (await prekeys()) > 1, 'its prekey', 120000)
  await ana.account.addMessage(room, 'After the link', { at: Date.now() })
  const fixtures = path.join(__dirname, '..', 'vectors', 'fixtures')
  const photo = await ana.account.addFilePath(room, path.join(fixtures, 'photo.jpg'))
  await ana.account.addFiles(room, { text: 'The board', files: [photo] })
  const clip = await ana.account.startClip(room, { kind: 'voice' })
  for (const piece of require(path.join(fixtures, 'voice-desktop.json')).pieces) {
    await ana.account.addClipChunk(room, clip, Buffer.from(piece, 'base64'))
  }
  const { duration, waveform } = require(path.join(fixtures, 'voice-watch.meta.json'))
  await ana.account.endClip(room, clip, { duration, waveform })
  await until(() => synced(ana), 'Ana on the blind peer')
  console.log('wrote a message, a photo and a voice message for the watch')
}
