<h1 align="center">Capy for Apple Watch</h1>

<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">Capy on your wrist: read your rooms, open the messages and reply as yourself, with no iPhone nearby.</p>

<p align="center">
  <img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue">
  <img alt="watchOS" src="https://img.shields.io/badge/watchOS-lightgrey">
</p>

## Why Capy on a watch

- **A device of your own account.** The watch links to your Capy account with a short code you type on the device that keeps your 24 words, and reads your rooms as your other devices show them: messages, edits, reactions, pins, polls, photos, files and voice messages, the room's name and picture, and who was banned, muted or removed, and your contacts. You react, vote and edit your own messages from it too.
- **No iPhone needed.** It reaches the peer-to-peer network by itself, through a relay over HTTP that never holds its keys: Noise runs end to end and the relay forwards ciphertext. With Capy on your iPhone, it links without a code to type and reaches each organization's rooms through that organization's gateway.
- **Straight to your rooms.** Once linked, it opens on your rooms, each with its organization's name, and rooms you join later on another device come to the watch too.
- **Who is free.** Each sender's status under their name, until it clears.
- **Your contacts.** Your contacts are listed on the watch; start a chat or answer a request on your iPhone.
- **Your language.** English, Português, Español, العربية, 简体中文, Français, Italiano, Deutsch, Nederlands, Polski, Русский, Українська, Türkçe, 日本語, 한국어 and हिन्दी.
- **Peer to peer like the rest of Capy.** It reads each room from the blind peers that keep it and writes as a light writer that your other devices take in. [`DESIGN.md`](DESIGN.md) says how, what it checks and what it can't.

