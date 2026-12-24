const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const ballots = require('@ciranda/ballots')
const { verify, signable } = require('capy-worker/lib/identity')
const { isLineageOf } = require('capy-worker/lib/lineage')
const { record, replaces } = require('capy-worker/lib/checks')
const { may, grants } = require('capy-worker/lib/roles')
const { isBanRecord } = require('capy-worker/lib/trust')
const { isReactionRecord, isEditable, MAX_REACTIONS } = require('capy-worker/lib/actions')
const votes = require('capy-worker/lib/votes')
const { COUNT } = require('capy-worker/lib/limits')

const hex = (key) => b4a.toString(key, 'hex')
const anyWriter = () => true

// each record apply takes besides messages: its shape, what is signed, whose it is, which writer may hold it
const KINDS = {
  '@capy/set-owner': kind(record.writer, signable.owner, (v, w, room) => w === room.hex),
  '@capy/set-role': kind(record.role, signable.role),
  '@capy/set-ban': kind(isBanRecord, signable.ban),
  '@capy/set-mute': kind(record.mute, signable.mute),
  '@capy/purge-member': kind(record.purge, signable.purge),
  '@capy/leave-room': kind(record.departure, signable.departure),
  '@capy/revoke-device': kind(record.revocation, signable.revocation),
  '@capy/remove-device': kind(record.removal, signable.removal),
  '@capy/claim-writer': kind(record.claim, signable.claim, (v, w) => w === hex(v.key), 'identity'),
  '@capy/rename-room': kind(record.rename, signable.rename),
  '@capy/set-room-photo': kind(record.roomPhoto, signable.roomPhoto),
  '@capy/set-pin': kind(record.pin, signable.pin),
  '@capy/set-reaction': kind(isReactionRecord, signable.reaction),
  '@capy/edit-message': kind(record.edit, signable.edit),
  '@capy/delete-message': kind(record.deletion, signable.deletion),
  '@capy/set-vote': kind(votes.shape.vote, signable.vote, writtenBy),
  '@capy/close-ballot': kind(votes.shape.close, signable.ballotClose, writtenBy)
}
const ROOM = new Set([
  '@capy/set-owner',
  '@capy/set-role',
  '@capy/set-ban',
  '@capy/set-mute',
  '@capy/purge-member',
  '@capy/leave-room',
  '@capy/revoke-device',
  '@capy/remove-device',
  '@capy/claim-writer',
  '@capy/rename-room',
  '@capy/set-room-photo'
])
const EDIT_CHANGES = 2 * COUNT.editsPerMessage

function kind(shape, signed, from = anyWriter, whose = 'key') {
  return { shape, signed, from, whose }
}

function writtenBy(value, writer, room, identity) {
  return identity === hex(value.key)
}

// The rules of capy-worker's apply over what a room's writers hold, in the order of the times they were signed at,
// which stands in for apply's order (DESIGN.md)
class Records {
  constructor(roomHex, topicHex) {
    this.hex = roomHex
    this.topic = topicHex
    this.seen = new Set()
    this.room = []
    this.of = new Map()
    this.ballots = new Map()
    this.writers = new Map()
    this.linkedAt = null
    this.state = null
  }

  // a writer the link named, whose add-writer it may never read: in from the start
  known(writer, identity) {
    this.writers.set(writer, identity)
    this.state = null
  }

  // whom the link named was in the room then: the watch's first prekey is from its link
  linked(at) {
    this.linkedAt = at
    this.state = null
  }

  // judged in the replay, as apply judges it when it comes: an arrival only for a first writer or a comeback
  joined(value, writer, adder) {
    const id = 'join/' + hex(value.proof) + '/' + (value.at ?? 0)
    if (this.seen.has(id)) return false
    this.seen.add(id)
    const signed = signable.join(this.topic, { writer: value.key })
    const at = Number.isSafeInteger(value.at) ? value.at : 0
    const entry = {
      name: '@capy/add-writer',
      value,
      key: hex(value.key),
      writer,
      adder,
      signer: hex(value.identity),
      signed,
      at
    }
    this.room.push(entry)
    this.state = null
    return true
  }

