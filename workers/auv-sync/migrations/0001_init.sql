-- AUV-TV End-to-End Encrypted Pairing & Sync Schema (D1 / SQLite)

CREATE TABLE IF NOT EXISTS pair_codes (
  code_hash TEXT PRIMARY KEY NOT NULL,
  salt TEXT NOT NULL,
  encrypted_credentials TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pair_codes_expires_at
  ON pair_codes (expires_at);

CREATE TABLE IF NOT EXISTS claim_rate_limits (
  ip_hash TEXT PRIMARY KEY NOT NULL,
  fail_count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_claim_rate_limits_window_start
  ON claim_rate_limits (window_start);

CREATE TABLE IF NOT EXISTS sync_boxes (
  box_id TEXT PRIMARY KEY NOT NULL,
  auth_hash TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  schema_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_boxes_updated_at
  ON sync_boxes (updated_at);
