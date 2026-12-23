#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BARE_WATCHOS="$(cd "${BARE_WATCHOS:-$ROOT/../bare-watchos}" && pwd)"
SIMULATOR="${SIMULATOR:-Apple Watch Series 11 (46mm)}"
HOSTS=(watchos-arm64-32 watchos-arm64 watchos-arm64-simulator)
TARGETS=("watchos-arm64-32:arm64-32:" "watchos-arm64:arm64:" "watchos-arm64-simulator:arm64:--simulator")
WORKLETS=(worklet notification)

log() { printf '\n== %s\n' "$*"; }

npm_quiet() { npm --ignore-scripts --no-audit --no-fund --loglevel=error "$@"; }

version() { node -p "require('$1/package.json').version" 2> /dev/null || true; }

step_engine() {
  log "engine"
  test -d "$BARE_WATCHOS/vendor/bare-kit-swift/BareKit.xcframework" ||
    { echo "no BareKit.xcframework in $BARE_WATCHOS: run its ./build.sh first" >&2; exit 1; }
  for h in "${HOSTS[@]}"; do
    test -d "$BARE_WATCHOS/vendor/bare-foundation/prebuilds/$h" ||
      { echo "no $h prebuild of bare-foundation in $BARE_WATCHOS: run its ./build.sh addons" >&2; exit 1; }
  done
  mkdir -p "$ROOT/vendor"
  ln -sfn "$BARE_WATCHOS/vendor/bare-kit-swift" "$ROOT/vendor/bare-kit-swift"
  (cd "$ROOT" && npm_quiet install && npm_quiet install --no-save --install-links "$BARE_WATCHOS/vendor/bare-foundation")
}

needed() {
  local out
  out="$(mktemp -d)"
  for w in "${WORKLETS[@]}"; do
    # bare-foundation is the engine's, built for watchOS only
    (cd "$ROOT" && node_modules/.bin/bare-link --defer bare-foundation --out "$out" "app/$w.js" > /dev/null) ||
      { rm -rf "$out"; return 1; }
  done
  ls "$out" | sed -E 's/^(.*)\.([0-9]+\.[0-9]+\.[0-9]+)\.framework$/\1@\2/'
  rm -rf "$out"
}

prebuild() {
  local src="$1" t name arch flags
  for t in "${TARGETS[@]}"; do
    IFS=: read -r name arch flags <<< "$t"
    # shellcheck disable=SC2086
    node "$BARE_WATCHOS/node_modules/bare-make/bin.js" generate --source "$src" --build "$src/build/$name" \
      --no-cache --platform watchos --arch "$arch" $flags
    if [ "$(basename "$src")" = rocksdb-native ]; then # watchOS has no fork() for RocksDB's stack traces
      local dir="$src/build/$name/_deps/github+facebook+rocksdb-src" p="$ROOT/patches/rocksdb-watchos-stack-trace.patch"
      patch -p1 -R -s -f --dry-run -d "$dir" < "$p" > /dev/null || patch -p1 -d "$dir" < "$p"
    fi
    node "$BARE_WATCHOS/node_modules/bare-make/bin.js" build --build "$src/build/$name"
    node "$BARE_WATCHOS/node_modules/bare-make/bin.js" install --build "$src/build/$name" --prefix "$src/prebuilds"
  done
}

step_addons() {
  log "addons"
  local addon addons name ver dir from src
  addons="$(needed)"
  for addon in $addons; do
    name="${addon%@*}" ver="${addon##*@}" dir="$ROOT/node_modules/$name" from=""
    if [ -d "$dir/prebuilds/watchos-arm64-32" ]; then continue; fi
    for candidate in "$BARE_WATCHOS/node_modules/$name" "$BARE_WATCHOS/vendor/$name"; do
      if [ "$(version "$candidate")" = "$ver" ] && [ -d "$candidate/prebuilds/watchos-arm64-32" ]; then
        from="$candidate"
        break
      fi
    done
    if [ -z "$from" ]; then
      echo "building $addon"
      src="$ROOT/vendor/addons/$name"
      rm -rf "$src"
      mkdir -p "$ROOT/vendor/addons"
      cp -R "$dir" "$src"
      rm -rf "$src/prebuilds"
      # bare-compat-napi 1.4.2's js.h redefines a type of the libjstl that quickbit-native 2.4.9 pins
      (cd "$src" && npm_quiet install && npm_quiet install --no-save --install-links "$BARE_WATCHOS/vendor/cmake-napi" \
        bare-compat-napi@1.4.1)
      if [ "$name" = rocksdb-native ]; then
        # RocksDB's CMake gives iOS these, not watchOS, and without them it finds no byte order
        CXXFLAGS="-DOS_MACOSX -DIOS_CROSS_COMPILE" prebuild "$src"
      else
        prebuild "$src"
      fi
      from="$src"
    fi
    cp -R "$from"/prebuilds/watchos-* "$dir/prebuilds/"
  done
  lipo -info "$ROOT"/node_modules/*/prebuilds/watchos-*/*.bare
}

