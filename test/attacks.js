const test = require('brittle')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const { Identity, generateWords, bootstrapFor, signable } = require('capy-worker/lib/identity')
const { editKeyId } = require('capy-worker/lib/shred')
const { Records } = require('../lib/records')

const ROOM = b4a.toString(crypto.randomBytes(32), 'hex')
const TOPIC = b4a.toString(crypto.randomBytes(32), 'hex')
const hex = (key) => b4a.toString(key, 'hex')

async function people() {
  const words = generateWords()
  const ana = await Identity.from(words)
  const device = crypto.keyPair()
  const lineage = await bootstrapFor(words, device.publicKey, [ana.lineage])
  const phone = new Identity(ana.key, device, lineage, ana.pairingSecret)
  const [bruno, carla] = await Promise.all(
    [generateWords(), generateWords()].map((w) => Identity.from(w))
  )
  const records = new Records(ROOM, TOPIC)
  const writers = {
    ana: hex(crypto.randomBytes(32)),
    bruno: hex(crypto.randomBytes(32)),
    carla: hex(crypto.randomBytes(32))
  }
  const take = (who, name, value, writer = writers[who.name]) =>
    records.take(name, value, writer, hex(value.key))
  phone.name = ana.name = 'ana'
  bruno.name = 'bruno'
  carla.name = 'carla'
  // the owner's record comes from the writer that made the room, whose key is the room's
  t0(records.take('@capy/set-owner', sign(ana, 'owner', { at: 1 }), ROOM, hex(ana.key)))
  return { ana, phone, bruno, carla, records, writers, take }
}

function t0(ok) {
  if (!ok) throw new Error('not taken')
}

function join(who, writer, at, topic = TOPIC) {
  return { key: writer, identity: who.key, at, proof: who.sign(signable.join(topic, { writer })) }
}

function sign(who, kind, fields) {
  const data = { ...fields, key: who.key }
  data.proof = who.sign(signable[kind](ROOM, data))
  return data
}

function message(who, at, { writer = null, info = { at } } = {}) {
  const id = String(at).padStart(15, '0') + '-' + hex(crypto.randomBytes(4))
  const box = crypto.randomBytes(40)
  const signed = signable.sealed(ROOM, id, info, box)
  const m = {
    id,
    at,
    author: hex(who.key),
    writer,
    kind: 'text',
    info,
    box,
    proof: who.sign(signed)
  }
  return { m, signed }
}

test('should refuse what a device the account removed signs from its revocation on, and keep what it signed before', async (t) => {
  const { ana, phone, records, writers, take } = await people()
  const before = message(phone, 1000, { writer: writers.ana })
  const after = message(phone, 3000, { writer: writers.ana })
  const words = message(ana, 3000, { writer: writers.ana })
  t.absent(records.refused(after.m, after.signed), 'valid until it is revoked')
  const device = phone._device.publicKey
  t.ok(
    take(
      ana,
      '@capy/revoke-device',
      sign(ana, 'revocation', { device, lineage: phone.lineage, at: 2000 })
    )
  )
  t.absent(records.refused(before.m, before.signed), 'what it wrote before stays')
  t.ok(records.refused(after.m, after.signed), 'what it writes after is dropped')
  t.absent(records.refused(words.m, words.signed), 'the account’s other devices write on')
  t.absent(
    take(phone, '@capy/set-pin', sign(phone, 'pin', { id: words.m.id, pinned: true, at: 4000 })) &&
      records.pinned(words.m.id),
    'nor pins'
  )
  t.is(
    records.standing(hex(ana.key), phone.lineage),
    'removed',
    'a watch whose lineage it is knows it is removed'
  )
  t.is(records.standing(hex(ana.key), ana.lineage), 'in')
  t.alike(
    records.refusals().lineages.map((one) => one.lineage),
    [phone.lineage],
    'and its notifications hear it'
  )
})

test('should refuse a banned member’s messages from the ban on, and a ban by someone who may not', async (t) => {
  const { ana, bruno, carla, records, take } = await people()
  const before = message(carla, 1000)
  const after = message(carla, 3000)
  t.ok(
    take(
      bruno,
      '@capy/set-ban',
      sign(bruno, 'ban', { target: carla.key, banned: true, writers: [], at: 1500 })
    )
  )
  t.absent(records.refused(after.m, after.signed), 'a member bans nobody')
  take(
    ana,
    '@capy/set-ban',
    sign(ana, 'ban', { target: carla.key, banned: true, writers: [], at: 2000 })
  )
  t.absent(records.refused(before.m, before.signed))
  t.ok(records.refused(after.m, after.signed), 'banned by the owner')
  t.is(records.standing(hex(carla.key)), 'removed', 'and she knows it')
  t.absent(records.reaches(hex(carla.key), 'any'), 'nothing is wrapped to her any more')
  t.ok(records.refusals().people.includes(hex(carla.key)))
})

