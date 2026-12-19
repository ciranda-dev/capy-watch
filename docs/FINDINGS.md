# capy-worker on Bare with QuickJS-NG, for an Apple Watch

Measured 2026-11-07 on one Mac (Apple M5, 24 GB, macOS 26.7.1), every network a local `hyperdht/testnet`.
Watch figures are marked **estimate**, with their method.

Engines: Bare v1.36.2 with `BARE_ENGINE=github:holepunchto/libqjsng#8f10631` (QuickJS-NG 0.18.0, the watch build's
commit), against Holepunch's `bare-runtime-darwin-arm64@1.36.0` (V8 14.8). Code: capy-worker f255f95, unmodified.
Relay: dht-relay-http b9b1610 with `@hyperswarm/dht-relay` 0.4.3, always `custodial: false`. The raw results
stayed with the probe that measured them, which is gone; these tables are what it found. "Footprint" is peak memory footprint, what watchOS jetsam acts on.

## Loading capy-worker

639 modules, 5.5 MB of JS (capy-worker's own 2.16 MB; bip39's wordlists 0.86 MB), 23 native addons (13.3 MB).
QuickJS-NG: ~460 ms, JS heap 42.2 MiB, RSS 62.9 MiB. V8: ~180 ms, heap 28.8 MiB, RSS 92.0 MiB.

## Catching up after being away (cold start, N new messages, P-cores, medians)

| engine | network | N | apply ms | keys ms | CPU s | peak footprint MiB |
| --- | --- | --- | --- | --- | --- | --- |
| qjsng | direct | 100 | 520 | 113 | 1.21 | 95 |
| v8 | direct | 100 | 204 | 101 | 0.74 | 142 |
| qjsng | direct | 1,000 | 5,440 | 948 | 7.11 | 157 |
| v8 | direct | 1,000 | 970 | 202 | 2.08 | 228 |
| qjsng | direct | 10,000 | 101,270 | 26,482 | 127.2 | 618 / 1,162 |
| v8 | direct | 10,000 | 8,857 | 36,161 | 28.95 | 1,097 |
| qjsng | relay | 1,000 | 6,928 | 873 | 8.62 | 184 |
| qjsng | relay | 10,000 | 108,005 | 26,941 | 135.45 | 634 |
| qjsng | E-cores | 1,000 | 29,638 | 814 | 33.08 | 158 |

- Autobase 7.28.2 never fast-forwarded a writer that came back (0 of 18 runs): every block is replayed.
- QuickJS-NG is 2.6× (100), 5.6× (1,000) and 11.4× (10,000) slower than V8 on apply; its footprint is 30–35% lower
  up to 1,000 messages. E-cores are 4.7–5.9× slower than P-cores.
- The relay adds 15–25% time, 1.1–1.6 HTTP requests and ~800 B down per message caught up.

## Joining a room that already has history

A fresh join fast-forwards (3→20,018 for 10,000 messages): view in 3.8 s, footprint 321 MiB on QuickJS-NG; the
newest 50 messages readable at once; fetching all 10,000 message keys then takes 73 s.

## Other costs

- `session.create`: 66 ms (QuickJS-NG) vs 76 ms. A local append: 16.1 vs 3.7 ms. A device link, direct: 107 vs
  129 ms.
- Crypto: native code costs the same in both engines; the JS around it is 2–5× slower on QuickJS-NG, under 0.1 ms
  a message in all.
- The light shape (Corestore, Hyperswarm, one encrypted Hypercore, no Autobase), QuickJS-NG through the relay:
  newest 50 of 10,000 blocks in 33 ms, 42 MiB; all 10,000 in 1.8 s, 71 MiB.
- Catch-up memory (heap snapshot at 3,000 messages): Hyperbee's shared key cache (56,171 entries), one Autobase
  Node/Clock/BufferMap per applied block; the growth at 10,000 is not root-caused.

## Incompatibilities

