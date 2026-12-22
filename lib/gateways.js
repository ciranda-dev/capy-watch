const IdEnc = require('hypercore-id-encoding')

const MAX_ORGS = 64
const MAX_ROOMS = 4096
const MAX_URL = 2048
const MAX_LABEL = 256
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']
const NONE = { orgs: [], others: [] }

// { orgs: [{ id, name, gateway, blindPeers, rooms, hosts }], others: [{ id, name, rooms, hosts }] }: the others have
// no gateway of their own, and an older iPhone names none; each room by its discovery key in hex, and hosts names
// the organization that shares each of its shared rooms
function gatewaysOf(value) {
  const orgs = value?.orgs
  const others = value?.others ?? []
  if (!Array.isArray(orgs) || !Array.isArray(others) || orgs.length + others.length > MAX_ORGS) {
    throw new Error('Gateways are { orgs: [...], others: [...] }, ' + MAX_ORGS + ' at most')
  }
  let rooms = 0
  const ids = new Set()
  const named = (org) => {
    if (!Array.isArray(org?.rooms)) throw new Error('An organization has its rooms')
    rooms += org.rooms.length
    if (rooms > MAX_ROOMS) throw new Error('More rooms than a watch keeps')
    const id = labelOf(org.id)
    const name = labelOf(org.name)
    if ((id === null) !== (name === null) || ids.has(id)) {
      throw new Error('An organization is named once, by its id and its name')
    }
    if (id !== null) ids.add(id)
    const listed = org.rooms.map(roomOf)
    return { id, name, rooms: listed, hosts: hostsOf(org.hosts ?? {}, new Set(listed)) }
  }
  return {
    orgs: orgs.map((org) => {
      const blindPeers = org?.blindPeers ?? []
      if (!Array.isArray(blindPeers)) throw new Error('An organization’s blind peers are a list')
      const { id, name, rooms, hosts } = named(org)
      return {
        id,
        name,
        gateway: gatewayOf(org.gateway),
        blindPeers: blindPeers.map(keyOf),
        rooms,
        hosts
      }
    }),
    others: others.map(named)
  }
}

// whose room it is: the first that lists it, as its gateway is chosen, when the iPhone named that one
function orgOf(gateways, topic) {
  const org = [...gateways.orgs, ...gateways.others].find((org) => org.rooms.includes(topic))
  return org && org.id !== null
    ? { id: org.id, name: org.name, host: org.hosts[topic] ?? null }
    : null
}

function hostsOf(hosts, rooms) {
  if (typeof hosts !== 'object' || hosts === null || Array.isArray(hosts)) {
    throw new Error('An organization’s hosts are { room: name }')
  }
  const out = {}
  for (const [topic, host] of Object.entries(hosts)) {
    const room = roomOf(topic)
    if (!rooms.has(room)) throw new Error('A shared room is one of its organization’s rooms')
    if (typeof host !== 'string' || host.length === 0 || host.length > MAX_LABEL) {
      throw new Error('A host is named by a short text')
    }
    out[room] = host
  }
  return out
}

function labelOf(text) {
  if (text === undefined || text === null) return null
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_LABEL) {
    throw new Error('An organization’s id and name are short texts')
  }
  return text
}

// http only to this device, as a Debug build's relay
function gatewayOf(text) {
  let url = null
  try {
    url = typeof text === 'string' && text.length <= MAX_URL ? new URL(text) : null
  } catch {}
  const loopback = url?.protocol === 'http:' && LOOPBACK.includes(url.hostname)
  if (!url || (url.protocol !== 'https:' && !loopback) || url.username || url.password) {
    throw new Error('A gateway is an https address')
  }
  return url.href
}

function keyOf(key) {
  try {
    return IdEnc.normalize(key)
  } catch {
    throw new Error('A blind peer is a key')
  }
}

function roomOf(topic) {
  if (typeof topic !== 'string' || !/^[0-9a-f]{64}$/i.test(topic)) {
    throw new Error('A room is named by its discovery key in hex')
  }
  return topic.toLowerCase()
}

module.exports = { gatewaysOf, orgOf, NONE }
