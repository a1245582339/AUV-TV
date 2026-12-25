#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
if [ -f /etc/ssl/cert.pem ]; then
  export SSL_CERT_FILE="${SSL_CERT_FILE:-/etc/ssl/cert.pem}"
  export CARGO_HTTP_CAINFO="${CARGO_HTTP_CAINFO:-/etc/ssl/cert.pem}"
fi

cd "$ROOT_DIR"

echo "[1/2] Compiling crates/tvbox-core -> wasm32-unknown-unknown (release)..."
cargo build \
  --manifest-path crates/tvbox-core/Cargo.toml \
  --target wasm32-unknown-unknown \
  --release

WASM_ARTIFACT="crates/target/wasm32-unknown-unknown/release/tvbox_core.wasm"
if [ ! -f "$WASM_ARTIFACT" ]; then
  WASM_ARTIFACT="crates/tvbox-core/target/wasm32-unknown-unknown/release/tvbox_core.wasm"
fi
OUT_DIR="src/wasm/pkg"
rm -rf public/wasm
mkdir -p "$OUT_DIR"

echo "[2/2] Running wasm-bindgen -> $OUT_DIR..."
wasm-bindgen \
  "$WASM_ARTIFACT" \
  --target web \
  --out-dir "$OUT_DIR"

ls -lh "$OUT_DIR/tvbox_core.js" "$OUT_DIR/tvbox_core_bg.wasm"