step_bundle() {
  log "bundle"
  local hosts=() w f
  for h in "${HOSTS[@]}"; do hosts+=(--host "$h"); done
  rm -rf "$ROOT/app/addons"
  for w in "${WORKLETS[@]}"; do
    (cd "$ROOT" && node_modules/.bin/bare-link "${hosts[@]}" --xcframework --out app/addons "app/$w.js")
    (cd "$ROOT" && node_modules/.bin/bare-pack --preset watchos --linked --base . --out "app/$w.bundle" "app/$w.js")
  done
  # The app embeds the addons; its notification extension loads them from there
  {
    echo "targets:"
    for target in CapyWatch NotificationService; do
      echo "  $target:"
      echo "    dependencies:"
      for f in "$ROOT"/app/addons/*.xcframework; do
        echo "      - framework: $(basename "$f")"
        if [ "$target" = NotificationService ]; then echo "        embed: false"; fi
      done
    done
  } > "$ROOT/app/addons/addons.yml"
  # the notices the app shows name what these bundles hold: a stale one stops the build
  (cd "$ROOT" && node tools/notices.js --check)
}

xcode() {
  local sdk="$1" destination="$2"
  shift 2
  (cd "$ROOT/app" && BARE_KIT_LOCAL=1 xcodebuild -project CapyWatch.xcodeproj -scheme CapyWatch -sdk "$sdk" \
    -destination "$destination" -derivedDataPath "$ROOT/build/DerivedData" "$@")
}

step_app() {
  log "app"
  (cd "$ROOT/app" && xcodegen generate --quiet)
  xcode watchsimulator "generic/platform=watchOS Simulator" build
  xcode watchos "generic/platform=watchOS" CODE_SIGNING_ALLOWED=NO build
}

step_test() {
  log "test"
  (cd "$ROOT/app" && xcodegen generate --quiet)
  xcode watchsimulator "platform=watchOS Simulator,name=$SIMULATOR" test
}

# Release builds for devices and the simulator, zipped with their SHA-256: Capy on the iPhone embeds them
# Signed ad hoc with their entitlements, which Capy's export keeps when it signs them again
step_release() {
  log "release"
  local version out="$ROOT/build/release" sdk products platform signing app zip
  version="$(node -p "require('$ROOT/package.json').version")"
  : "${CAPY_RELAY_URL:?the gateway a release names}"
  rm -rf "$out"
  mkdir -p "$out"
  (cd "$ROOT/app" && xcodegen generate --quiet)
  for sdk in watchos watchsimulator; do
    products="$ROOT/build/DerivedData/Build/Products/Release-$sdk"
    if [ "$sdk" = watchos ]; then platform=watchOS signing=NO; else platform="watchOS Simulator" signing=YES; fi
    xcode "$sdk" "generic/platform=$platform" -configuration Release CODE_SIGNING_ALLOWED="$signing" \
      CAPY_RELAY_URL="$CAPY_RELAY_URL" CAPY_BLIND_PEERS="${CAPY_BLIND_PEERS:-}" build
    app="$products/CapyWatch.app"
    # Xcode signs ad hoc only for the simulator, where it puts the entitlements in the binary
    if [ "$sdk" = watchos ]; then
      codesign --force --sign - --entitlements "$ROOT/app/NotificationService/NotificationService.entitlements" \
        "$app/PlugIns/NotificationService.appex"
      codesign --force --sign - --entitlements "$ROOT/app/Watch/CapyWatch.entitlements" "$app"
    fi
    zip="CapyWatch-$version-$sdk.zip"
    ditto -c -k --norsrc --noextattr --keepParent "$app" "$out/$zip"
    (cd "$out" && shasum -a 256 "$zip" > "$zip.sha256")
  done
  ls -l "$out"
}

step_run() {
  log "run"
  local udid app="$ROOT/build/DerivedData/Build/Products/Debug-watchsimulator/CapyWatch.app"
  udid=$(xcrun simctl list devices available | grep -F "    $SIMULATOR (" | grep -oE '[0-9A-F-]{36}' | head -1)
  xcrun simctl bootstatus "$udid" -b > /dev/null
  xcrun simctl install "$udid" "$app"
  # shellcheck disable=SC2086
  xcrun simctl launch --console-pty --terminate-running-process "$udid" dev.ciranda.capy.watchkitapp ${RUN_ARGS:-} \
    > "$ROOT/build/console.log" 2>&1 &
  sleep 15
  xcrun simctl io "$udid" screenshot "$ROOT/build/simulator.png"
  cat "$ROOT/build/console.log"
}

if [ $# -eq 0 ]; then set -- engine addons bundle app; fi

for s in "$@"; do
  if ! declare -F "step_$s" > /dev/null; then
    echo "unknown step: $s" >&2
    exit 1
  fi
  "step_$s"
done