test('should take an edit by its author only, and none by a muted one', async (t) => {
  const { ana, bruno, carla, records, take } = await people()
  const { m } = message(ana, 1000)
  const edit = (who, n, at) =>
    sign(who, 'edit', { id: m.id, n, at, box: crypto.randomBytes(40), wrapped: 0 })
  const forged = edit(bruno, 1, 2000)
  t.ok(take(bruno, '@capy/edit-message', forged), 'signed by him')
  t.is(records.edit(m), null, 'but someone else’s edit of her message is refused')
  const mine = edit(ana, 1, 2000)
  take(ana, '@capy/edit-message', mine)
  t.is(editKeyId(records.edit(m).value), editKeyId(mine), 'hers is')
  const lie = { ...edit(ana, 2, 2500), key: bruno.key }
  t.absent(
    take(bruno, '@capy/edit-message', lie),
    'a record whose signer isn’t its key is no record'
  )
  const theirs = message(carla, 1000)
  take(ana, '@capy/set-mute', sign(ana, 'mute', { target: carla.key, muted: true, at: 1500 }))
  take(
    carla,
    '@capy/edit-message',
    sign(carla, 'edit', {
      id: theirs.m.id,
      n: 1,
      at: 2000,
      box: crypto.randomBytes(40),
      wrapped: 0
    })
  )
  t.is(records.edit(theirs.m), null, 'muted, she edits nothing')
  t.is(records.standing(hex(carla.key)), 'muted')
})

test('should count a reaction from a muted person only from before the mute', async (t) => {
  const { ana, bruno, carla, records, take } = await people()
  const { m } = message(ana, 1000)
  const react = (who, emoji, at, on = true) =>
    take(who, '@capy/set-reaction', sign(who, 'reaction', { id: m.id, emoji, on, at }))
  react(carla, '🎉', 1100)
  react(bruno, '👍', 1200)
  take(ana, '@capy/set-mute', sign(ana, 'mute', { target: carla.key, muted: true, at: 2000 }))
  react(carla, '😡', 3000)
  t.alike(records.reactions(m.id, hex(bruno.key)), [
    { emoji: '🎉', count: 1, mine: false },
    { emoji: '👍', count: 1, mine: true }
  ])
  react(bruno, '👍', 3100, false)
  t.alike(
    records.reactions(m.id, hex(bruno.key)).map((r) => r.emoji),
    ['🎉'],
    'taken back'
  )
  t.absent(
    take(
      bruno,
      '@capy/set-reaction',
      sign(bruno, 'reaction', { id: m.id, emoji: 'nope', on: true, at: 4000 })
    ),
    'not an emoji'
  )
})

