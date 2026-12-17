#!/usr/bin/env bash
# Freehand drawing end-to-end check: draw in the real viewer in Chromium,
# save and flatten the document with the Rust writer, then check that the
# strokes show in the saved and flattened copies drawn by pdf.js alone (as
# another reader would show them).
#
#   e2e/ink.sh [OUT_DIR]
#
# Env: CHROMIUM (browser binary; default: playwright-core's), CARGO (default
# `cargo`; from WSL use the Windows cargo.exe with CARGO_TARGET_DIR on the
# Windows drive).
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$(realpath -m "${1:-$root/e2e/out/ink}")"
mkdir -p "$out"
status=0

node "$root/e2e/ink.e2e.mjs" --stage draw --out "$out" || status=1

export INK_DIR="$out"
cargo="${CARGO:-cargo}"
if [[ "$cargo" == *.exe ]]; then
  # Windows cargo from WSL: hand the paths over in Windows form.
  export WSLENV="INK_DIR/p${CARGO_TARGET_DIR:+:CARGO_TARGET_DIR}${WSLENV:+:$WSLENV}"
fi
(cd "$root/src-tauri" && "$cargo" test --lib write_ink_fixtures -- --ignored --quiet) || exit 2

node "$root/e2e/ink.e2e.mjs" --stage saved --out "$out" || status=1
exit $status