  take(name, value, writer, identity, { trusted = false } = {}) {
    const known = KINDS[name]
    if (!known || !b4a.isBuffer(value?.proof)) return false
    const id = hex(value.proof)
    if (this.seen.has(id)) return false
    let signed = null
    try {
      if (!known.shape(value)) return false
      signed = known.signed(this.hex, value)
    } catch {
      return false
    }
    const whose = hex(value[known.whose])
    if (!known.from(value, writer, this, identity)) return false
    if (!trusted && verify(value.proof, signed) !== whose) return false
    this.seen.add(id)
    const entry = { name, value, writer, signer: whose, signed, at: atOf(name, value) }
    if (ROOM.has(name)) this.room.push(entry)
    else if (value.ballot !== undefined) listOf(this.ballots, value.ballot).push(entry)
    else listOf(this.of, value.id).push(entry)
    this.state = null
    return true
  }

  get now() {
    if (this.state === null) this.state = this._replay()
    return this.state
  }

  _replay() {
    const s = {
      owner: null,
      firstAt: new Map(),
      backs: new Map(),
      roles: new Map(),
      roleLog: new Map(),
      bans: new Map(),
      mutes: new Map(),
      purges: new Map(),
      gone: new Map(),
      revoked: new Map(),
      claims: new Map(),
      removals: [],
      removed: new Map(),
      rename: null,
      photo: null,
      lines: []
    }
    const order = [...this.room].sort((a, b) => a.at - b.at || rank(a) - rank(b))
    const named = this.linkedAt === null ? [] : new Set(this.writers.values())
    for (const identity of named) listOf(s.backs, identity).push(this.linkedAt)
    for (const r of order) {
      if (r.name === '@capy/add-writer') {
        this._joined(s, r)
        continue
      }
      if (!this._signed(s, r) || this._out(s, r)) continue
      const v = r.value
      const target = v.target && hex(v.target)
      switch (r.name) {
        case '@capy/set-owner':
          s.owner ??= r.signer
          break
        case '@capy/set-role': {
          if (!s.owner || s.owner === target) break
          const current = s.roles.get(target) ?? null
          if (!grants(roleIn(s, r.signer), current ? current.role : 'member', v.role)) break
          if (!replaces(current, v)) break
          s.roles.set(target, v)
          listOf(s.roleLog, target).push({ at: v.at, role: v.role })
          break
        }
        case '@capy/set-ban': {
          if (!maysBan(s, r.signer, target)) break
          const current = newest(s.bans.get(target))
          if (current && current.at > v.at) break
          listOf(s.bans, target).push({ at: v.at, on: v.banned })
          break
        }
        case '@capy/set-mute': {
          if (!maysBan(s, r.signer, target)) break
          const current = newest(s.mutes.get(target))
          if (!replaces(current, v)) break
          listOf(s.mutes, target).push({ at: v.at, on: v.muted, key: r.signer })
          break
        }
        case '@capy/purge-member': {
          if (!maysBan(s, r.signer, target)) break
          const mute = newest(s.mutes.get(target))
          if (!mute?.on || mute.at !== v.upTo || mute.key !== r.signer) break
          if ((s.purges.get(target) ?? -1) < v.upTo) s.purges.set(target, v.upTo)
          break
        }
        case '@capy/leave-room': {
          const current = newest(s.gone.get(r.signer))
          if (current && current.at >= v.at) break
          listOf(s.gone, r.signer).push({ at: v.at })
          s.lines.push({ at: v.at, kind: 'left', by: r.signer })
          break
        }
        case '@capy/revoke-device': {
          if (!isLineageOf(v.lineage, v.key)) break
          const revoked = listOf(s.revoked, r.signer)
          if (revoked.length >= COUNT.revocations) break
          if (revoked.some((one) => b4a.equals(one.device, v.device))) break
          revoked.push({ at: v.at, device: v.device, lineage: v.lineage })
          s.removals.push({ identity: r.signer, device: hex(v.device), at: v.at })
          break
        }
        case '@capy/remove-device':
          s.removals.push({ identity: r.signer, device: hex(v.device), at: v.at })
          break
        case '@capy/claim-writer':
          s.claims.set(r.writer, { identity: r.signer, device: hex(v.device), since: v.since })
          break
        case '@capy/rename-room': {
          if (!may.rename(roleIn(s, r.signer)) || !replaces(s.rename, v)) break
          if (s.rename && s.rename.name === v.name) break
          s.rename = v
          s.lines.push({ at: v.at, kind: 'renamed', by: r.signer, name: v.name })
          break
        }
        case '@capy/set-room-photo': {
          if (!may.picture(roleIn(s, r.signer)) || !replaces(s.photo, v)) break
          if (samePhoto(s.photo ? s.photo.photo : null, v.photo)) break
          s.photo = v
          s.lines.push({ at: v.at, kind: v.photo ? 'pictured' : 'unpictured', by: r.signer })
          break
        }
      }
    }
    for (const { identity, device, at } of s.removals) {
      for (const [writer, claim] of s.claims) {
        if (claim.identity !== identity || claim.device !== device || claim.since > at) continue
        if (!s.removed.has(writer) || s.removed.get(writer) > at) s.removed.set(writer, at)
      }
    }
    return s
  }

