#!/usr/bin/env node
/**
 * Independent per-platform (and optional unified) version bump script for 地道影视 · AUV.
 *
 * Usage:
 *   node scripts/bump-version.mjs --target android patch      # android-v1.5.6 (Android Mobile + TV only)
 *   node scripts/bump-version.mjs --target macos patch        # macos-v1.5.6 (macOS Apple Silicon + Intel only)
 *   node scripts/bump-version.mjs --target windows patch      # windows-v1.5.6 (Windows exe + msi only)
 *   node scripts/bump-version.mjs --target linux patch        # linux-v1.5.6 (Linux AppImage + deb only)
 *   node scripts/bump-version.mjs --target desktop patch      # desktop-v1.5.6 (macOS + Windows + Linux)
 *   node scripts/bump-version.mjs --target web patch          # Web / Cloudflare Pages only (no GitHub Release tag)
 *   node scripts/bump-version.mjs --target all 1.6.0          # v1.6.0 (unified all-platform release)
 *   node scripts/bump-version.mjs patch                       # legacy shorthand -> --target all patch
 *
 * Source of truth: versions.json (tracks android, macos, windows, linux, web independently).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRootDir = path.resolve(__dirname, '..');

export const SEMVER_REGEX = /^(\d+)\.(\d+)\.(\d+)$/;
export const VALID_TARGETS = ['android', 'macos', 'windows', 'linux', 'desktop', 'web', 'all'];
export const DESKTOP_PLATFORMS = ['macos', 'windows', 'linux'];
export const RELEASE_PLATFORMS = ['android', 'macos', 'windows', 'linux'];

export function compareSemVer(a, b) {
  const mA = String(a || '').trim().replace(/^v/i, '').match(SEMVER_REGEX);
  const mB = String(b || '').trim().replace(/^v/i, '').match(SEMVER_REGEX);
  if (!mA || !mB) return 0;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(mA[i]) - Number(mB[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function maxSemVer(versions) {
  let best = '0.0.0';
  for (const v of versions) {
    const clean = String(v || '').trim().replace(/^v/i, '');
    if (SEMVER_REGEX.test(clean) && compareSemVer(clean, best) > 0) {
      best = clean;
    }
  }
  return best === '0.0.0' ? '1.0.0' : best;
}

export function resolveNextVersion(currentVersion, bumpArg) {
  const curClean = String(currentVersion || '').trim().replace(/^v/i, '');
  const curMatch = curClean.match(SEMVER_REGEX);
  if (!curMatch) {
    throw new Error(`Invalid current version: ${currentVersion}`);
  }
  const major = Number(curMatch[1]);
  const minor = Number(curMatch[2]);
  const patch = Number(curMatch[3]);

  if (!bumpArg || bumpArg === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (bumpArg === 'minor') return `${major}.${minor + 1}.0`;
  if (bumpArg === 'major') return `${major + 1}.0.0`;

  const cleaned = String(bumpArg).replace(/^v/i, '').trim();
  if (!SEMVER_REGEX.test(cleaned)) {
    throw new Error(`Invalid target version "${bumpArg}". Use patch | minor | major | X.Y.Z`);
  }
  return cleaned;
}

export function buildReleaseTag(target, semver) {
  const clean = String(semver || '').trim().replace(/^v/i, '');
  switch (target) {
    case 'android':
      return `android-v${clean}`;
    case 'macos':
      return `macos-v${clean}`;
    case 'windows':
      return `windows-v${clean}`;
    case 'linux':
      return `linux-v${clean}`;
    case 'desktop':
      return `desktop-v${clean}`;
    case 'all':
      return `v${clean}`;
    case 'web':
      return '';
    default:
      throw new Error(`Unsupported target: ${target}`);
  }
}

export function parseCliArgs(argv) {
  let target = 'all';
  let bump = '';
  let dryRun = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--target' && argv[i + 1]) {
      target = String(argv[++i]).trim().toLowerCase();
    } else if (arg.startsWith('--target=')) {
      target = arg.slice('--target='.length).trim().toLowerCase();
    } else if (arg === '--help' || arg === '-h') {
      return { help: true, target, bump, dryRun };
    } else if (!arg.startsWith('-') && !bump) {
      bump = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!VALID_TARGETS.includes(target)) {
    throw new Error(
      `Invalid --target "${target}". Allowed values: ${VALID_TARGETS.join(', ')}`
    );
  }

  return { help: false, target, bump: bump || 'patch', dryRun };
}

export function normalizeVersionsManifest(raw, fallbackVersion = '1.5.5') {
  const base = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const p of RELEASE_PLATFORMS) {
    const entry = base[p] && typeof base[p] === 'object' ? base[p] : {};
    const ver =
      typeof entry.version === 'string' && SEMVER_REGEX.test(entry.version.trim())
        ? entry.version.trim()
        : fallbackVersion;
    const tag =
      typeof entry.tag === 'string' && entry.tag.trim()
        ? entry.tag.trim()
        : `v${ver}`;
    out[p] = { version: ver, tag };
  }
  out.web =
    typeof base.web === 'string' && SEMVER_REGEX.test(base.web.trim())
      ? base.web.trim()
      : fallbackVersion;
  return out;
}

export function computeTargetBump(versionsManifest, target, bumpArg) {
  const current = normalizeVersionsManifest(versionsManifest);
  const next = JSON.parse(JSON.stringify(current));

  let baseVersion;
  if (target === 'android' || target === 'macos' || target === 'windows' || target === 'linux') {
    baseVersion = current[target].version;
  } else if (target === 'desktop') {
    baseVersion = maxSemVer(DESKTOP_PLATFORMS.map((p) => current[p].version));
  } else if (target === 'web') {
    baseVersion = current.web;
  } else {
    baseVersion = maxSemVer([
      ...RELEASE_PLATFORMS.map((p) => current[p].version),
      current.web,
    ]);
  }

  const nextVersion = resolveNextVersion(baseVersion, bumpArg);
  const tag = buildReleaseTag(target, nextVersion);
  const affectedPlatforms = [];

  if (target === 'android' || target === 'macos' || target === 'windows' || target === 'linux') {
    next[target] = { version: nextVersion, tag };
    affectedPlatforms.push(target);
  } else if (target === 'desktop') {
    for (const p of DESKTOP_PLATFORMS) {
      next[p] = { version: nextVersion, tag };
      affectedPlatforms.push(p);
    }
  } else if (target === 'web') {
    next.web = nextVersion;
    affectedPlatforms.push('web');
  } else {
    for (const p of RELEASE_PLATFORMS) {
      next[p] = { version: nextVersion, tag };
      affectedPlatforms.push(p);
    }
    next.web = nextVersion;
    affectedPlatforms.push('web');
  }

  return {
    target,
    prevVersion: baseVersion,
    nextVersion,
    tag,
    affectedPlatforms,
    nextVersions: next,
  };
}

/**
 * Surgically updates ONLY the targeted platform(s)' direct download links in docs/download.md,
 * leaving untouched platforms' links pinned to their own independent release tag & version.
 */
