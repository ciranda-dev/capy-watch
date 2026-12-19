# Test vectors

JSON of what capy-worker's own modules make and answer, with fixed fake keys and texts: the reference for anything
that reads or writes Capy's wire without capy-worker's code. Each file's `meta` names the versions it was made with.

| file                             | what                                                                    |
| -------------------------------- | ----------------------------------------------------------------------- |
| `compact.json`, `flat-tree.json` | compact-encoding and flat-tree                                          |
| `hashes.json`, `cores.json`      | Hypercore's hashes, signatures and proofs of a core                     |
| `carried.json`, `negative.json`  | blocks carried past a short upgrade; tampered proofs and payloads       |
| `autobase.json`                  | Autobase's oplog and its records                                        |
| `capy.json`                      | Capy's `add-message` records, boxes and pushes                          |
| `blind-push.json`                | a phone's sealed push                                                   |
| `watch-push.json`                | a watch's push, as capy-worker makes it, and how the watch opens it     |
| `spake2.json`                    | SPAKE2 (RFC 9382) over edwards25519, the link's password exchange       |
| `link.json`, `link2.json`        | every message of a watch's link, versions 1 and 2 (2 is dropped)        |
| `sync.json`                      | the dropped sync channel of version 2: keys, frames and every message   |
| `voice-write.json`               | a voice message from the watch, piece by piece                          |
| `fixtures/`                      | media the tests and the vectors use: a photo, speech, a desktop's voice |

The scripts that made them read capy-worker's modules and are in this repository's history (`vectors/*gen.js` at
`886f9cd`).

The link's and the sync's context strings (`pear-watch/link/v1`, `pear-watch/sync/v1`, the SPAKE2 identities) keep the
repository's old name: they are wire constants that capy-worker shares, and renaming them would break every link.
