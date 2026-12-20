const test = require('brittle')
const path = require('path')
const b4a = require('b4a')
const Watch = require('..')
const { gatewaysOf } = require('../lib/network')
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
        { gateway: acme.relay, blindPeers: [], rooms: [topic(ids.Design)] },
        { gateway: globex.relay, blindPeers: [net.blindPeer], rooms: [topic(ids.Sales)] }
      ]
    })
    t.is(watch.relayOf(ids.Design), acme.relay, 'Acme’s room through Acme’s gateway')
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
    { orgs: [{ gateway: 'https://watch.acme.example/v1/relay', blindPeers: [], rooms: [room] }] }
  )
  t.alike(gatewaysOf({ orgs: [] }), { orgs: [] }, 'none: every room through the build’s')
  for (const [bad, why] of [
    [null, /orgs/],
    [{ orgs: [{ gateway: 'http://watch.acme.example/', rooms: [] }] }, /https/],
    [{ orgs: [{ gateway: 'https://ana:pw@watch.acme.example/', rooms: [] }] }, /https/],
    [{ orgs: [{ gateway: 'watch.acme.example', rooms: [] }] }, /https/],
    [{ orgs: [{ gateway: 'https://watch.acme.example/', rooms: ['nope'] }] }, /discovery key/],
    [{ orgs: [{ gateway: 'https://watch.acme.example/' }] }, /its rooms/],
    [{ orgs: [{ gateway: 'https://watch.acme.example/', blindPeers: ['x'], rooms: [] }] }, /key/]
  ]) {
    t.exception(() => gatewaysOf(bad), why)
  }
  t.is(
    gatewaysOf({ orgs: [{ gateway: 'http://127.0.0.1:49443', rooms: [] }] }).orgs[0].gateway,
    'http://127.0.0.1:49443/',
    'plain http only to this device, as a Debug build'
  )
})
