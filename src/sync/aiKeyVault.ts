/**
 * Cross-Platform End-to-End Cryptographic AI Key Sync & Mutual Trust-Chain Vault
 * (`auv_ai_vault.json` — 100% byte-for-byte interoperable with Rust `crates/auv-core/src/ai_vault.rs`).
 *
 * Security Properties (even under 100% open-source code + stolen Netdisk read/write Cookie):
 * 1. Asymmetric Device Keys (NIST P-256 ECDSA + ECDH): Private keys are generated locally on each
 *    device and NEVER leave local storage. Public keys are 65-byte uncompressed SEC1 (`0x04 || X || Y`).
 * 2. Zero-Plaintext 6-Digit Pairing Proof: Pairing codes are displayed only on the Host screen and
 *    never written in plaintext to Netdisk. Claimers prove possession via 120,000-round PBKDF2-HMAC-SHA256
 *    bound to both Host and Claimer public keys.
 * 3. Self-Rooted Mutual ECDSA Delegation Chain ("双向私钥盖章介绍信"): Every device strictly traverses
 *    trust starting ONLY from its own local `signPublicKey`. Unstamped or attacker-self-signed islands
 *    injected into Netdisk JSON are unreachable from the local root and unconditionally ignored.
 * 4. Signed Per-Device ECIES Envelopes (`P-256 ECDH + SHA-256 KDF + AES-256-GCM + ECDSA Author Signature`):
 *    API keys are encrypted individually for each verified peer's `encPublicKey` and signed by the
 *    author's `signPrivateKey`, preventing both key theft and malicious Base-URL injection.
 */

export const SYNC_AI_VAULT_FILE_NAME = 'auv_ai_vault.json';
export const PBKDF2_PAIR_ITERATIONS = 120_000;

const LOCAL_IDENTITY_STORAGE_KEY = 'tvbox.ai_device_identity.v1';
const LOCAL_AI_ENVELOPE_STORAGE_KEY = 'tvbox.ai_local_config_envelope.v1';
const LOCAL_ACTIVE_PAIR_SECRET_KEY = 'tvbox.ai_active_pair_secret.v1';

export type AiProviderPresetId =
  | 'deepseek'
  | 'openai'
  | 'gemini'
  | 'anthropic'
  | 'xai'
  | 'doubao'
  | 'kimi'
  | 'zhipu'
  | 'minimax'
  | 'stepfun'
  | 'siliconflow'
  | 'openrouter'
  | 'groq'
  | 'mistral'
  | 'ollama'
  | 'custom';

export interface AiProviderPreset {
  id: AiProviderPresetId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  placeholderKey: string;
}

export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek（深度求索）',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-v4-pro',
    placeholderKey: 'sk-...',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6.3-astra',
    placeholderKey: 'sk-proj-...',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-3.1-pro-preview',
    placeholderKey: 'AIza...',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-opus-5-6',
    placeholderKey: 'sk-ant-...',
  },
  {
    id: 'xai',
    label: 'xAI（Grok）',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-4.7',
    placeholderKey: 'xai-...',
  },
  {
    id: 'doubao',
    label: '火山方舟（豆包 Doubao）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-seed-2-2-turbo-261215',
    placeholderKey: 'ark-...',
  },
  {
    id: 'kimi',
    label: '月之暗面（Kimi）',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'kimi-k3.1-pro',
    placeholderKey: 'sk-...',
  },
  {
    id: 'zhipu',
    label: '智谱清言（GLM）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-5.3',
    placeholderKey: '...',
  },
  {
    id: 'minimax',
    label: 'MiniMax（海螺 AI）',
    baseUrl: 'https://api.minimaxi.com/v1',
    defaultModel: 'MiniMax-M4',
    placeholderKey: 'eyJ...',
  },
  {
    id: 'stepfun',
    label: '阶跃星辰（StepFun）',
    baseUrl: 'https://api.stepfun.com/v1',
    defaultModel: 'step-5',
    placeholderKey: '...',
  },
  {
    id: 'siliconflow',
    label: '硅基流动（SiliconFlow）',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V4-Pro',
    placeholderKey: 'sk-...',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-opus-5-6',
    placeholderKey: 'sk-or-...',
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    placeholderKey: 'gsk_...',
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-large-latest',
    placeholderKey: '...',
  },
  {
    id: 'ollama',
    label: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3:32b',
    placeholderKey: 'ollama',
  },
  {
    id: 'custom',
    label: '自定义',
    baseUrl: '',
    defaultModel: '',
    placeholderKey: 'sk-...',
  },
] as const;

export interface AiProviderConfig {
  providerId: string;
  providerLabel: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  updatedAt: number;
}

export interface LocalDeviceCryptoIdentity {
  schemaVersion: 1;
  deviceId: string;
  signPublicKey: string; // Base64 65-byte raw P-256 uncompressed point
  signPrivateKeyPkcs8: string; // Base64 PKCS#8 DER (NEVER leaves local storage)
  encPublicKey: string; // Base64 65-byte raw P-256 uncompressed point
  encPrivateKeyPkcs8: string; // Base64 PKCS#8 DER (NEVER leaves local storage)
  createdAt: number;
}

export interface VaultDevicePublicEntry {
  deviceId: string;
  deviceName: string;
  platform: string;
  signPublicKey: string;
  encPublicKey: string;
  addedAt: number;
}

export interface DeviceTrustDelegation {
  groupId: string;
  issuerDeviceId: string;
  issuerSignPublicKey: string;
  subjectDeviceId: string;
  subjectSignPublicKey: string;
  subjectEncPublicKey: string;
  issuedAt: number;
  signature: string; // Base64 64-byte IEEE P1363 ECDSA-P256-SHA256
}

export interface DeviceTrustRevocation {
  groupId: string;
  issuerDeviceId: string;
  issuerSignPublicKey: string;
  revokedDeviceId: string;
  revokedSignPublicKey: string;
  revokedAt: number;
  signature: string; // Base64 64-byte IEEE P1363 ECDSA-P256-SHA256
}

export interface EncryptedAiKeyEnvelope {
  recipientDeviceId: string;
  recipientEncPublicKey: string;
  ephemeralPublicKey: string; // Base64 65-byte raw P-256
  iv: string; // Base64 12-byte AES-GCM IV
  ciphertext: string; // Base64 AES-256-GCM ciphertext || 16-byte tag
  authorDeviceId: string;
  authorSignPublicKey: string;
  authorSignature: string; // Base64 64-byte ECDSA-P256-SHA256
  updatedAt: number;
}

export interface EncryptedPairBootstrapEnvelope {
  sessionId: string;
  recipientDeviceId: string;
  recipientEncPublicKey: string;
  ephemeralPublicKey: string; // Base64 65-byte raw P-256
  iv: string; // Base64 12-byte AES-GCM IV
  ciphertext: string; // Base64 AES-256-GCM ciphertext || 16-byte tag
  authorDeviceId: string;
  authorSignPublicKey: string;
  authorSignature: string; // Base64 64-byte ECDSA-P256-SHA256
  createdAt: number;
}

export interface SignedAiClearNotice {
  groupId: string;
  authorDeviceId: string;
  authorSignPublicKey: string;
  clearedAt: number;
  signature: string;
}

export interface AiKeyVaultV1 {
  schemaVersion: 1;
  groupId: string;
  version: number;
  updatedAt: number;
  configUpdatedAt: number;
  configAuthorDeviceId: string;
  clearNotice: SignedAiClearNotice | null;
  devices: VaultDevicePublicEntry[];
  delegations: DeviceTrustDelegation[];
  revocations: DeviceTrustRevocation[];
  envelopes: Record<string, EncryptedAiKeyEnvelope>;
}