  // a writer apply had removed by then, by a ban, a departure or its device's removal, has no record taken
  _out(s, { signer, writer, at }) {
    if (on(s.bans, signer, at) || leftIn(s, signer, at)) return true
    return at >= (s.removed.get(writer) ?? Infinity)
  }

  _takes(s, r) {
    return this._signed(s, r) && !this._out(s, r)
  }

  // a join signs no time, so only a writer's first is judged, and only a writer new to the room brings its
  // person back (room-members.js): one the link named, or claimed, was in the room already
  _joined(s, r) {
    const { key, writer, adder, signer, at } = r
    if (s.firstAt.has(key) || !this._signed(s, r) || on(s.bans, signer, at)) return
    if (adder && this._out(s, { signer: adder, writer, at })) return
    s.firstAt.set(key, { at, identity: signer })
    if (!this.writers.has(key) && !s.claims.has(key)) listOf(s.backs, signer).push(at)
  }

  // a lineage the person's account revoked by then signs nothing more (lineage.js's signerIn)
  _signed(s, { value, signed, signer, at }) {
    const revoked = (s.revoked.get(signer) ?? []).filter((one) => one.at <= at)
    if (revoked.length === 0) return true
    return (
      verify(
        value.proof,
        signed,
        revoked.map((one) => one.lineage)
      ) === signer
    )
  }

  // a message apply would have refused when it came, or tombstoned since
  refused({ author, at, writer, proof }, signed) {
    const s = this.now
    if (!this._signed(s, { value: { proof }, signed, signer: author, at })) return true
    return this.hides(author, at, writer)
  }

  // what refuses a message by who wrote it, when and through which writer, whether it is read or not
  hides(author, at, writer) {
    const s = this.now
    if (on(s.bans, author, at) || on(s.mutes, author, at) || this.left(author, at)) return true
    if (at <= (s.purges.get(author) ?? -1)) return true
    const removed = s.removed.get(writer)
    return removed !== undefined && at >= removed
  }

  left(identity, at) {
    return leftIn(this.now, identity, at)
  }

  // a delete by its author, or by the owner, an admin or a moderator then (room-edits.js's _mayDelete)
  deleted(message) {
    const s = this.now
    return (this.of.get(message.id) ?? []).some(
      (r) =>
        r.name === '@capy/delete-message' &&
        this._takes(s, r) &&
        (r.signer === message.author || may.delete(roleAt(s, r.signer, r.at)))
    )
  }

  edit(message) {
    const s = this.now
    if (message.kind !== 'text' || !isEditable(message.info)) return null
    const edits = (this.of.get(message.id) ?? [])
      .filter((r) => r.name === '@capy/edit-message' && r.signer === message.author)
      .sort((a, b) => a.at - b.at)
    let best = null
    let changes = 0
    for (const r of edits) {
      if (!this._takes(s, r) || on(s.mutes, r.signer, r.at)) continue
      if (best && !newerEdit(r.value, best.value)) continue
      if (changes++ >= EDIT_CHANGES) break
      best = r
    }
    return best
  }

  pinned(id) {
    const s = this.now
    let pin = null
    for (const r of this.of.get(id) ?? []) {
      if (r.name === '@capy/set-pin' && this._takes(s, r) && replaces(pin, r.value)) pin = r.value
    }
    return pin && pin.pinned ? pin.at : null
  }

