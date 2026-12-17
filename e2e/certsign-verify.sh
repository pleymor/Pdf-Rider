#!/usr/bin/env bash
# Certificate signatures, checked independently of Windows: signs sample PDFs
# with the Rust code (Windows CryptoAPI, the test certificates of
# src-tauri/tests/fixtures/certsign), then checks each signature with OpenSSL:
# the CMS over the bytes its /ByteRange covers (`openssl cms -verify`, the
# self-signed test certificate as its own trust anchor), SHA-256, the
# signing-certificate-v2 attribute, and that the range covers the whole file
# (but in the file signed twice, whose first signature is followed by the second).
#
#   e2e/certsign-verify.sh [OUT_DIR]
#
# Env: CARGO (default `cargo`; from WSL use the Windows cargo.exe with
# CARGO_TARGET_DIR on the Windows drive). Needs openssl and python3.
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$(realpath -m "${1:-$root/e2e/out/certsign}")"
mkdir -p "$out"
export CERTSIGN_OUT="$out"
cargo="${CARGO:-cargo}"
if [[ "$cargo" == *.exe ]]; then
  export WSLENV="CERTSIGN_OUT/p${CARGO_TARGET_DIR:+:CARGO_TARGET_DIR}${WSLENV:+:$WSLENV}"
fi
(cd "$root/src-tauri" && "$cargo" test --lib write_signed_samples -- --ignored --quiet) || exit 2
python3 -I "$root/e2e/certsign-verify.py" "$out" "$root/src-tauri/tests/fixtures/certsign"
