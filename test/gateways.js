const test = require('brittle')
const path = require('path')
const b4a = require('b4a')
const Watch = require('..')
const { gatewaysOf, orgOf } = require('../lib/gateways')
const { startNet, startRelay, device, synced, until } = require('./helpers/net')

const fetch = globalThis.fetch || require('bare-fetch')
const SLOW = { timeout: 300000 }

test(
  'each room through its organization’s gateway, a room of none through the build’s',
  SLOW,
  async (t) => {
    const root = await t.tmp()
    const net = await startNet(root)
    t.teardown(() => net.close(), { order: Infinity })
    const build = await startRelay(net)
    const acme = await startRelay(net)
    const globex = await startRelay(net)
    t.teardown(() => Promise.all([build, acme, globex].map((relay) => relay.close())))
    const ana = await device(net, 'ana')
    t.teardown(() => ana.close())
    await ana.session.create({ name: 'Ana', look: 1 })
    const ids = {}
    for (const name of ['Design', 'Sales', 'Notes']) {
      ids[name] = await ana.account.addRoom(name, { at: Date.now() })
    }

    const storage = path.join(root, 'watch')
    const options = { relay: build.relay, fetch, blindPeers: [net.blindPeer], members: false }
    const watch = new Watch(storage, options)
    await watch.ready()
    const { code, done } = watch.startLink()
    ana.session.on('watch-link', (view) => {
      if (view.state === 'asking') ana.account.answerWatchLink(true)
    })
    ana.account.createWatchLink(code)
    t.alike((await done).statuses, [0, 0, 0], 'linked through the build’s gateway')
    for (const id of Object.values(ids)) t.is(watch.relayOf(id), build.relay, 'no map yet')

    const topic = (id) => b4a.toString(watch.room(id).discoveryKey, 'hex')
    await watch.setGateways({
      orgs: [
        {
          gateway: acme.relay,
          blindPeers: [],
          rooms: [topic(ids.Design)],
          hosts: { [topic(ids.Design)]: 'Globex' }
        },
        { gateway: globex.relay, blindPeers: [net.blindPeer], rooms: [topic(ids.Sales)] }
      ]
    })
    t.is(watch.relayOf(ids.Design), acme.relay, 'a room shared with Acme through Acme’s gateway')
    t.is(watch.relayOf(ids.Sales), globex.relay, 'Globex’s room through Globex’s gateway')
    t.is(watch.relayOf(ids.Notes), build.relay, 'a room of no organization through the build’s')
    t.is(watch.networks.size, 3, 'one session for each gateway')

    for (const [name, id] of Object.entries(ids)) {
      const room = ana.account._room(id)
      const writer = watch.room(id).writer.key
      await until(
        () => room.base.view.get('@capy/prekeys', { writer }),
        name + ': Ana takes its prekey'
      )
      await ana.account.addMessage(id, 'In ' + name, { at: Date.now() })
    }
    await until(() => synced(ana), 'Ana on the blind peer')
    for (const [name, id] of Object.entries(ids)) {
      const [newest] = await watch.room(id).page({ limit: 1 })
      t.is(newest.text, 'In ' + name, name + ' read')
    }

    for (const name of ['Design', 'Sales']) {
      const text = 'From the watch in ' + name
      const { id } = await watch.send(ids[name], text)
      const room = ana.account._room(ids[name])
      await until(async () => (await room.getMessage(id))?.text === text, name + ': Ana reads it')
      t.pass(name + ': sent from the watch through its organization’s gateway')
    }

    await build.close()
    for (const name of ['Design', 'Sales']) {
      const room = watch.room(ids[name])
      const heard = new Promise((resolve) =>
        room.on('message', (m) => m.text === 'Later' && resolve())
      )
      await ana.account.addMessage(ids[name], 'Later', { at: Date.now() })
      await heard
      t.pass(name + ' still syncs with the build’s gateway gone')
    }

    await watch.close()
    const again = new Watch(storage, options)
    t.teardown(() => again.close())
    await again.ready()
    t.is(again.relayOf(ids.Design), acme.relay, 'the map kept across a restart')
    t.is(again.relayOf(ids.Sales), globex.relay)
    const [newest] = await again.room(ids.Design).page({ limit: 1 })
    t.is(newest.text, 'Later', 'and read through it')

    await again.setGateways({ orgs: [{ gateway: acme.relay, rooms: [topic(ids.Sales)] }] })
    t.is(
      again.relayOf(ids.Design),
      build.relay,
      'a room its organization no longer names: the build’s'
    )
    t.is(again.relayOf(ids.Sales), acme.relay, 'a room moved to another gateway')
    t.is(again.networks.size, 2, 'a gateway with no room left is closed')
  }
)