  reactions(id, me) {
    const s = this.now
    const current = new Map()
    const counted = new Map()
    const list = (this.of.get(id) ?? []).filter((r) => r.name === '@capy/set-reaction')
    for (const r of list.sort((a, b) => a.at - b.at)) {
      const v = r.value
      if (!this._takes(s, r) || (v.on && on(s.mutes, r.signer, v.at))) continue
      const key = v.emoji + '\n' + r.signer
      const was = current.get(key)
      if (was ? was.at >= v.at : !v.on) continue
      if (v.on && !was?.on && (counted.get(r.writer) ?? 0) >= MAX_REACTIONS) continue
      if (v.on !== !!was?.on) counted.set(r.writer, (counted.get(r.writer) ?? 0) + (v.on ? 1 : -1))
      current.set(key, { emoji: v.emoji, on: v.on, at: v.at, by: r.signer })
    }
    const shown = new Map()
    for (const one of current.values()) {
      if (!one.on) continue
      const kept = shown.get(one.emoji) ?? {
        emoji: one.emoji,
        count: 0,
        mine: false,
        first: one.at
      }
      kept.count++
      kept.mine ||= one.by === me
      kept.first = Math.min(kept.first, one.at)
      shown.set(one.emoji, kept)
    }
    return [...shown.values()]
      .sort((a, b) => a.first - b.first)
      .map(({ emoji, count, mine }) => ({ emoji, count, mine }))
  }

  // the poll as apply counts it: votes of the people in the room when it came, and its first close that holds
  poll(message, { me, people, now = Date.now() }) {
    const s = this.now
    const poll = votes.pollInfoOf(message.info.poll)
    if (!poll) return null
    const ballot = votes.pollBallot(poll)
    const name = votes.POLL + message.id
    const eligible = people.filter((id) => this.mayVote(id, message.at))
    const records = (this.ballots.get(name) ?? []).sort((a, b) => a.at - b.at)
    const kept = new Map()
    for (const r of records) {
      if (r.name !== '@capy/set-vote' || !this._takes(s, r)) continue
      const v = r.value
      const vote = { voter: r.signer, n: v.n, choices: v.choices, tie: tieOf(this.hex, v) }
      if (!ballots.isVote(ballot, vote)) continue
      const same = kept.get(r.signer + '/' + v.n)
      if (
        same &&
        ballots.prefer({ tie: tieOf(this.hex, same), choices: same.choices }, vote) !== vote
      ) {
        continue
      }
      kept.set(r.signer + '/' + v.n, v)
    }
    const cast = [...kept.values()]
    const allowed = new Set(eligible)
    const close = records.find(
      (r) =>
        r.name === '@capy/close-ballot' &&
        this._takes(s, r) &&
        allowed.has(r.signer) &&
        (r.signer === message.author || may.run(roleAt(s, r.signer, r.at))) &&
        r.value.counted.every(([voter, n]) => allowed.has(voter) && kept.has(voter + '/' + n))
    )
    const view = votes.ballotView(ballot, {
      votes: cast,
      close: close ? close.value : null,
      eligible,
      me,
      roomKey: this.hex
    })
    const ended = poll.closesAt > 0 && now >= poll.closesAt
    return {
      ...view,
      mayVote: view.mayVote && !ended,
      multiple: poll.multiple,
      closesAt: poll.closesAt
    }
  }

  mayVote(identity, since) {
    const s = this.now
    const at = Date.now()
    if (on(s.mutes, identity, at) || on(s.bans, identity, at)) return false
    if (this.left(identity, at)) return false
    return arrivalOf(s, this.writers, identity) <= since
  }

  // the time of the person's newest reaction with that emoji, which the next one goes past
  reacted(id, emoji, me) {
    let at = -1
    for (const r of this.of.get(id) ?? []) {
      if (r.name === '@capy/set-reaction' && r.signer === me && r.value.emoji === emoji) {
        at = Math.max(at, r.value.at)
      }
    }
    return at
  }

  // a signature from a lineage the account revoked, at any time: a revoked device's prekey gets no secret
  revoked(identity, proof, signed) {
    const revoked = this.now.revoked.get(identity) ?? []
    if (revoked.length === 0) return false
    return (
      verify(
        proof,
        signed,
        revoked.map((one) => one.lineage)
      ) === null
    )
  }

