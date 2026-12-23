#!/usr/bin/env bash
# Build corduroy-web, the Corduroy harness's own build for a web page (X40 in the harness's
# docs/prototypes.md), from the sibling checkout into src/lib/corduroy/, small enough to
# inline: the core and the loop without std, bound to JavaScript by wasm-bindgen as `Agent`.
#
# Needs: the wasm32-unknown-unknown target, `wasm-bindgen` of the version the harness's
# Cargo.lock holds (cargo install wasm-bindgen-cli --version <it> --locked), and `wasm-opt`
# (binaryen) on PATH or through npx. CORDUROY_HARNESS names the checkout if it is elsewhere.
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
harness=$(cd "${CORDUROY_HARNESS:-$here/../corduroy-harness}" && pwd)
out=$here/src/lib/corduroy
target=$harness/target/workbench

wanted=$(awk '/^name = "wasm-bindgen"$/ { getline; gsub(/"/, "", $3); print $3; exit }' "$harness/Cargo.lock")
have=$(wasm-bindgen --version 2>/dev/null | awk '{ print $2 }' || true)
if [ "$have" != "$wanted" ]; then
  echo "wasm-bindgen $wanted is needed (found: ${have:-none}):" >&2
  echo "  cargo install wasm-bindgen-cli --version $wanted --locked" >&2
  exit 1
fi
opt=(wasm-opt)
command -v wasm-opt >/dev/null || opt=(npx --yes -p binaryen@123 wasm-opt)

# Built for size, as the page inlines it: the harness's own release profile is for speed.
(cd "$harness" && CARGO_TARGET_DIR=$target CARGO_PROFILE_RELEASE_OPT_LEVEL=s \
  CARGO_PROFILE_RELEASE_LTO=true CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 \
  cargo build -p corduroy-web --target wasm32-unknown-unknown --release --locked)
wasm-bindgen --target web --no-typescript --out-dir "$out" \
  "$target/wasm32-unknown-unknown/release/corduroy_web.wasm"
# The page always hands init the module's bytes (inlined), so the glue's default of fetching
# it beside itself goes: a bundler would otherwise emit the module a second time.
default="module_or_path = new URL('corduroy_web_bg.wasm', import.meta.url);"
grep -qF "$default" "$out/corduroy_web.js"
sed -i "s|$default|throw new Error('Hand init the bytes of corduroy_web_bg.wasm.');|" "$out/corduroy_web.js"
"${opt[@]}" -Oz --strip-debug --strip-producers \
  --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
  --enable-mutable-globals --enable-reference-types --enable-multivalue \
  "$out/corduroy_web_bg.wasm" -o "$out/corduroy_web_bg.wasm"

revision=$(git -C "$harness" rev-parse HEAD)
git -C "$harness" diff --quiet HEAD -- crates/corduroy-web crates/corduroy-core src Cargo.lock ||
  revision="$revision (with uncommitted changes)"
echo "$revision" >"$out/REVISION"
echo "Built src/lib/corduroy from corduroy-harness $revision: $(wc -c <"$out/corduroy_web_bg.wasm") bytes."