test('a map the phone sends is checked whole before it is used', (t) => {
  const room = 'ab'.repeat(32)
  t.alike(
    gatewaysOf({
      orgs: [{ gateway: 'https://watch.acme.example/v1/relay', rooms: [room.toUpperCase()] }]
    }),
    {
      orgs: [
        {
          id: null,
          name: null,
          gateway: 'https://watch.acme.example/v1/relay',
          blindPeers: [],
          rooms: [room],
          hosts: {}
        }
      ],
      others: []
    },
    'as an iPhone that names no organization sends it'
  )
  t.alike(
    gatewaysOf({ orgs: [] }),
    { orgs: [], others: [] },
    'none: every room through the build’s'
  )
  for (const [bad, why] of [
    [null, /orgs/],
    [{ orgs: [{ gateway: 'http://watch.acme.example/', rooms: [] }] }, /https/],
    [{ orgs: [{ gateway: 'https://ana:pw@watch.acme.example/', rooms: [] }] }, /https/],
    [{ orgs: [{ gateway: 'watch.acme.example', rooms: [] }] }, /https/],
    [{ orgs: [{ gateway: 'https://watch.acme.example/', rooms: ['nope'] }] }, /discovery key/],
    [{ orgs: [{ gateway: 'https://watch.acme.example/' }] }, /its rooms/],
    [{ orgs: [], others: [{ id: 'acme', name: 'Acme' }] }, /its rooms/],
    [{ orgs: [], others: {} }, /others/],
    [{ orgs: [], others: [{ id: 7, name: 'Acme', rooms: [] }] }, /short texts/],
    [{ orgs: [], others: [{ id: '', name: 'Acme', rooms: [] }] }, /short texts/],
    [{ orgs: [], others: [{ id: 'acme', rooms: [] }] }, /named once/],
    [
      {
        orgs: [{ id: 'acme', name: 'Acme', gateway: 'https://watch.acme.example/', rooms: [] }],
        others: [{ id: 'acme', name: 'Acme again', rooms: [] }]
      },
      /named once/
    ],
    [{ orgs: [], others: Array.from({ length: 65 }, () => ({ rooms: [] })) }, /at most/],
    [
      {
        orgs: [{ gateway: 'https://watch.acme.example/', rooms: Array(4096).fill(room) }],
        others: [{ rooms: [room] }]
      },
      /More rooms/
    ],
    [{ orgs: [], others: [{ id: 'acme', name: 'A'.repeat(257), rooms: [] }] }, /short texts/],
    [{ orgs: [{ gateway: 'https://watch.acme.example/', blindPeers: ['x'], rooms: [] }] }, /key/],
    [{ orgs: [], others: [{ rooms: [room], hosts: [room] }] }, /hosts/],
    [{ orgs: [], others: [{ rooms: [room], hosts: { nope: 'Globex' } }] }, /discovery key/],
    [{ orgs: [], others: [{ rooms: [], hosts: { [room]: 'Globex' } }] }, /one of its/],
    [{ orgs: [], others: [{ rooms: [room], hosts: { [room]: null } }] }, /A host/],
    [{ orgs: [], others: [{ rooms: [room], hosts: { [room]: '' } }] }, /A host/],
    [{ orgs: [], others: [{ rooms: [room], hosts: { [room]: 'G'.repeat(257) } }] }, /A host/]
  ]) {
    t.exception(() => gatewaysOf(bad), why)
  }
  t.is(
    gatewaysOf({ orgs: [{ gateway: 'http://127.0.0.1:49443', rooms: [] }] }).orgs[0].gateway,
    'http://127.0.0.1:49443/',
    'plain http only to this device, as a Debug build'
  )
})

test('a room is its organization’s by the name the iPhone gave, with a gateway of its own or not', (t) => {
  const [design, sales, notes] = ['ab', 'cd', 'ef'].map((byte) => byte.repeat(32))
  const map = gatewaysOf({
    orgs: [{ id: 'acme', name: 'Acme', gateway: 'https://watch.acme.example/', rooms: [design] }],
    others: [{ id: 'beta', name: 'Beta Studio', rooms: [sales.toUpperCase()] }]
  })
  t.alike(orgOf(map, design), { id: 'acme', name: 'Acme', host: null })
  t.alike(
    orgOf(map, sales),
    { id: 'beta', name: 'Beta Studio', host: null },
    'on the build’s gateway'
  )
  t.is(orgOf(map, notes), null, 'a personal room')
  t.alike(gatewaysOf(map), map, 'what is kept reads back the same')

  const unnamed = gatewaysOf({
    orgs: [{ gateway: 'https://watch.acme.example/', rooms: [design] }]
  })
  t.is(orgOf(unnamed, design), null, 'an older iPhone names none: the room stays unlabelled')

  const two = gatewaysOf({
    orgs: [{ gateway: 'https://watch.acme.example/', rooms: [design] }],
    others: [{ id: 'beta', name: 'Beta Studio', rooms: [design] }]
  })
  t.is(orgOf(two, design), null, 'named by the one whose gateway it goes through, or by none')
})

test('a shared room is its organization’s, labelled with the name of the one that shares it', (t) => {
  const [design, launch, notes] = ['ab', 'cd', 'ef'].map((byte) => byte.repeat(32))
  const map = gatewaysOf({
    orgs: [
      {
        id: 'beta',
        name: 'Beta Studio',
        gateway: 'https://watch.beta.example/',
        rooms: [design, launch],
        hosts: { [launch.toUpperCase()]: 'Acme' }
      }
    ],
    others: [{ id: 'lume', name: 'Lume', rooms: [notes], hosts: { [notes]: 'Acme' } }]
  })
  t.alike(map.orgs[0].hosts, { [launch]: 'Acme' }, 'each by its discovery key in hex')
  t.alike(orgOf(map, launch), { id: 'beta', name: 'Beta Studio', host: 'Acme' })
  t.alike(orgOf(map, design), { id: 'beta', name: 'Beta Studio', host: null }, 'its own room')
  t.alike(
    orgOf(map, notes),
    { id: 'lume', name: 'Lume', host: 'Acme' },
    'with no gateway of its own'
  )
  t.alike(gatewaysOf(map), map, 'what is kept reads back the same')
})
