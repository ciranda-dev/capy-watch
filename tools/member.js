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
    if (view.state === 'added') written(ana, room, root).catch((err) => console.error(err))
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

async function written(ana, room, root) {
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

  const { messages, roomSettings, ballots } = ana.account
  const pinned = await ana.account.addMessage(room, 'The review moved to 15:00', { at: Date.now() })
  await messages.pin(room, pinned, true)
  await messages.setReaction(room, pinned, '👍', true)
  const typo = await ana.account.addMessage(room, 'See you at 3 at the caffe', { at: Date.now() })
  await messages.editMessage(room, typo, 'See you at 3 at the café')
  await ballots.addRoomPoll(room, { question: 'Lunch after?', options: ['Pizza', 'Sushi', 'Salad'] })
  const agenda = path.join(root, 'Agenda.pdf')
  await fs.promises.writeFile(agenda, '%PDF-1.4\n'.padEnd(48 * 1024, ' '))
  await ana.account.addFiles(room, { text: 'The agenda', files: [await ana.account.addFilePath(room, agenda)] })
  await ana.account.renameRoom(room, 'Design team')
  await roomSettings.setRoomPhoto(room, fs.readFileSync(path.join(fixtures, 'room.webp')))
  await until(() => synced(ana), 'Ana on the blind peer')
  console.log('pinned, edited, reacted, asked, sent a file, renamed the room and gave it a picture')
}
