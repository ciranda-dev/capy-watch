# capy-watch: the design

What Capy on an Apple Watch is, as built and measured on 2026-11-07, what it can and can't check, what the relay
and the blind peers learn, what capy-worker has to change, and the plan for the watch's app. Every number is from one Mac (Apple M5, macOS 26.7.1), on a local `hyperdht/testnet`.

## What it is

The watch is a light device of the person's account, in Bare with QuickJS-NG, the engine its build uses. It can't
run capy-worker's rooms ([`docs/FINDINGS.md`](docs/FINDINGS.md): a catch-up by Autobase's apply reaches 126 MiB and more), so
it never applies: each room's writers are cores it reads newest block first, and it writes as a light writer that
the members' devices take in. Its one network is `@ciranda/dht-relay` (Ciranda's maintained fork of the archived `@hyperswarm/dht-relay`) over `@ciranda/dht-relay-http` (plain HTTP
through URLSession on a watch), always `custodial: false`: the keys stay on the watch, Noise runs end to end, the
relay ([capy-watch-gateway](https://github.com/ciranda-dev/capy-watch-gateway)) forwards ciphertext. A relayed node can dial and not accept, so everything it does is a dial: to the blind
peers that keep the rooms, to the words device while linking, and to members online when it is told to look for them.

**A gateway for each organization.** The build names one gateway (`CapyRelayURL`) and its blind peers; the link and
every room go through it until the app is given a map,
`setGateways { orgs: [{ id, name, gateway, blindPeers, rooms, hosts }], others: [{ id, name, rooms, hosts }] }` (`lib/gateways.js`),
each room named by its discovery key in hex. `others` are the organizations with no gateway of their own: their rooms
stay on the build's, and a build from before them reads the map without them. An organization's `id` and `name` are
what the room list, a room and its notifications show it by (`rooms` gives each room's `org`, `orgs` lists them, the
notification's worklet reads the kept map); an iPhone that names none leaves its rooms unlabelled. `hosts`
(`{ [room]: hostName }`, each one of its `rooms`) are the rooms another organization shares with it: they go with its
rooms and are labelled with the host's name. A room an organization in `orgs` names goes through that
organization's gateway
(and its blind peers, or the build's when it names none), each gateway on a session of its own (`lib/network.js`), and
a room no organization names stays on the build's. The map is kept in `gateways.json`; when it changes, a room that
moves is filed on its new gateway's session and the session it left is made again without it, as blind-peering can't
drop a core, and a gateway with no room left is closed. Each gateway takes the push registrations of its own rooms.

**The iPhone.** The watch is the companion of Capy on the iPhone (`dev.ciranda.capy`) and runs without it
(`WKRunsIndependentlyOfCompanionApp`): with no iPhone app it links with the code it shows, as before. Over
WatchConnectivity (`app/Watch/Phone.swift`) the iPhone can send a message or a user info `{ nameplate, secret, again }`, a
code it chose and already typed into its own link, and the watch, not linked, starts its link with it
(`startLink { nameplate, secret }`). With `again: "1"` the code is for a watch already linked (`linkAgain`): it runs the
same link with the device key and the account key it kept, the account's device (capy-worker's
`watch-link-start { again: true }`) asks nobody, since the key proven in Noise is the one the watch's lineage attests,
and adds it to the rooms it isn't in. The iPhone does that by itself at its start and each time its rooms grow, so a
room joined after the link reaches the watch once both are in reach. It also sends an application context
`{ gateways }`, the JSON of the `setGateways` map, which the watch applies whenever it changes and again after an erase.

| piece                | where                              | what                                                                                                       |
| -------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `index.js`           | capy-watch                         | `Watch`: the store, the link, the rooms, which gateway each room goes through, `watch.json`                |
| `lib/network.js`     | capy-watch                         | one gateway's session: the relayed DHT, Hyperswarm and the blind peers' client, made again when it ends    |
| `lib/gateways.js`    | capy-watch                         | the iPhone's map, checked whole: each organization's gateway, name and rooms                               |
| `lib/link.js`        | capy-watch                         | the watch's side of the link (capy-worker's `watchlink.js` is the words device's)                          |
| `lib/room.js`        | capy-watch                         | a room: its writers read and checked, messages and voice messages opened, texts and voice messages written |
| `lib/keys.js`        | capy-watch                         | the keys a page can't open, asked of the members' devices online on the room's presence channel            |
| `lib/contacts.js`    | capy-watch                         | the account's contacts, contact requests and direct rooms, read from its devices' writers                  |
| `watchchannel.js`    | capy-worker main                   | the link's mailbox on one channel of the connection the watch dials                                        |
| `lightwriters.js`    | capy-worker main                   | every member's device wakes the watch's writer in its room's Autobase                                      |
| `@ciranda/dht-relay` | `ciranda-dev/hyperswarm-dht-relay` | what a relayed client needs that dht-relay 0.4.3 lacks (below)                                             |

## Decisions

**The relay's gaps, fixed where they are.** Five commits in `@ciranda/dht-relay`, the fork, each with a
test that fails without it (the fork's `npm test`: 20 tests, 64 asserts, 3 of them upstream's skips):

- `db6a5de` a Noise reply that comes after its handshake completed is ignored: a retried handshake request through
  the relay can bring its reply twice, and the second one threw outside any handler and ended the worklet. A reply
  that doesn't open ends the handshake as refused. Found here, by a test that restarts the relay
  (`test/handshake.mjs` in the fork).

- `ca86d10` a relayed stream has a round trip time: blind-pairing 2.3.1 sends a request only on a channel whose
  `rawStream.rtt` is below Infinity, and a relayed stream had none, so pairing never sent (FINDINGS: 270 s). It is
  0, what a UDX stream reads before its first sample (libudx reads `srtt == 0` as unknown); measuring it would need
  a new relay message. The test pairs a relayed candidate with a member on the testnet (`test/pairing.mjs`). This is
  dht-relay's to fix, not blind-pairing's: the relay's streams stand in for hyperdht's, whose raw stream has `rtt`.
- `73e5ab1` a relayed node is `destroyed` only once it is: the getter compared a boolean with `null`, so it was always
  true, and blind-peering, which checks `dht.destroyed` before it connects, never reached a blind peer. Found here.
- `8194e53` and `3da87b8` (before this work): the remote peer's keep-alives dropped without custody, no unhandled
  rejection when the stream fails to open.

Still missing in dht-relay, and not needed by what is built: mutable and immutable records (blind-pairing's DHT
fallback when no member is online, which room joins and links don't use while a member is), and accepting
connections.

**The link: the watch-link design, over the swarm, not capy-worker's device link.** A watch has no camera and no
keyboard: the device link's `capy://device/…` (about 100 characters, or its QR code) can't reach it, so the watch
shows a short code and the person types it on the device that keeps the words. A short code needs a PAKE: SPAKE2
makes each guess of the six characters one live try that ends the link, where a key derived from them would be
tested offline by anyone who sees the DHT. And the device link makes a full device of the account (the pairing
secret, a writer in the account's Autobase), which the watch can't run. So the link is the watch
link's (capy-worker's `watchlink.js`, `lib/link.js` here): SPAKE2, Noise XXpsk0 with the watch's own device key, Accept, the welcome (the identity, the lineage
the words made for this watch's key, the account's keys, the rooms), and a light writer per room that the words
device adds with the watch's signed join. Only its mailbox moved: the words device announces a topic made from the
four digits and the watch, looking it up through the relay, dials it; the mailbox's messages run on one Protomux
channel of that connection (`watchchannel.js`), and `watchlink.js` is unchanged. The gateway's mailbox, which learned
nothing but sizes, is gone; the inner Noise is now inside the connection's own Noise, kept so the link stays one
protocol, the one the earlier Swift client and its vectors (in this repository's history) were checked against. Collisions of four digits find another words
device, whose SPAKE2 fails: that link ends as a wrong code would, and the watch shows a new one.

Blind-pairing through the relay is still what the watch needs next: an open room already lets in any
device that sends a join signed over its invite's topic (`Room#_onrequest`, `trust.encodeOpenJoin`), adding its
writer as a plain writer, the way the watch's writers are added; so a watch that reads a room's invite can join it
with any member online, the words device off. `node proof/join.js`: a relayed, non-custodial candidate paired with
Ana's room by its invite in 30 ms, got the room's key and encryption key, and Ana's device had added its writer with
its signed join (Node, loopback, one run; no capy-worker change).

**Reading the writers, not the view.** A room's indexed view (HyperDB, signed by its indexers) would carry apply's
results, but it advances only while an indexer is online, and the indexers are the owner's devices: in the person's
own rooms, the very devices that are off. So the watch reads each writer's core (from the welcome, then from signed
`add-writer` records it meets), raw, from its newest block back, 32 blocks a request; each block decoded with
Autobase's public `decodeValue` and capy-worker's `spec/dispatch`; through blind-peering's own connection to the blind
peer, on which its store replicates (the blind peer serves any core it keeps on request).

**Opening.** A message's `info.wrapped` is its place in its author's keys core (named by the author's
`set-prekey`, found in their writer); the block there (keybox.js) holds the secret sealed to each device's newest
prekey, and the watch opens the one sealed to one of its own, then the box (shred.js, AES-256-GCM, the room and the
id as additional data). A message from before the watch's prekey existed has no copy for it, so the link brings its
key: after the joins in its writers message (a device that predates it reads only the joins) the watch asks, for each
room it has no whole history of, the keys of the messages before the one its last link got to ('' to start from the
newest), and says how many parts it takes (128, past the link's other 32 messages). Once `added` is sent, the
account's device sends, a room in turn, batches of the next 100 messages of each room it asked for and was added to
(capy-worker's `watchhistory.js`: a message's key, or its newest edit's, with its author and writer; never a deleted
one, never a secure room's), one Noise part each, then `done`; a device quiet for 20 s ends it. The watch keeps its
link as soon as `added` comes and, once the link ends, each batch in `given/<room>` (below), taken from the account's own
device in Noise with no check that it opens (a page uses one only if it does), and the place it got to in `watch.json`,
so a link the network cuts short keeps what it brought and the next link again asks from there. For what no
link brought the watch asks the members' devices online, as they ask each other (`lib/keys.js`, capy-worker's `presence-keys.js` and
`keyrounds.js`): on each connection to a member it opens the room's `capy/presence` channel and speaks only its keys
message, the capability made from the room's encryption key and the connection's handshake (`keyCapOf`), then, as
soon as the other side's capability checks out, the person's identity signed over that handshake by the watch's
lineage (a member closes a channel that says no identity within 30 s). Only once the room's history was read whole,
and while the watch is in the room, it asks for the ids of what a page shows locked: the longest unasked first, newest
first among them, 128 a message and at most 512 a room's channel in any minute, whatever asks (a page, a message it tails
locked, the history's end, a new connection); an id not given is asked there again after a minute, then twice as long
each time, at most six times on a channel, with no page or tail needed to ask it, and what the minute held back is asked as soon
as the minute has passed (on the monotonic clock, never the device's). Every ask meets again a connection left with no channel, and a member's device that opens the channel again is met
too, together at most 8 times in 10 s a connection, as a member meets one (`presence-budgets.js`). Nothing is said before the other
side proves the room's key, and nothing more is given than any device with that key already gets from them; a key is
taken only if it opens its own message's box (or its edit's), never for a message the records hide, and kept in a
core of its own (`given/<room>`, sealed with the room's key, each entry checked on its own as it is read), so those
messages open again with every member off. A message hidden since (deleted, its author banned, gone or purged, its
writer removed) drops its keys from that core, and all of them go once the watch is out of the room. Its own hello is never sent, so the watch isn't shown online. No capy-worker change. A secure room
keeps no history, so the watch never asks for, takes or keeps a key of one: capy-worker's `account-links.js` leaves
secure rooms out of the link, and a room asks and takes only once its own first writer's `add-room` (its first 32
blocks) is read and says it isn't secure or ephemeral (`secure: false` in `watch.json`); 32 blocks with no
`add-room` settle it as secure.

**Voice messages.** A voice message's pieces and end (`@capy/add-video`) count only from the writer of its message,
the first of each place, as capy-worker's apply takes them; its end gives its length and waveform, and the same
rules every device holds it to (`rules.js`: 5 minutes, the bytes its length allows, 600 pieces) say whether it is
ready, still coming or refused by everyone. Its WebM is its pieces in order from its own core, opened with
`mediaKeyOf(secret)`, only on a tap; heard live, its end says the message again, now whole.

**Writing as a light writer.** Its writer per room: a v1 single-signer core of a key pair derived from the watch's
device key and the room's key, hypercore's default encryption with the room's encryption key; blocks through `Autobase.encodeValue`, the first
with one causal head, the block that added its writer (the link's `added` gives it, kept as the room's `head`), so no
member orders that block before its writer and skips it, and the rest with none. A `set-prekey` a day; each message's secret wrapped to every other device's newest
prekey (the welcome's, then the newer ones it reads, kept in `watch.json`), and to its own, so it reads its own
messages again after a restart, in a keys core of its own; a send no other device could read fails instead; a voice message as the desktop
writes one (a Hyperblobs core sealed with `mediaKeyOf(secret)`, 32 KiB pieces, the message, the pieces' records, the
end with its length and waveform); everything filed with the blind peer under the room, with the same target and
referrer the words device uses (the room's key), so the order of the two filings no longer matters. Members' devices
hold and wake its writer (capy-worker's `lightwriters.js`): Autobase 7.28.2 doesn't look at a writer
nobody wakes. "Sent" is a blind peer holding every block of it (`room.held()`, which `send` waits for up to 20 s
and answers as `held`): a watch can be suspended at any moment, and what only it holds reaches nobody until it runs
again. The prekey turns over once a day while the app runs, sending or not, and a failed turn tries again.

**Contacts.** The watch reads the account's own records as it reads a room's: each device's writer of the account
(the first is the account's key, the others come from its `@capy/set-device` records), raw, through the blind peers
that keep the account, opened with the welcome's account encryption key. It takes what capy-worker's account apply
takes, contacts and offers signed by the account's identity and the newest of each winning: `@capy/set-contact` (the mutual
ones are listed, by their nickname, else the name kept with them, else the one a room of the watch shows, else the
one they asked with; a blocked one is not), `@capy/set-contact-offer` (the contact requests still `new`, from someone not blocked, are counted)
and `@capy/add-room` from any of its writers (which rooms are direct, and each room's pin and mute, the newest of any
device winning as the account's apply merges its prefs; a room the account has no mute for is as the link said). A
listing of the rooms reads the account again, at most once every 30 s (the read ends after the listing has answered), and a pin or a mute the app wasn't
told of is said as a change of the list (`rooms`), which lists the rooms again without reading any room's page; a
mute goes to the gateways too, so a muted room's pushes stop. The list shows the pinned rooms first, the newest pin
on top, as the phone does. A contact's direct room is a direct room of the watch whose only other
member is them; a status is their newest profile's in the rooms the watch reads. What it read, and how far into
each writer, is kept in `watch.json`, so each read starts where the last one ended (a `watch.json` from before the rooms' prefs
reads the account again from its start, once). It writes nothing to the
account: the watch isn't one of its writers, and answering a request or starting a direct room takes a device of the
identity (capy-worker's `contactpost.js` delivers them), so the list says to do those on the iPhone. As in its rooms,
a revoked or removed device's records still count, its pins and direct rooms too: each writer is read on its own, so
nothing places what a device wrote before or after its removal. It needs capy-worker 1.4.0's records (`saved`, `mutual` and the
rest of `@capy/contact`), on the account's devices and in its own build: without them nobody is mutual, and the
list is empty.

**Keys.** In the proof, `watch.json` (0600, written whole through a temporary file, one write at a time): the device
key pair, the lineage, the rooms' keys, the writers let in after the link, the other devices' newest prekeys, its own
prekeys' private halves, and the contacts read from the account (`contacts`). On a watch the same file, in the App Group's container (below).

**The relay's session.** The relay ends a session it hasn't heard from in 60 s, as when watchOS suspends the app.
Everything over it goes with it, so the watch makes a new one 5 s later, or at once when the app comes back
(`reconnect`), joins its rooms' topics again and files its cores with the blind peers again. A block that doesn't
come in 20 s ends that writer's page there; a page with no peer for any writer fails as offline.

## Proven, with nothing emulated

`node proof/run.js` (`--n 200`, three runs each way; `proof/runs/*.json`): a testnet, a real blind-peer 3.16.0, the
relay (dht-relay-http in Node over a testnet node), and two people as capy-worker runs them (every
device wired as its `main.js`: the store and one protomux-wakeup on every connection, the blind peers' client on it):
Ana owns the room "Design", Bruno joined it. The watch is a Bare v1.36.2 process with libqjsng 8f10631
(built the way `proof/bare.sh` builds today's), its only network bare-fetch to the relay.

1. The watch shows a code; Bruno's words device takes it, Accept is pressed; the watch is in the room with its
   writer, and Ana's and Bruno's rooms take its prekey (through the blind peer and the members' wakeup).
2. Ana writes n messages and a photo, Bruno one from his Mac; every core is on the blind peer; then **every device of
   Bruno's goes, and Ana's**: only the blind peer and the relay are left.
3. A new watch process on the same storage (a cold start): the newest 50 messages, every one opened with its copy
   for this watch, Bruno's own among them; the photo's bytes, equal to the file.
4. Ana comes back (Bruno's devices stay off) and writes: the watch hears it and opens it.
5. The watch writes a text and a voice message (the watch's own WebM/Opus fixture, `vectors/fixtures/voice-watch.webm`): Ana's room lists and opens the
   text, and reads the voice message's bytes, equal to what the watch sent, with its length and waveform.
6. With `--members` off (the default), the watch's swarm had no connection at all: everything went through the blind
   peer. With `--members`, it also looked the room up and dialled Ana.

**The numbers** (medians of 3 runs, their range in brackets; `node proof/summarize.js` over `proof/runs/`). Loopback
hides a network's round trips, so the "relay +100 ms" column puts 100 ms before every HTTP request at the relay: a
far relay, emulated, the one column here that is. "The watch alone" is the second watch process, from its start to
its close (cold start, the page, the photo, hearing Ana, the text, the voice message).

|                                                     | n 200, blind peer only | n 1,000 (1 run) | n 10,000 (1 run)  | n 200, relay +100 ms | n 200, E-cores      |
| --------------------------------------------------- | ---------------------- | --------------- | ----------------- | -------------------- | ------------------- |
| link, ms                                            | 3,082 (3,075–3,084)    | 3,074           | 3,086             | 1,628 (1,612–1,633)  | 3,083               |
| link, peak footprint MiB                            | 75.0 (74.8–75.4)       | 75.4            | 74.9              | 75.2                 | 74.9                |
| prekey taken by Ana's room, ms                      | 20 (19–30)             | 20              | 20                | 839 (833–843)        | 20                  |
| cold start to the rooms open, ms                    | 46 (41–54)             | 41              | 47                | 45                   | 87 (76–88)          |
| newest 50, ms                                       | 64 (64–66)             | 62              | 77                | 3,567 (3,552–3,578)  | 339 (324–356)       |
| newest 50: blocks, requests, KB down                | 103, 73, 114           | 105, 68, 116    | 143, 79, 142      | 103, 61, 114         | 103, 72, 114        |
| photo of 295,042 B, ms                              | 8 (8–9)                | 8               | 9                 | 639 (635–640)        | 34 (33–35)          |
| Ana writes → the watch has it open, ms              | 8 (8–9)                | 10              | 15                | 624 (531–625)        | 22 (19–26)          |
| the watch's text → a blind peer holds it, ms        | 21 (21–22)             | 20              | 21                | 627 (623–646)        | 20                  |
| the watch's text → Ana's room opens it, ms          | 24 (23–24)             | 23              | 73 (listed at 24) | 631 (630–653)        | 33 (32–34)          |
| the watch's voice message → Ana's room lists it, ms | 24                     | 25              | 24                | 1,056 (1,053–1,060)  | 53 (28–56)          |
| the watch alone: peak footprint MiB                 | 64.7 (63.8–64.8)       | 64.4            | 64.8              | 65.4 (65.1–65.7)     | 64.4 (63.8–64.5)    |
| the watch alone: max RSS MiB                        | 76.8                   | 76.5            | 76.9              | 77.4                 | 76.5                |
| the watch alone: CPU ms                             | 580 (580–590)          | 600             | 630               | 840 (810–860)        | 2,880 (2,630–3,110) |
| the watch alone: requests, KB up / down             | 140, 78 / 413          | 134, 78 / 415   | 150, 80 / 441     | 115, 78 / 414        | 128, 78 / 413       |

With `--members` (the watch also looks the room up and dials Ana while she is online) the same numbers within a
millisecond or a request (`proof/runs/n200-members-*.json`). A page costs about the same whatever the room holds:
103, 105 and 143 blocks for the newest 50 of 200, 1,000 and 10,000 (Ana's 10,000 took her device 121 s to write).
With 10,000 messages Ana's room listed the watch's text 24 ms after its append and opened it 49 ms later, once the
copy of its secret came from the watch's keys core: the first n 10,000 run's check took a listed message for an
opened one and failed; the proof now waits for it to open. The link's time is
mostly the watch's next lookup of the four digits' topic, every 3 s (`watchchannel.js` LOOK_EVERY); its footprint is
argon2id's 16 MiB (SPAKE2's password stretching, on both sides). Loading the code is most of the footprint:
capy-watch loaded and idle is a 54 MiB footprint, 31.7 MiB of JS heap, of which keet-identity-key is 5.9 MiB (its
dependency bip39-mnemonic parses a 592 KB table of every language's words at load, for `verify` and `attestData`
that never use it), Corestore 7.1, Autobase 2.3 (for its two value codecs) and capy-worker's modules 3.4.

The first measured set (not kept) found that the watch read back through all of a writer to find
its keys core: 217 blocks for the newest 50 of 200, 1,019 of 1,000. Fixed (`1cdd501`, below), and measured again.

`npm test` (brittle, Node then Bare, Holepunch's Bare v1.35.0 with V8): the same flow in one process, and a wrong
code ending the link on both sides; 2 tests, 9 asserts each way.

## What the watch checks itself, and what it can't

It checks, for every block it shows: Hypercore's signature and Merkle proof (every block it takes from a peer); that
the block is in a writer of the room it knows (the link's, or one a signed `add-writer` named) and for which identity;
that the record is a message by capy-worker's own `record.message`; that the identity signed it
(`identity.signable.sealed`, keet-identity-key's chain down to the person's words); that its box opens with a copy
sealed to this watch; that a prekey it wraps to is signed by its writer's identity.

**What apply decides, read from the writers** (`lib/records.js`). Besides its messages, the watch reads every block
of each writer once (`room._scan`, 32 blocks a request, after a page's newest) for the records apply takes, each held
to capy-worker's own shape check (`checks.record`, `trust.isBanRecord`, `actions.isReactionRecord`, `votes.shape`) and
signature (`identity.signable`), from the writer apply would take it from (an owner's from the room's first writer, a
claim from its own, a vote or a close from a writer of its voter). What it found is kept in a core of its own
(`records/<room>`, sealed with the room's key) and the place it read each writer to in `watch.json`, so a start reads
only what came since. Then apply's rules, in `roles.js`, `room-people.js`, `room-info.js`, `room-messages.js`,
`room-edits.js` and `votes.js`, over the records in the order of the times they were signed at:

- **Revocations** (`@capy/revoke-device`): a lineage the account revoked signs nothing from the revocation's time on
  (`lineage.js`'s `signerIn`): its messages and records are dropped, what it signed before stays. A revocation of this
  watch's own lineage is its removal from the account: its rooms say so and it writes nothing more. A removed device's
  writers (`@capy/remove-device` over the room's `@capy/claim-writer`s) are no writers from then on.
- **Bans, mutes, purges and departures**: by the owner, or an admin over anyone who doesn't run the room
  (`maysBan`); a banned or muted person's messages from then on are dropped, a purge drops theirs up to its time, a
  departure theirs after it until a new `add-writer` lets them in again. Reactions and edits from someone muted or
  banned then aren't taken. Nothing is wrapped to the banned, the gone or a removed device (`keybox.js`'s targets).
- **Roles** (`@capy/set-role`, `grants`): a delete by the owner, an admin or a moderator hides a message as its
  author's own does; a rename or a new picture counts only from the owner or an admin, each a line in the room.
- **Edits**: only its author's, newest by `n`, then time, then the box's hash; opened as a message is, from the copy
  of its secret in the editor's keys core, and shown as edited. **Reactions**: the newest of each person and emoji, 20
  a writer a message. **Pins**: the newest of each message. **Polls**: the votes of the people in the room when it
  came, one counted version each, and its first close by its author or who runs the room that lists only counted votes
  (`votes.ballotView`).
- **Its own standing**: banned, gone or removed from the account, a room says the person was removed and the watch
  sends, reacts, edits and votes no more; muted, that they're muted. The watch writes reactions, edits of its own text
  messages and votes as the person, as the desktop does (`room-meetings.js`'s `_sign`).
- **Notifications**: the room's refusals as last read (who is banned, muted or gone, the revoked lineages, the removed
  writers) are kept in `watch.json`, and a push from any of them shows only its room.

What it still can't do as apply does:

- **The room's order**: the time a record says it was signed at stands in for apply's order, so a record signed
  with an earlier time than it was written at (by a device revoked since, someone banned or muted since, or a demoted
  admin) counts as of that time. The first copy of an id it reads, newest first, wins.
- **What it reads first**: a room's page shows its newest blocks at once and then reads every writer whole, once, from
  where the last reading got to (kept in `watch.json` only after the records it found are in the log); a send, a
  voice message, a reaction, an edit or a vote waits up to 20 s for every writer to be read to its end (waiting for a
  peer as a page does), and otherwise fails with "Capy is still reading this room: try again", so nothing is wrapped
  to someone banned long before the newest page. A writer no peer has (after the wait for one, until the history was
  first read whole) can't be read, so it counts as read at the length the watch knows and never blocks a write; one a
  peer has must be read to a length a peer confirmed.
- **Calls, reports, a removed device without a claim, the account's own mutes of rooms, a secure room's settings**:
  not read (the watch reads no secure room).
- **A room made after the link** comes when the iPhone links the watch again (above), not by itself.

## What the relay and the blind peers learn

The relay (and the TLS proxy in front of it): the watch's IP address; its relayed DHT key pair's public key (random
per start); the blind peer's key it dials and when; the topic of the four digits while linking; each room's topic
when it looks for members (`members: true`); the sizes and times of encrypted frames. Never a secret key (a
non-custodial `connect` carries none), never a core's key or discovery key (they travel inside Noise to the blind
peer), never content.

A member's device the watch reaches (`members: true`): what it learns of any other device with the room's key that
asks it for keys: the person's identity, and the ids of the messages whose keys the watch lacks.

The blind peer: what it learns of any member's device. It holds the room's cores without their encryption key; it
sees a client (from the relay's address, with a key new at every start) ask for the room's writers and keys cores and
file the watch's own under the room's key, and their sizes and times. Not what they say.

Both, together: that some client behind that relay reads that room.

## What is still to do

The watch's side of capy-worker is on its main (`watchchannel.js`, `watchlink.js`, `lightwriters.js`, `spake2.js`,
`watchpush.js`). Still to do, not built:

1. The welcome's prekeys could name their keys cores (the earlier Swift client's `room2` had them). Without them the watch reads
   a writer's first blocks for its first prekey (a device publishes one before its first message, and every prekey
   of a writer names the same keys core): one request more per writer. Reading back for it instead read every block
   of a writer whose only prekey came before its messages (the first measured set: 217 blocks for the newest 50 of
   200, 1,019 of 1,000), now fixed.
2. Rooms after the link with no iPhone: the welcome has the account's key and encryption key, so the watch can read
   the account's writers as it reads a room's (its `add-room` records carry each room's invite) and join a new room
   through blind-pairing with any member online (above); renames, the account's mutes, the watch's own removal from
   there too. Today they come only when its iPhone links it again; the watch reads the account's writers for its
   contacts only (above).

## The app

All of the watch's logic is this JavaScript, in Bare with QuickJS-NG; Swift is only what watchOS asks for.

- **The worklet** (`app/worklet.js`): capy-watch through bare-kit-swift, on a thread of its own, as `bare-watchos` runs
  its switch. Its `fetch` is bare-foundation's URLSession. `Bare.argv`: the folder it keeps the watch in (the App
  Group's container), the relay's URL, the blind peers' keys. It answers newline-delimited JSON on `Bare.IPC`
  (`app/rpc.js`): requests `{ id, method, params }` (`state`, `startLink` (with the iPhone's code or none), `linkAgain`, `cancelLink`, `rooms`, `orgs`, `contacts`, `page`, `file`,
  `voice`, `send`, `sendVoice`, `registerPush`, `setGateways`, `reconnect`, `erase`), replies `{ id, result }` or `{ id, error }`, and events
  `message`, `deleted`, `link` (a cancelled link ends as `cancelled`, a lost one as `gone`), `error` and `fault` (a store
  it can't move out of the App Group: it refuses to start and leaves the store there for a later start to move). Bytes go as base64. `registerPush` keeps the APNs token and tells each gateway the
  push topics of its rooms that aren't muted (none to one that has no room left), again after a link, a new map and an erase.
  An erase marks itself first, removes `watch.json` before the store (never linked with its store gone, which would fork
  its writers), and a start that finds the mark finishes it.
- **Swift** (`app/Watch`): the app's entry, the screens, the design and the components; `Bridge.swift` starts the
  worklet and passes its lines; `Client.swift` turns its replies and events into `AppModel`'s plain values and
  `AppModel`'s hooks into its methods. Native media: the microphone, Opus through AVAudioConverter in WebM
  (`Media/Codec`), WebP previews through libwebp, as watchOS's ImageIO has no WebP.
- **Notifications**: the service extension (`app/NotificationService`) runs a worklet of its own
  (`app/notification.js`, `lib/push.js`) on each push: it reads `watch.json` from the App Group's container, checks the
  push's proof against a writer of the room before anything is decrypted, and opens the text with the copy of its
  secret sealed to this watch. Anything it can't open shows "New messages". bare-kit-swift has no notification
  service class, so the extension starts a `Worklet` itself.
- **Lifecycle**: the worklet suspends when the app goes to the background (not on wrist down), never while a link,
  a send or a reply runs, and resumes with it, again through the relay if its session went.
- **Build** (`build.sh`): the engine (BareKit.xcframework, QuickJS-NG) and the addon prebuilds of a `bare-watchos`
  checkout; the addons the worklets load that it doesn't build (RocksDB among them: Corestore 7 stores only through
  hypercore-storage, on rocksdb-native) built here the same way, RocksDB with the iOS defines and one patch
  (`patches/`, docs/THIRD-PARTY.md); `bare-link` and `bare-pack` for the two worklets;
  XcodeGen and xcodebuild.
- **Still open**: the keys sit in `watch.json` (0600, in a folder of the App Group's container protected until the
  first unlock and kept out of backups), not in the Keychain.

## Open risks

- **Memory**: the watch alone peaks at a 65 MiB footprint on a Mac's arm64, the link at 75; FINDINGS' estimate for
  arm64_32 (QuickJS-NG's structures at 0.55–0.75× their arm64 size) puts them at 36–49 and 41–56 MiB, an estimate,
  not a measurement. Reported per-app limits: 30 to 80 MB (FINDINGS). Two levers found: bip39-mnemonic's word table
  (5.9 MiB, loaded for nothing here) and argon2id's 16 MiB during the link.
- **CPU**: the watch alone took 2.9 s of CPU on the M5's efficiency cores against 0.58 s on its performance cores, a
  page 339 ms against 64; a Watch SE's S8 has two A13 efficiency cores.
- **The radio**: every read is HTTP requests through the relay; a long-poll holds one open.
- **One relay** is where the watch's network can stop (it can't read anything); a lost session is made again, a
  relay that's down is not replaced.
- **The gaps above**: a watch shows what a room's moderation hid.