test('should hold roles, renames, pictures, pins, deletes, departures and removed devices to apply’s rules', async (t) => {
  const { ana, bruno, carla, records, writers, take } = await people()
  take(carla, '@capy/rename-room', sign(carla, 'rename', { name: 'Mine now', at: 100 }))
  t.is(records.now.rename, null, 'a member renames nothing')
  take(ana, '@capy/set-role', sign(ana, 'role', { target: bruno.key, role: 'admin', at: 200 }))
  take(bruno, '@capy/rename-room', sign(bruno, 'rename', { name: 'Design team', at: 300 }))
  t.is(records.now.rename.name, 'Design team', 'an admin does')
  take(bruno, '@capy/set-role', sign(bruno, 'role', { target: carla.key, role: 'admin', at: 400 }))
  t.is(records.now.roles.get(hex(carla.key)), undefined, 'only the owner makes an admin')
  take(bruno, '@capy/set-room-photo', sign(bruno, 'roomPhoto', { photo: null, at: 500 }))
  t.is(records.now.photo, null, 'no picture to take away')
  t.alike(
    records.now.lines.map((l) => [l.kind, l.name ?? null]),
    [['renamed', 'Design team']]
  )

  const said = message(carla, 1000)
  const hers = message(ana, 1000)
  take(carla, '@capy/delete-message', sign(carla, 'deletion', { id: hers.m.id, at: 1100 }))
  t.absent(records.deleted(hers.m), 'not hers to delete')
  take(bruno, '@capy/delete-message', sign(bruno, 'deletion', { id: said.m.id, at: 1100 }))
  t.ok(records.deleted(said.m), 'an admin deletes')
  take(carla, '@capy/set-pin', sign(carla, 'pin', { id: hers.m.id, pinned: true, at: 1200 }))
  t.is(records.pinned(hers.m.id), 1200, 'anyone pins')
  take(carla, '@capy/set-pin', sign(carla, 'pin', { id: hers.m.id, pinned: false, at: 1300 }))
  t.is(records.pinned(hers.m.id), null, 'and unpins')

  take(carla, '@capy/leave-room', sign(carla, 'departure', { at: 2000 }))
  const gone = message(carla, 2500)
  t.ok(records.refused(gone.m, gone.signed), 'nothing after she left')
  records.joined(join(carla, crypto.randomBytes(32), 3000), writers.ana, hex(ana.key))
  const back = message(carla, 3500)
  t.absent(records.refused(back.m, back.signed), 'until she is let in again')

  const device = crypto.randomBytes(32)
  const claim = { key: b4a.from(writers.ana, 'hex'), identity: ana.key, device, since: 10 }
  claim.proof = ana.sign(signable.claim(ROOM, claim))
  t.absent(
    records.take('@capy/claim-writer', claim, writers.bruno, hex(ana.key)),
    'claimed from its own writer only'
  )
  t.ok(records.take('@capy/claim-writer', claim, writers.ana, hex(ana.key)))
  take(ana, '@capy/remove-device', sign(ana, 'removal', { device, at: 4000 }))
  const late = message(ana, 5000, { writer: writers.ana })
  t.ok(records.refused(late.m, late.signed), 'a removed device’s writer is no writer')
  t.absent(records.reaches(hex(ana.key), writers.ana))
})

test('should count a poll’s votes as apply does, and close it only by its author or who runs the room', async (t) => {
  const { ana, bruno, carla, records, take } = await people()
  const info = { at: 1000, poll: { options: 2, multiple: false, closesAt: 0 } }
  const { m } = message(ana, 1000, { info })
  const ballot = 'poll/' + m.id
  const everyone = [ana, bruno, carla].map((who) => hex(who.key))
  const vote = (who, choices, n, at) =>
    take(who, '@capy/set-vote', sign(who, 'vote', { ballot, choices, n, at }))
  vote(bruno, [1], 1, 1100)
  vote(carla, [0], 1, 1200)
  take(ana, '@capy/set-mute', sign(ana, 'mute', { target: carla.key, muted: true, at: 1300 }))
  let poll = records.poll(m, { me: hex(bruno.key), people: everyone })
  t.alike(poll.counts, [0, 1], 'a muted person’s vote isn’t counted')
  t.alike(poll.mine, [1])
  t.ok(poll.mayVote)
  t.absent(records.poll(m, { me: hex(carla.key), people: everyone }).mayVote, 'nor may she vote')
  const close = (who, at) =>
    take(
      who,
      '@capy/close-ballot',
      sign(who, 'ballotClose', { ballot, counted: [[hex(bruno.key), 1]], at })
    )
  close(bruno, 1400)
  t.is(
    records.poll(m, { me: hex(bruno.key), people: everyone }).closed,
    null,
    'a voter closes no poll of hers'
  )
  close(ana, 1500)
  poll = records.poll(m, { me: hex(bruno.key), people: everyone })
  t.ok(poll.closed, 'she closes it')
  t.absent(poll.mayVote)
})

