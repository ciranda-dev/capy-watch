const test = require('brittle')
const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const Watch = require('..')
const { startNet, device, synced, until } = require('./helpers/net')

const fetch = globalThis.fetch || require('bare-fetch')
const SLOW = { timeout: 300000 }
const hex = (key) => b4a.toString(key, 'hex')

test(
  'should read and respect what the room’s people write besides messages, and write it too',
  SLOW,
  async (t) => {
    const root = await t.tmp()
    const net = await startNet(root)
    t.teardown(() => net.close(), { order: Infinity })
    const [ana, bruno, carla] = await Promise.all(
      ['ana', 'bruno', 'carla'].map((n) => device(net, n))
    )
    for (const person of [ana, bruno, carla]) t.teardown(() => person.close())
    await ana.session.create({ name: 'Ana', look: 1 })
    await bruno.session.create({ name: 'Bruno', look: 3 })
    await carla.session.create({ name: 'Carla', look: 2 })
    const roomId = await ana.account.addRoom('Design', { at: Date.now() })
    const [{ invite }] = await ana.account.getRooms()
    await bruno.account.joinRoom(invite)
    const carlaRoom = await carla.account.joinRoom(invite)

    const watch = new Watch(path.join(root, 'watch'), {
      relay: net.relay,
      fetch,
      blindPeers: [net.blindPeer],
      members: false
    })
    t.teardown(() => watch.close())
    await watch.ready()
    const { code, done } = watch.startLink()
    bruno.session.on('watch-link', (view) => {
      if (view.state === 'asking') bruno.account.answerWatchLink(true)
    })
    bruno.account.createWatchLink(code)
    t.alike((await done).statuses, [0], 'linked through Bruno')
    const room = [...watch.rooms.values()][0]
    const writer = room.writer.key
    for (const [person, id] of [
      [ana, roomId],
      [carla, carlaRoom]
    ]) {
      const base = person.account._room(id).base
      await until(
        () => base.view.get('@capy/prekeys', { writer }),
        person.name + ' takes its prekey'
      )
    }
    const anaRoom = ana.account._room(roomId)
    const carlaKey = hex(carla.account.identity.key)

    const pinned = await ana.account.addMessage(roomId, 'Pin me', { at: Date.now() })
    await ana.account.messages.pin(roomId, pinned, true)
    const typo = await ana.account.addMessage(roomId, 'Typo', { at: Date.now() })
    await ana.account.messages.editMessage(roomId, typo, 'Fixed')
    await ana.account.renameRoom(roomId, 'Design team')
    const picture = fs.readFileSync(path.join(__dirname, '..', 'vectors', 'fixtures', 'room.webp'))
    await ana.account.roomSettings.setRoomPhoto(roomId, picture)
    const poll = await ana.account.ballots.addRoomPoll(roomId, {
      question: 'Lunch?',
      options: ['Pizza', 'Sushi']
    })
    const notes = path.join(root, 'notes.pdf')
    await fs.promises.writeFile(notes, b4a.alloc(2048, 1))
    await ana.account.addFiles(roomId, {
      text: 'the notes',
      files: [await ana.account.addFilePath(roomId, notes)]
    })
    await carla.account.addMessage(carlaRoom, 'Carla before her mute', { at: Date.now() })
    await carla.account.messages.setReaction(carlaRoom, pinned, '🎉', true)
    await until(
      async () =>
        (await anaRoom.getMessages({ limit: 20 })).some((m) => m.text === 'Carla before her mute'),
      'Ana has hers'
    )
    await ana.account.members.setMuted(roomId, carlaKey, true)
    await ana.account.messages.setReaction(roomId, pinned, '👍', true)
    for (const person of [ana, carla]) {
      await until(() => synced(person), person.name + ' on the blind peer')
    }

    let page = null
    await until(
      async () =>
        (page = await room.page()).some(
          (m) => m.id === pinned && room.view(m).reactions.length === 2
        ),
      'the watch reads them'
    )
    const view = (id) => room.view(page.find((m) => m.id === id))
    t.is(view(typo).text, 'Fixed', 'the edit’s text')
    t.ok(view(typo).edited, 'said as edited')
    t.ok(view(pinned).pinned > 0, 'pinned')
    t.alike(
      view(pinned).reactions,
      [
        { emoji: '🎉', count: 1, mine: false },
        { emoji: '👍', count: 1, mine: false }
      ],
      'both reactions, the one before her mute too'
    )
    t.absent(
      page.some((m) => m.text === 'Carla before her mute'),
      'her messages purged with her mute, as apply does'
    )
    t.is(room.shownName, 'Design team', 'renamed')
    t.alike(room.photo, picture, 'its picture')
    t.alike(
      room.lines().map((l) => l.kind),
      ['renamed', 'pictured']
    )
    const asked = view(poll).poll
    t.is(asked.question, 'Lunch?')
    t.alike(asked.options, ['Pizza', 'Sushi'])
    t.ok(asked.mayVote, 'Bruno may vote')
    const file = page.find((m) => m.text === 'the notes').files[0]
    t.alike(
      [file.name, file.size],
      ['notes.pdf', 2048],
      'a file that is not a photo, by its name and size'
    )
    t.is(file.type, 'application/pdf')

    t.ok((await watch.write(room.id, (r) => r.react(pinned, '❤️', true))).held)
    t.ok((await watch.write(room.id, (r) => r.vote(poll, [1]))).held)
    const { id: mine } = await watch.send(room.id, 'From the watch, with a typo')
    t.ok((await watch.write(room.id, (r) => r.edit(mine, 'From the watch'))).held)
    await t.exception(
      room.edit(typo, 'Not his'),
      /Only its author/,
      'only its author edits a message'
    )
    t.alike(room.view(room.messages.get(pinned)).reactions[2], {
      emoji: '❤️',
      count: 1,
      mine: true
    })
    t.alike(room._poll(room.messages.get(poll)).mine, [1], 'its vote')

    await until(
      async () => (await anaRoom.getMessage(mine))?.text === 'From the watch',
      'Ana reads its edit'
    )
    t.ok((await anaRoom.getMessage(mine)).edited, 'and shows it edited')
    const brunoKey = hex(bruno.account.identity.key)
    await until(
      async () =>
        (await anaRoom.messages.getReactions()).some(
          (r) => r.emoji === '❤️' && hex(r.key) === brunoKey
        ),
      'Ana has its reaction'
    )
    await until(
      async () =>
        (await anaRoom.votes.getVotes('poll/' + poll)).some((v) => hex(v.key) === brunoKey),
      'Ana counts its vote'
    )

    t.is(room.standing, 'in')
    await ana.account.members.setBanned(roomId, brunoKey, true)
    await until(() => synced(ana), 'Ana on the blind peer')
    await until(
      async () => (await room.page()) && room.standing === 'removed',
      'the watch hears it was removed'
    )
    await t.exception(room.send('Still here?'), /no longer in/, 'and writes nothing more')

    await watch.close()
    const again = new Watch(path.join(root, 'watch'), { relay: net.relay, fetch, members: false })
    t.teardown(() => again.close())
    await again.ready()
    const kept = [...again.rooms.values()][0]
    t.is(kept.shownName, 'Design team', 'what it read is kept: a start reads only what came since')
    t.is(kept.standing, 'removed')
  }
)
