const test = require('brittle')
const path = require('path')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const Dispatch = require('capy-worker/spec/dispatch')
const { signable } = require('capy-worker/lib/identity')
const Watch = require('..')
const { startNet, device, synced, until } = require('./helpers/net')

const fetch = globalThis.fetch || require('bare-fetch')
const SLOW = { timeout: 300000 }

async function person(net, name) {
  const one = await device(net, name.toLowerCase())
  await one.session.create({ name, look: 1 })
  return one
}

const linkOf = async (one) => (await one.account.contactBook.getContactCard()).link
const offersOf = (one) => one.account.contactBook.getOffers()

async function befriend(asker, answerer) {
  await asker.account.contactBook.saveContact(await linkOf(answerer))
  await until(() => offersOf(answerer).some((o) => o.from.key === asker.account.me), 'the request')
  const { id } = offersOf(answerer).find((o) => o.from.key === asker.account.me)
  await answerer.account.contactBook.answerOffer(id, true)
  await until(() => asker.account.contacts.get(answerer.account.me)?.mutual, 'mutual')
}

test(
  'should list the account’s mutual contacts, their direct rooms and the requests',
  SLOW,
  async (t) => {
    const root = await t.tmp()
    const net = await startNet(root)
    t.teardown(() => net.close(), { order: Infinity })
    const [ana, bruno, carla, dora] = await Promise.all(
      ['Ana', 'Bruno', 'Carla', 'Dora'].map((name) => person(net, name))
    )
    t.teardown(() => Promise.all([ana, bruno, carla, dora].map((one) => one.close())))

    await befriend(bruno, ana)
    await befriend(dora, bruno)
    await bruno.account.contactBook.setContact(ana.account.me, { nickname: 'Aninha' })
    const direct = await ana.account.contactBook.directRoom(bruno.account.me)
    await ana.account.addMessage(direct, 'Oi', { at: Date.now() })
    await until(
      async () => (await bruno.account.getRooms()).some((room) => room.info?.direct),
      'Bruno joins the direct room'
    )
    await bruno.account.contactBook.saveContact(await linkOf(carla))
    await until(() => offersOf(carla).length === 1, 'Carla is asked')
    const eva = await person(net, 'Eva')
    t.teardown(() => eva.close())
    await eva.account.contactBook.saveContact(await linkOf(bruno))
    await until(() => offersOf(bruno).some((o) => o.from.key === eva.account.me), 'Eva asks Bruno')

    const storage = path.join(root, 'watch')
    const open = () =>
      new Watch(storage, { relay: net.relay, fetch, blindPeers: [net.blindPeer], members: false })
    const watch = open()
    await watch.ready()
    const { code, done } = watch.startLink()
    bruno.session.on('watch-link', (view) => {
      if (view.state === 'asking') bruno.account.answerWatchLink(true)
    })
    bruno.account.createWatchLink(code)
    await done
    await until(() => synced(bruno), 'Bruno’s account on the blind peer')

    const room = [...bruno.account.rooms.keys()].find((id) => watch.rooms.has(id))
    const list = await watch.contactList()
    t.ok(list.reached)
    const byName = Object.fromEntries(list.people.map((one) => [one.name, one]))
    t.alike(
      Object.keys(byName).sort(),
      ['Aninha', 'Dora'],
      'only the mutual ones, by their nickname'
    )
    t.absent(
      list.people.some((one) => one.key === carla.account.me),
      'not one who hasn’t said yes'
    )
    t.is(byName.Aninha.key, ana.account.me)
    t.is(byName.Aninha.room, room, 'the direct room with Ana')
    t.is(byName.Dora.room, null, 'no room with Dora yet')
    t.is(list.requests, 1, 'Eva’s request waits')
    await watch.close()

    await bruno.account.contactBook.setContact(dora.account.me, { blocked: true })
    const eve = offersOf(bruno).find((o) => o.from.key === eva.account.me)
    await bruno.account.contactBook.answerOffer(eve.id, false)
    // records the account's apply refuses, though they sit in its writer
    const { identity, base } = bruno.account
    const forged = (by) => {
      const record = {
        key: crypto.randomBytes(32),
        verified: false,
        blocked: false,
        name: 'Mallory'
      }
      Object.assign(record, {
        at: Date.now(),
        by,
        saved: true,
        mutual: true,
        nickname: '',
        note: ''
      })
      record.proof = identity.sign(signable.contact(bruno.account.hex, record))
      return record
    }
    await base.append(
      Dispatch.encode('@capy/set-contact', { ...forged(identity.key), name: 'Mal' })
    )
    await base.append(Dispatch.encode('@capy/set-contact', forged(crypto.randomBytes(32))))

    const again = open()
    t.teardown(() => again.close())
    await again.ready()
    t.ok(
      again.state.contacts.writers.some((w) => w.read > 0),
      'what it read kept across a restart'
    )
    t.absent(
      again.state.contacts.writers.some((w) => b4a.equals(w.key, again.state.writer)),
      'not its own entry in the account, which nobody writes'
    )
    let after = null
    await until(async () => {
      after = await again.contactList()
      return again.state.contacts.writers[0].read === base.local.length
    }, 'read to the end after the restart')
    t.is(after.requests, 0, 'Eva’s request answered')
    t.alike(
      after.people.map((one) => one.name),
      ['Aninha'],
      'not a blocked contact, nor one the account didn’t sign'
    )
  }
)
