#!/usr/bin/env node
/**
 * Unified cross-platform version bump script for 地道影视 · AUV.
 *
 * Usage:
 *   node scripts/bump-version.mjs patch        # 1.5.0 -> 1.5.1
 *   node scripts/bump-version.mjs minor        # 1.5.0 -> 1.6.0
 *   node scripts/bump-version.mjs major        # 1.5.0 -> 2.0.0
 *   node scripts/bump-version.mjs 1.5.2        # explicit semver
 *
 * Updates package.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml,
 * src-tauri/Cargo.lock (auv-tv package), and docs/download.md in lockstep.
 * Android Mobile & TV Gradle configs read package.json automatically.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)$/;

function readJson(relPath) {
  const full = path.join(rootDir, relPath);
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

function writeJson(relPath, data) {
  const full = path.join(rootDir, relPath);
  fs.writeFileSync(full, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function resolveNextVersion(currentVersion, arg) {
  const curMatch = currentVersion.match(SEMVER_REGEX);
  if (!curMatch) {
    throw new Error(`Invalid current version in package.json: ${currentVersion}`);
  }
  const major = Number(curMatch[1]);
  const minor = Number(curMatch[2]);
  const patch = Number(curMatch[3]);

  if (!arg || arg === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (arg === 'minor') return `${major}.${minor + 1}.0`;
  if (arg === 'major') return `${major + 1}.0.0`;

  const cleaned = arg.replace(/^v/i, '').trim();
  if (!SEMVER_REGEX.test(cleaned)) {
    throw new Error(`Invalid target version "${arg}". Use patch | minor | major | X.Y.Z`);
  }
  return cleaned;
}

const arg = process.argv[2] || 'patch';
const pkg = readJson('package.json');
const prevVersion = String(pkg.version || '').trim();
const nextVersion = resolveNextVersion(prevVersion, arg);

if (prevVersion === nextVersion) {
  console.log(`Version is already ${nextVersion}. Nothing changed.`);
  process.exit(0);
}

// 1. package.json
pkg.version = nextVersion;
writeJson('package.json', pkg);

// 2. src-tauri/tauri.conf.json
const tauriConf = readJson('src-tauri/tauri.conf.json');
tauriConf.version = nextVersion;
writeJson('src-tauri/tauri.conf.json', tauriConf);

// 3. src-tauri/Cargo.toml
const cargoTomlPath = path.join(rootDir, 'src-tauri/Cargo.toml');
const cargoToml = fs.readFileSync(cargoTomlPath, 'utf8');
const nextCargoToml = cargoToml.replace(
  /(\[package\][\s\S]*?\nversion\s*=\s*")[^"]+(")/,
  `$1${nextVersion}$2`
);
if (nextCargoToml === cargoToml) {
  throw new Error('Failed to update version in src-tauri/Cargo.toml');
}
fs.writeFileSync(cargoTomlPath, nextCargoToml, 'utf8');

// 4. src-tauri/Cargo.lock (strictly package "auv-tv")
const cargoLockPath = path.join(rootDir, 'src-tauri/Cargo.lock');
const cargoLock = fs.readFileSync(cargoLockPath, 'utf8');
const nextCargoLock = cargoLock.replace(
  /(\[\[package\]\]\nname = "auv-tv"\nversion = ")[^"]+(")/,
  `$1${nextVersion}$2`
);
if (nextCargoLock === cargoLock) {
  throw new Error('Failed to update auv-tv version in src-tauri/Cargo.lock');
}
fs.writeFileSync(cargoLockPath, nextCargoLock, 'utf8');

// 5. docs/download.md direct download version references
const downloadDocPath = path.join(rootDir, 'docs/download.md');
if (fs.existsSync(downloadDocPath)) {
  const doc = fs.readFileSync(downloadDocPath, 'utf8');
  const escapedPrev = prevVersion.replace(/\./g, '\\.');
  const nextDoc = doc.replace(new RegExp(`v${escapedPrev}`, 'g'), `v${nextVersion}`);
  fs.writeFileSync(downloadDocPath, nextDoc, 'utf8');
}

const parts = nextVersion.split('.').map(Number);
const androidVersionCode = parts[0] * 10000 + parts[1] * 100 + parts[2];

console.log(`Bumped version: ${prevVersion} -> ${nextVersion}`);
console.log(`  - package.json -> ${nextVersion}`);
console.log(`  - src-tauri/tauri.conf.json -> ${nextVersion}`);
console.log(`  - src-tauri/Cargo.toml & Cargo.lock -> ${nextVersion}`);
console.log(`  - android/app-mobile & android/app-tv -> auto-read ${nextVersion} (versionCode ${androidVersionCode})`);
console.log(`  - docs/download.md -> v${nextVersion}`);
