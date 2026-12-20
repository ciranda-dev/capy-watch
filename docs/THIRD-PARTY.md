# Third-party code in the watch app

What the watch app links that isn't this repo's or Apple's, and its license. The fonts (SIL Open Font
License 1.1) are in `docs/VISUAL-DESIGN.md` "Type"; their texts are in `app/Watch/Design/Fonts/`.

## Bare, Bare Kit and their modules (Holepunch, Apache License 2.0)

The engine the worklets run in: Bare and Bare Kit through bare-kit-swift, as a `bare-watchos` checkout builds
them (`build.sh`), and the JavaScript modules and native addons the worklets load (`app/*.bundle`,
`app/addons/`), each under its own license in `node_modules`, Apache-2.0 or MIT for Holepunch's. Settings → About
names Bare.

bare-watchos builds the engine with small patches of its own (libuv, cmake-napi, Bare Kit, bare-kit-swift,
sodium-native), and the worklets load its patched bare-foundation (URLSession data tasks): each patch is listed with
what it changes in [bare-watchos's README](https://github.com/ciranda-dev/bare-watchos#patches) and kept in its
[`patches/`](https://github.com/ciranda-dev/bare-watchos/tree/main/patches).

## libuv (MIT License) and libsodium (ISC License)

Bare's event loop, and the crypto of sodium-native (MIT), which the worklets sign, hash and encrypt with.

## @ciranda/dht-relay (ISC License)

Ciranda's maintained fork of the archived `@hyperswarm/dht-relay` (holepunchto/hyperswarm-dht-relay): the relayed
DHT the watch reaches the swarm through, at `ciranda-dev/hyperswarm-dht-relay`.

## QuickJS-NG (MIT License)

The JavaScript engine Bare Kit is built with on watchOS (through holepunchto/libqjsng), as V8 doesn't run there.

## RocksDB (Apache License 2.0 or GPL-2.0)

Through rocksdb-native, which Corestore stores in. Built for watchOS with one patch of ours,
[`patches/rocksdb-watchos-stack-trace.patch`](../patches/rocksdb-watchos-stack-trace.patch): RocksDB's stack traces
fork a debugger, which watchOS forbids, so on a watch they are left out as on Windows. It goes when RocksDB knows watchOS.

## HdrHistogram_c 0.12.0 (CC0 1.0 or BSD 2-Clause License) and zlib 1.3.1 (zlib License)

Inside bare-performance (Holepunch, Apache License 2.0), the addon behind `perf_hooks`, which capy-worker measures
durations with: its CMake fetches both from source and links them statically. HdrHistogram_c is in the public domain
(CC0 1.0), with the BSD 2-Clause License as an alternative; the watch takes it under CC0.

## libwebp 1.6.0 (Google, BSD 3-Clause License, with the WebM Project's patent grant)

- **What for**: every Capy photo preview and profile photo is a WebP (capy-worker `workers/previews.js`,
  `trust.js`), and watchOS's ImageIO doesn't decode WebP. `WatchImage` (`app/Watch/Media/Codec/Images.swift`)
  decodes them with libwebp's advanced decoder, scaled while it decodes (a preview never becomes more than it
  is shown at).
- **How it is built**: from source, never a binary. `app/project.yml` pins
  `https://github.com/SDWebImage/libwebp-Xcode.git` at revision `2b5256c29ff4e20f2a0d5ee863b62b1a22144434`
  (its tag `1.6.0`): a SwiftPM manifest around a git submodule that is Google's own
  `https://github.com/webmproject/libwebp` at commit `4fa21912338357f89e4fd51cf2368325b59e9bd9`, the
  commit of libwebp's `v1.6.0` tag. The wrapper's own `LICENSE` is Google's BSD text.
- **What it costs**: about 122 KB of the app's binary per slice (measured from the Release link map on
  2026-11-06); only the decoder is reached.
- **Its text**: `app/Watch/Design/Licenses/libwebp-LICENSE.txt` (libwebp's `COPYING` and `PATENTS`, in the
  app's bundle), and Settings → About names it ("libwebp, Google, BSD 3-Clause License.").

```
Copyright (c) 2010, Google Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

  * Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in
    the documentation and/or other materials provided with the
    distribution.

  * Neither the name of Google nor the names of its contributors may
    be used to endorse or promote products derived from this software
    without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

The patent grant (`PATENTS`) is in the bundled file beside it.
