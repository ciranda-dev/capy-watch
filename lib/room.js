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
const { fragmentId, record } = require('capy-worker/lib/checks')
const { isVoiceEnd, voiceFits, isVoicePiece, MAX_VOICE_PIECES } = require('capy-worker/lib/rules')

// One room on the watch, without Autobase's apply: the room's writers read as cores, newest block
// first, from whoever has them (the blind peers that keep the room, a member online), each block
// decoded with Autobase's own decodeValue and the room's records with capy-worker's spec. What the
// watch checks itself: Hypercore's signatures and proofs of every block, the writer a block is in
// (one the link or a signed join named, with the identity it's for), and each record's signature by
// that identity through keet-identity-key; a message opens with its secret, wrapped to one of this
// watch's prekeys in its author's keys core. What it can't check without apply is in DESIGN.md.
// It writes as a light writer (capy-worker's lightwriters.js wakes it on the members' devices):
// blocks with no causal heads (Autobase's encodeValue) in a core of its own, its messages' secrets
// wrapped in a keys core of its own, both filed with the blind peers under the room.

const PAGE = 50 // messages a page
const READ_AHEAD = 32 // blocks of a writer fetched at once
const KEY_WAIT = 30 * 1000 // ms a message's copy of its secret may take to arrive
const PEER_WAIT = 10 * 1000 // ms a writer waits for a peer that has it before its page is read
const BLOCK_WAIT = 20 * 1000 // ms a block may take to arrive before its writer's page stops there
const PIECE = 32 * 1024 // bytes of a voice message's piece (one Hyperblobs block)
const [NS_WRITER, NS_KEYS] = crypto.namespace('capy-watch/room', 2)
const BULK = 0 // blind-peering priorities, as capy-worker's blind.js files them
const HISTORY = 1

const hex = (key) => b4a.toString(key, 'hex')

class Room extends EventEmitter {
  // data: what the link gave of the room and what this watch keeps of it ({ id, name, key,
  // encryptionKey, topic, members, writers, prekeys, mine, media }); signer: this watch's { device,
  // lineage, identity }; save(): keeps `data` on disk
  constructor(store, data, signer, save) {
    super()
    this.store = store
    this.peering = null // set by keepWith()
    this.save = save
    this.data = data
    this.signer = signer
    this.id = data.id
    this.name = data.name
    this.key = data.key
    this.hex = hex(data.key)
    this.encryptionKey = data.encryptionKey
    this.discoveryKey = crypto.discoveryKey(data.key)
    this.names = new Map(data.members.map((m) => [hex(m.identity), m.name])) // identity -> name
    this.writers = new Map() // writer (hex) -> { key, identity, core, keys, read, oldest }
    this.prekeys = new Map() // writer (hex) -> its newest { prekey, at, identity } (wrapped to)
    this.messages = new Map() // id -> { id, at, author, writer, text, files, kind, ... }
    this.deleted = new Map() // id -> the identities (hex) that signed its delete
    this.dirty = false // `data` changed since it was saved
    this.writer = null // this watch's own
    this.keys = null
    this.media = new Set() // the cores of the voice messages it sent
    this.clips = new Map() // writer (hex) + '/' + clip id -> a voice message's { pieces, end }
    this.blocks = 0 // the writers' blocks read so far
    this.closing = false
  }

  // Muted on the account's list (watchlink's FLAGS.muted)
  get muted() {
    return (this.data.flags & 1) !== 0
  }

  async open() {
    const encryption = { key: this.encryptionKey }
    const { device } = this.signer
    this.writer = this.store.get({ keyPair: pairOf(NS_WRITER, device, this.key), encryption })
    this.keys = this.store.get({ keyPair: pairOf(NS_KEYS, device, this.key), encryption })
    await Promise.all([this.writer.ready(), this.keys.ready()])
    const people = this.data.members.map((member) => member.identity)
    for (const { key, member } of this.data.writers) this._follow(key, people[member])
    this._follow(this.writer.key, this.signer.identity).own = true
    for (const { writer, prekey, at } of this.data.prekeys) {
      const { key, member } = this.data.writers[writer]
      this.prekeys.set(hex(key), { prekey, at, identity: people[member] })
    }
    for (const w of this.writers.values()) await w.core.ready()
    for (const key of this.data.media ?? []) {
      this.media.add(this.store.get({ key, encryption: null }))
    }
  }