export interface TrustedPeerNode {
  deviceId: string;
  signPublicKey: string;
  encPublicKey: string;
}

export interface ActiveHostPairSecret {
  sessionId: string;
  pairSalt: string;
  groupId: string;
  hostDeviceId: string;
  hostSignPublicKey: string;
  hostEncPublicKey: string;
  proofKeyHex: string; // 32-byte PBKDF2 derived key (hex), NEVER written to Netdisk
  expiresAt: number;
}

// ---------------------------------------------------------------------------
// Encoding & WebCrypto Primitives
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function getSubtle(): SubtleCrypto {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    return globalThis.crypto.subtle;
  }
  throw new Error('当前运行环境不支持 WebCrypto 硬件加密接口');
}

function asBuf(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const normalized = b64.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  const ca = a.trim().toLowerCase();
  const cb = b.trim().toLowerCase();
  if (ca.length === 0 || ca.length !== cb.length) return false;
  let diff = 0;
  for (let i = 0; i < ca.length; i += 1) {
    diff |= ca.charCodeAt(i) ^ cb.charCodeAt(i);
  }
  return diff === 0;
}

export function randomBytes(len: number): Uint8Array {
  const out = new Uint8Array(len);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function isValidP256UncompressedPublicKey(b64: string): boolean {
  try {
    const raw = base64ToBytes(b64);
    return raw.byteLength === 65 && raw[0] === 0x04;
  } catch {
    return false;
  }
}

export async function formatPublicKeyShortId(signPubB64: string): Promise<string> {
  try {
    const raw = base64ToBytes(signPubB64);
    const digest = new Uint8Array(await getSubtle().digest('SHA-256', asBuf(raw)));
    const hex = bytesToHex(digest).slice(0, 12).toUpperCase();
    return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
  } catch {
    return '';
  }
}

export function maskApiKey(apiKey: string): string {
  const trimmed = (apiKey || '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****`;
  return `${trimmed.slice(0, 5)}••••••${trimmed.slice(-4)}`;
}

// ---------------------------------------------------------------------------
// Canonical Signing Messages (Identical to Rust `crates/auv-core/src/ai_vault.rs`)
// ---------------------------------------------------------------------------

export function buildPairOfferSignMessage(params: {
  sessionId: string;
  pairSalt: string;
  groupId: string;
  hostDeviceId: string;
  hostSignPublicKey: string;
  hostEncPublicKey: string;
  codeVerifier: string;
  expiresAt: number;
}): Uint8Array {
  return textEncoder.encode(
    `AUV-PAIR-OFFER-V1|${params.sessionId}|${params.pairSalt}|${params.groupId}|${params.hostDeviceId}|${params.hostSignPublicKey}|${params.hostEncPublicKey}|${params.codeVerifier}|${params.expiresAt}`
  );
}

export function buildTrustDelegationSignMessage(params: {
  groupId: string;
  issuerDeviceId: string;
  issuerSignPublicKey: string;
  subjectDeviceId: string;
  subjectSignPublicKey: string;
  subjectEncPublicKey: string;
  issuedAt: number;
}): Uint8Array {
  return textEncoder.encode(
    `AUV-TRUST-DELEGATION-V1|${params.groupId}|${params.issuerDeviceId}|${params.issuerSignPublicKey}|${params.subjectDeviceId}|${params.subjectSignPublicKey}|${params.subjectEncPublicKey}|${params.issuedAt}`
  );
}

export function buildTrustRevocationSignMessage(params: {
  groupId: string;
  issuerDeviceId: string;
  issuerSignPublicKey: string;
  revokedDeviceId: string;
  revokedSignPublicKey: string;
  revokedAt: number;
}): Uint8Array {
  return textEncoder.encode(
    `AUV-TRUST-REVOKE-V1|${params.groupId}|${params.issuerDeviceId}|${params.issuerSignPublicKey}|${params.revokedDeviceId}|${params.revokedSignPublicKey}|${params.revokedAt}`
  );
}

export function buildAiEnvelopeSignMessage(params: {
  groupId: string;
  recipientDeviceId: string;
  recipientEncPublicKey: string;
  ephemeralPublicKey: string;
  iv: string;
  ciphertext: string;
  authorDeviceId: string;
  authorSignPublicKey: string;
  updatedAt: number;
}): Uint8Array {
  return textEncoder.encode(
    `AUV-AI-ENVELOPE-V1|${params.groupId}|${params.recipientDeviceId}|${params.recipientEncPublicKey}|${params.ephemeralPublicKey}|${params.iv}|${params.ciphertext}|${params.authorDeviceId}|${params.authorSignPublicKey}|${params.updatedAt}`
  );
}

export function buildAiClearSignMessage(params: {
  groupId: string;
  authorDeviceId: string;
  authorSignPublicKey: string;
  clearedAt: number;
}): Uint8Array {
  return textEncoder.encode(
    `AUV-AI-CLEAR-V1|${params.groupId}|${params.authorDeviceId}|${params.authorSignPublicKey}|${params.clearedAt}`
  );
}

function buildEnvelopeAad(
  groupId: string,
  recipientDeviceId: string,
  recipientEncPublicKey: string
): Uint8Array {
  return textEncoder.encode(
    `AUV-AI-ENVELOPE-AAD-V1|${groupId}|${recipientDeviceId}|${recipientEncPublicKey}`
  );
}

// ---------------------------------------------------------------------------
// Key Generation, ECDSA Sign/Verify, PBKDF2/HMAC Pairing Proof, and ECIES Seal/Open
// ---------------------------------------------------------------------------

export async function generateDeviceCryptoIdentity(
  deviceId: string,
  now = Date.now()
): Promise<LocalDeviceCryptoIdentity> {
  const subtle = getSubtle();
  const [signPair, encPair] = await Promise.all([
    subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']),
    subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']),
  ]);

  const [signPubRaw, signPrivPkcs8, encPubRaw, encPrivPkcs8] = await Promise.all([
    subtle.exportKey('raw', signPair.publicKey),
    subtle.exportKey('pkcs8', signPair.privateKey),
    subtle.exportKey('raw', encPair.publicKey),
    subtle.exportKey('pkcs8', encPair.privateKey),
  ]);

  return {
    schemaVersion: 1,
    deviceId,
    signPublicKey: bytesToBase64(new Uint8Array(signPubRaw)),
    signPrivateKeyPkcs8: bytesToBase64(new Uint8Array(signPrivPkcs8)),
    encPublicKey: bytesToBase64(new Uint8Array(encPubRaw)),
    encPrivateKeyPkcs8: bytesToBase64(new Uint8Array(encPrivPkcs8)),
    createdAt: Math.round(now),
  };
}

function identityStorageKey(deviceId: string): string {
  return `${LOCAL_IDENTITY_STORAGE_KEY}.${deviceId.trim()}`;
}

function localEnvelopeStorageKey(deviceId: string): string {
  return `${LOCAL_AI_ENVELOPE_STORAGE_KEY}.${deviceId.trim()}`;
}

function activePairSecretStorageKey(hostDeviceId: string): string {
  return `${LOCAL_ACTIVE_PAIR_SECRET_KEY}.${hostDeviceId.trim()}`;
}

const pendingIdentityGenerations = new Map<string, Promise<LocalDeviceCryptoIdentity>>();

export function readExistingLocalDeviceCryptoIdentity(
  deviceId: string
): LocalDeviceCryptoIdentity | null {
  const cleanId = deviceId.trim();
  if (!cleanId) return null;
  const key = identityStorageKey(cleanId);
  try {
    const raw = localStorage.getItem(key) ?? localStorage.getItem(LOCAL_IDENTITY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalDeviceCryptoIdentity>;
      if (
        parsed &&
        parsed.deviceId === cleanId &&
        typeof parsed.signPublicKey === 'string' &&
        typeof parsed.signPrivateKeyPkcs8 === 'string' &&
        typeof parsed.encPublicKey === 'string' &&
        typeof parsed.encPrivateKeyPkcs8 === 'string' &&
        isValidP256UncompressedPublicKey(parsed.signPublicKey) &&
        isValidP256UncompressedPublicKey(parsed.encPublicKey)
      ) {
        return {
          schemaVersion: 1,
          deviceId: cleanId,
          signPublicKey: parsed.signPublicKey,
          signPrivateKeyPkcs8: parsed.signPrivateKeyPkcs8,
          encPublicKey: parsed.encPublicKey,
          encPrivateKeyPkcs8: parsed.encPrivateKeyPkcs8,
          createdAt: Number(parsed.createdAt) || Date.now(),
        };
      }
    }
  } catch {
    // Regenerate cleanly if corrupted
  }
  return null;
}

export async function getOrCreateLocalDeviceCryptoIdentity(
  deviceId: string,
  now = Date.now()
): Promise<LocalDeviceCryptoIdentity> {
  const cleanId = deviceId.trim();
  const existing = readExistingLocalDeviceCryptoIdentity(cleanId);
  if (existing) {
    return existing;
  }

  const inflight = pendingIdentityGenerations.get(cleanId);
  if (inflight) {
    return inflight;
  }

  const key = identityStorageKey(cleanId);
  const task = (async () => {
    const fresh = await generateDeviceCryptoIdentity(cleanId, now);
    const raceWinner = readExistingLocalDeviceCryptoIdentity(cleanId);
    if (raceWinner) {
      return raceWinner;
    }
    try {
      localStorage.setItem(key, JSON.stringify(fresh));
    } catch {
      // Ignore storage errors in restricted contexts
    }
    return fresh;
  })();

  pendingIdentityGenerations.set(cleanId, task);
  try {
    return await task;
  } finally {
    if (pendingIdentityGenerations.get(cleanId) === task) {
      pendingIdentityGenerations.delete(cleanId);
    }
  }
}

export async function signMessageP256(
  signPrivateKeyPkcs8B64: string,
  message: Uint8Array
): Promise<string> {
  const subtle = getSubtle();
  const privKey = await subtle.importKey(
    'pkcs8',
    asBuf(base64ToBytes(signPrivateKeyPkcs8B64)),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privKey, asBuf(message));
  return bytesToBase64(new Uint8Array(sig));
}

export async function verifySignatureP256(
  signPublicKeyRawB64: string,
  message: Uint8Array,
  signatureB64: string
): Promise<boolean> {
  try {
    if (!isValidP256UncompressedPublicKey(signPublicKeyRawB64)) return false;
    const sigBytes = base64ToBytes(signatureB64);
    if (sigBytes.byteLength !== 64) return false;
    const subtle = getSubtle();
    const pubKey = await subtle.importKey(
      'raw',
      asBuf(base64ToBytes(signPublicKeyRawB64)),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    return await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pubKey,
      asBuf(sigBytes),
      asBuf(message)
    );
  } catch {
    return false;
  }
}

async function pbkdf2Sha256(
  passwordUtf8: string,
  saltUtf8: string,
  iterations = PBKDF2_PAIR_ITERATIONS
): Promise<Uint8Array> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    asBuf(textEncoder.encode(passwordUtf8)),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: asBuf(textEncoder.encode(saltUtf8)),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}

async function hmacSha256Hex(keyBytes: Uint8Array, messageUtf8: string): Promise<string> {
  const subtle = getSubtle();
  const key = await subtle.importKey(
    'raw',
    asBuf(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = await subtle.sign('HMAC', key, asBuf(textEncoder.encode(messageUtf8)));
  return bytesToHex(new Uint8Array(mac));
}

export async function derivePairCodeVerifierHex(params: {
  code: string;
  pairSalt: string;
  groupId: string;
  hostDeviceId: string;
  hostSignPublicKey: string;
  hostEncPublicKey: string;
}): Promise<string> {
  const salt = `AUV-PAIR-VERIFIER-V1|${params.pairSalt}|${params.groupId}|${params.hostDeviceId}|${params.hostSignPublicKey}|${params.hostEncPublicKey}`;
  const derived = await pbkdf2Sha256(params.code.trim(), salt);
  return bytesToHex(derived);
}

export async function derivePairProofKeyHex(params: {
  code: string;
  pairSalt: string;
  sessionId: string;
}): Promise<string> {
  const salt = `AUV-PAIR-PROOF-KEY-V1|${params.pairSalt}|${params.sessionId}`;
  const derived = await pbkdf2Sha256(params.code.trim(), salt);
  return bytesToHex(derived);
}

export async function derivePairRelayLookupIdHex(code: string): Promise<string> {
  const derived = await pbkdf2Sha256(code.trim(), 'AUV-PAIR-RELAY-LOOKUP-V1');
  return bytesToHex(derived);
}

async function derivePairBundleAesKey(
  ephemeralPubRaw: Uint8Array,
  recipientPubRaw: Uint8Array,
  sharedSecret32B: Uint8Array,
  proofKeyBytes: Uint8Array
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const domain = textEncoder.encode('AUV-PAIR-BUNDLE-WRAP-V1\0');
  const kdfInput = new Uint8Array(
    domain.byteLength +
      ephemeralPubRaw.byteLength +
      recipientPubRaw.byteLength +
      sharedSecret32B.byteLength +
      proofKeyBytes.byteLength
  );
  let off = 0;
  kdfInput.set(domain, off);
  off += domain.byteLength;
  kdfInput.set(ephemeralPubRaw, off);
  off += ephemeralPubRaw.byteLength;
  kdfInput.set(recipientPubRaw, off);
  off += recipientPubRaw.byteLength;
  kdfInput.set(sharedSecret32B, off);
  off += sharedSecret32B.byteLength;
  kdfInput.set(proofKeyBytes, off);

  const keyBytes = await subtle.digest('SHA-256', asBuf(kdfInput));
  return subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function buildPairBundleAad(
  sessionId: string,
  recipientDeviceId: string,
  recipientEncPublicKey: string
): Uint8Array {
  return textEncoder.encode(
    `AUV-PAIR-BUNDLE-AAD-V1|${sessionId}|${recipientDeviceId}|${recipientEncPublicKey}`
  );
}

function buildPairBundleSignMessage(params: {
  sessionId: string;
  recipientDeviceId: string;
  recipientEncPublicKey: string;
  ephemeralPublicKey: string;
  iv: string;
  ciphertext: string;
  authorDeviceId: string;
  authorSignPublicKey: string;
  createdAt: number;
}): string {
  return `AUV-PAIR-BUNDLE-SIG-V1|${params.sessionId}|${params.recipientDeviceId}|${params.recipientEncPublicKey}|${params.ephemeralPublicKey}|${params.iv}|${params.ciphertext}|${params.authorDeviceId}|${params.authorSignPublicKey}|${params.createdAt}`;
}

export async function sealPairBootstrapEnvelope(params: {
  sessionId: string;
  proofKeyHex: string;
  authorIdentity: LocalDeviceCryptoIdentity;
  recipientDeviceId: string;
  recipientEncPublicKey: string;
  plaintextJson: string;
  now?: number;
}): Promise<EncryptedPairBootstrapEnvelope> {
  const subtle = getSubtle();
  const proofKeyBytes = hexToBytes(params.proofKeyHex.trim());
  const recipientPubRaw = base64ToBytes(params.recipientEncPublicKey);
  if (recipientPubRaw.byteLength !== 65 || recipientPubRaw[0] !== 0x04) {
    throw new Error('Invalid recipient P-256 encryption public key');
  }

  const recipientPubKey = await subtle.importKey(
    'raw',
    asBuf(recipientPubRaw),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const ephPair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
  const ephPubRaw = new Uint8Array(await subtle.exportKey('raw', ephPair.publicKey));
  const sharedBits = new Uint8Array(
    await subtle.deriveBits({ name: 'ECDH', public: recipientPubKey }, ephPair.privateKey, 256)
  );
  const aesKey = await derivePairBundleAesKey(
    ephPubRaw,
    recipientPubRaw,
    sharedBits,
    proofKeyBytes
  );

  const ivBytes = randomBytes(12);
  const aad = buildPairBundleAad(
    params.sessionId,
    params.recipientDeviceId,
    params.recipientEncPublicKey
  );
  const plaintext = textEncoder.encode(params.plaintextJson);
  const encryptedBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv: asBuf(ivBytes), additionalData: asBuf(aad), tagLength: 128 },
    aesKey,
    asBuf(plaintext)
  );

  const ephemeralPublicKey = bytesToBase64(ephPubRaw);
  const iv = bytesToBase64(ivBytes);
  const ciphertext = bytesToBase64(new Uint8Array(encryptedBuf));
  const createdAt = Math.max(1, Math.round(params.now ?? Date.now()));

  const signMsg = buildPairBundleSignMessage({
    sessionId: params.sessionId,
    recipientDeviceId: params.recipientDeviceId,
    recipientEncPublicKey: params.recipientEncPublicKey,
    ephemeralPublicKey,
    iv,
    ciphertext,
    authorDeviceId: params.authorIdentity.deviceId,
    authorSignPublicKey: params.authorIdentity.signPublicKey,
    createdAt,
  });
  const authorSignature = await signMessageP256(
    params.authorIdentity.signPrivateKeyPkcs8,
    textEncoder.encode(signMsg)
  );

  return {
    sessionId: params.sessionId,
    recipientDeviceId: params.recipientDeviceId,
    recipientEncPublicKey: params.recipientEncPublicKey,
    ephemeralPublicKey,
    iv,
    ciphertext,
    authorDeviceId: params.authorIdentity.deviceId,
    authorSignPublicKey: params.authorIdentity.signPublicKey,
    authorSignature,
    createdAt,
  };
}

export async function openPairBootstrapEnvelope(params: {
  expectedSessionId: string;
  proofKeyHex: string;
  recipientIdentity: LocalDeviceCryptoIdentity;
  envelope: EncryptedPairBootstrapEnvelope;
  expectedAuthorSignPublicKey: string;
}): Promise<string | null> {
  const { envelope, recipientIdentity } = params;
  if (
    !envelope ||
    envelope.sessionId !== params.expectedSessionId ||
    envelope.recipientDeviceId !== recipientIdentity.deviceId ||
    envelope.recipientEncPublicKey !== recipientIdentity.encPublicKey ||
    envelope.authorSignPublicKey !== params.expectedAuthorSignPublicKey
  ) {
    return null;
  }

  const signMsg = buildPairBundleSignMessage({
    sessionId: envelope.sessionId,
    recipientDeviceId: envelope.recipientDeviceId,
    recipientEncPublicKey: envelope.recipientEncPublicKey,
    ephemeralPublicKey: envelope.ephemeralPublicKey,
    iv: envelope.iv,
    ciphertext: envelope.ciphertext,
    authorDeviceId: envelope.authorDeviceId,
    authorSignPublicKey: envelope.authorSignPublicKey,
    createdAt: envelope.createdAt,
  });
  if (
    !(await verifySignatureP256(
      envelope.authorSignPublicKey,
      textEncoder.encode(signMsg),
      envelope.authorSignature
    ))
  ) {
    return null;
  }

  try {
    const subtle = getSubtle();
    const proofKeyBytes = hexToBytes(params.proofKeyHex.trim());
    const ephPubRaw = base64ToBytes(envelope.ephemeralPublicKey);
    const recipientPubRaw = base64ToBytes(recipientIdentity.encPublicKey);
    if (ephPubRaw.byteLength !== 65 || ephPubRaw[0] !== 0x04) return null;

    const [ephPubKey, recipientPrivKey] = await Promise.all([
      subtle.importKey('raw', asBuf(ephPubRaw), { name: 'ECDH', namedCurve: 'P-256' }, false, []),
      subtle.importKey(
        'pkcs8',
        asBuf(base64ToBytes(recipientIdentity.encPrivateKeyPkcs8)),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits']
      ),
    ]);

    const sharedBits = new Uint8Array(
      await subtle.deriveBits({ name: 'ECDH', public: ephPubKey }, recipientPrivKey, 256)
    );
    const aesKey = await derivePairBundleAesKey(
      ephPubRaw,
      recipientPubRaw,
      sharedBits,
      proofKeyBytes
    );
    const aad = buildPairBundleAad(
      envelope.sessionId,
      envelope.recipientDeviceId,
      envelope.recipientEncPublicKey
    );

    const plainBuf = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: asBuf(base64ToBytes(envelope.iv)),
        additionalData: asBuf(aad),
        tagLength: 128,
      },
      aesKey,
      asBuf(base64ToBytes(envelope.ciphertext))
    );
    return textDecoder.decode(new Uint8Array(plainBuf));
  } catch {
    return null;
  }
}

export async function computePairClaimProofHex(params: {
  proofKeyHex: string;
  sessionId: string;
  groupId: string;
  hostDeviceId: string;
  hostSignPublicKey: string;
  claimerDeviceId: string;
  claimerSignPublicKey: string;
  claimerEncPublicKey: string;
}): Promise<string> {
  const msg = `AUV-PAIR-CLAIM-V1|${params.sessionId}|${params.groupId}|${params.hostDeviceId}|${params.hostSignPublicKey}|${params.claimerDeviceId}|${params.claimerSignPublicKey}|${params.claimerEncPublicKey}`;
  return hmacSha256Hex(hexToBytes(params.proofKeyHex), msg);
}

async function deriveEciesAesKey(
  ephemeralPubRaw: Uint8Array,
  recipientPubRaw: Uint8Array,
  sharedSecret32B: Uint8Array
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const domain = textEncoder.encode('AUV-AI-KEY-WRAP-V1\0');
  const kdfInput = new Uint8Array(
    domain.byteLength +
      ephemeralPubRaw.byteLength +
      recipientPubRaw.byteLength +
      sharedSecret32B.byteLength
  );
  let off = 0;
  kdfInput.set(domain, off);
  off += domain.byteLength;
  kdfInput.set(ephemeralPubRaw, off);
  off += ephemeralPubRaw.byteLength;
  kdfInput.set(recipientPubRaw, off);
  off += recipientPubRaw.byteLength;
  kdfInput.set(sharedSecret32B, off);

  const keyBytes = await subtle.digest('SHA-256', asBuf(kdfInput));
  return subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function sealAiConfigEnvelope(params: {
  groupId: string;
  authorIdentity: LocalDeviceCryptoIdentity;
  recipientDeviceId: string;
  recipientEncPublicKey: string;
  config: AiProviderConfig;
  now?: number;
}): Promise<EncryptedAiKeyEnvelope> {
  const subtle = getSubtle();
  const recipientPubRaw = base64ToBytes(params.recipientEncPublicKey);
  if (recipientPubRaw.byteLength !== 65 || recipientPubRaw[0] !== 0x04) {
    throw new Error('Invalid recipient P-256 encryption public key');
  }

  const recipientPubKey = await subtle.importKey(
    'raw',
    asBuf(recipientPubRaw),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const ephPair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
  const ephPubRaw = new Uint8Array(await subtle.exportKey('raw', ephPair.publicKey));
  const sharedBits = new Uint8Array(
    await subtle.deriveBits({ name: 'ECDH', public: recipientPubKey }, ephPair.privateKey, 256)
  );
  const aesKey = await deriveEciesAesKey(ephPubRaw, recipientPubRaw, sharedBits);

  const ivBytes = randomBytes(12);
  const aad = buildEnvelopeAad(
    params.groupId,
    params.recipientDeviceId,
    params.recipientEncPublicKey
  );
  const plaintext = textEncoder.encode(JSON.stringify(params.config));
  const encryptedBuf = await subtle.encrypt(
    { name: 'AES-GCM', iv: asBuf(ivBytes), additionalData: asBuf(aad), tagLength: 128 },
    aesKey,
    asBuf(plaintext)
  );

  const ephemeralPublicKey = bytesToBase64(ephPubRaw);
  const iv = bytesToBase64(ivBytes);
  const ciphertext = bytesToBase64(new Uint8Array(encryptedBuf));
  const updatedAt = Math.round(params.now ?? params.config.updatedAt ?? Date.now());

  const signMsg = buildAiEnvelopeSignMessage({
    groupId: params.groupId,
    recipientDeviceId: params.recipientDeviceId,
    recipientEncPublicKey: params.recipientEncPublicKey,
    ephemeralPublicKey,
    iv,
    ciphertext,
    authorDeviceId: params.authorIdentity.deviceId,
    authorSignPublicKey: params.authorIdentity.signPublicKey,
    updatedAt,
  });
  const authorSignature = await signMessageP256(
    params.authorIdentity.signPrivateKeyPkcs8,
    signMsg
  );

  return {
    recipientDeviceId: params.recipientDeviceId,
    recipientEncPublicKey: params.recipientEncPublicKey,
    ephemeralPublicKey,
    iv,
    ciphertext,
    authorDeviceId: params.authorIdentity.deviceId,
    authorSignPublicKey: params.authorIdentity.signPublicKey,
    authorSignature,
    updatedAt,
  };
}

export async function openAiConfigEnvelope(params: {
  groupId: string;
  recipientIdentity: LocalDeviceCryptoIdentity;
  envelope: EncryptedAiKeyEnvelope;
  trustedSignPublicKeys: ReadonlySet<string>;
}): Promise<AiProviderConfig | null> {
  const { envelope, recipientIdentity, trustedSignPublicKeys } = params;
  if (
    envelope.recipientDeviceId !== recipientIdentity.deviceId ||
    envelope.recipientEncPublicKey !== recipientIdentity.encPublicKey
  ) {
    return null;
  }

  // Reject any envelope signed by an untrusted / unverified device!
  if (!trustedSignPublicKeys.has(envelope.authorSignPublicKey)) {
    return null;
  }

  const signMsg = buildAiEnvelopeSignMessage({
    groupId: params.groupId,
    recipientDeviceId: envelope.recipientDeviceId,
    recipientEncPublicKey: envelope.recipientEncPublicKey,
    ephemeralPublicKey: envelope.ephemeralPublicKey,
    iv: envelope.iv,
    ciphertext: envelope.ciphertext,
    authorDeviceId: envelope.authorDeviceId,
    authorSignPublicKey: envelope.authorSignPublicKey,
    updatedAt: envelope.updatedAt,
  });
  const sigValid = await verifySignatureP256(
    envelope.authorSignPublicKey,
    signMsg,
    envelope.authorSignature
  );
  if (!sigValid) {
    return null;
  }

  try {
    const subtle = getSubtle();
    const ephPubRaw = base64ToBytes(envelope.ephemeralPublicKey);
    const recipientPubRaw = base64ToBytes(recipientIdentity.encPublicKey);
    if (ephPubRaw.byteLength !== 65 || ephPubRaw[0] !== 0x04) return null;

    const [ephPubKey, recipientPrivKey] = await Promise.all([
      subtle.importKey('raw', asBuf(ephPubRaw), { name: 'ECDH', namedCurve: 'P-256' }, false, []),
      subtle.importKey(
        'pkcs8',
        asBuf(base64ToBytes(recipientIdentity.encPrivateKeyPkcs8)),
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits']
      ),
    ]);

    const sharedBits = new Uint8Array(
      await subtle.deriveBits({ name: 'ECDH', public: ephPubKey }, recipientPrivKey, 256)
    );
    const aesKey = await deriveEciesAesKey(ephPubRaw, recipientPubRaw, sharedBits);
    const aad = buildEnvelopeAad(
      params.groupId,
      envelope.recipientDeviceId,
      envelope.recipientEncPublicKey
    );

    const plainBuf = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: asBuf(base64ToBytes(envelope.iv)),
        additionalData: asBuf(aad),
        tagLength: 128,
      },
      aesKey,
      asBuf(base64ToBytes(envelope.ciphertext))
    );

    const parsed = JSON.parse(textDecoder.decode(new Uint8Array(plainBuf))) as Partial<AiProviderConfig>;
    if (!parsed || typeof parsed.apiKey !== 'string' || !parsed.apiKey.trim()) {
      return null;
    }
    return sanitizeAiProviderConfig(parsed);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Delegation Stamping, Revocation, & Self-Rooted Trust Graph Traversal
// ---------------------------------------------------------------------------

export async function createTrustDelegation(params: {
  groupId: string;
  issuerIdentity: LocalDeviceCryptoIdentity;
  subjectDeviceId: string;
  subjectSignPublicKey: string;
  subjectEncPublicKey: string;
  issuedAt?: number;
}): Promise<DeviceTrustDelegation> {
  const issuedAt = Math.round(params.issuedAt ?? Date.now());
  const msg = buildTrustDelegationSignMessage({
    groupId: params.groupId,
    issuerDeviceId: params.issuerIdentity.deviceId,
    issuerSignPublicKey: params.issuerIdentity.signPublicKey,
    subjectDeviceId: params.subjectDeviceId,
    subjectSignPublicKey: params.subjectSignPublicKey,
    subjectEncPublicKey: params.subjectEncPublicKey,
    issuedAt,
  });
  const signature = await signMessageP256(params.issuerIdentity.signPrivateKeyPkcs8, msg);
  return {
    groupId: params.groupId,
    issuerDeviceId: params.issuerIdentity.deviceId,
    issuerSignPublicKey: params.issuerIdentity.signPublicKey,
    subjectDeviceId: params.subjectDeviceId,
    subjectSignPublicKey: params.subjectSignPublicKey,
    subjectEncPublicKey: params.subjectEncPublicKey,
    issuedAt,
    signature,
  };
}

export async function verifyTrustDelegation(d: DeviceTrustDelegation): Promise<boolean> {
  if (
    !d ||
    !d.groupId ||
    !d.issuerDeviceId ||
    !d.subjectDeviceId ||
    !isValidP256UncompressedPublicKey(d.issuerSignPublicKey) ||
    !isValidP256UncompressedPublicKey(d.subjectSignPublicKey) ||
    !isValidP256UncompressedPublicKey(d.subjectEncPublicKey)
  ) {
    return false;
  }
  const msg = buildTrustDelegationSignMessage(d);
  return verifySignatureP256(d.issuerSignPublicKey, msg, d.signature);
}

export async function createTrustRevocation(params: {
  groupId: string;
  issuerIdentity: LocalDeviceCryptoIdentity;
  revokedDeviceId: string;
  revokedSignPublicKey: string;
  revokedAt?: number;
}): Promise<DeviceTrustRevocation> {
  const revokedAt = Math.round(params.revokedAt ?? Date.now());
  const msg = buildTrustRevocationSignMessage({
    groupId: params.groupId,
    issuerDeviceId: params.issuerIdentity.deviceId,
    issuerSignPublicKey: params.issuerIdentity.signPublicKey,
    revokedDeviceId: params.revokedDeviceId,
    revokedSignPublicKey: params.revokedSignPublicKey,
    revokedAt,
  });
  const signature = await signMessageP256(params.issuerIdentity.signPrivateKeyPkcs8, msg);
  return {
    groupId: params.groupId,
    issuerDeviceId: params.issuerIdentity.deviceId,
    issuerSignPublicKey: params.issuerIdentity.signPublicKey,
    revokedDeviceId: params.revokedDeviceId,
    revokedSignPublicKey: params.revokedSignPublicKey,
    revokedAt,
    signature,
  };
}

export async function verifyTrustRevocation(r: DeviceTrustRevocation): Promise<boolean> {
  if (
    !r ||
    !r.groupId ||
    !r.issuerDeviceId ||
    !r.revokedDeviceId ||
    !isValidP256UncompressedPublicKey(r.issuerSignPublicKey) ||
    !isValidP256UncompressedPublicKey(r.revokedSignPublicKey)
  ) {
    return false;
  }
  const msg = buildTrustRevocationSignMessage(r);
  return verifySignatureP256(r.issuerSignPublicKey, msg, r.signature);
}

export async function createSignedAiClearNotice(params: {
  groupId: string;
  authorIdentity: LocalDeviceCryptoIdentity;
  clearedAt?: number;
}): Promise<SignedAiClearNotice> {
  const clearedAt = Math.round(params.clearedAt ?? Date.now());
  const msg = buildAiClearSignMessage({
    groupId: params.groupId,
    authorDeviceId: params.authorIdentity.deviceId,
    authorSignPublicKey: params.authorIdentity.signPublicKey,
    clearedAt,
  });
  const signature = await signMessageP256(params.authorIdentity.signPrivateKeyPkcs8, msg);
  return {
    groupId: params.groupId,
    authorDeviceId: params.authorIdentity.deviceId,
    authorSignPublicKey: params.authorIdentity.signPublicKey,
    clearedAt,
    signature,
  };
}

export async function verifySignedAiClearNotice(
  notice: SignedAiClearNotice | null | undefined,
  expectedGroupId: string,
  trustedSignPublicKeys: ReadonlySet<string>
): Promise<boolean> {
  if (!notice || notice.groupId !== expectedGroupId) return false;
  if (!trustedSignPublicKeys.has(notice.authorSignPublicKey)) return false;
  return verifySignatureP256(
    notice.authorSignPublicKey,
    buildAiClearSignMessage(notice),
    notice.signature
  );
}

/**
 * Traverses the delegation graph strictly rooted at `selfIdentity.signPublicKey` (stored locally on
 * THIS device, NEVER loaded from Netdisk). Disconnected attacker-signed islands and revoked keys
 * are unreachable and excluded.
 *
 * Revocations are timestamp-aware: a revocation at `revokedAt` invalidates delegations to (or
 * pre-revocation delegations from) `revokedSignPublicKey` where `issuedAt <= revokedAt`, while a
 * newer signed pairing delegation (`issuedAt > revokedAt`) from a reachable trusted peer cleanly
 * restores trust when re-pairing into the same group.
 */
export async function resolveTrustedPeersFromSelf(params: {
  groupId: string;
  selfIdentity: Pick<LocalDeviceCryptoIdentity, 'deviceId' | 'signPublicKey' | 'encPublicKey'>;
  delegations: readonly DeviceTrustDelegation[];
  revocations?: readonly DeviceTrustRevocation[];
}): Promise<Map<string, TrustedPeerNode>> {
  const { groupId, selfIdentity } = params;
  const validDelegations: DeviceTrustDelegation[] = [];
  for (const d of params.delegations || []) {
    if (d && d.groupId === groupId && (await verifyTrustDelegation(d))) {
      validDelegations.push(d);
    }
  }

  const validRevocations: DeviceTrustRevocation[] = [];
  for (const r of params.revocations || []) {
    if (r && r.groupId === groupId && (await verifyTrustRevocation(r))) {
      validRevocations.push(r);
    }
  }
  validRevocations.sort((a, b) => a.revokedAt - b.revokedAt);

  // Iteratively process revocations in chronological order from reachable non-revoked peers.
  // Anchoring the verified revoker preserves connectivity across surviving peers even when an
  // intermediate bridge device (e.g. `TV` in `Phone ⇄ TV ⇄ Tablet`) is revoked while `Tablet` is offline.
  const revokedAtBySignKey = new Map<string, number>();
  const revokerAnchors = new Map<string, { node: TrustedPeerNode; anchoredAt: number }>();
  let changed = true;
  while (changed) {
    changed = false;
    const reachableBySign = computeReachableBySignKey(
      selfIdentity,
      validDelegations,
      revokedAtBySignKey,
      revokerAnchors
    );
    for (const r of validRevocations) {
      const issuerEntry = reachableBySign.get(r.issuerSignPublicKey);
      if (!issuerEntry) continue;
      const issuerRevTs = revokedAtBySignKey.get(r.issuerSignPublicKey);
      if (
        issuerRevTs !== undefined &&
        (issuerEntry.admittedAt <= issuerRevTs || r.revokedAt <= issuerRevTs)
      ) {
        continue;
      }
      if (r.revokedSignPublicKey === selfIdentity.signPublicKey) continue;
      const prevRevTs = revokedAtBySignKey.get(r.revokedSignPublicKey);
      if (prevRevTs === undefined || r.revokedAt > prevRevTs) {
        revokerAnchors.set(r.issuerSignPublicKey, {
          node: issuerEntry.node,
          anchoredAt: r.revokedAt,
        });
        revokedAtBySignKey.set(r.revokedSignPublicKey, r.revokedAt);
        changed = true;
        break;
      }
    }
  }

  const finalBySign = computeReachableBySignKey(
    selfIdentity,
    validDelegations,
    revokedAtBySignKey,
    revokerAnchors
  );
  const byDeviceId = new Map<string, TrustedPeerNode>();
  byDeviceId.set(selfIdentity.deviceId, {
    deviceId: selfIdentity.deviceId,
    signPublicKey: selfIdentity.signPublicKey,
    encPublicKey: selfIdentity.encPublicKey,
  });
  for (const { node: peer } of finalBySign.values()) {
    if (peer.deviceId === selfIdentity.deviceId) {
      continue;
    }
    if (!byDeviceId.has(peer.deviceId)) {
      byDeviceId.set(peer.deviceId, peer);
    }
  }
  return byDeviceId;
}

function computeReachableBySignKey(
  selfIdentity: Pick<LocalDeviceCryptoIdentity, 'deviceId' | 'signPublicKey' | 'encPublicKey'>,
  validDelegations: readonly DeviceTrustDelegation[],
  revokedAtBySignKey: ReadonlyMap<string, number>,
  revokerAnchors: ReadonlyMap<string, { node: TrustedPeerNode; anchoredAt: number }>
): Map<string, { node: TrustedPeerNode; admittedAt: number }> {
  const trustedBySignKey = new Map<string, { node: TrustedPeerNode; admittedAt: number }>();
  trustedBySignKey.set(selfIdentity.signPublicKey, {
    node: {
      deviceId: selfIdentity.deviceId,
      signPublicKey: selfIdentity.signPublicKey,
      encPublicKey: selfIdentity.encPublicKey,
    },
    admittedAt: Number.MAX_SAFE_INTEGER,
  });
  for (const [signKey, anchorEntry] of revokerAnchors.entries()) {
    const revTs = revokedAtBySignKey.get(signKey);
    const anchorRevoked = revTs !== undefined && revTs >= anchorEntry.anchoredAt;
    if (!anchorRevoked && !trustedBySignKey.has(signKey)) {
      trustedBySignKey.set(signKey, {
        node: anchorEntry.node,
        admittedAt: anchorEntry.anchoredAt,
      });
    }
  }

  let added = true;
  while (added) {
    added = false;
    for (const d of validDelegations) {
      const issuerEntry = trustedBySignKey.get(d.issuerSignPublicKey);
      if (!issuerEntry) continue;
      const issuerRevTs = revokedAtBySignKey.get(d.issuerSignPublicKey);
      if (
        issuerRevTs !== undefined &&
        (issuerEntry.admittedAt <= issuerRevTs || d.issuedAt <= issuerRevTs)
      ) {
        continue;
      }
      const subjectRevTs = revokedAtBySignKey.get(d.subjectSignPublicKey);
      if (subjectRevTs !== undefined && d.issuedAt <= subjectRevTs) {
        continue;
      }
      const existing = trustedBySignKey.get(d.subjectSignPublicKey);
      if (!existing || d.issuedAt > existing.admittedAt) {
        trustedBySignKey.set(d.subjectSignPublicKey, {
          node: {
            deviceId: d.subjectDeviceId,
            signPublicKey: d.subjectSignPublicKey,
            encPublicKey: d.subjectEncPublicKey,
          },
          admittedAt: d.issuedAt,
        });
        added = true;
      }
    }
  }
  return trustedBySignKey;
}

export async function pruneSupersededRevocations(
  revocations: readonly DeviceTrustRevocation[],
  freshDelegations: readonly DeviceTrustDelegation[]
): Promise<DeviceTrustRevocation[]> {
  if (!freshDelegations.length) return [...revocations];
  const verifiedFresh: DeviceTrustDelegation[] = [];
  for (const d of freshDelegations) {
    if (d && (await verifyTrustDelegation(d))) {
      verifiedFresh.push(d);
    }
  }
  if (!verifiedFresh.length) return [...revocations];
  return revocations.filter(
    (r) =>
      !verifiedFresh.some(
        (d) =>
          d.groupId === r.groupId &&
          d.subjectSignPublicKey === r.revokedSignPublicKey &&
          d.issuedAt > r.revokedAt
      )
  );
}

// ---------------------------------------------------------------------------
// Vault Normalization, Merge, & Local Encrypted Storage Helpers
// ---------------------------------------------------------------------------

export function createEmptyAiKeyVault(groupId: string, now = Date.now()): AiKeyVaultV1 {
  return {
    schemaVersion: 1,
    groupId,
    version: 0,
    updatedAt: Math.round(now),
    configUpdatedAt: 0,
    configAuthorDeviceId: '',
    clearNotice: null,
    devices: [],
    delegations: [],
    revocations: [],
    envelopes: {},
  };
}

export function sanitizeAiProviderConfig(raw: Partial<AiProviderConfig>): AiProviderConfig | null {
  const apiKey = String(raw.apiKey || '').trim();
  if (!apiKey) return null;
  const presetId = String(raw.providerId || 'deepseek').trim() || 'deepseek';
  const matchedPreset = AI_PROVIDER_PRESETS.find((p) => p.id === presetId);
  const providerLabel =
    String(raw.providerLabel || '').trim() || matchedPreset?.label || '自定义模型';
  const baseUrl = (String(raw.baseUrl || '').trim() || matchedPreset?.baseUrl || '').replace(
    /\/+$/,
    ''
  );
  const model = String(raw.model || '').trim() || matchedPreset?.defaultModel || '';
  return {
    providerId: presetId,
    providerLabel,
    baseUrl,
    model,
    apiKey,
    updatedAt: Math.max(1, Math.round(Number(raw.updatedAt) || Date.now())),
  };
}

export function normalizeAiKeyVault(raw: unknown): AiKeyVaultV1 | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<AiKeyVaultV1>;
  const groupId = String(obj.groupId || '').trim();
  if (!groupId) return null;

  const devices: VaultDevicePublicEntry[] = Array.isArray(obj.devices)
    ? obj.devices
        .filter(
          (d): d is VaultDevicePublicEntry =>
            Boolean(
              d &&
                typeof d.deviceId === 'string' &&
                d.deviceId.trim() &&
                typeof d.signPublicKey === 'string' &&
                typeof d.encPublicKey === 'string'
            )
        )
        .map((d) => ({
          deviceId: d.deviceId.trim(),
          deviceName: String(d.deviceName || '').trim() || '设备',
          platform: String(d.platform || 'web').trim(),
          signPublicKey: d.signPublicKey.trim(),
          encPublicKey: d.encPublicKey.trim(),
          addedAt: Math.round(Number(d.addedAt) || 0),
        }))
    : [];

  const delegations: DeviceTrustDelegation[] = Array.isArray(obj.delegations)
    ? obj.delegations
        .filter(
          (d): d is DeviceTrustDelegation =>
            Boolean(
              d &&
                typeof d.groupId === 'string' &&
                typeof d.issuerDeviceId === 'string' &&
                typeof d.issuerSignPublicKey === 'string' &&
                typeof d.subjectDeviceId === 'string' &&
                typeof d.subjectSignPublicKey === 'string' &&
                typeof d.subjectEncPublicKey === 'string' &&
                typeof d.signature === 'string'
            )
        )
        .map((d) => ({
          groupId: d.groupId.trim(),
          issuerDeviceId: d.issuerDeviceId.trim(),
          issuerSignPublicKey: d.issuerSignPublicKey.trim(),
          subjectDeviceId: d.subjectDeviceId.trim(),
          subjectSignPublicKey: d.subjectSignPublicKey.trim(),
          subjectEncPublicKey: d.subjectEncPublicKey.trim(),
          issuedAt: Math.round(Number(d.issuedAt) || 0),
          signature: d.signature.trim(),
        }))
    : [];

  const revocations: DeviceTrustRevocation[] = Array.isArray(obj.revocations)
    ? obj.revocations
        .filter(
          (r): r is DeviceTrustRevocation =>
            Boolean(
              r &&
                typeof r.groupId === 'string' &&
                typeof r.issuerDeviceId === 'string' &&
                typeof r.issuerSignPublicKey === 'string' &&
                typeof r.revokedDeviceId === 'string' &&
                typeof r.revokedSignPublicKey === 'string' &&
                typeof r.signature === 'string'
            )
        )
        .map((r) => ({
          groupId: r.groupId.trim(),
          issuerDeviceId: r.issuerDeviceId.trim(),
          issuerSignPublicKey: r.issuerSignPublicKey.trim(),
          revokedDeviceId: r.revokedDeviceId.trim(),
          revokedSignPublicKey: r.revokedSignPublicKey.trim(),
          revokedAt: Math.round(Number(r.revokedAt) || 0),
          signature: r.signature.trim(),
        }))
    : [];

  const envelopes: Record<string, EncryptedAiKeyEnvelope> = {};
  if (obj.envelopes && typeof obj.envelopes === 'object') {
    for (const [k, env] of Object.entries(obj.envelopes)) {
      if (
        env &&
        typeof env === 'object' &&
        typeof env.recipientDeviceId === 'string' &&
        typeof env.recipientEncPublicKey === 'string' &&
        typeof env.ephemeralPublicKey === 'string' &&
        typeof env.iv === 'string' &&
        typeof env.ciphertext === 'string' &&
        typeof env.authorDeviceId === 'string' &&
        typeof env.authorSignPublicKey === 'string' &&
        typeof env.authorSignature === 'string'
      ) {
        envelopes[k] = {
          recipientDeviceId: env.recipientDeviceId.trim(),
          recipientEncPublicKey: env.recipientEncPublicKey.trim(),
          ephemeralPublicKey: env.ephemeralPublicKey.trim(),
          iv: env.iv.trim(),
          ciphertext: env.ciphertext.trim(),
          authorDeviceId: env.authorDeviceId.trim(),
          authorSignPublicKey: env.authorSignPublicKey.trim(),
          authorSignature: env.authorSignature.trim(),
          updatedAt: Math.round(Number(env.updatedAt) || 0),
        };
      }
    }
  }

  let clearNotice: SignedAiClearNotice | null = null;
  if (
    obj.clearNotice &&
    typeof obj.clearNotice === 'object' &&
    typeof obj.clearNotice.groupId === 'string' &&
    typeof obj.clearNotice.authorDeviceId === 'string' &&
    typeof obj.clearNotice.authorSignPublicKey === 'string' &&
    typeof obj.clearNotice.signature === 'string'
  ) {
    clearNotice = {
      groupId: obj.clearNotice.groupId.trim(),
      authorDeviceId: obj.clearNotice.authorDeviceId.trim(),
      authorSignPublicKey: obj.clearNotice.authorSignPublicKey.trim(),
      clearedAt: Math.round(Number(obj.clearNotice.clearedAt) || 0),
      signature: obj.clearNotice.signature.trim(),
    };
  }

  return {
    schemaVersion: 1,
    groupId,
    version: Math.max(0, Math.round(Number(obj.version) || 0)),
    updatedAt: Math.max(0, Math.round(Number(obj.updatedAt) || 0)),
    configUpdatedAt: Math.max(0, Math.round(Number(obj.configUpdatedAt) || 0)),
    configAuthorDeviceId: String(obj.configAuthorDeviceId || '').trim(),
    clearNotice,
    devices,
    delegations,
    revocations,
    envelopes,
  };
}

export function mergeVaultDelegations(
  existing: readonly DeviceTrustDelegation[],
  incoming: readonly DeviceTrustDelegation[]
): DeviceTrustDelegation[] {
  const map = new Map<string, DeviceTrustDelegation>();
  for (const d of [...existing, ...incoming]) {
    const key = `${d.groupId}|${d.issuerSignPublicKey}|${d.subjectSignPublicKey}`;
    const prev = map.get(key);
    if (!prev || d.issuedAt >= prev.issuedAt) {
      map.set(key, d);
    }
  }
  return Array.from(map.values());
}

export function mergeVaultRevocations(
  existing: readonly DeviceTrustRevocation[],
  incoming: readonly DeviceTrustRevocation[]
): DeviceTrustRevocation[] {
  const map = new Map<string, DeviceTrustRevocation>();
  for (const r of [...existing, ...incoming]) {
    const key = `${r.groupId}|${r.issuerSignPublicKey}|${r.revokedSignPublicKey}`;
    const prev = map.get(key);
    if (!prev || r.revokedAt >= prev.revokedAt) {
      map.set(key, r);
    }
  }
  return Array.from(map.values());
}

export function mergeVaultDevices(
  existing: readonly VaultDevicePublicEntry[],
  incoming: readonly VaultDevicePublicEntry[]
): VaultDevicePublicEntry[] {
  const map = new Map<string, VaultDevicePublicEntry>();
  for (const d of [...existing, ...incoming]) {
    const prev = map.get(d.deviceId);
    if (!prev || d.addedAt >= prev.addedAt) {
      map.set(d.deviceId, d);
    }
  }
  return Array.from(map.values());
}

// ---------------------------------------------------------------------------
// Local Encrypted AI Config & Active Host Pairing Secret Persistence
// ---------------------------------------------------------------------------

const LOCAL_VAULT_GROUP_ID = '__local_device_vault__';

export async function saveLocalEncryptedAiConfig(
  identity: LocalDeviceCryptoIdentity,
  config: AiProviderConfig
): Promise<void> {
  const clean = sanitizeAiProviderConfig(config);
  if (!clean) {
    clearLocalEncryptedAiConfig(identity.deviceId);
    return;
  }
  const envelope = await sealAiConfigEnvelope({
    groupId: LOCAL_VAULT_GROUP_ID,
    authorIdentity: identity,
    recipientDeviceId: identity.deviceId,
    recipientEncPublicKey: identity.encPublicKey,
    config: clean,
    now: clean.updatedAt,
  });
  localStorage.setItem(localEnvelopeStorageKey(identity.deviceId), JSON.stringify(envelope));
}

export async function loadLocalEncryptedAiConfig(
  identity: LocalDeviceCryptoIdentity
): Promise<AiProviderConfig | null> {
  try {
    const raw =
      localStorage.getItem(localEnvelopeStorageKey(identity.deviceId)) ??
      localStorage.getItem(LOCAL_AI_ENVELOPE_STORAGE_KEY);
    if (!raw) return null;
    const envelope = JSON.parse(raw) as EncryptedAiKeyEnvelope;
    return await openAiConfigEnvelope({
      groupId: LOCAL_VAULT_GROUP_ID,
      recipientIdentity: identity,
      envelope,
      trustedSignPublicKeys: new Set([identity.signPublicKey]),
    });
  } catch {
    return null;
  }
}

export function clearLocalEncryptedAiConfig(deviceId?: string): void {
  try {
    if (deviceId) {
      localStorage.removeItem(localEnvelopeStorageKey(deviceId));
    }
    localStorage.removeItem(LOCAL_AI_ENVELOPE_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function saveActiveHostPairSecret(secret: ActiveHostPairSecret): void {
  try {
    const serialized = JSON.stringify(secret);
    localStorage.setItem(activePairSecretStorageKey(secret.hostDeviceId), serialized);
    localStorage.setItem(LOCAL_ACTIVE_PAIR_SECRET_KEY, serialized);
  } catch {
    // ignore
  }
}

export function loadActiveHostPairSecret(hostDeviceId?: string): ActiveHostPairSecret | null {
  try {
    const raw =
      (hostDeviceId ? localStorage.getItem(activePairSecretStorageKey(hostDeviceId)) : null) ??
      localStorage.getItem(LOCAL_ACTIVE_PAIR_SECRET_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveHostPairSecret;
    if (!parsed || !parsed.sessionId || !parsed.proofKeyHex) return null;
    if (hostDeviceId && parsed.hostDeviceId !== hostDeviceId.trim()) return null;
    if (parsed.expiresAt > 0 && Date.now() > parsed.expiresAt + 60_000) {
      clearActiveHostPairSecret(parsed.hostDeviceId);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearActiveHostPairSecret(hostDeviceId?: string): void {
  try {
    if (hostDeviceId) {
      localStorage.removeItem(activePairSecretStorageKey(hostDeviceId));
    }
    localStorage.removeItem(LOCAL_ACTIVE_PAIR_SECRET_KEY);
  } catch {
    // ignore
  }
}

export function resetLocalAiCryptoStorageForTests(): void {
  pendingIdentityGenerations.clear();
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (
        k &&
        (k.startsWith(LOCAL_IDENTITY_STORAGE_KEY) ||
          k.startsWith(LOCAL_AI_ENVELOPE_STORAGE_KEY) ||
          k.startsWith(LOCAL_ACTIVE_PAIR_SECRET_KEY))
      ) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore
  }
}