All of it is JavaScript running in [Bare](https://github.com/holepunchto/bare) with QuickJS-NG on watchOS; Swift is only
what watchOS asks for: the app's entry, the screens, the bridge that starts Bare and passes its messages, and native
media (the microphone, Opus, WebP).

## Platforms

| System              | Version | Status |
| ------------------- | ------- | ------ |
| watchOS 10 or later | 0.1.4   | Beta   |

## Install

Capy for Apple Watch is not in the App Store: [build it from source](#build-from-source).

## How it fits

| Repository                                                              | What it is                                                                                          |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [capy](https://github.com/ciranda-dev/capy)                             | The desktop app for macOS, Windows and Linux (Electron)                                             |
| [capy-mobile](https://github.com/ciranda-dev/capy-mobile)               | The phone app for iPhone and Android (Expo, React Native)                                           |
| **capy-watch** (this one)                                               | The Apple Watch app, on Bare                                                                        |
| [capy-worker](https://github.com/ciranda-dev/capy-worker)               | The Pear-end every app runs: rooms, calls, files, devices and the on-device AI                      |
| [capy-watch-gateway](https://github.com/ciranda-dev/capy-watch-gateway) | The relay that carries a watch to the peer-to-peer network over HTTP, without custody               |
| [capy-kit](https://github.com/ciranda-dev/capy-kit)                     | A company's own servers for Capy: blind relay, blind peer, bootstrap nodes, watch and push gateways |

Capy Enterprise (organizations, roles, seats and licenses for a company) is a commercial extension of capy-worker, made by Ciranda: [capy.ciranda.dev/enterprise](https://capy.ciranda.dev/enterprise).

## Build from source

Needs macOS with Xcode 26, Node 24 or later and [XcodeGen](https://github.com/yonaskolb/XcodeGen). The engine comes from
a checkout of [bare-watchos](https://github.com/ciranda-dev/bare-watchos) (Bare v1.40.2, bare-kit v3.5.2, bare-kit-swift v2.6.1),
built there with its `./build.sh`:

```sh
BARE_WATCHOS=../bare-watchos ./build.sh
```

It links that checkout's Bare Kit (QuickJS-NG) and takes its watchOS prebuilds, builds the other addons the worklets
load, links them and packs the worklets (`app/worklet.bundle`, `app/notification.bundle`), generates the Xcode project
and builds the app for the watchOS simulator and, unsigned, for watchOS devices. After a change to the JavaScript,
`./build.sh bundle app`; after a dependency changes, `./build.sh bundle`, `npm run notices`, then `./build.sh app`.

The relay and the blind peers are build settings: `CAPY_RELAY_URL` (https in a release; a Debug build names
`http://127.0.0.1:49443`) and `CAPY_BLIND_PEERS`, comma separated:

```sh
BARE_KIT_LOCAL=1 xcodebuild -project app/CapyWatch.xcodeproj -scheme CapyWatch -configuration Release \
  -destination 'generic/platform=watchOS' CODE_SIGNING_ALLOWED=NO \
  CAPY_RELAY_URL=https://relay.example.com/v1/relay CAPY_BLIND_PEERS=<key> build
```

`CAPY_RELAY_URL=<https address> ./build.sh release` makes Release builds for watchOS devices and the simulator, signed ad hoc with their entitlements, zipped with their SHA-256 in `build/release`. A `v*` tag runs it on GitHub (`.github/workflows/release.yml`, with the repository's variables `CAPY_RELAY_URL` and `CAPY_BLIND_PEERS`) and attaches them to the release, for Capy on the iPhone to embed.

To run it in the simulator against people on this Mac, start `node tools/member.js`, then
`./build.sh run` with `RUN_ARGS='-blindPeers <the key it printed> -autoLink 1 -openRoom 1'` and type the code the watch
shows into `member.js`: the watch opens the room with Ana's message, photo and voice message, then her pin, edit, reaction, poll, file and the room's new name and picture. To run it on a watch, add your own `DEVELOPMENT_TEAM` to the settings in `app/project.yml`.

## Test

```sh
npm install
npm test             # Node, then Bare
npm run lint
```

The tests run the watch against a local testnet with a real blind peer and people's devices as
[capy-worker](https://github.com/ciranda-dev/capy-worker) runs them. `./build.sh test` runs the app's Swift tests
(`app/Tests`) in the watchOS simulator.

## Layout

| folder             | what                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `index.js`, `lib/` | the watch: the link, the rooms, the push it opens, what it keeps                                          |
| `app/`             | the watchOS app (XcodeGen `project.yml`): the worklets, the SwiftUI screens, the notification extension   |
| `test/`            | the watch against a local testnet with a real blind peer and people's devices as capy-worker runs them    |
| `proof/`           | the measured runs `DESIGN.md` quotes, and `bare.sh`: Bare with QuickJS-NG for this Mac, to run them       |
| `tools/`           | `member.js`: a local testnet, relay and member for a simulator run                                        |
| `vectors/`         | test vectors of Capy's wire as capy-worker makes it, and media fixtures ([`vectors/`](vectors/README.md)) |
| `docs/`            | the app's visual design, the third-party code, and what the probe measured (`FINDINGS.md`)                |

## Project

|                                                                                        |                                                                                  |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [DESIGN.md](DESIGN.md)                                                                 | How the watch works, what it checks and what it can't, with the measured numbers |
| [docs/VISUAL-DESIGN.md](docs/VISUAL-DESIGN.md)                                         | The app's visual design                                                          |
| [CONTRIBUTING.md](CONTRIBUTING.md)                                                     | How to build, test and send a pull request                                       |
| [SECURITY.md](SECURITY.md)                                                             | How to report a vulnerability, privately                                         |
| [SUPPORT.md](SUPPORT.md)                                                               | Questions, bugs and feature requests                                             |
| [Code of Conduct](https://github.com/ciranda-dev/.github/blob/main/CODE_OF_CONDUCT.md) | How we treat each other                                                          |

Built by [Ciranda](https://ciranda.dev) on Holepunch's [Bare](https://github.com/holepunchto/bare) and HyperDHT, with [bare-watchos](https://github.com/ciranda-dev/bare-watchos).

## Help

For help or a question, write to support@ciranda.dev. For a bug or an idea, open an [issue](https://github.com/ciranda-dev/capy-watch/issues). For a security problem, see [SECURITY.md](SECURITY.md); for a privacy question, write to privacy@ciranda.dev; for Capy Enterprise, a license or a quote, write to hello@ciranda.dev.

## License

[AGPL-3.0-only](LICENSE). Third-party code keeps its own license ([`docs/THIRD-PARTY.md`](docs/THIRD-PARTY.md), the
fonts in `app/Watch/Design/Fonts/`), and the patch in `patches/` is under the license of the project it patches. The Capy and Myna names and logos are Ciranda's ([TRADEMARKS.md](TRADEMARKS.md)): a fork must use its own. Contributions are accepted under the [CLA](CLA.md).

Capy Enterprise is available under a commercial license from Ciranda: https://capy.ciranda.dev/enterprise
