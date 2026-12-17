#!/usr/bin/env bash
# Sticky notes end-to-end check: pin notes in the real viewer in Chromium,
# save and flatten the document with the Rust writer, then check that pdf.js
# alone reads every note in the saved and flattened copies as a standard Text
# annotation with its comment, on its spot, not printed (as another reader would).
#
#   e2e/notes.sh [OUT_DIR]
#
# Env: CHROMIUM (browser binary; default: playwright-core's), CARGO (default
# `cargo`; from WSL use the Windows cargo.exe with CARGO_TARGET_DIR on the
# Windows drive).
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$(realpath -m "${1:-$root/e2e/out/notes}")"
mkdir -p "$out"
status=0

node "$root/e2e/notes.e2e.mjs" --stage place --out "$out" || status=1

export NOTES_DIR="$out"
cargo="${CARGO:-cargo}"
if [[ "$cargo" == *.exe ]]; then
  # Windows cargo from WSL: hand the paths over in Windows form.
  export WSLENV="NOTES_DIR/p${CARGO_TARGET_DIR:+:CARGO_TARGET_DIR}${WSLENV:+:$WSLENV}"
fi
(cd "$root/src-tauri" && "$cargo" test --lib write_notes_fixtures -- --ignored --quiet) || exit 2

node "$root/e2e/notes.e2e.mjs" --stage saved --out "$out" || status=1
exit $status
