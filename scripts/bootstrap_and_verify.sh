#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export CARGO_HOME="$HOME/.cargo"
export RUSTUP_HOME="$HOME/.rustup"
export RUSTUP_USE_CURL=1
export SSL_CERT_FILE="/etc/ssl/cert.pem"
export CURL_CA_BUNDLE="/etc/ssl/cert.pem"
export CARGO_HTTP_CAINFO="/etc/ssl/cert.pem"
export NODE_EXTRA_CA_CERTS="/etc/ssl/cert.pem"

cd "$ROOT_DIR"

echo "=== [1/7] Checking & Installing Rust + Wasm Toolchain ==="
if ! command -v rustup >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --default-toolchain stable --target wasm32-unknown-unknown
fi

if ! rustup toolchain list | grep -q "stable"; then
  rustup toolchain install stable --profile minimal
fi
rustup default stable
rustup target add wasm32-unknown-unknown

rustc --version
cargo --version

echo "=== [2/7] Running Rust Core Unit Tests (crates/tvbox-core) ==="
cargo test --manifest-path crates/tvbox-core/Cargo.toml

WB_VER="$(python3 -c '
import pathlib, re
txt = pathlib.Path("crates/tvbox-core/Cargo.lock").read_text()
m = re.search(r"name = \"wasm-bindgen\"\nversion = \"([^\"]+)\"", txt)
print(m.group(1) if m else "")
')"

if ! command -v wasm-bindgen >/dev/null 2>&1 || ! wasm-bindgen --version | grep -q "$WB_VER"; then
  echo "Installing matching wasm-bindgen-cli v${WB_VER}..."
  cargo install wasm-bindgen-cli --version "$WB_VER" --locked
fi
wasm-bindgen --version

echo "=== [3/7] Compiling Rust Core to Browser WebAssembly ==="
bash scripts/build_wasm.sh

echo "=== [4/7] Installing Frontend & Test Dependencies ==="
if [ ! -d node_modules ] || [ ! -d node_modules/qrcode ]; then
  npm install --no-audit --no-fund
fi

echo "=== [5/7] Running Vitest Unit Tests & Building Web Production Bundle ==="
npm run test:unit
npx tsc --noEmit
npx vite build

echo "=== [6/7] Verifying Tauri v2 Desktop Native Host & Local Proxy Compilation ==="
python3 scripts/gen_tauri_icons.py
cargo test --manifest-path src-tauri/Cargo.toml

echo "=== [7/7] Running Full Playwright E2E Acceptance (Local Wasm HLS + Live 饭太硬 Source) ==="
if [ -z "$(find "$HOME/Library/Caches/ms-playwright" -name 'chrome-headless-shell' 2>/dev/null | head -n 1)" ]; then
  npx playwright install chromium
fi
npx playwright test

echo "=== ALL UNIT, TAURI DESKTOP, AND BROWSER E2E ACCEPTANCE CHECKS PASSED ==="