test('should drop what a banned member writes besides messages, and keep a delete made by a moderator then', async (t) => {
  const { ana, bruno, carla, records, take } = await people()
  const { m } = message(ana, 1000)
  take(
    ana,
    '@capy/set-ban',
    sign(ana, 'ban', { target: carla.key, banned: true, writers: [], at: 2000 })
  )
  take(carla, '@capy/set-pin', sign(carla, 'pin', { id: m.id, pinned: true, at: 2100 }))
  take(
    carla,
    '@capy/set-reaction',
    sign(carla, 'reaction', { id: m.id, emoji: '😡', on: true, at: 2200 })
  )
  t.is(records.pinned(m.id), null, 'no pin from her after the ban')
  t.alike(records.reactions(m.id, hex(ana.key)), [], 'nor a reaction')

  const said = message(ana, 1000)
  take(ana, '@capy/set-role', sign(ana, 'role', { target: bruno.key, role: 'moderator', at: 300 }))
  take(bruno, '@capy/delete-message', sign(bruno, 'deletion', { id: said.m.id, at: 400 }))
  take(ana, '@capy/set-role', sign(ana, 'role', { target: bruno.key, role: 'member', at: 500 }))
  t.ok(records.deleted(said.m), 'deleted by who could then, as apply keeps it')
  t.absent(
    records.take(
      '@capy/set-owner',
      sign(bruno, 'owner', { at: 600 }),
      hex(crypto.randomBytes(32)),
      hex(bruno.key)
    ),
    'an owner only from the room’s first writer'
  )
})

test('should purge with a mute whose time is ahead of the purge’s', async (t) => {
  const { ana, carla, records, take } = await people()
  const before = message(carla, 1000)
  take(ana, '@capy/purge-member', sign(ana, 'purge', { target: carla.key, upTo: 3000, at: 1500 }))
  take(ana, '@capy/set-mute', sign(ana, 'mute', { target: carla.key, muted: true, at: 3000 }))
  t.ok(records.refused(before.m, before.signed), 'her messages up to the mute are gone')
})

test('should take no join replayed for a writer it already follows', async (t) => {
  const { Room } = require('../lib/room')
  const { ana, carla } = await people()
  const device = crypto.keyPair()
  const topic = crypto.randomBytes(32)
  const writer = crypto.randomBytes(32)
  const data = {
    id: 'room',
    name: 'Design',
    key: b4a.from(ROOM, 'hex'),
    encryptionKey: crypto.randomBytes(32),
    topic,
    members: [{ identity: carla.key, name: 'Carla' }],
    writers: [{ key: writer, member: 0 }],
    prekeys: [],
    mine: { prekeys: [] }
  }
  const room = new Room(
    { get: () => ({ on() {} }) },
    data,
    { device, lineage: null, identity: device.publicKey },
    () => Promise.resolve()
  )
  room._follow(writer, carla.key)
  room.records.known(hex(writer), hex(carla.key))
  const added = { key: crypto.randomBytes(32), identity: ana.key }
  room._joined(join(carla, writer, 1000, hex(topic)), added)
  const at = 2000
  room.records.take(
    '@capy/leave-room',
    sign(carla, 'departure', { at }),
    hex(writer),
    hex(carla.key)
  )
  room._joined(join(carla, writer, 3000, hex(topic)), {
    key: crypto.randomBytes(32),
    identity: ana.key
  })
  t.ok(room.records.left(hex(carla.key), 3500), 'her old join, sent again, doesn’t bring her back')
})

test('should take back who left before the link from the link on, and nobody by an old join sent again', async (t) => {
  const { ana, carla, records, writers } = await people()
  const old = hex(crypto.randomBytes(32))
  const again = crypto.randomBytes(32)
  records.known(old, hex(carla.key))
  records.known(hex(again), hex(carla.key))
  records.linked(5000)
  records.take('@capy/leave-room', sign(carla, 'departure', { at: 2000 }), old, hex(carla.key))
  records.joined(join(carla, again, 3000), writers.ana, hex(ana.key))
  const after = message(carla, 5500)
  t.absent(
    records.refused(after.m, after.signed),
    'the link named her writer: she was in the room then'
  )

  records.take('@capy/leave-room', sign(carla, 'departure', { at: 6000 }), old, hex(carla.key))
  records.joined(join(carla, again, 7000), writers.ana, hex(ana.key))
  records.joined(join(carla, b4a.from(old, 'hex'), 7000), writers.ana, hex(ana.key))
  const resent = message(carla, 7500)
  t.ok(
    records.refused(resent.m, resent.signed),
    'a join of a writer the link named, sent again, brings her back no more'
  )
})

test('should judge only the first join of a writer, whatever time a copy says', async (t) => {
  const { ana, carla, records, writers } = await people()
  const fresh = crypto.randomBytes(32)
  records.take(
    '@capy/leave-room',
    sign(carla, 'departure', { at: 2000 }),
    writers.carla,
    hex(carla.key)
  )
  const real = join(carla, fresh, 3000)
  records.joined({ ...real, at: 9000 }, writers.ana, hex(ana.key))
  records.joined(real, writers.ana, hex(ana.key))
  const back = message(carla, 3500)
  t.absent(
    records.refused(back.m, back.signed),
    'back from her real join, a later copy notwithstanding'
  )
  const poll = message(ana, 2500)
  t.absent(
    records.mayVote(hex(carla.key), poll.m.at),
    'and no vote on a poll from before she came in'
  )
})

