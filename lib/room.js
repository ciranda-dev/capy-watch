const { EventEmitter } = require('events')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const IdEnc = require('hypercore-id-encoding')
const IdentityKey = require('keet-identity-key')
const Autobase = require('autobase')
const Hyperblobs = require('hyperblobs')
const Dispatch = require('capy-worker/spec/dispatch')
const { verify, signable } = require('capy-worker/lib/identity')
const { seal, open, newSecret, mediaKeyOf } = require('capy-worker/lib/shred')
const {
  wrap,
  unwrap,
  encodeBlock,
  decodeBlock,
  ROTATE,
  LIFETIME
} = require('capy-worker/lib/keybox')
const { fragmentId, record, nextAt } = require('capy-worker/lib/checks')
const { isVoiceEnd, voiceFits, isVoicePiece, MAX_VOICE_PIECES } = require('capy-worker/lib/rules')
const { isEditable } = require('capy-worker/lib/actions')
const { editKeyId, editKeyOf, keyEntryOf, isMessageId } = require('capy-worker/lib/shred')
const { COUNT } = require('capy-worker/lib/limits')
const ballots = require('@ciranda/ballots')
const votes = require('capy-worker/lib/votes')
const { Records, KINDS } = require('./records')
const { isProfileRecord } = require('capy-worker/lib/trust')
const { Keys } = require('./keys')
const { isIdentityKey } = require('capy-worker/lib/presence-proofs')

const PAGE = 50
const READ_AHEAD = 32
const SENT_KEPT = 32
const KEEP_EVERY = 8 * READ_AHEAD
const KEY_WAIT = 30 * 1000
const PEER_WAIT = 10 * 1000
const BLOCK_WAIT = 20 * 1000
const WRITE_WAIT = 20 * 1000
const PIECE = 32 * 1024
const [NS_WRITER, NS_KEYS] = crypto.namespace('capy-watch/room', 2)
const BULK = 0 // blind-peering priorities, as capy-worker's blind.js files them
const HISTORY = 1

const hex = (key) => b4a.toString(key, 'hex')
const REMOVED = 'You’re no longer in this room'
const MUTED = 'You’re muted in this room'
const READING = 'Capy is still reading this room: try again'
const LOCKED = { locked: true, secret: null, text: null, files: null, poll: null }

class Room extends EventEmitter {
  constructor(store, data, signer, save) {
    super()
    this.store = store
    this.peering = null
    this.save = save
    this.data = data
    this.signer = signer
    this.id = data.id
    this.name = data.name
    this.key = data.key
    this.hex = hex(data.key)
    this.encryptionKey = data.encryptionKey
    this.discoveryKey = crypto.discoveryKey(data.key)
    this.names = new Map(data.members.map((m) => [hex(m.identity), m.name]))
    this.profiles = new Map()
    this.writers = new Map()
    this.prekeys = new Map()
    this.messages = new Map()
    this.sentAs = new Map(this.data.sentAs ?? []) // the row the app showed each of its last sends as
    this.records = new Records(this.hex, hex(data.topic))
    this.log = null
    this.asker = new Keys(this)
    this.given = new Map()
    this.givenLog = null
    this.unsaved = []
    this.scanning = null
    this.creating = null
    this.saving = Promise.resolve()
    this.keeping = Promise.resolve()
    this.giving = Promise.resolve()
    this.uncleared = 0 // the given log's blocks before its newest whole set, until a clear of them works
    this.opened = new Map()
    this.dirty = false
    this.writer = null
    this.keys = null
    this.media = new Set()
    this.clips = new Map()
    this.blocks = 0
    this.whole = false
    this.closing = false
  }

  get muted() {
    return (this.data.flags & 1) !== 0
  }

  // unknown until its add-room is read: a room not known to keep history is taken as one that doesn't
  get keepsHistory() {
    return this.data.secure === false
  }

  get asksKeys() {
    return !this.closing && this.keepsHistory && this.whole && this.standing !== 'removed'
  }

  // the message its link asks the keys before, '' for the newest, null once the device read the room to its start
  get historyFrom() {
    if (this.data.secure === true || this.data.history?.done) return null
    return this.data.history?.before ?? ''
  }

  async open() {
    const encryption = { key: this.encryptionKey }
    const { device } = this.signer
    this.writer = this.store.get({ keyPair: pairOf(NS_WRITER, device, this.key), encryption })
    this.keys = this.store.get({ keyPair: pairOf(NS_KEYS, device, this.key), encryption })
    // the records apply takes, as they were read: a start reads only what came since
    this.log = this.store.get({ name: 'records/' + this.hex, encryption })
    // the keys members gave, so what came before the link opens again with them all off
    this.givenLog = this.store.get({ name: 'given/' + this.hex, encryption })
    const cores = [this.writer, this.keys, this.log, this.givenLog]
    await Promise.all(cores.map((core) => core.ready()))
    let whole = 0
    for (let i = 0; i < this.givenLog.length; i++) {
      try {
        const block = await this.givenLog.get(i, { wait: false })
        if (!block) continue // cleared once a later block held every key kept
        const read = JSON.parse(b4a.toString(block))
        const all = Array.isArray(read?.all)
        if (all) {
          this.given.clear()
          whole = i
        }
        for (const entry of all ? read.all : read) {
          const given = Array.isArray(entry) && keyEntryOf({ id: entry[0], key: entry[1] })
          if (!given || !isIdentityKey(entry[2])) continue // that one asked for again, not the block
          const writer = isIdentityKey(entry[3]) ? entry[3] : null
          this.given.set(given.id, { secret: given.secret, author: entry[2], writer })
        }
      } catch {
        // a block it can't read only leaves its messages to be asked for again
      }
    }
    this.uncleared = whole // what a stop left before it, cleared by the next keep
    this.data.scanned ??= {}
    const people = this.data.members.map((member) => member.identity)
    for (const { key, member } of this.data.writers) this._follow(key, people[member])
    this._follow(this.writer.key, this.signer.identity).own = true
    for (const { writer, prekey, at } of this.data.prekeys) {
      const { key, member } = this.data.writers[writer]
      this.prekeys.set(hex(key), { prekey, at, identity: people[member] })
    }
    for (const w of this.writers.values()) await w.core.ready()
    for (const { key, member, joined } of this.data.writers) {
      if (!joined) this.records.known(hex(key), hex(people[member]))
    }
    if (this.data.mine.prekeys.length > 0) this.records.linked(this.data.mine.prekeys[0].at)
    for (let i = 0; i < this.log.length; i++) {
      try {
        for (const [name, writer, bytes] of JSON.parse(b4a.toString(await this.log.get(i)))) {
          const { value } = Dispatch.decode(b4a.from(bytes, 'base64'))
          const from = this.writers.get(writer) ?? null
          const trusted = { trusted: true }
          if (name === '@capy/add-writer') this._joined(value, from, trusted)
          else this.records.take(name, value, writer, from && hex(from.identity), trusted)
        }
      } catch {
        // a log it can't read is read again from the writers, before the app listens for errors
        this.data.scanned = {}
        for (const w of this.writers.values()) w.scanned = 0
      }
    }
    for (const key of this.data.media ?? []) {
      this.media.add(this.store.get({ key, encryption: null }))
    }
  }

