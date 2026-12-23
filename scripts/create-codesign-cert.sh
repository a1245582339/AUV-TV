#!/bin/bash
# Create (or recreate) a free 10-year self-signed X.509 Code Signing (.p12)
# certificate for 地道影视 (AUV) macOS desktop releases.
#
# Why: An unsigned / ad-hoc linker-signed bundle can trigger macOS Gatekeeper's
# "已损坏，无法打开" error and binds TCC permissions to a per-build cdhash.
# Signing with a stable self-signed X.509 Code Signing certificate produces a
# valid CMS signature (Authority=DidaoTV Code Signing, Sealed Resources v2)
# with zero Apple Developer account required.
#
# Outputs (stored OUTSIDE git with mode 600 — NEVER commit to git!):
#   ~/.config/auv-desktop/codesign.p12
#   ~/.config/auv-desktop/codesign-password.txt
#
# Usage:
#   ./scripts/create-codesign-cert.sh          # create if missing
#   ./scripts/create-codesign-cert.sh --force  # recreate

set -euo pipefail
umask 077

CERT_NAME="${CODESIGN_IDENTITY:-DidaoTV Code Signing}"
OUTPUT_DIR="${AUV_CODESIGN_DIR:-${HOME}/.config/auv-desktop}"
P12_PATH="${OUTPUT_DIR}/codesign.p12"
PASSWORD_PATH="${OUTPUT_DIR}/codesign-password.txt"

FORCE=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    -h|--help)
      echo "Usage: $0 [--force]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

mkdir -p "$OUTPUT_DIR"
chmod 700 "$OUTPUT_DIR"

if [[ -f "$P12_PATH" && -f "$PASSWORD_PATH" && "$FORCE" -ne 1 ]]; then
  echo "Certificate already exists at $P12_PATH (pass --force to recreate)."
  exit 0
fi

if [[ -f "$PASSWORD_PATH" && "$FORCE" -ne 1 ]]; then
  P12_PASSWORD="$(tr -d '\r\n' < "$PASSWORD_PATH")"
else
  P12_PASSWORD="$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-24)"
  printf '%s\n' "$P12_PASSWORD" > "$PASSWORD_PATH"
  chmod 600 "$PASSWORD_PATH"
  echo "Generated new .p12 password at $PASSWORD_PATH (chmod 600)"
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# Generate 10-year RSA-2048 SHA-256 self-signed Code Signing certificate.
# Subject CN must match CODESIGN_IDENTITY ("DidaoTV Code Signing").
openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
  -keyout "${TMP_DIR}/key.pem" \
  -out "${TMP_DIR}/cert.pem" \
  -subj "/CN=${CERT_NAME}/O=DidaoTV/C=CN" \
  -addext "basicConstraints=critical,CA:FALSE" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=codeSigning" >/dev/null 2>&1

# Export PKCS#12 compatible with macOS `security import` across both
# LibreSSL and OpenSSL 3.x (use -legacy when supported by OpenSSL 3).
if openssl pkcs12 -help 2>&1 | grep -q -- '-legacy'; then
  openssl pkcs12 -export -legacy \
    -inkey "${TMP_DIR}/key.pem" \
    -in "${TMP_DIR}/cert.pem" \
    -name "$CERT_NAME" \
    -out "$P12_PATH" \
    -passout "pass:${P12_PASSWORD}" >/dev/null 2>&1
else
  openssl pkcs12 -export \
    -inkey "${TMP_DIR}/key.pem" \
    -in "${TMP_DIR}/cert.pem" \
    -name "$CERT_NAME" \
    -out "$P12_PATH" \
    -passout "pass:${P12_PASSWORD}" >/dev/null 2>&1
fi

chmod 600 "$P12_PATH"

echo "Created self-signed X.509 Code Signing certificate:"
echo "  Identity : ${CERT_NAME}"
echo "  PKCS#12  : ${P12_PATH} (chmod 600)"
echo "  Password : ${PASSWORD_PATH} (chmod 600)"
openssl x509 -in "${TMP_DIR}/cert.pem" -noout -subject -dates
openssl x509 -in "${TMP_DIR}/cert.pem" -noout -text | grep -A1 -E 'X509v3 (Basic Constraints|Key Usage|Extended Key Usage)' || true