  // Its own cores to the blind peers under the room, as the words device filed its writer: again
  // with each new blind peering, once the last one's session through the relay went
  keepWith(peering) {
    this.peering = peering
    const target = this.key
    peering.addCoreBackground(this.writer, { target, referrer: target, priority: HISTORY })
    peering.addCoreBackground(this.keys, { target, priority: HISTORY })
    for (const core of this.media) peering.addCoreBackground(core, { target, priority: BULK })
  }

  // A writer of the room, read from where its first page starts (null), or from `from`
  _follow(key, identity, from = null) {
    const id = hex(key)
    if (this.writers.has(id)) return null
    const core = this.store.get({ key, encryption: null })
    const w = { key, identity, core, keys: null, read: from ?? 0, oldest: from, own: false }
    // a read the room's close cuts short is no error
    w.onappend = () => this._tail(w).catch((err) => this.closing || this.emit('error', err))
    core.on('append', w.onappend)
    this.writers.set(id, w)
    return w
  }

  // The newest `limit` messages, newest first, each opened when its secret is here
  // (an error when no peer had any of the room's writers: offline, not an empty room)
  async page({ limit = PAGE } = {}) {
    const others = [...this.writers.values()].filter((w) => !w.own)
    await Promise.all([...this.writers.values()].map((w) => this._back(w, limit)))
    await this._keep()
    if (others.length > 0 && others.every((w) => w.core.peers.length === 0)) {
      throw new Error('No peer has this room right now')
    }
    const all = [...this.messages.values()].filter((m) => !this._isDeleted(m))
    return all.sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, limit)
  }

  _isDeleted(message) {
    return this.deleted.get(message.id)?.has(message.author) === true
  }

  // `data` on disk once a read changed it (a writer let in, a newer prekey)
  async _keep() {
    if (!this.dirty) return
    this.dirty = false
    try {
      await this.save()
    } catch (err) {
      this.dirty = true
      throw err
    }
  }

  // A writer read back from its newest block until `limit` of its messages are here, or its start;
  // a block that doesn't come in time ends its page there, and the next page tries again
  async _back(w, limit) {
    try {
      await this._backFrom(w, limit)
    } catch (err) {
      if (err.code !== 'REQUEST_TIMEOUT') throw err
    }
    await Promise.all([...this.messages.values()].filter((m) => m.locked).map((m) => this._open(m)))
  }

  async _backFrom(w, limit) {
    if (!w.own) {
      if (w.core.peers.length === 0) await once(w.core, 'peer-add', PEER_WAIT)
      await w.core.update({ wait: true })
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
    // the prekey that names its keys core, if the page held none: a device publishes one before
    // its first message, and every prekey of a writer names the same core (keybox.applyPreKey),
    // so it is read from the writer's first blocks, not back through all of it
    for (let start = 0; w.keys === null && start < w.oldest; start += READ_AHEAD) {
      const end = Math.min(w.oldest, start + READ_AHEAD)
      const range = w.core.download({ start, end })
      for (const block of await this._blocks(w, start, end).finally(() => range.destroy())) {
        if (block?.name === '@capy/set-prekey') this._prekey(w, block.value)
      }
    }
  }

  // What a writer appended since it was last read: each message said as it opens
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
        for (const block of blocks) {
          const message = this._take(w, block)
          if (!message) continue
          await this._open(message)
          this.emit('message', message)
        }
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

  // A block as the room's record ({ name, value }), or null for one that doesn't decode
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

  // A record of a writer: a message (returned), a delete, a prekey, a writer added
  _take(w, block) {
    if (!block) return null
    const { name, value } = block
    if (name === '@capy/set-prekey') this._prekey(w, value)
    else if (name === '@capy/delete-message') this._delete(value)
    else if (name === '@capy/add-writer') this._joined(value)
    else if (name === '@capy/add-video') this._piece(w, value)
    if (!isMessage(this.hex, block, w.identity) || this.messages.has(value.id)) return null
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
      locked: true,
      text: null,
      files: null
    }
    this.messages.set(message.id, message)
    return message
  }

  // A device's prekey in the room, signed by its identity: the newest one is what replies wrap
  // to, and its keys core is where its messages' secrets are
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
    this.prekeys.set(hex(w.key), { prekey: data.prekey, at: data.at, identity: w.identity })
    const writer = this.data.writers.findIndex((d) => b4a.equals(d.key, w.key))
    const kept = this.data.prekeys.find((p) => p.writer === writer)
    if (kept) Object.assign(kept, { prekey: data.prekey, at: data.at })
    else this.data.prekeys.push({ writer, prekey: data.prekey, at: data.at })
    this.dirty = true
  }

  // Someone's writer let in after the link: followed from its first block, its blocks theirs (a
  // join signed by their identity over the room's topic)
  _joined(data) {
    if (!data.identity || !data.proof) return
    const join = signable.join(hex(this.data.topic), { writer: data.key })
    if (verify(data.proof, join) !== hex(data.identity)) return
    const w = this._follow(data.key, data.identity, 0)
    if (!w) return
    let member = this.data.members.findIndex((m) => b4a.equals(m.identity, data.identity))
    if (member === -1) member = this.data.members.push({ identity: data.identity, name: null }) - 1
    this.data.writers.push({ key: data.key, member })
    this.dirty = true
    w.core.ready().then(w.onappend, (err) => this.emit('error', err))
  }

  // A piece or the end of a voice message, kept under the writer it came in: only those of its
  // author's device count, the first of each place (capy-worker's apply). Its end, heard live, says
  // the message again, now whole
  _piece(w, data) {
    if (!record.video(data)) return
    const writer = hex(w.key)
    const key = writer + '/' + data.info.clip
    let clip = this.clips.get(key)
    if (!clip) this.clips.set(key, (clip = { pieces: new Map(), end: null }))
    if (data.info.end) clip.end ??= data.info
    else if (!clip.pieces.has(data.info.fragIdx)) clip.pieces.set(data.info.fragIdx, data.blob)
    const message = this.messages.get(data.info.clip)
    if (data.info.end && message?.writer === writer) this.emit('message', message)
  }

  // A voice message as every device holds it: { duration, waveform, bytes, state }, state 'ready',
  // 'incomplete' (its end hasn't come), or refused by every device: 'tooLong' or 'tooBig'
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

  // A message deleted by its own author (a role's delete is apply's: DESIGN.md)
  _delete(data) {
    if (verify(data.proof, signable.deletion(this.hex, data)) !== hex(data.key)) return
    const by = hex(data.key)
    const message = this.messages.get(data.id)
    if (message && message.author !== by) return
    if (!this.deleted.has(data.id)) this.deleted.set(data.id, new Set())
    this.deleted.get(data.id).add(by)
    if (message) {
      message.text = null
      message.files = null
      this.emit('deleted', data.id)
    }
  }

  // A message opened with the copy of its secret wrapped to one of this watch's prekeys
  async _open(message) {
    if (!message.locked || this._isDeleted(message)) return
    const w = this.writers.get(message.writer)
    const place = message.info.wrapped
    if (!w.keys || !Number.isSafeInteger(place)) return
    let block = null
    try {
      if (place >= w.keys.length) await w.keys.update({ wait: true })
      block = decodeBlock(await w.keys.get(place, { timeout: KEY_WAIT }))
    } catch (err) {
      if (err.code === 'REQUEST_TIMEOUT') return // still locked; the next page tries again
      throw err
    }
    if (!block || block.id !== message.id) return
    for (const copy of block.copies) {
      const pair = this.data.mine.prekeys.find((p) => b4a.equals(p.publicKey, copy.prekey))
      const secret = pair && unwrap(copy.box, pair)
      if (!secret) continue
      const content = open(message.box, secret, this._aad(message.id))
      if (!content) return
      message.secret = secret
      message.text = typeof content.text === 'string' ? content.text : ''
      message.files = Array.isArray(content.files) ? content.files : null
      message.locked = false
      return
    }
  }

  _aad(id) {
    return `capy/box\n${this.hex}\n${id}`
  }

  // The bytes of a message's file (a photo), from its own core
  async file(id, index = 0) {
    const message = this.messages.get(id)
    const file = message?.files?.[index]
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

  // A voice message's WebM: its pieces in order, from its own core
  async voice(id) {
    const message = this.messages.get(id)
    if (!message?.secret || this.voiceOf(message).state !== 'ready') {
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

  // Writing ------------------------------------------------------------------------------

  // This watch's prekey in the room, a new one a day: what senders wrap its copies to
  async publish(now = Date.now()) {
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
    return true
  }

  async send(text, { at = Date.now() } = {}) {
    const id = idOf(at)
    const secret = newSecret()
    const info = { at, wrapped: await this._wrap(id, secret, at) }
    await this._append(...this._record(id, info, seal({ text }, secret, this._aad(id))))
    this._sent(id, info, { text }, secret)
    return id
  }

  _sent(id, info, content, secret) {
    const author = hex(this.signer.identity)
    const sent = {
      id,
      at: info.at,
      author,
      name: this.names.get(author) ?? null,
      writer: hex(this.writer.key),
      kind: info.kind || 'text'
    }
    this.messages.set(id, { ...sent, info, secret, locked: false, text: content.text, files: null })
  }

  // Once a peer (a blind peer) holds every block this watch wrote in the room: what makes a
  // message sent while the watch may be put to sleep at any moment
  // (false when `wait` ms went by first)
  async held({ wait = Infinity } = {}) {
    const until = Date.now() + wait
    for (const core of [this.writer, this.keys, ...this.media]) {
      while (!core.peers.some((peer) => peer.remoteContiguousLength >= core.length)) {
        if (Date.now() >= until) return false
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    return true
  }

  // A voice message as Capy writes one (WebM with Opus): its pieces in a core of its own sealed
  // with a key from its secret, the message, the pieces' records, then its end with its meta
  async sendVoice(webm, { duration, waveform, at = Date.now() } = {}) {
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
    const records = [this._record(id, info, seal({ text: 'Voice message' }, secret, this._aad(id)))]
    pieces.forEach((blob, fragIdx) => {
      const piece = { id: fragmentId(id, fragIdx), blob, info: { clip: id, fragIdx } }
      records.push(['@capy/add-video', piece])
    })
    const end = { clip: id, fragIdx: pieces.length, end: true, duration, waveform }
    records.push(['@capy/add-video', { id: fragmentId(id, pieces.length), blob: {}, info: end }])
    await this.writer.append(records.map(([name, value]) => encode(name, value)))
    const own = this.writers.get(hex(this.writer.key))
    for (const [, value] of records.slice(1)) this._piece(own, value)
    this._sent(id, info, { text: 'Voice message' }, secret)
    this.media.add(core)
    return id
  }

  _record(id, info, box) {
    const proof = this._sign(signable.sealed(this.hex, id, info, box))
    return ['@capy/add-message', { id, text: '', info, proof, box }]
  }

  // A secret wrapped in a block of this watch's keys core: its place there
  _wrap(id, secret, now) {
    return this._keepCopies(id, this._copies(secret, now))
  }

  // Some other device of the room can read what it sends now
  readable(now = Date.now()) {
    for (const target of this.prekeys.values()) if (now - target.at < LIFETIME) return true
    return false
  }

  // Copies of a secret for the newest prekey of every other device in the room made in the last
  // LIFETIME, and for this watch's own, to read its messages again after a restart
  _copies(secret, now) {
    const copies = []
    for (const target of this.prekeys.values()) {
      if (now - target.at >= LIFETIME) continue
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
    return this.writer.append(encode(name, value))
  }

  _sign(data) {
    return IdentityKey.attestData(b4a.from(data), this.signer.device, this.signer.lineage)
  }

  async close() {
    this.closing = true
    for (const w of this.writers.values()) {
      w.core.off('append', w.onappend)
      await w.core.close()
      if (w.keys) await w.keys.close()
    }
    for (const core of this.media) await core.close()
    await this.writer?.close()
    await this.keys?.close()
  }
}

// A key pair of this watch's in a room, from its device key: its writer's or its keys core's
function pairOf(ns, device, roomKey) {
  return crypto.keyPair(crypto.hash([ns, device.secretKey.subarray(0, 32), roomKey]))
}

// The key of this watch's writer in a room, which the link names (the same core Room opens)
async function writerKey(store, device, room) {
  const keyPair = pairOf(NS_WRITER, device, room.key)
  const core = store.get({ keyPair, encryption: { key: room.encryptionKey } })
  await core.ready()
  const key = core.key
  await core.close()
  return key
}

function once(emitter, name, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    emitter.once(name, done)
    function done() {
      clearTimeout(timer)
      emitter.off(name, done)
      resolve()
    }
  })
}

// A record is a message of the room signed by `identity`, the writer's person
function isMessage(roomHex, { name, value }, identity) {
  if (name !== '@capy/add-message' || !value.box || !record.message(value)) return false
  const signed = signable.sealed(roomHex, value.id, value.info || {}, value.box)
  return verify(value.proof, signed) === hex(identity)
}

function encode(name, value) {
  return Autobase.encodeValue(Dispatch.encode(name, value))
}

// A message's id as Capy makes them: its time, then 4 random bytes
function idOf(at) {
  return String(at).padStart(15, '0') + '-' + hex(crypto.randomBytes(4))
}

module.exports = { Room, writerKey, isMessage, PAGE }