  // again with each new blind peering, once the last one's session through the relay went
  keepWith(peering) {
    this.peering = peering
    const target = this.key
    peering.addCoreBackground(this.writer, { target, referrer: target, priority: HISTORY })
    peering.addCoreBackground(this.keys, { target, priority: HISTORY })
    for (const core of this.media) peering.addCoreBackground(core, { target, priority: BULK })
  }

  _follow(key, identity, from = null) {
    const id = hex(key)
    if (this.writers.has(id)) return null
    const core = this.store.get({ key, encryption: null })
    const scanned = this.data.scanned?.[id] ?? 0
    const w = {
      key,
      identity,
      core,
      keys: null,
      read: from ?? 0,
      oldest: from,
      scanned,
      own: false
    }
    // a read the room's close cuts short is no error
    w.onappend = () => this._tail(w).catch((err) => this._failed(err))
    core.on('append', w.onappend)
    this.writers.set(id, w)
    return w
  }

  // an error when no peer had any of the room's writers: offline, not an empty room
  // scan: false for a write's prekeys: the write itself waits for the history to be read
  async page(opts) {
    return (await this.read(opts)).messages
  }

  // a page, and whether more is older than it: read past it, or a writer not read back to its start
  async read({ limit = PAGE, scan = true } = {}) {
    const others = [...this.writers.values()].filter((w) => !w.own)
    await Promise.all([...this.writers.values()].map((w) => this._back(w, limit)))
    // read on after the page: a whole history through the relay can outlast the worklet
    if (scan) this._scan().catch((err) => this._failed(err))
    // the page doesn't wait for the first writer's first blocks either, which can take a block's whole wait
    this.creating ??= this._created()
      .then(() => this._keep())
      .then(() => this.asker.ask())
      .catch((err) => this._failed(err))
      .finally(() => (this.creating = null))
    await this._keep()
    this.asker.ask()
    if (others.length > 0 && others.every((w) => w.core.peers.length === 0)) {
      throw new Error('No peer has this room right now')
    }
    const all = [...this.messages.values()].filter((m) => !this.hidden(m))
    const shown = all.sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, limit)
    const more = all.length > limit || [...this.writers.values()].some((w) => w.oldest !== 0)
    await Promise.all(shown.map((m) => this._openEdit(m)))
    return { messages: shown, more }
  }

  // what apply refused or tombstoned, by the room's records read so far
  hidden(message) {
    const signed = signable.sealed(this.hex, message.id, message.info, message.box)
    return this.records.deleted(message) || this.records.refused(message, signed)
  }

  // the whole of each writer once, for the records a page's newest blocks may not hold: a ban long before them
  _scan() {
    const known = this.records.seen.size
    this.scanning ??= this._scanAll().finally(() => {
      this.scanning = null
      if (this.records.seen.size !== known && !this.closing) this.emit('changed')
    })
    return this.scanning
  }

  // true only if every writer, those it finds on the way too, was read to its end
  async _scanAll() {
    const read = new Map()
    let next = [...this.writers.values()]
    while (next.length > 0 && !this.closing) {
      const ends = await Promise.all(next.map((w) => this._scanFrom(w)))
      next.forEach((w, i) => read.set(w, ends[i]))
      // read again a writer that grew while another was read (with no page read, no tail reads it), here
      // or as a peer says, or one taken as read for having no peer that has one now
      next = [...this.writers.values()].filter(
        (w) =>
          !read.has(w) ||
          (read.get(w) !== false &&
            (w.core.length > read.get(w) ||
              (!w.own && w.core.peers.some((peer) => peer.remoteLength > read.get(w))))) ||
          (w.alone && w.core.peers.length > 0)
      )
    }
    const whole = !this.closing && [...read.values()].every((end) => end !== false)
    if (whole && !this.whole) {
      this.whole = true
      this.asker.ask()
    }
    return whole
  }

  // each write after the whole history is read, waited for a while: a ban long before the newest page gets no key
  async _history() {
    let late = false
    let timer = null
    // one timer for the whole wait: a clock set back can't make it longer
    const up = new Promise((resolve) => {
      timer = setTimeout(() => {
        late = true
        resolve(false)
      }, WRITE_WAIT)
    })
    const alone = () =>
      [...this.writers.values()].filter((w) => !w.own && w.core.peers.length === 0)
    try {
      for (;;) {
        const waiting = alone()
        if (await Promise.race([this._scan(), up])) return
        // read again only for a writer a peer came for meanwhile: else a reading that ends at once loops
        if (!waiting.some((w) => w.core.peers.length > 0) || this.closing || late) {
          throw new Error(READING)
        }
      }
    } finally {
      clearTimeout(timer)
    }
  }

  // a secure room's keys are never asked for nor taken: its own first writer says in add-room what it is
  async _created() {
    const w = this.writers.get(this.hex)
    if (this.data.secure !== undefined || !w || (!w.own && w.core.peers.length === 0)) return
    const end = Math.min(w.core.length, READ_AHEAD)
    const range = w.core.download({ start: 0, end })
    let blocks = null
    try {
      blocks = await this._blocks(w, 0, end)
    } catch (err) {
      if (err.code === 'REQUEST_TIMEOUT') return // the next page reads it
      throw err
    } finally {
      range.destroy()
    }
    const created = blocks.find((block) => block?.name === '@capy/add-room')
    if (!created && end < READ_AHEAD) return // the next page reads what comes
    if (!created) {
      this._failed(new Error('No add-room in a room’s first blocks: it is taken as secure'))
    }
    const info = created?.value.info
    this.data.secure = !created || info?.secure === true || info?.ephemeral === true
    this.dirty = true
  }

  // a reading the room's close cuts short is no error
  _failed(err) {
    if (!this.closing && this.listenerCount('error') > 0) this.emit('error', err)
  }

  // the length it was read to, or false when a block that doesn't come or a length no peer confirmed leaves some unread
  async _scanFrom(w) {
    let confirmed = w.own
    try {
      if (!w.own) {
        if (w.core.peers.length === 0 && !this.whole) await once(w.core, 'peer-add', PEER_WAIT)
        // one no peer has can't be read: taken as read at its local length, so it never blocks a write
        w.alone = w.core.peers.length === 0
        if (w.alone) return w.core.length
        // bounded: a peer that never answers must not hold every write's reading
        const upgraded = await this._upgrade(w.core)
        // its peers all gone meanwhile: as one no peer has, unless one said it has more
        w.alone = w.core.peers.length === 0
        if (w.alone && !upgraded) return w.core.length
        // no peer says it has more, and one upgraded it or every one told its length
        confirmed = w.core.peers.every(
          (peer) => (upgraded || peer.remoteSynced) && !(peer.remoteLength > w.core.length)
        )
      }
      let kept = w.scanned
      while (!this.closing && w.scanned < w.core.length && (w.own || w.core.peers.length > 0)) {
        const end = Math.min(w.core.length, w.scanned + READ_AHEAD)
        const range = w.core.download({ start: w.scanned, end })
        const blocks = await this._blocks(w, w.scanned, end).finally(() => range.destroy())
        for (const block of blocks) this._take(w, block, { messages: false })
        await this._saveRecords() // in the log before the place past them is kept
        w.scanned = end
        this.data.scanned[hex(w.key)] = end
        this.dirty = true
        // where it got to, as the worklet can be stopped before it ends: what came since is read again
        if (end - kept >= KEEP_EVERY || end === w.core.length) {
          await this._keep()
          kept = end
        }
      }
    } catch (err) {
      if (err.code !== 'REQUEST_TIMEOUT') throw err
    }
    return confirmed && w.scanned >= w.core.length ? w.core.length : false
  }

  // again while a peer says it has more: another member writing on must not fail a write
  async _upgrade(core) {
    let late = false
    const timer = setTimeout(() => (late = true), BLOCK_WAIT)
    let upgraded = false
    let length = -1
    while (core.length !== length && !late && !this.closing) {
      length = core.length
      if (await within(core.update({ wait: true }), BLOCK_WAIT)) upgraded = true
      if (!core.peers.some((peer) => peer.remoteLength > core.length)) break
    }
    clearTimeout(timer)
    return upgraded
  }

  // before the place it was read to is kept: a record lost to a crash is read again
  _saveRecords() {
    const saved = this.saving.then(async () => {
      if (this.unsaved.length === 0) return
      const records = this.unsaved.splice(0)
      try {
        await this.log.append(b4a.from(JSON.stringify(records)))
      } catch (err) {
        this.unsaved.unshift(...records)
        throw err
      }
    })
    this.saving = saved.catch(noop)
    return saved
  }

  // one at a time: a save can't overtake the records another is still writing to the log
  _keep() {
    const kept = this.keeping.then(() => this._keepNow())
    this.keeping = kept.catch(noop)
    return kept
  }

  // the records first: a writer kept in watch.json before its add-writer is kept would look named by the link
  async _keepNow() {
    // a cache of keys members can give again: its failure never stops a save
    await this._dropGiven()?.catch((err) => this._failed(err))
    const refused = this.records.refusals()
    const changed = JSON.stringify(refused) !== JSON.stringify(this.data.refused)
    if (!this.dirty && !changed && this.data.shownName === this.shownName) return
    this.dirty = false
    this.data.refused = refused
    this.data.shownName = this.shownName
    try {
      do await this._saveRecords()
      while (this.unsaved.length > 0)
      await this.save()
    } catch (err) {
      this.dirty = true
      throw err
    }
  }

  // a block that doesn't come in time ends its page there, and the next page tries again
  async _back(w, limit) {
    try {
      await this._backFrom(w, limit)
    } catch (err) {
      if (err.code !== 'REQUEST_TIMEOUT') throw err
    }
    const locked = [...this.messages.values()].filter((m) => m.locked && !this.hidden(m))
    await Promise.all(locked.map((m) => this._open(m)))
  }

  async _backFrom(w, limit) {
    if (!w.own) {
      if (w.core.peers.length === 0) await once(w.core, 'peer-add', PEER_WAIT)
      let answered = false
      let late = false
      const updated = w.core.update({ wait: true }).then(() => {
        answered = true
        // read by no page and no tail yet: the app asks for the page that reads it
        if (late && w.oldest === null && !this.closing) this.emit('changed')
      })
      await within(updated, BLOCK_WAIT)
      if (!answered && w.oldest === null) {
        late = true // its length isn't known yet: the next page asks again
        return
      }
    }
    if (w.oldest === null) {
      w.oldest = w.core.length
      w.read = w.core.length
    }
    let found = 0
    while (w.oldest > 0 && found < limit) {
      const start = Math.max(0, w.oldest - READ_AHEAD)
      const range = w.core.download({ start, end: w.oldest })
      const blocks = await this._blocks(w, start, w.oldest).finally(() => range.destroy())
      w.oldest = start
      for (let i = blocks.length - 1; i >= 0; i--) {
        if (this._take(w, blocks[i])) found++
      }
    }
    // every prekey of a writer names the same keys core (keybox.applyPreKey)
    // a profile from the first blocks only when they reach the pages read: a newer one between would be missed
    const unprofiled = () =>
      w.oldest <= READ_AHEAD && !w.own && !w.firstRead && !this.profiles.has(hex(w.identity))
    for (
      let start = 0;
      start < w.oldest && (w.keys === null || (start === 0 && unprofiled()));
      start += READ_AHEAD
    ) {
      const end = Math.min(w.oldest, start + READ_AHEAD)
      const range = w.core.download({ start, end })
      const reached = end === w.oldest
      for (const block of await this._blocks(w, start, end).finally(() => range.destroy())) {
        if (block?.name === '@capy/set-prekey') this._prekey(w, block.value)
        else if (block?.name === '@capy/set-profile' && reached) this._profile(w, block.value)
      }
      w.firstRead = true
    }
  }

  async _tail(w) {
    if (w.oldest === null || w.tailing) return
    w.tailing = true
    try {
      while (w.read < w.core.length) {
        const end = w.core.length
        let blocks = null
        try {
          blocks = await this._blocks(w, w.read, end)
        } catch (err) {
          if (err.code === 'REQUEST_TIMEOUT') continue // asked again: no append may come to retry it
          throw err
        }
        w.read = end
        const known = this.records.seen.size
        let locked = false
        for (const block of blocks) {
          const message = this._take(w, block)
          if (!message || this.hidden(message)) continue
          await this._open(message)
          await this._openEdit(message)
          locked ||= message.locked
          this.emit('message', message)
        }
        if (locked) this.asker.ask()
        if (this.records.seen.size !== known) this.emit('changed')
      }
      await this._keep()
    } finally {
      w.tailing = false
    }
  }

  _blocks(w, start, end) {
    const all = []
    for (let i = start; i < end; i++) all.push(this._block(w.core, i))
    return Promise.all(all)
  }

  async _block(core, index) {
    // raw, as Autobase's decodeValue opens it: the watch's own writer is a session that encrypts
    const raw = b4a.from(await core.get(index, { timeout: BLOCK_WAIT, decrypt: false }))
    this.blocks++
    try {
      const value = await Autobase.decodeValue(raw, {
        autobase: this.key,
        encryptionKey: this.encryptionKey,
        key: core.key,
        manifest: core.manifest,
        index
      })
      return Dispatch.decode(value)
    } catch {
      return null
    }
  }

  _take(w, block, { messages = true } = {}) {
    if (!block) return null
    const { name, value } = block
    if (name === '@capy/set-prekey') this._prekey(w, value)
    else if (name === '@capy/add-writer') this._joined(value, w)
    else if (name === '@capy/add-video' && messages) this._piece(w, value)
    else if (name === '@capy/set-profile') this._profile(w, value)
    else this._record(w, name, value)
    if (!messages || !isMessage(this.hex, block, w.identity) || this.messages.has(value.id)) {
      return null
    }
    const info = value.info || {}
    const author = hex(w.identity)
    const message = {
      id: value.id,
      at: Number(value.id.slice(0, 15)),
      author,
      name: this.names.get(author) ?? null,
      writer: hex(w.key),
      kind: info.kind || 'text',
      info,
      box: value.box,
      proof: value.proof,
      locked: true,
      text: null,
      files: null,
      poll: null
    }
    this.messages.set(message.id, message)
    return message
  }

  _record(w, name, value) {
    const writer = hex(w.key)
    if (!this.records.take(name, value, writer, hex(w.identity))) return false
    this.dirty = true
    this.unsaved.push([name, writer, b4a.toString(Dispatch.encode(name, value), 'base64')])
    return true
  }

  _prekey(w, data) {
    if (!b4a.equals(data.writer, w.key)) return
    if (verify(data.proof, signable.prekey(this.hex, data)) !== hex(w.identity)) return
    if (!b4a.equals(data.key, w.identity)) return
    if (w.keys === null) {
      w.keys = this.store.get({ key: data.core, encryption: { key: this.encryptionKey } })
    }
    if (w.own) return
    const current = this.prekeys.get(hex(w.key))
    if (current && data.at <= current.at) return
    const signed = signable.prekey(this.hex, data)
    this.prekeys.set(hex(w.key), {
      prekey: data.prekey,
      at: data.at,
      identity: data.key,
      proof: data.proof,
      signed
    })
    const writer = this.data.writers.findIndex((d) => b4a.equals(d.key, w.key))
    const kept = this.data.prekeys.find((p) => p.writer === writer)
    if (kept) Object.assign(kept, { prekey: data.prekey, at: data.at })
    else this.data.prekeys.push({ writer, prekey: data.prekey, at: data.at })
    this.dirty = true
  }

  // the person's own, signed; the newest wins, as blocks come from the tail and from history
  _profile(w, data) {
    const author = hex(w.identity)
    if (!record.profile(data) || !isProfileRecord(data) || !b4a.equals(data.key, w.identity)) return
    if (verify(data.proof, signable.profile(data)) !== author) return
    // when it clears has its own proof, from capy-worker 1.4, as the worker takes it
    const timed =
      signable.profileExtra && verify(data.extraProof, signable.profileExtra(data)) === author
    if (data.clears && signable.profileExtra && !timed) return
    const current = this.profiles.get(author)
    const same = current?.at === data.at && timed && current.clears === null
    if (current && data.at <= current.at && !same) return
    const clears =
      timed && Number.isSafeInteger(data.clears) && data.clears > 0 ? data.clears : null
    this.profiles.set(author, { status: data.status, clears, at: data.at })
  }

  statusOf(author) {
    const profile = this.profiles.get(author)
    if (!profile?.status || (profile.clears !== null && profile.clears <= Date.now())) return null
    return { text: profile.status, clears: profile.clears }
  }

  // followed whatever apply decides: who arrived, and from which writer, is the records' to judge
  _joined(data, from, { trusted = false } = {}) {
    if (!data.identity || !data.proof) return
    const join = signable.join(hex(this.data.topic), { writer: data.key })
    if (!trusted && verify(data.proof, join) !== hex(data.identity)) return
    const writer = from && hex(from.key)
    if (this.records.joined(data, writer, from && hex(from.identity)) && !trusted) {
      const bytes = b4a.toString(Dispatch.encode('@capy/add-writer', data), 'base64')
      this.unsaved.push(['@capy/add-writer', writer, bytes])
      this.dirty = true
    }
    const w = this._follow(data.key, data.identity, 0)
    if (!w) return
    let member = this.data.members.findIndex((m) => b4a.equals(m.identity, data.identity))
    if (member === -1) member = this.data.members.push({ identity: data.identity, name: null }) - 1
    this.data.writers.push({ key: data.key, member, joined: true }) // the records judge it, not the link
    this.dirty = true
    w.core.ready().then(w.onappend, (err) => this._failed(err))
  }

  // only its author's device counts, the first of each place (capy-worker's apply)
  _piece(w, data) {
    if (!record.video(data)) return
    const writer = hex(w.key)
    const key = writer + '/' + data.info.clip
    let clip = this.clips.get(key)
    if (!clip) this.clips.set(key, (clip = { pieces: new Map(), end: null }))
    if (data.info.end) clip.end ??= data.info
    else if (!clip.pieces.has(data.info.fragIdx)) clip.pieces.set(data.info.fragIdx, data.blob)
    const message = this.messages.get(data.info.clip)
    if (data.info.end && message?.writer === writer && !this.hidden(message)) {
      this.emit('message', message)
    }
  }

  voiceOf(message) {
    const clip = this.clips.get(message.writer + '/' + message.id)
    const blobs = clip ? [...clip.pieces.values()] : []
    const bytes = blobs.reduce((sum, blob) => sum + blob.byteLength, 0)
    const end = clip?.end
    if (!end) return { duration: null, waveform: [], bytes, state: 'incomplete' }
    if (!isVoiceEnd(end)) return { duration: null, waveform: [], bytes, state: 'tooLong' }
    const fits =
      blobs.length <= MAX_VOICE_PIECES &&
      blobs.every(isVoicePiece) &&
      voiceFits(bytes, end.duration)
    return {
      duration: end.duration ?? null,
      waveform: end.waveform ?? [],
      bytes,
      state: fits ? 'ready' : 'tooBig'
    }
  }

  async _open(message) {
    if (!message.locked) return
    const given = this.given.get(message.id)
    if (given && this._unlock(message, given.secret)) return
    const w = this.writers.get(message.writer)
    const place = message.info.wrapped
    if (!w.keys || !Number.isSafeInteger(place)) return
    let block = null
    try {
      if (place >= w.keys.length) await within(w.keys.update({ wait: true }), KEY_WAIT)
      block = decodeBlock(await w.keys.get(place, { timeout: KEY_WAIT }))
    } catch (err) {
      if (err.code === 'REQUEST_TIMEOUT') return // still locked; the next page tries again
      throw err
    }
    if (!block || block.id !== message.id) return
    const secret = this._unwrap(block)
    if (secret) this._unlock(message, secret)
  }

  _unlock(message, secret) {
    const opened = open(message.box, secret, this._aad(message.id))
    if (!opened) return false
    // a big file's box holds its caption and the file (files.js boxOf)
    const big = typeof message.info.big === 'string' && typeof opened.caption === 'string'
    const content = big && opened.big ? { text: opened.caption, files: [opened.big] } : opened
    message.secret = secret
    message.text = typeof content.text === 'string' ? content.text : ''
    message.files = Array.isArray(content.files) ? content.files : null
    message.poll = message.info.poll === undefined ? null : votes.pollOf(content, message.info)
    message.locked = false
    return true
  }

  // the newest first: what a page shows that no copy for this watch opened
  wanted() {
    const ids = []
    for (const message of this.messages.values()) {
      if (this.hidden(message)) continue
      if (message.locked) ids.push(message.id)
      const edit = this.records.edit(message)
      const keyId = edit && editKeyId(edit.value)
      if (keyId && !this.opened.has(keyId)) ids.push(keyId)
    }
    return ids.sort().reverse()
  }

  // a device of the account gives them at the link, kept as they come: a page opens its messages with them
  async takeHistory(batch) {
    const taken = this.giving.then(() => this._takeHistory(batch))
    this.giving = taken.catch(noop)
    await taken
    await this._keep()
  }

  async _takeHistory({ before, last, keys }) {
    if (this.closing || this.data.secure === true) return
    const taken = keys.filter(({ id }) => !this.given.has(id) && isMessageId(id))
    if (taken.length > 0) {
      const entries = taken.map(({ id, secret, author, writer }) => [
        id,
        hex(secret),
        hex(author),
        hex(writer)
      ])
      await this.givenLog.append(b4a.from(JSON.stringify(entries)))
    }
    for (const { id, secret, author, writer } of taken) {
      this.given.set(id, { secret, author: hex(author), writer: hex(writer) })
    }
    this.data.history = last ? { done: true } : { before }
    this.dirty = true
    if (taken.length > 0) this.emit('changed')
  }

  // one at a time with what drops them, and done before the room closes
  addKeys(entries) {
    const added = this.giving.then(() => this._addKeys(entries))
    this.giving = added.catch(noop)
    return added
  }

  async _addKeys(entries) {
    if (!this.asksKeys) return
    const taken = []
    for (const { id, secret } of entries) {
      if (this.given.has(id)) continue
      const message = this.messages.get(id)
      const edited = message ? null : this.messages.get(editKeyOf(id)?.id)
      if (!(message ?? edited) || this.hidden(message ?? edited)) continue
      const opened = message
        ? message.locked && this._unlock(message, secret)
        : !this.opened.has(id) && this._openEditWith(edited, id, secret)
      if (!opened) continue
      const { author } = message ?? edited
      const writer = (message ?? edited).writer ?? null
      this.given.set(id, { secret, author, writer })
      taken.push([id, b4a.toString(secret, 'hex'), author, writer])
    }
    if (taken.length === 0) return
    try {
      await this.givenLog.append(b4a.from(JSON.stringify(taken)))
    } catch (err) {
      // locked again, so they are asked for and kept another time
      for (const [id] of taken) {
        this.given.delete(id)
        const message = this.messages.get(id)
        if (!message) this.opened.delete(id)
        else Object.assign(message, LOCKED)
      }
      throw err
    }
    this.emit('changed')
  }

  // a key given for a message hidden since goes from the log too, and every one once out of the room or in a secure one
  _dropGiven() {
    if (this.given.size === 0 && this.uncleared === 0) return
    const dropped = this.giving.then(async () => {
      const out = this.standing === 'removed' || this.data.secure === true
      const gone = [...this.given].filter(([id, { author, writer }]) => {
        const of = editKeyOf(id)?.id ?? id
        const message = this.messages.get(of)
        if (out || message) return out || this.hidden(message)
        // a message no page holds now: its id says when it was written
        const at = Number(of.slice(0, 15))
        return this.records.deleted({ id: of, author }) || this.records.hides(author, at, writer)
      })
      if (gone.length > 0) await this._writeKept(gone)
      if (this.uncleared === 0) return
      await this.givenLog.clear(0, this.uncleared)
      this.uncleared = 0
    })
    this.giving = dropped.catch(noop)
    return dropped
  }

  async _writeKept(gone) {
    const kept = new Map(this.given)
    for (const [id] of gone) kept.delete(id)
    const all = [...kept].map(([id, { secret, author, writer }]) => [
      id,
      b4a.toString(secret, 'hex'),
      author,
      writer
    ])
    // all that is kept in one block before the older ones go: a stop between loses none
    const { length } = await this.givenLog.append(b4a.from(JSON.stringify({ all })))
    this.given = kept
    this.uncleared = length - 1
  }

  _unwrap(block) {
    for (const copy of block.copies) {
      const pair = this.data.mine.prekeys.find((p) => b4a.equals(p.publicKey, copy.prekey))
      const secret = pair && unwrap(copy.box, pair)
      if (secret) return secret
    }
    return null
  }

  // the newest edit apply keeps, opened as a message is, from the editor's keys core
  async _openEdit(message) {
    const edit = this.records.edit(message)
    if (!edit) return
    const { wrapped } = edit.value
    const keyId = editKeyId(edit.value)
    if (this.opened.has(keyId)) return
    const given = this.given.get(keyId)
    if ((given && this._openEditWith(message, keyId, given.secret)) || wrapped < 0) return
    const keys =
      edit.writer === hex(this.writer.key) ? this.keys : this.writers.get(edit.writer)?.keys
    if (!keys) return
    let block = null
    try {
      if (wrapped >= keys.length) await within(keys.update({ wait: true }), KEY_WAIT)
      block = decodeBlock(await keys.get(wrapped, { timeout: KEY_WAIT }))
    } catch (err) {
      if (err.code === 'REQUEST_TIMEOUT') return
      throw err
    }
    if (!block || block.id !== keyId) return
    const secret = this._unwrap(block)
    if (secret) this._openEditWith(message, keyId, secret)
  }

  _openEditWith(message, keyId, secret) {
    const edit = this.records.edit(message)
    if (!edit || editKeyId(edit.value) !== keyId) return false
    const { id, n, box } = edit.value
    const content = open(box, secret, this._editAad(id, n))
    if (!content || typeof content.text !== 'string') return false
    this.opened.set(keyId, { text: content.text })
    return true
  }

  // what a page shows of a message: its newest edit, its reactions, its pin and its poll's count
  view(message) {
    const me = hex(this.signer.identity)
    const edit = this.records.edit(message)
    const opened = edit && this.opened.get(editKeyId(edit.value))
    const shown = { ...message, edited: !!edit, mayEdit: false }
    if (edit) {
      shown.text = opened ? opened.text : null
      shown.locked = !opened
    }
    shown.mayEdit =
      message.author === me &&
      !shown.locked &&
      message.kind === 'text' &&
      !message.files &&
      isEditable(message.info) &&
      (edit ? edit.value.n : 0) < COUNT.editsPerMessage
    shown.reactions = this.records.reactions(message.id, me)
    shown.pinned = this.records.pinned(message.id)
    shown.poll = message.poll && this._poll(message)
    return shown
  }

  _poll(message) {
    const people = [...new Set(this.data.members.map((m) => hex(m.identity)))]
    const me = hex(this.signer.identity)
    const counted = this.records.poll(message, { me, people })
    if (!counted) return null
    const { question, options } = message.poll
    const { counts, voters, mine, mayVote, closed, multiple } = counted
    return { question, options, counts, voters, mine, mayVote, closed: closed !== null, multiple }
  }

  get shownName() {
    return this.records.now.rename?.name ?? this.name
  }

  get photo() {
    return this.records.now.photo?.photo ?? null
  }

  get standing() {
    return this.records.standing(hex(this.signer.identity), this.signer.lineage)
  }

  lines(since = 0) {
    return this.records.now.lines.filter((line) => line.at >= since)
  }

  _aad(id) {
    return `capy/box\n${this.hex}\n${id}`
  }

  _editAad(id, n) {
    return `capy/edit\n${this.hex}\n${id}\n${n}`
  }

  async file(id, index = 0) {
    const message = this.messages.get(id)
    const file = message && !this.hidden(message) ? message.files?.[index] : null
    if (!file?.blob?.key) throw new Error('No such file')
    const core = this.store.get({
      key: IdEnc.decode(file.blob.key),
      encryption: mediaKeyOf(message.secret)
    })
    const blobs = new Hyperblobs(core)
    try {
      return await blobs.get(file.blob, { timeout: KEY_WAIT })
    } finally {
      await blobs.close()
    }
  }

  async voice(id) {
    const message = this.messages.get(id)
    if (!message?.secret || this.hidden(message) || this.voiceOf(message).state !== 'ready') {
      throw new Error('No such voice message')
    }
    const media = message.info.media
    const { pieces } = this.clips.get(message.writer + '/' + id)
    const core = this.store.get({
      key: IdEnc.decode(media),
      encryption: mediaKeyOf(message.secret)
    })
    const blobs = new Hyperblobs(core)
    try {
      const bytes = []
      for (const [, blob] of [...pieces].sort((a, b) => a[0] - b[0])) {
        if (blob.key === media) bytes.push(await blobs.get(blob, { timeout: KEY_WAIT }))
      }
      return b4a.concat(bytes)
    } finally {
      await blobs.close()
    }
  }

  async publish(now = Date.now()) {
    if (this.standing === 'removed') return false
    const mine = this.data.mine.prekeys
    const newest = mine[mine.length - 1]
    if (newest && now - newest.at < ROTATE) return false
    const pair = { ...crypto.encryptionKeyPair(), at: now }
    mine.push(pair)
    try {
      await this.save() // its private half on disk before anyone can wrap to it
      const data = { writer: this.writer.key, prekey: pair.publicKey, core: this.keys.key, at: now }
      data.key = this.signer.identity
      data.proof = this._sign(signable.prekey(this.hex, data))
      await this._append('@capy/set-prekey', data)
    } catch (err) {
      mine.splice(mine.indexOf(pair), 1) // so the next publish tries again
      throw err
    }
    if (mine.length === 1) this.records.linked(now)
    return true
  }

  async send(text, { at = null, local = null } = {}) {
    this._mayWrite()
    await this._history()
    this._mayWrite()
    at ??= Date.now()
    const id = idOf(at)
    if (local) {
      this.sentAs.set(id, local)
      if (this.sentAs.size > SENT_KEPT) this.sentAs.delete(this.sentAs.keys().next().value)
      // kept before the record: a worklet stopped between them still names the row
      this.data.sentAs = [...this.sentAs]
      this.dirty = true
      await this._keep()
    }
    const secret = newSecret()
    const info = { at, wrapped: await this._wrap(id, secret, at) }
    const [name, value] = this._message(id, info, seal({ text }, secret, this._aad(id)))
    await this._append(name, value)
    this._sent(value, { text }, secret)
    return id
  }

  // before the history is read too, so a removed or muted person is told at once
  _mayWrite({ undo = false } = {}) {
    const standing = this.standing
    if (standing === 'removed') throw new Error(REMOVED)
    if (standing === 'muted' && !undo) throw new Error(MUTED)
  }

  // muted, a reaction can still be taken back: apply refuses only turning one on
  async react(id, emoji, on, { at = null } = {}) {
    this._mayWrite({ undo: !on })
    await this._history()
    this._mayWrite({ undo: !on })
    if (!this.messages.has(id)) throw new Error('Message not found')
    const when = Math.max(
      at ?? Date.now(),
      this.records.reacted(id, emoji, hex(this.signer.identity)) + 1
    )
    await this._write('@capy/set-reaction', { id, emoji, on, at: when }, signable.reaction)
  }

  async edit(id, text, { at = null } = {}) {
    this._mayWrite()
    await this._history()
    this._mayWrite()
    const message = this.messages.get(id)
    if (!message || this.hidden(message)) throw new Error('Message not found')
    const shown = this.view(message)
    if (message.author !== hex(this.signer.identity)) {
      throw new Error('Only its author can edit a message')
    }
    if (!shown.mayEdit) throw new Error('This message can’t be edited')
    const current = this.records.edit(message)?.value ?? null
    const n = (current ? current.n : 0) + 1
    const secret = newSecret()
    const when = nextAt(current, at ?? Date.now())
    const box = seal({ text }, secret, this._editAad(id, n))
    const keyId = editKeyId({ id, n, at: when, box })
    const wrapped = await this._wrap(keyId, secret, Date.now())
    await this._write('@capy/edit-message', { id, n, at: when, box, wrapped }, signable.edit)
    this.opened.set(keyId, { text })
    return { n, at: when }
  }

  async vote(id, choices, { at = null } = {}) {
    this._mayWrite()
    await this._history()
    this._mayWrite()
    const message = this.messages.get(id)
    const poll = message?.poll && !this.hidden(message) ? this._poll(message) : null
    if (!poll?.mayVote) throw new Error('This poll takes no vote from you')
    const ballot = votes.POLL + id
    const shape = votes.pollBallot(votes.pollInfoOf(message.info.poll))
    const versions = this.records.versions(ballot)
    const n = ballots.nextN(shape, versions, hex(this.signer.identity))
    if (!n || !ballots.isChoices(shape, choices)) {
      throw new Error('This poll takes no vote from you')
    }
    await this._write('@capy/set-vote', { ballot, choices, n, at: at ?? Date.now() }, signable.vote)
  }

  // signed as the person, as room-meetings.js's _sign does, and read back as a record of its own writer
  async _write(name, fields, kind) {
    const data = { ...fields, key: this.signer.identity }
    data.proof = this._sign(kind(this.hex, data))
    if (!KINDS[name].shape(data)) throw new Error('That isn’t a record Capy takes')
    await this._append(name, data)
    this._record(this.writers.get(hex(this.writer.key)), name, data)
  }

  _sent({ id, info, proof, box }, content, secret) {
    const author = hex(this.signer.identity)
    const sent = {
      id,
      at: info.at,
      author,
      name: this.names.get(author) ?? null,
      writer: hex(this.writer.key),
      kind: info.kind || 'text'
    }
    const message = { ...sent, info, proof, box, secret, locked: false }
    this.messages.set(id, { ...message, text: content.text, files: null, poll: null })
  }

  // sent once a blind peer holds every block: the watch may be put to sleep at any moment
  async held({ wait = Infinity } = {}) {
    // a timer on the event loop's monotonic clock ends the wait: Bare has no performance.now() without an addon
    let late = wait <= 0
    const timer =
      late || wait === Infinity
        ? null
        : setTimeout(() => {
            late = true
          }, wait)
    try {
      for (const core of [this.writer, this.keys, ...this.media]) {
        while (!core.peers.some((peer) => peer.remoteContiguousLength >= core.length)) {
          if (late) return false
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
      }
      return true
    } finally {
      clearTimeout(timer)
    }
  }

  async sendVoice(webm, { duration, waveform, at = null } = {}) {
    this._mayWrite()
    await this._history()
    this._mayWrite()
    at ??= Date.now()
    const id = idOf(at)
    const secret = newSecret()
    const copies = this._copies(secret, at)
    const core = this.store.get({ name: 'media/' + id, encryption: mediaKeyOf(secret) })
    const blobs = new Hyperblobs(core)
    await blobs.ready()
    // kept, so it is filed with the blind peers again after a restart (keepWith)
    this.data.media ??= []
    this.data.media.push(core.key)
    await this.save()
    const media = IdEnc.encode(core.key)
    const pieces = []
    for (let start = 0; start < webm.byteLength; start += PIECE) {
      pieces.push({ key: media, ...(await blobs.put(webm.subarray(start, start + PIECE))) })
    }
    await this.peering.addCore(core, { target: this.key, priority: BULK })
    const wrapped = await this._keepCopies(id, copies)
    const info = { at, kind: 'voice', clip: true, media, wrapped }
    const records = [
      this._message(id, info, seal({ text: 'Voice message' }, secret, this._aad(id)))
    ]
    pieces.forEach((blob, fragIdx) => {
      const piece = { id: fragmentId(id, fragIdx), blob, info: { clip: id, fragIdx } }
      records.push(['@capy/add-video', piece])
    })
    const end = { clip: id, fragIdx: pieces.length, end: true, duration, waveform }
    records.push(['@capy/add-video', { id: fragmentId(id, pieces.length), blob: {}, info: end }])
    const heads = this._heads()
    await this.writer.append(
      records.map(([name, value], i) => encode(name, value, i === 0 ? heads : []))
    )
    const own = this.writers.get(hex(this.writer.key))
    for (const [, value] of records.slice(1)) this._piece(own, value)
    this._sent(records[0][1], { text: 'Voice message' }, secret)
    this.media.add(core)
    return id
  }

  _message(id, info, box) {
    const proof = this._sign(signable.sealed(this.hex, id, info, box))
    return ['@capy/add-message', { id, text: '', info, proof, box }]
  }

  _wrap(id, secret, now) {
    return this._keepCopies(id, this._copies(secret, now))
  }

  readable(now = Date.now()) {
    for (const target of this.prekeys.values()) if (now - target.at < LIFETIME) return true
    return false
  }

  // this watch's own prekey too, to read its messages again after a restart
  _copies(secret, now) {
    const copies = []
    for (const [writer, target] of this.prekeys) {
      if (now - target.at >= LIFETIME) continue
      const identity = hex(target.identity)
      if (!this.records.reaches(identity, writer)) continue
      if (target.proof && this.records.revoked(identity, target.proof, target.signed)) continue
      const box = wrap(secret, target.prekey)
      if (box) copies.push({ prekey: target.prekey, box })
    }
    if (copies.length === 0) throw new Error('No other device of the room can read it yet')
    const mine = this.data.mine.prekeys
    const own = mine[mine.length - 1]
    const box = own && wrap(secret, own.publicKey)
    if (box) copies.push({ prekey: own.publicKey, box })
    return copies
  }

  async _keepCopies(id, copies) {
    const { length } = await this.keys.append(encodeBlock({ id, copies }))
    return length - 1
  }

  _append(name, value) {
    return this.writer.append(encode(name, value, this._heads()))
  }

  // the first block links the one that added this writer, so no member orders it before its add
  _heads() {
    return this.writer.length === 0 && this.data.head ? [this.data.head] : []
  }

  _sign(data) {
    return IdentityKey.attestData(b4a.from(data), this.signer.device, this.signer.lineage)
  }

  async close() {
    this.closing = true
    this.asker.close()
    for (const w of this.writers.values()) {
      w.core.off('append', w.onappend)
      await w.core.close()
      if (w.keys) await w.keys.close()
    }
    await this.scanning?.catch(noop) // its last records go to the log before it closes
    await this.creating
    await this.keeping
    await this.giving
    for (const core of this.media) await core.close()
    await this.log?.close()
    await this.givenLog?.close()
    await this.writer?.close()
    await this.keys?.close()
  }
}