export function updateDownloadDocLinks(docText, target, nextVersion, tag) {
  let updated = String(docText || '');
  const tagPattern = '(?:(?:android|macos|windows|linux|desktop)-)?v\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?';
  const assetVerPattern = 'v\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?';

  const platformAssetMatchers = {
    android: 'Android[^\\s)\\]"]+\\.apk',
    macos: 'macOS[^\\s)\\]"]+\\.dmg',
    windows: 'Windows[^\\s)\\]"]+\\.(?:exe|msi)',
    linux: 'Linux[^\\s)\\]"]+\\.(?:AppImage|deb)',
  };

  const platformsToRewrite =
    target === 'all'
      ? ['android', 'macos', 'windows', 'linux']
      : target === 'desktop'
        ? ['macos', 'windows', 'linux']
        : target in platformAssetMatchers
          ? [target]
          : [];

  for (const platform of platformsToRewrite) {
    const suffixPattern = platformAssetMatchers[platform];
    const re = new RegExp(
      `(/api/(?:release|desktop)/download/)${tagPattern}(/AUV-)${assetVerPattern}(-${suffixPattern})`,
      'g'
    );
    updated = updated.replace(re, `$1${tag}$2v${nextVersion}$3`);
  }

  return updated;
}

function readJson(rootDir, relPath) {
  const full = path.join(rootDir, relPath);
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

function writeJson(rootDir, relPath, data) {
  const full = path.join(rootDir, relPath);
  fs.writeFileSync(full, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

export function applyVersionBump({ rootDir = defaultRootDir, target = 'all', bump = 'patch', dryRun = false } = {}) {
  const pkg = readJson(rootDir, 'package.json');
  const pkgVersion = String(pkg.version || '1.5.5').trim();
  const versionsPath = path.join(rootDir, 'versions.json');
  const rawVersions = fs.existsSync(versionsPath) ? readJson(rootDir, 'versions.json') : {};

  const plan = computeTargetBump(
    normalizeVersionsManifest(rawVersions, pkgVersion),
    target,
    bump
  );

  const changedFiles = [];

  // 1. versions.json (always updated)
  if (!dryRun) {
    writeJson(rootDir, 'versions.json', plan.nextVersions);
  }
  changedFiles.push('versions.json');

  // 2. package.json (Web version or unified all-platform release)
  if (target === 'web' || target === 'all') {
    if (!dryRun) {
      pkg.version = plan.nextVersion;
      writeJson(rootDir, 'package.json', pkg);
    }
    changedFiles.push('package.json');
  }

  // 3. Tauri desktop manifests (updated when any desktop platform or unified release is bumped)
  if (target === 'macos' || target === 'windows' || target === 'linux' || target === 'desktop' || target === 'all') {
    const tauriConfPath = path.join(rootDir, 'src-tauri/tauri.conf.json');
    if (fs.existsSync(tauriConfPath)) {
      if (!dryRun) {
        const tauriConf = readJson(rootDir, 'src-tauri/tauri.conf.json');
        tauriConf.version = plan.nextVersion;
        writeJson(rootDir, 'src-tauri/tauri.conf.json', tauriConf);
      }
      changedFiles.push('src-tauri/tauri.conf.json');
    }

    const cargoTomlPath = path.join(rootDir, 'src-tauri/Cargo.toml');
    if (fs.existsSync(cargoTomlPath)) {
      const cargoToml = fs.readFileSync(cargoTomlPath, 'utf8');
      const nextCargoToml = cargoToml.replace(
        /(\[package\][\s\S]*?\nversion\s*=\s*")[^"]+(")/,
        `$1${plan.nextVersion}$2`
      );
      if (nextCargoToml === cargoToml) {
        throw new Error('Failed to update version in src-tauri/Cargo.toml');
      }
      if (!dryRun) {
        fs.writeFileSync(cargoTomlPath, nextCargoToml, 'utf8');
      }
      changedFiles.push('src-tauri/Cargo.toml');
    }

    const cargoLockPath = path.join(rootDir, 'src-tauri/Cargo.lock');
    if (fs.existsSync(cargoLockPath)) {
      const cargoLock = fs.readFileSync(cargoLockPath, 'utf8');
      const nextCargoLock = cargoLock.replace(
        /(\[\[package\]\]\nname = "auv-tv"\nversion = ")[^"]+(")/,
        `$1${plan.nextVersion}$2`
      );
      if (nextCargoLock === cargoLock) {
        throw new Error('Failed to update auv-tv version in src-tauri/Cargo.lock');
      }
      if (!dryRun) {
        fs.writeFileSync(cargoLockPath, nextCargoLock, 'utf8');
      }
      changedFiles.push('src-tauri/Cargo.lock');
    }
  }

  // 4. docs/download.md (only rewrite links for the targeted platform(s))
  const downloadDocPath = path.join(rootDir, 'docs/download.md');
  if (plan.tag && fs.existsSync(downloadDocPath)) {
    const doc = fs.readFileSync(downloadDocPath, 'utf8');
    const nextDoc = updateDownloadDocLinks(doc, target, plan.nextVersion, plan.tag);
    if (nextDoc !== doc) {
      if (!dryRun) {
        fs.writeFileSync(downloadDocPath, nextDoc, 'utf8');
      }
      changedFiles.push('docs/download.md');
    }
  }

  return { ...plan, changedFiles, dryRun };
}

function printHelp() {
  console.log(`Usage:
  node scripts/bump-version.mjs --target <target> [patch|minor|major|X.Y.Z] [--dry-run]

Targets:
  android   Bump Android Mobile + TV only       -> tag android-vX.Y.Z (runs release-android.yml only)
  macos     Bump macOS Apple Silicon + Intel    -> tag macos-vX.Y.Z   (runs macOS runner only)
  windows   Bump Windows 64-bit exe + msi       -> tag windows-vX.Y.Z (runs Windows runner only)
  linux     Bump Linux 64-bit AppImage + deb    -> tag linux-vX.Y.Z   (runs Linux runner only)
  desktop   Bump all 3 desktop platforms        -> tag desktop-vX.Y.Z (runs desktop runners only)
  web       Bump Web / Cloudflare Pages only    -> no GitHub Release tag
  all       Bump all platforms in lockstep      -> tag vX.Y.Z`);
}

function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help) {
    printHelp();
    return;
  }

  const res = applyVersionBump({
    rootDir: defaultRootDir,
    target: cli.target,
    bump: cli.bump,
    dryRun: cli.dryRun,
  });

  const parts = res.nextVersion.split('.').map(Number);
  const androidVersionCode = parts[0] * 10000 + parts[1] * 100 + parts[2];

  console.log(
    `${res.dryRun ? '[dry-run] ' : ''}Bumped [${res.target}]: ${res.prevVersion} -> ${res.nextVersion}` +
      (res.tag ? ` (tag: ${res.tag})` : ' (no Git tag needed)')
  );
  for (const file of res.changedFiles) {
    console.log(`  - ${file}`);
  }
  if (res.affectedPlatforms.includes('android')) {
    console.log(
      `  - android/app-mobile & android/app-tv -> auto-read versions.json android=${res.nextVersion} (versionCode ${androidVersionCode})`
    );
  }
  if (res.tag) {
    console.log('\nNext step to trigger ONLY the affected CI runner(s):');
    console.log(`  git add -A && git commit -m "chore(release): bump ${res.target} to ${res.tag}"`);
    console.log(`  git tag ${res.tag} && git push origin main ${res.tag}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(`[bump-version] Error: ${err?.message || err}`);
    process.exit(1);
  }
}
