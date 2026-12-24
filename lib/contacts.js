const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const Autobase = require('autobase')
const Dispatch = require('capy-worker/spec/dispatch')
const { verify, signable } = require('capy-worker/lib/identity')
const { isContactRecord, isContactOfferRecord } = require('capy-worker/lib/trust')
const { record } = require('capy-worker/lib/checks')
const { shownName } = require('capy-worker/lib/limits')
const { prefsOf, merge } = require('capy-worker/lib/roomprefs')
const { once } = require('./room')

const READ_AHEAD = 32
const PEER_WAIT = 10 * 1000
const BLOCK_WAIT = 20 * 1000
const HISTORY = 1

const hex = (key) => b4a.toString(key, 'hex')

// the account's writers read raw, as a room's are; how far each was read is kept, so the next read starts there
class Contacts {
  constructor(store, state, save) {
    this.store = store
    this.save = save
    this.key = state.account
    this.hex = hex(state.account)
    this.encryptionKey = state.accountEncryptionKey
    this.identity = state.identity
    this.writer = state.writer
    this.discoveryKey = crypto.discoveryKey(state.account)
    state.contacts ??= {
      writers: [{ key: state.account, read: 0 }],
      people: {},
      offers: {},
      direct: [],
      prefs: {}
    }
    // a watch.json from before the rooms' prefs: the account is read again from its start, once, for them
    if (!state.contacts.prefs) {
      state.contacts.prefs = {}
      for (const kept of state.contacts.writers) kept.read = 0
    }
    this.data = state.contacts
    this.writers = new Map()
    this.reading = null
  }

  async open() {
    for (const kept of this.data.writers) this._follow(kept)
    for (const w of this.writers.values()) await w.core.ready()
  }

  keepWith(peering) {
    const bootstrap = this.writers.get(this.hex).core
    peering.addCoreBackground(bootstrap, { target: this.key, priority: HISTORY })
  }

  _follow(kept) {
    const id = hex(kept.key)
    if (this.writers.has(id)) return
    this.writers.set(id, { kept, core: this.store.get({ key: kept.key, encryption: null }) })
  }

  // false when nobody had the account's writers, or one wasn't read to its end: what is kept is shown
  update() {
    this.reading ??= this._update().finally(() => (this.reading = null))
    return this.reading
  }

  async _update() {
    let reached = false
    let whole = true
    const done = new Set()
    // a device named in the writers just read is read in this same update
    for (let fresh = [...this.writers.values()]; fresh.length > 0; fresh = this._unread(done)) {
      const alone = fresh.filter((w) => w.core.peers.length === 0)
      await Promise.all(alone.map((w) => once(w.core, 'peer-add', PEER_WAIT)))
      for (const w of fresh) {
        done.add(w)
        // a removed device or another watch has nobody: the others still say it was reached
        if (w.core.peers.length === 0) continue
        reached = true
        try {
          await w.core.update({ wait: true })
          while (w.kept.read < w.core.length) {
            const start = w.kept.read
            const end = Math.min(w.core.length, start + READ_AHEAD)
            const range = w.core.download({ start, end })
            const blocks = []
            for (let i = start; i < end; i++) blocks.push(this._block(w.core, i))
            for (const block of await Promise.all(blocks).finally(() => range.destroy())) {
              this._take(block)
            }
            w.kept.read = end
            await this.save() // a watch stopped mid-read starts from here
          }
        } catch (err) {
          if (err.code !== 'REQUEST_TIMEOUT' && !err.unreadable) throw err
          whole = false // from the batch that timed out or didn't open, next time
        }
      }
    }
    return reached && whole
  }

  _unread(done) {
    return [...this.writers.values()].filter((w) => !done.has(w))
  }

  async _block(core, index) {
    const raw = b4a.from(await core.get(index, { timeout: BLOCK_WAIT, decrypt: false }))
    const value = await Autobase.decodeValue(raw, {
      autobase: this.key,
      encryptionKey: this.encryptionKey,
      key: core.key,
      manifest: core.manifest,
      index
    }).catch((err) => {
      err.unreadable = true
      throw err
    })
    try {
      return Dispatch.decode(value)
    } catch {
      return null // a record this capy-worker doesn't know
    }
  }

  // as capy-worker's account apply takes them: contacts and offers signed by the account's identity, the newest winning, and the rooms
  _take(block) {
    if (!block) return
    const { name, value } = block
    if (name === '@capy/set-device') this._device(value)
    else if (name === '@capy/set-contact') this._contact(value)
    else if (name === '@capy/set-contact-offer') this._offer(value)
    else if (name === '@capy/add-room') this._room(value)
  }

  _room({ id, info }) {
    if (info?.direct === true && !this.data.direct.includes(id)) this.data.direct.push(id)
    // the newest pin and mute of any of the account's devices, as its apply merges a room's prefs
    const { pin, mute } = merge(this.data.prefs[id] ?? {}, prefsOf(info))
    if (pin || mute) this.data.prefs[id] = { ...(pin && { pin }), ...(mute && { mute }) }
  }

  _device(data) {
    if (!record.device(data) || !this._signed(data.proof, signable.device(data))) return
    // the watch's own entry, which nobody writes
    if (b4a.equals(data.key, this.writer) || this.writers.has(hex(data.key))) return
    const kept = { key: data.key, read: 0 }
    this.data.writers.push(kept)
    this._follow(kept)
  }

  _contact(data) {
    if (!isContactRecord(data) || !b4a.equals(data.by, this.identity)) return
    if (b4a.equals(data.key, this.identity)) return // the account's own, for its contact link
    if (!this._signed(data.proof, signable.contact(this.hex, data))) return
    const key = hex(data.key)
    if ((this.data.people[key]?.at ?? -1) > data.at) return
    const { name, nickname, mutual, blocked, at } = data
    this.data.people[key] = { name, nickname: nickname || '', mutual: !!mutual, blocked, at }
  }

  _offer(data) {
    if (!isContactOfferRecord(data) || !b4a.equals(data.by, this.identity)) return
    if (!this._signed(data.proof, signable.contactOffer(this.hex, data))) return
    if ((this.data.offers[data.id]?.at ?? -1) >= data.at) return
    const { kind, state, person, at } = data
    this.data.offers[data.id] = { key: hex(data.key), kind, state, person, at }
  }

  _signed(proof, signed) {
    return verify(proof, signed) === hex(this.identity)
  }

  requests() {
    const { people, offers } = this.data
    return Object.values(offers).filter(
      (offer) => offer.kind === 'contact' && offer.state === 'new' && !people[offer.key]?.blocked
    ).length
  }

  askedAs(key) {
    const offer = Object.values(this.data.offers).find((offer) => offer.key === key && offer.person)
    return offer ? shownName(offer.person) : ''
  }

  async close() {
    for (const w of this.writers.values()) await w.core.close()
  }
}

module.exports = { Contacts }