function pairOf(ns, device, roomKey) {
  return crypto.keyPair(crypto.hash([ns, device.secretKey.subarray(0, 32), roomKey]))
}

async function writerKey(store, device, room) {
  const keyPair = pairOf(NS_WRITER, device, room.key)
  const core = store.get({ keyPair, encryption: { key: room.encryptionKey } })
  await core.ready()
  const key = core.key
  await core.close()
  return key
}

function within(promise, ms) {
  let timer = null
  const late = new Promise((resolve) => (timer = setTimeout(() => resolve(false), ms)))
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

// a core that closes ends the wait too, so a room's close never waits it out
function once(emitter, name, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    emitter.once(name, done)
    emitter.once('close', done)
    function done() {
      clearTimeout(timer)
      emitter.off(name, done)
      emitter.off('close', done)
      resolve()
    }
  })
}

function isMessage(roomHex, { name, value }, identity) {
  if (name !== '@capy/add-message' || !value.box || !record.message(value)) return false
  const signed = signable.sealed(roomHex, value.id, value.info || {}, value.box)
  return verify(value.proof, signed) === hex(identity)
}

function encode(name, value, heads = []) {
  return Autobase.encodeValue(Dispatch.encode(name, value), { heads })
}

function idOf(at) {
  return String(at).padStart(15, '0') + '-' + hex(crypto.randomBytes(4))
}

function noop() {}

module.exports = { Room, writerKey, isMessage, PAGE, once }