  versions(ballot) {
    const list = (this.ballots.get(ballot) ?? []).filter((r) => r.name === '@capy/set-vote')
    return votes.versionsOf(
      list.map((r) => r.value),
      this.hex
    )
  }

  // in the room, muted there, or out of it: banned, gone, or this device removed from the account
  standing(me, lineage) {
    const s = this.now
    const at = Date.now()
    const revoked = s.revoked.get(me) ?? []
    if (lineage && revoked.some((one) => b4a.equals(one.lineage, lineage))) return 'removed'
    if (on(s.bans, me, at) || this.left(me, at)) return 'removed'
    return on(s.mutes, me, at) ? 'muted' : 'in'
  }

  // what a notification's worklet, which reads no writer, holds a push to
  refusals() {
    const s = this.now
    const at = Date.now()
    const people = new Set()
    for (const map of [s.bans, s.mutes]) {
      for (const id of map.keys()) if (on(map, id, at)) people.add(id)
    }
    for (const id of s.gone.keys()) if (this.left(id, at)) people.add(id)
    const lineages = []
    for (const [key, revoked] of s.revoked) {
      for (const one of revoked) lineages.push({ key, lineage: one.lineage })
    }
    return { people: [...people], lineages, writers: [...s.removed.keys()] }
  }

  // whom a secret may be wrapped to: keybox.js's targets leave out the banned and the removed
  reaches(identity, writer) {
    const s = this.now
    const at = Date.now()
    if (on(s.bans, identity, at) || this.left(identity, at)) return false
    return !s.removed.has(writer)
  }
}

// a purge goes with its mute, whose time may be ahead of the purge's own (checks.js's nextAt)
function atOf(name, value) {
  if (name === '@capy/claim-writer') return value.since
  if (name === '@capy/purge-member') return value.upTo
  return value.at
}

// at the same time: a revocation before what it revokes, a mute before the purge it makes
function rank({ name }) {
  if (name === '@capy/revoke-device') return 0
  if (name === '@capy/purge-member') return 2
  return 1
}

function listOf(map, key) {
  let list = map.get(key)
  if (!list) map.set(key, (list = []))
  return list
}

function newest(list) {
  return list && list.length > 0 ? list[list.length - 1] : null
}

function last(list, at) {
  let found = null
  for (const one of list ?? []) if (one.at <= at) found = one
  return found
}

function on(map, identity, at) {
  return last(map.get(identity), at)?.on === true
}

function leftIn(s, identity, at) {
  const gone = last(s.gone.get(identity), at)
  if (!gone) return false
  return !(s.backs.get(identity) ?? []).some((back) => back > gone.at && back <= at)
}

// its first join read; a writer the link named whose join it never read came before anything it knows
function arrivalOf(s, linked, identity) {
  let at = Infinity
  for (const first of s.firstAt.values()) {
    if (first.identity === identity) at = Math.min(at, first.at)
  }
  for (const [key, whose] of linked) if (whose === identity && !s.firstAt.has(key)) return -Infinity
  return at === Infinity ? -Infinity : at
}

function roleAt(s, key, at) {
  if (s.owner === key) return 'owner'
  const role = last(s.roleLog.get(key), at)?.role ?? 'member'
  return role !== 'member' && on(s.bans, key, at) ? 'member' : role
}

function recordedRole(s, key) {
  if (s.owner === key) return 'owner'
  return s.roles.get(key)?.role ?? 'member'
}

function roleIn(s, key) {
  const role = recordedRole(s, key)
  if (role === 'owner' || role === 'member') return role
  return on(s.bans, key, Infinity) ? 'member' : role
}

function maysBan(s, key, target) {
  const signer = roleIn(s, key)
  if (signer === 'owner') return true
  return signer === 'admin' && !may.run(recordedRole(s, target))
}

function samePhoto(a, b) {
  return a === null || b === null ? a === b : b4a.equals(a, b)
}

function newerEdit(edit, current) {
  if (edit.n !== current.n) return edit.n > current.n
  if (edit.at !== current.at) return edit.at > current.at
  return b4a.compare(crypto.hash(edit.box), crypto.hash(current.box)) < 0
}

function tieOf(roomHex, vote) {
  return votes.versionsOf([vote], roomHex)[0].tie
}

module.exports = { Records, KINDS }
