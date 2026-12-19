#!/usr/bin/env bash
# Bare for this Mac with the engine the watch build uses (QuickJS-NG from libqjsng), for `node proof/run.js`:
# proof/bare/build/bin/bare. The pins are bare-watchos's.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BARE=v1.40.0
LIBQJSNG=b0e1b83407b8e467d22233a82ff8b69294eea863
SRC="$ROOT/bare"

if [ ! -d "$SRC/.git" ]; then git clone --quiet https://github.com/holepunchto/bare.git "$SRC"; fi
git -C "$SRC" fetch --quiet --tags
git -C "$SRC" checkout --quiet --force $BARE
(cd "$SRC" && npm ci --ignore-scripts --no-audit --no-fund --loglevel=error)

npx --yes bare-make@2.1.2 generate --source "$SRC" --build "$SRC/build" --no-cache \
  -D "BARE_ENGINE=github:holepunchto/libqjsng#$LIBQJSNG"
npx --yes bare-make@2.1.2 build --build "$SRC/build"
"$SRC/build/bin/bare" -e 'console.log(Bare.version, Bare.platform, Bare.arch)'
