#!/bin/bash
# Runs inside the build image (see Dockerfile) with the project at /src. scripts/docker-build.sh calls it.
#   scripts/build.sh engine   only the script engine and the generated files (build/gen), for work on a PC
#   scripts/build.sh          everything, ending with build/*.eap (needs ui/dist: npm run build in ui/)
set -euo pipefail
cd /src
export CARGO_TARGET_DIR=/target
GEN=/src/build/gen
mkdir -p "$GEN"

echo "== generator: bindings.d.ts and docs.json from the WIT files"
cargo build --profile tool -p tools
TOOLS=/target/tool/tools
rm -f "$GEN"/*.d.ts "$GEN"/*.docs.json "$GEN"/*.version
"$TOOLS" gen wit "$GEN"

echo "== script engine (QuickJS as a WASM component)"
cargo build --release -p engine --target wasm32-wasip2
cp /target/wasm32-wasip2/release/engine.wasm "$GEN/engine.wasm"
ls -l "$GEN/engine.wasm"
[ "${1:-}" = engine ] && exit 0

echo "== script engine, precompiled for the camera"
"$TOOLS" precompile "$GEN/engine.wasm" "$GEN/engine.cwasm" aarch64-unknown-linux-gnu

echo "== host (aarch64)"
# C code in dependencies is compiled with the SDK's cross compiler. Only the target-specific
# variables are set, so build scripts that run on this machine keep the native compiler.
SDK_CC=$(unset LD_LIBRARY_PATH; . /opt/axis/acapsdk/environment-setup* >/dev/null && echo "$CC")
SDK_AR=$(unset LD_LIBRARY_PATH; . /opt/axis/acapsdk/environment-setup* >/dev/null && echo "$AR")
[ -n "$SDK_CC" ] || { echo "error: the SDK environment gave no compiler" >&2; exit 1; }
export CC_aarch64_unknown_linux_gnu="$SDK_CC" AR_aarch64_unknown_linux_gnu="$SDK_AR"
cargo build --release -p host --target aarch64-unknown-linux-gnu --no-default-features --features embed
BIN=/target/aarch64-unknown-linux-gnu/release/microservices

echo "== libraries the binary needs to load (no Axis library may be here)"
NEEDED=$(readelf -d "$BIN" | grep NEEDED || true)
echo "$NEEDED"
if echo "$NEEDED" | grep -qvE 'lib(c|m|dl|pthread|rt|gcc_s)\.so|ld-linux'; then
  echo "error: the host is linked against a library that not every device has" >&2
  exit 1
fi

echo "== package"
STAGE=/tmp/stage
rm -rf "$STAGE" && mkdir -p "$STAGE"
cp -r app/. "$STAGE/"
cp "$BIN" "$STAGE/microservices"
(
  cd "$STAGE"
  . /opt/axis/acapsdk/environment-setup* >/dev/null
  acap-build --build no-build .
)
rm -f /src/build/*.eap
cp "$STAGE"/*.eap /src/build/
ls -l /src/build/*.eap "$BIN"
