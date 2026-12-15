#!/usr/bin/env bash
# Rotated pages end-to-end check: place signatures and a text upright on
# synthetic pages with /Rotate (leaf, indirect, inherited, offset boxes, a
# turned view) in Chromium, save and flatten them with the Rust writer, and
# check that they are still upright wherever they show.
#
#   e2e/rotation.sh [OUT_DIR]
#
# Env: CHROMIUM (browser binary; default: playwright-core's), CARGO (default
# `cargo`; from WSL use the Windows cargo.exe with CARGO_TARGET_DIR on the
# Windows drive).
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$(realpath -m "${1:-$root/e2e/out/rotation}")"
mkdir -p "$out"
status=0

node "$root/e2e/rotation.e2e.mjs" --out "$out" --stage place || status=1

export ROT_DIR="$out"
cargo="${CARGO:-cargo}"
if [[ "$cargo" == *.exe ]]; then
  export WSLENV="ROT_DIR/p${CARGO_TARGET_DIR:+:CARGO_TARGET_DIR}${WSLENV:+:$WSLENV}"
fi
(cd "$root/src-tauri" && "$cargo" test --lib save_rotated_fixtures -- --ignored --quiet) || exit 2

node "$root/e2e/rotation.e2e.mjs" --out "$out" --stage check || status=1
exit $status