- QuickJS-NG: no `Intl` (`schedule.js` gives meetings no dates, `tasks.js`'s month names throw when a date is parsed
  from text), no `WebAssembly` (`pdf-engine.js`). WeakRef, FinalizationRegistry, BigInt64, Unicode property escapes,
  the `v` flag, lookbehind, `structuredClone` all work. Nothing in apply broke.
- `@hyperswarm/dht-relay` 0.4.3: no `mutablePut`/`mutableGet`/`immutable*`/`findPeer`/`ping`; a relayed stream has
  no `rawStream.rtt`, and blind-pairing 2.3.1 only sends on channels with `rtt < Infinity`, so joining a room and
  linking a device never complete through the relay (270 s). `rawStream.rtt = 0` (the probe's `--rtt-shim`) makes
  both work: the fix belongs upstream. The relayed side can't accept connections (secure rooms can't work).
- capy-worker: `package.json#imports` maps `pear-runtime` to pear-mobile only for ios/android/simulator;
  `Account#_open` awaits the blob server's TCP listener; udx-native can't work on a watch.

## Reference numbers for a real watch

The maintainer's watch is likely Watch6,10 (Apple Watch SE 2nd gen, S8: two A13 efficiency cores, 1 GB RAM). Apple
documents no per-app memory limit; reported: 30 MB (watchOS 3, WWDC16 session 227), 80 MB (watchOS 6.1.1,
developer forums 128390), 35 MB for Apple's own ActivityMonitorApp (watchOS 26.4, forums 816351).
`os_proc_available_memory()` on the watch gives the real one.

**Estimates.** QuickJS-NG's structs on arm64_32 (NaN boxing) are 0.55–0.75× their arm64 size (JSValue 16→8 B,
JSObject 72→40 B), so: capy-worker loaded 44–53 MiB; cold start, room current 71–81 MiB; catching up 1,000 messages
126–140 MiB; the light shape 31–36 MiB. CPU (M5 E-core × 1–3): replaying 1,000 messages 33–100 s; booting 1.8–7.8 s.

## Recommendation

- **(a) capy-worker's rooms on the watch, as they are: no.** Its floor is above two of the three reported limits;
  a catch-up by replay reaches 126 MiB or more and tens of seconds of CPU; through the relay it can't link or join.
- **(b) The same, slimmed: later, not now.** Needs blind-pairing through dht-relay, Autobase fast-forwarding a
  returning writer, a watch entry in capy-worker, key rounds for the newest page only, and a per-room cost measured
  with many rooms. Still an estimated 70–80 MiB floor.
- **(c) Recommended: Bare on the watch as a light Hypercore device of the account.** Corestore, Hyperswarm through
  dht-relay-http (non-custodial), capy-worker's pure modules (`identity` verify, `shred` open, `limits`), no
  Autobase apply. It reads one encrypted feed core per watch, kept by the person's own full device, with the newest
  signed records of each room and their keys wrapped to the watch; it writes with its own writer core per room or an
  outbox its full device posts from. It verifies Hypercore signatures and proofs, the feed's writer and each author's
  signature itself; for room rules (bans, mutes, roles, deletes, revoked lineages) it trusts its own account's full
  device, not a third party.

Privacy, (b) and (c): the relay operator learns the watch's IP, the DHT operations it makes (topic hashes) and the
peers it reaches, and traffic timing and volume; never contents nor any core or encryption key (Noise end to end,
the secret key stays on the watch). Less than the Swift client's old HTTPS gateway, which learned the cores' keys. A watch
needs TLS in front of the relay (App Transport Security).

## Reproduce

The probe's own scripts were not kept. `proof/bare.sh` builds the same Bare with QuickJS-NG for this Mac, and
`node proof/run.js` and `node proof/summarize.js` make and read the runs `DESIGN.md` quotes:

```sh
proof/bare.sh
node proof/run.js --n 200
node proof/summarize.js
```