test('should count as an arrival only a first writer or a comeback, not a second device', async (t) => {
  const { ana, bruno, records, writers } = await people()
  records.known(writers.bruno, hex(bruno.key))
  records.joined(join(bruno, crypto.randomBytes(32), 4000), writers.ana, hex(ana.key))
  t.ok(
    records.mayVote(hex(bruno.key), 3500),
    'his phone, added later, keeps his vote on an older poll'
  )
})

test('should take no add-writer from someone banned by then, whichever is read first', async (t) => {
  const { ana, bruno, carla, records, writers } = await people()
  records.take(
    '@capy/leave-room',
    sign(carla, 'departure', { at: 1000 }),
    writers.carla,
    hex(carla.key)
  )
  records.joined(join(carla, crypto.randomBytes(32), 3000), writers.bruno, hex(bruno.key))
  records.take(
    '@capy/set-ban',
    sign(ana, 'ban', { target: bruno.key, banned: true, writers: [], at: 2000 }),
    writers.ana,
    hex(ana.key)
  )
  t.ok(records.left(hex(carla.key), 3500), 'a banned member’s writer lets nobody back in')
})

test('should take back a reaction while muted, and write a reply on its prekeys alone', async (t) => {
  const { Room } = require('../lib/room')
  const device = crypto.keyPair()
  const me = await Identity.from(generateWords())
  const { ana } = await people()
  const data = {
    id: 'room',
    name: 'Design',
    key: b4a.from(ROOM, 'hex'),
    encryptionKey: crypto.randomBytes(32),
    topic: b4a.from(TOPIC, 'hex'),
    members: [],
    writers: [],
    prekeys: [],
    mine: { prekeys: [] }
  }
  const room = new Room({}, data, { device, lineage: me.lineage, identity: me.key }, () =>
    Promise.resolve()
  )
  room.records.take('@capy/set-owner', sign(ana, 'owner', { at: 1 }), ROOM, hex(ana.key))
  room.records.take(
    '@capy/set-mute',
    sign(ana, 'mute', { target: me.key, muted: true, at: 2 }),
    ROOM,
    hex(ana.key)
  )
  const { m } = message(ana, 3)
  room.messages.set('m', m)
  const written = []
  room._write = (name, fields) => written.push([name, fields.on])
  await t.exception(room.react('m', '👍', true), /muted/)
  await room.react('m', '👍', false)
  t.alike(written, [['@capy/set-reaction', false]], 'taken back, as apply takes it')
  room._scan = () => t.fail('a reply waits for no history')
  await room.page({ limit: 1, scan: false })
})

test('should keep the room’s new name, and the records before the writers they judge', async (t) => {
  const { Room } = require('../lib/room')
  const { ana, carla } = await people()
  const device = crypto.keyPair()
  const data = {
    id: 'room',
    name: 'Design',
    key: b4a.from(ROOM, 'hex'),
    encryptionKey: crypto.randomBytes(32),
    topic: b4a.from(TOPIC, 'hex'),
    members: [],
    writers: [],
    prekeys: [],
    mine: { prekeys: [] }
  }
  const order = []
  const core = { on() {}, ready: () => Promise.resolve() }
  const room = new Room(
    { get: () => core },
    data,
    { device, lineage: null, identity: device.publicKey },
    () => Promise.resolve(order.push('watch.json'))
  )
  room.log = { append: () => Promise.resolve(order.push('records')) }
  room.records.take('@capy/set-owner', sign(ana, 'owner', { at: 1 }), ROOM, hex(ana.key))
  room.records.take(
    '@capy/rename-room',
    sign(ana, 'rename', { name: 'Design team', at: 2 }),
    ROOM,
    hex(ana.key)
  )
  room._joined(join(carla, crypto.randomBytes(32), 3), {
    key: crypto.randomBytes(32),
    identity: ana.key
  })
  await room._keep()
  t.is(data.shownName, 'Design team', 'a rename read from the log is kept for notifications too')
  t.alike(order, ['records', 'watch.json'], 'its add-writer kept before the writer it added')
  t.ok(data.writers[0].joined, 'and that writer is never taken for one the link named')
})
