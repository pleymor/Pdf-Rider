#!/usr/bin/env bash
# Redact end-to-end check: mark a synthetic letter in Chromium (found text, a
# dragged box, a page that must become a picture), hand what the app asks to
# the Rust redaction, then open the files it wrote and check the marked text
# is gone (pdf.js and the file's bytes) while the rest is still text.
#
#   e2e/redact.sh [OUT_DIR]
#
# Env: CHROMIUM (browser binary; default: playwright-core's), CARGO (default
# `cargo`; from WSL use the Windows cargo.exe with CARGO_TARGET_DIR on the
# Windows drive).
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$(realpath -m "${1:-$root/e2e/out/redact}")"
mkdir -p "$out"
status=0

node "$root/e2e/redact.e2e.mjs" --out "$out" --stage mark || status=1

export REDACT_DIR="$out"
cargo="${CARGO:-cargo}"
if [[ "$cargo" == *.exe ]]; then
  export WSLENV="REDACT_DIR/p${CARGO_TARGET_DIR:+:CARGO_TARGET_DIR}${WSLENV:+:$WSLENV}"
fi
(cd "$root/src-tauri" && "$cargo" test --lib redact_e2e_fixtures -- --ignored --quiet) || exit 2

node "$root/e2e/redact.e2e.mjs" --out "$out" --stage check || status=1
exit $status
