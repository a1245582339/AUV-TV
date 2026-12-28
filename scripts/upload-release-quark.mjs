#!/usr/bin/env node
/**
 * Upload user-facing GitHub Release installers to Quark Netdisk (夸克网盘).
 *
 * Uses Quark Cloud Drive's native pre-upload -> MD5/SHA1 rapid-upload check ->
 * Aliyun OSS multipart PUT -> CompleteMultipartUpload -> finish protocol.
 *
 * Layout policy (supports independent per-platform releases):
 *   - All latest user-facing installers live directly in the target share folder
 *     (default: `/地道影视下载`), one file per platform/architecture slot.
 *   - Releasing a single platform (e.g. `android-v1.5.6` or `macos-v1.5.6`) replaces
 *     ONLY that platform's slot(s) while preserving other platforms' latest installers.
 *   - Older versions of any updated slot and legacy version subfolders (`v1.5.x/`,
 *     `android-v1.5.x/`, etc.) are pruned automatically after preserving any missing
 *     platform slots, so Quark Netdisk never accumulates outdated versions.
 *
 * Environment variables:
 *   QUARK_COOKIE             Required. Quark Drive login cookie (prefer full cookie with __pus).
 *   QUARK_RELEASE_DIR        Optional. Target folder path in Quark Drive (default: "/地道影视下载").
 *   QUARK_RELEASE_FOLDER_FID Optional. Target parent folder fid (overrides QUARK_RELEASE_DIR lookup).
 *
 * CLI usage:
 *   node scripts/upload-release-quark.mjs --tag android-v1.5.6 --dir ./release-assets
 *   node scripts/upload-release-quark.mjs --tag v1.5.5 --dir ./release-assets --dry-run
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

// Disable Node 20/22 Happy Eyeballs 250ms per-address SYN timeout, which prematurely kills
// trans-Pacific US-runner -> China-OSS TCP handshakes when RTT exceeds 250ms.
if (typeof net.setDefaultAutoSelectFamily === 'function') {
  net.setDefaultAutoSelectFamily(false);
}

export const QUARK_API_BASE = 'https://drive-pc.quark.cn/1/clouddrive/';
export const QUARK_API_FALLBACK_BASE = 'https://drive.quark.cn/1/clouddrive/';
export const QUARK_ORIGIN = 'https://pan.quark.cn';
export const QUARK_REFERER = 'https://pan.quark.cn/';
export const QUARK_PC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch';
export const OSS_SDK_UA = 'aliyun-sdk-js/6.6.1 Chrome 98.0.4758.80 on Windows 10 64-bit';

export const DEFAULT_RELEASE_DIR = '/地道影视下载';
const DEFAULT_PART_SIZE = 4 * 1024 * 1024; // 4 MiB fallback if metadata.part_size is omitted
const MIN_PART_SIZE = 1024 * 1024; // 1 MiB
const MAX_PART_SIZE = 32 * 1024 * 1024; // 32 MiB
const MAX_CONCURRENT_FILES = 2;

const USER_FACING_EXTS = ['.apk', '.dmg', '.exe', '.msi', '.appimage', '.deb'];
const RELEASE_TAG_REGEX =
  /^(?:(?:android|macos|windows|linux|desktop)-)?v(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/i;
const ASSET_SLOT_REGEX =
  /^AUV-(?:(?:android|macos|windows|linux|desktop)-)?(v\d+\.\d+\.\d+)-(.+)$/i;

export function isReleaseVersionTag(name) {
  return RELEASE_TAG_REGEX.test(String(name || '').trim());
}

export function extractSemVerTag(raw) {
  const m = String(raw || '').trim().match(RELEASE_TAG_REGEX);
  if (!m) return '';
  return `v${m[1]}.${m[2]}.${m[3]}`;
}

export function compareSemVerTags(tagA, tagB) {
  const mA = String(tagA || '').trim().match(RELEASE_TAG_REGEX);
  const mB = String(tagB || '').trim().match(RELEASE_TAG_REGEX);
  if (!mA || !mB) return 0;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(mA[i]) - Number(mB[i]);
    if (diff !== 0) return diff;
  }
  const hasPreA = String(tagA).replace(/^(?:android|macos|windows|linux|desktop)-/i, '').includes('-');
  const hasPreB = String(tagB).replace(/^(?:android|macos|windows|linux|desktop)-/i, '').includes('-');
  if (hasPreA !== hasPreB) return hasPreA ? -1 : 1;
  return String(tagA).localeCompare(String(tagB));
}

/**
 * Parses an installer filename into its version tag and stable per-platform slot key.
 * Example: `AUV-v1.5.6-Android-Phone-Tablet-arm64.apk` ->
 *   `{ versionTag: 'v1.5.6', slotKey: 'android-phone-tablet-arm64.apk' }`
 */
export function parseInstallerSlot(fileName) {
  const name = String(fileName || '').trim();
  if (!isUserFacingReleaseAsset(name)) return null;
  const match = name.match(ASSET_SLOT_REGEX);
  if (!match) return null;
  return {
    versionTag: match[1].toLowerCase(),
    slotKey: match[2].toLowerCase(),
  };
}

export function getInstallerSlotKey(fileName) {
  return parseInstallerSlot(fileName)?.slotKey || '';
}

/**
 * Selects outdated installer files in the flat release folder that share a slot with newly
 * uploaded installers (plus duplicate older versions within any single slot), while strictly
 * preserving untouched platforms' latest installers and non-release files.
 */
export function selectStaleSlotFilesToPrune(entries, uploadedRecords = []) {
  const uploadedBySlot = new Map();
  for (const rec of uploadedRecords || []) {
    const parsed = parseInstallerSlot(rec?.fileName);
    if (!parsed) continue;
    uploadedBySlot.set(parsed.slotKey, {
      fileName: rec.fileName,
      fid: rec.fid || '',
      versionTag: parsed.versionTag,
    });
  }

  // Track best (highest semver) existing file per slot so even duplicate old files in untouched
  // slots are deduplicated while keeping the single newest file for every platform.
  const bestBySlot = new Map();
  for (const [slotKey, up] of uploadedBySlot.entries()) {
    bestBySlot.set(slotKey, { versionTag: up.versionTag, fid: up.fid, fileName: up.fileName });
  }

  for (const item of entries || []) {
    if (!item?.fid) continue;
    const isDir = item.dir === true || (item.file === false && item.dir !== false);
    if (isDir) continue;
    const parsed = parseInstallerSlot(item.file_name);
    if (!parsed) continue;
    const prev = bestBySlot.get(parsed.slotKey);
    if (!prev || compareSemVerTags(parsed.versionTag, prev.versionTag) > 0) {
      bestBySlot.set(parsed.slotKey, {
        versionTag: parsed.versionTag,
        fid: item.fid,
        fileName: String(item.file_name || '').trim(),
      });
    }
  }

  const toPrune = [];
  for (const item of entries || []) {
    if (!item?.fid) continue;
    const isDir = item.dir === true || (item.file === false && item.dir !== false);
    if (isDir) continue;
    const name = String(item.file_name || '').trim();
    const parsed = parseInstallerSlot(name);
    if (!parsed) continue;

    const best = bestBySlot.get(parsed.slotKey);
    if (!best) continue;
    if (best.fid && item.fid === best.fid) continue;

    const cmp = compareSemVerTags(parsed.versionTag, best.versionTag);
    if (cmp < 0) {
      toPrune.push({ fid: item.fid, name, reason: `superseded-by-${best.versionTag}` });
    } else if (cmp === 0 && best.fid && item.fid !== best.fid) {
      toPrune.push({ fid: item.fid, name, reason: 'duplicate-slot-version' });
    }
  }

  return toPrune;
}

/**
 * Legacy helper retained for compatibility: selects strictly older version subfolders and
 * stray older root installer files.
 */
export function selectOldReleaseEntriesToPrune(entries, currentTag, currentVersionFid = '') {
  const cleanCurrent = String(currentTag || '').trim();
  if (!isReleaseVersionTag(cleanCurrent)) return [];

  const toPrune = [];
  for (const item of entries || []) {
    if (!item?.fid) continue;
    if (currentVersionFid && item.fid === currentVersionFid) continue;
    const name = String(item.file_name || '').trim();
    if (!name) continue;

    const isDir = item.dir === true || (item.file === false && item.dir !== false);
    if (isDir && isReleaseVersionTag(name)) {
      const cmp = compareSemVerTags(name, cleanCurrent);
      if (cmp < 0 || (cmp === 0 && name.toLowerCase() === cleanCurrent.toLowerCase())) {
        toPrune.push({ fid: item.fid, name });
      }
      continue;
    }

    if (!isDir && isUserFacingReleaseAsset(name)) {
      const parsed = parseInstallerSlot(name);
      if (parsed && compareSemVerTags(parsed.versionTag, cleanCurrent) < 0) {
        toPrune.push({ fid: item.fid, name });
      }
    }
  }
  return toPrune;
}

export function isUserFacingReleaseAsset(fileName) {
  const lower = String(fileName || '').trim().toLowerCase();
  if (!lower) return false;
  if (
    lower.endsWith('.sig') ||
    lower.endsWith('.tar.gz') ||
    lower === 'latest.json' ||
    lower === 'android-latest.json'
  ) {
    return false;
  }
  return USER_FACING_EXTS.some((ext) => lower.endsWith(ext));
}

export function selectUserFacingAssets(fileNames) {
  return [...fileNames].filter(isUserFacingReleaseAsset).sort((a, b) => a.localeCompare(b));
}

export function normalizeDirSegments(rawDirPath) {
  const raw = String(rawDirPath || '').trim() || DEFAULT_RELEASE_DIR;
  return raw
    .split('/')
    .map((seg) => seg.trim())
    .filter(Boolean);
}

export function guessMimeType(fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.apk')) return 'application/vnd.android.package-archive';
  if (lower.endsWith('.dmg')) return 'application/x-apple-diskimage';
  if (lower.endsWith('.exe')) return 'application/x-msdownload';
  if (lower.endsWith('.msi')) return 'application/x-msi';
  if (lower.endsWith('.deb')) return 'application/vnd.debian.binary-package';
  return 'application/octet-stream';
}

export function stripCookieKey(cookieStr, keyToStrip) {
  const target = keyToStrip.toLowerCase();
  return String(cookieStr || '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .filter((part) => {
      const idx = part.indexOf('=');
      if (idx <= 0) return true;
      return part.slice(0, idx).trim().toLowerCase() !== target;
    })
    .join('; ');
}

export function mergeSetCookies(baseCookie, setCookieHeaders) {
  const map = new Map();
  const order = [];
  const ingest = (pair) => {
    const idx = pair.indexOf('=');
    if (idx <= 0) return;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (!key) return;
    const norm = key.toLowerCase();
    if (!map.has(norm)) order.push(norm);
    map.set(norm, `${key}=${val}`);
  };

  for (const part of String(baseCookie || '').split(';')) {
    const trimmed = part.trim();
    if (trimmed) ingest(trimmed);
  }
  for (const header of setCookieHeaders || []) {
    const firstSegment = String(header || '').split(';')[0]?.trim();
    if (firstSegment) ingest(firstSegment);
  }
  return order.map((k) => map.get(k)).join('; ');
}

export function escapeXmlText(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatOssQuotedEtag(rawEtag, fallbackMd5Hex) {
  const cleaned = String(rawEtag || '')
    .trim()
    .replace(/^W\//i, '')
    .replace(/^"+|"+$/g, '');
  const value = cleaned || String(fallbackMd5Hex || '').toUpperCase();
  return `"${value}"`;
}

export function buildCompleteMultipartXml(parts) {
  const inner = parts
    .map(
      (p) =>
        `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXmlText(p.etag)}</ETag></Part>`
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>${inner}</CompleteMultipartUpload>`;
}

export function buildQuarkUrl(endpointPath, extraQuery = {}, baseUrl = QUARK_API_BASE) {
  const u = new URL(endpointPath, baseUrl);
  u.searchParams.set('pr', 'ucpro');
  u.searchParams.set('fr', 'pc');
  u.searchParams.set('uc_param_str', '');
  for (const [k, v] of Object.entries(extraQuery)) {
    u.searchParams.set(k, String(v));
  }
  return u.toString();
}

function isQuarkAuthError(status, json) {
  return (
    status === 401 ||
    json?.status === 401 ||
    json?.code === 401 ||
    json?.code === 31001 ||
    json?.code === 41001
  );
}

function getSetCookiesFromResponse(res) {
  if (typeof res?.headers?.getSetCookie === 'function') {
    return res.headers.getSetCookie();
  }
  const single = res?.headers?.get?.('set-cookie');
  return single ? [single] : [];
}

export async function refreshQuarkCookie(rawCookie, fetchImpl = fetch) {
  const original = String(rawCookie || '').trim();
  if (!original) {
    throw new Error('QUARK_COOKIE is empty');
  }
  const hasMasterKey = /(?:^|;\s*)__pus=/i.test(original);
  let cookie = hasMasterKey ? stripCookieKey(original, '__puus') : original;

  const tryEndpoint = async (endpoint) => {
    for (const base of [QUARK_API_BASE, QUARK_API_FALLBACK_BASE]) {
      const res = await fetchImpl(buildQuarkUrl(endpoint, {}, base), {
        method: 'GET',
        headers: {
          'User-Agent': QUARK_PC_UA,
          Origin: QUARK_ORIGIN,
          Referer: QUARK_REFERER,
          Cookie: cookie,
        },
        signal: AbortSignal.timeout(25_000),
      }).catch(() => null);
      if (!res) continue;
      const setCookies = getSetCookiesFromResponse(res);
      if (setCookies.length > 0) {
        cookie = mergeSetCookies(cookie, setCookies);
      }
      return;
    }
  };

  await tryEndpoint('auth/pc/flush');
  if (!/(?:^|;\s*)__puus=/i.test(cookie)) {
    await tryEndpoint('config');
  }
  if (!/(?:^|;\s*)__puus=/i.test(cookie) && /(?:^|;\s*)__puus=/i.test(original)) {
    cookie = mergeSetCookies(original, []);
  }
  return cookie;
}

export async function computeFileHashes(filePath) {
  return new Promise((resolve, reject) => {
    const md5 = crypto.createHash('md5');
    const sha1 = crypto.createHash('sha1');
    let size = 0;
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => {
      size += chunk.length;
      md5.update(chunk);
      sha1.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve({
        size,
        md5Hex: md5.digest('hex'),
        sha1Hex: sha1.digest('hex'),
      });
    });
  });
}

export function createQuarkClient(rawCookie, { fetchImpl = fetch } = {}) {
  const cookieRef = { value: String(rawCookie || '').trim(), refreshed: false, pending: null };

  const ensureCookie = async (force = false) => {
    if (!force && cookieRef.refreshed) {
      return cookieRef.value;
    }
    if (!force && cookieRef.pending) {
      return cookieRef.pending;
    }
    const task = refreshQuarkCookie(
      force ? rawCookie : cookieRef.value || rawCookie,
      fetchImpl
    ).then((nextCookie) => {
      cookieRef.value = nextCookie;
      cookieRef.refreshed = true;
      return nextCookie;
    });
    cookieRef.pending = task;
    try {
      return await task;
    } finally {
      if (cookieRef.pending === task) cookieRef.pending = null;
    }
  };

  const apiJson = async (endpointPath, { method = 'GET', query = {}, body } = {}) => {
    await ensureCookie(false);
    const bases = [QUARK_API_BASE, QUARK_API_FALLBACK_BASE];

    const callOnce = async () => {
      const headers = {
        'User-Agent': QUARK_PC_UA,
        Origin: QUARK_ORIGIN,
        Referer: QUARK_REFERER,
        Cookie: cookieRef.value,
      };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      let lastErr;
      for (let attempt = 1; attempt <= 6; attempt += 1) {
        const base = bases[(attempt - 1) % bases.length];
        const url = buildQuarkUrl(endpointPath, query, base);
        try {
          const res = await fetchImpl(url, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(45_000),
          });
          const setCookies = getSetCookiesFromResponse(res);
          if (setCookies.length > 0) {
            cookieRef.value = mergeSetCookies(cookieRef.value, setCookies);
          }
          const json = await res.json().catch(() => ({}));
          return { res, json };
        } catch (err) {
          const causeDetail = err?.cause?.code || err?.cause?.message || '';
          lastErr = new Error(
            `Quark API ${endpointPath} (${new URL(base).host}) attempt ${attempt}/6: ${err?.message || err}${causeDetail ? ` [${causeDetail}]` : ''}`
          );
          if (attempt < 6) {
            console.warn(`[quark-upload] retrying: ${lastErr.message}`);
            await new Promise((r) => setTimeout(r, 2000 * attempt));
          }
        }
      }
      throw lastErr;
    };

    let { res, json } = await callOnce();
    if (isQuarkAuthError(res.status, json)) {
      await ensureCookie(true);
      ({ res, json } = await callOnce());
    }
    if (isQuarkAuthError(res.status, json)) {
      throw new Error(
        `Quark authentication expired or rejected (HTTP ${res.status}, code=${json?.code ?? 'n/a'}). Please update QUARK_COOKIE secret.`
      );
    }
    if (!res.ok || (typeof json?.code === 'number' && json.code !== 0)) {
      throw new Error(
        `Quark API ${endpointPath} failed: HTTP ${res.status}, code=${json?.code ?? 'n/a'}, message=${json?.message || 'unknown'}`
      );
    }
    return json;
  };

  const listDir = async (pdirFid) => {
    const items = [];
    let page = 1;
    while (page <= 10) {
      const json = await apiJson('file/sort', {
        method: 'GET',
        query: {
          pdir_fid: pdirFid,
          _page: String(page),
          _size: '100',
          _fetch_total: '1',
          _fetch_sub_dirs: '0',
          _sort: 'file_type:asc,updated_at:desc',
        },
      });
      const batch = json?.data?.list || [];
      items.push(...batch);
      if (batch.length < 100) break;
      page += 1;
    }
    return items;
  };

  const ensureChildDir = async (parentFid, dirName) => {
    const existing = await listDir(parentFid);
    const hit = existing.find(
      (item) =>
        (item.dir === true || (item.file === false && item.dir !== false)) &&
        item.file_name === dirName
    );
    if (hit?.fid) return hit.fid;

    const created = await apiJson('file', {
      method: 'POST',
      body: {
        pdir_fid: parentFid,
        file_name: dirName,
        dir_path: '',
        dir_init_lock: false,
      },
    });
    if (created?.data?.fid) return created.data.fid;

    const retry = await listDir(parentFid);
    const found = retry.find(
      (item) =>
        (item.dir === true || (item.file === false && item.dir !== false)) &&
        item.file_name === dirName
    );
    if (!found?.fid) {
      throw new Error(`Failed to create Quark directory "${dirName}" under ${parentFid}`);
    }
    return found.fid;
  };

  const ensureDirPath = async (dirPath, rootFid = '0') => {
    let currentFid = rootFid || '0';
    for (const seg of normalizeDirSegments(dirPath)) {
      currentFid = await ensureChildDir(currentFid, seg);
    }
    return currentFid;
  };

  const uploadFile = async (folderFid, filePath, { skipIfSameSize = true } = {}) => {
    const fileName = path.basename(filePath);
    const { size, md5Hex, sha1Hex } = await computeFileHashes(filePath);
    const mimeType = guessMimeType(fileName);

    const existingItems = await listDir(folderFid);
    const sameNameItems = existingItems.filter(
      (item) => item.file_name === fileName && item.dir !== true
    );
    if (
      skipIfSameSize &&
      sameNameItems.length === 1 &&
      Number(sameNameItems[0]?.size || 0) === size
    ) {
      return { fileName, size, fid: sameNameItems[0].fid, status: 'skipped-same-size' };
    }

    const oldFids = sameNameItems.map((item) => item.fid).filter(Boolean);
    const nowMs = Date.now();

    const preJson = await apiJson('file/upload/pre', {
      method: 'POST',
      body: {
        ccp_hash_update: true,
        dir_name: '',
        file_name: fileName,
        format_type: mimeType,
        l_created_at: nowMs,
        l_updated_at: nowMs,
        pdir_fid: folderFid,
        size,
      },
    });

    const pre = preJson?.data;
    if (!pre?.task_id) {
      throw new Error(`Quark pre-upload returned no task_id for ${fileName}`);
    }

    let finished = Boolean(pre.finish);
    let newFid = pre.fid || '';
    let status = finished ? 'rapid-pre' : 'uploaded';

    if (!finished) {
      const hashJson = await apiJson('file/update/hash', {
        method: 'POST',
        body: {
          md5: md5Hex,
          sha1: sha1Hex,
          task_id: pre.task_id,
        },
      });
      if (hashJson?.data?.finish) {
        finished = true;
        newFid = hashJson.data.fid || newFid;
        status = 'rapid-hash';
      }
    }

    if (!finished) {
      if (!pre.upload_id || !pre.obj_key || !pre.bucket || !pre.upload_url || !pre.auth_info) {
        throw new Error(`Quark pre-upload missing OSS parameters for ${fileName}`);
      }

      const rawPartSize = Number(preJson?.metadata?.part_size || DEFAULT_PART_SIZE);
      const partSize = Math.min(MAX_PART_SIZE, Math.max(MIN_PART_SIZE, rawPartSize || DEFAULT_PART_SIZE));
      const totalParts = Math.max(1, Math.ceil(size / partSize));

      const rawHost = String(pre.upload_url).replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      const ossBaseUrl = rawHost.startsWith(`${pre.bucket}.`)
        ? `https://${rawHost}/${pre.obj_key}`
        : `https://${pre.bucket}.${rawHost}/${pre.obj_key}`;

      // Quark PDS OSS uses sequential multipart mode (`PartNotSequential` if out-of-order),
      // so parts within a single file MUST be uploaded strictly 1 -> 2 -> ... -> N.
      // Cross-file concurrency is handled at the batch level in `main()`.
      const uploadedParts = [];
      const fh = await fsp.open(filePath, 'r');
      try {
        for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
          const offset = (partNumber - 1) * partSize;
          const length = Math.min(partSize, size - offset);
          const buf = Buffer.allocUnsafe(length);
          let bytesReadTotal = 0;
          while (bytesReadTotal < length) {
            const { bytesRead } = await fh.read(
              buf,
              bytesReadTotal,
              length - bytesReadTotal,
              offset + bytesReadTotal
            );
            if (bytesRead <= 0) break;
            bytesReadTotal += bytesRead;
          }
          const partBytes = bytesReadTotal === length ? buf : buf.subarray(0, bytesReadTotal);
          const partMd5Hex = crypto.createHash('md5').update(partBytes).digest('hex');

          let etagQuoted = '';
          let lastErr;
          const partTimeoutMs = Math.max(
            290_000,
            Math.ceil((partBytes.length / (1024 * 1024)) * 60_000)
          );
          for (let attempt = 1; attempt <= 5; attempt += 1) {
            try {
              const putDate = new Date().toUTCString();
              const putAuthMeta =
                `PUT\n\n${mimeType}\n${putDate}\n` +
                `x-oss-date:${putDate}\n` +
                `x-oss-user-agent:${OSS_SDK_UA}\n` +
                `/${pre.bucket}/${pre.obj_key}?partNumber=${partNumber}&uploadId=${pre.upload_id}`;

              const putAuthJson = await apiJson('file/upload/auth', {
                method: 'POST',
                body: {
                  auth_info: pre.auth_info,
                  auth_meta: putAuthMeta,
                  task_id: pre.task_id,
                },
              });
              const putAuthKey = putAuthJson?.data?.auth_key;
              if (!putAuthKey) {
                throw new Error(`Quark OSS part ${partNumber} auth_key missing for ${fileName}`);
              }

              const partPutUrl = `${ossBaseUrl}?partNumber=${partNumber}&uploadId=${encodeURIComponent(pre.upload_id)}`;
              const putHeaders = {
                'User-Agent': QUARK_PC_UA,
                'Content-Type': mimeType,
                Authorization: putAuthKey,
                'x-oss-date': putDate,
                'x-oss-user-agent': OSS_SDK_UA,
              };
              if (attempt > 1) {
                putHeaders.Connection = 'close';
              }
              const putRes = await fetchImpl(partPutUrl, {
                method: 'PUT',
                headers: putHeaders,
                body: partBytes,
                signal: AbortSignal.timeout(partTimeoutMs),
              });
              if (putRes.ok) {
                etagQuoted = formatOssQuotedEtag(putRes.headers.get('etag'), partMd5Hex);
                lastErr = undefined;
                break;
              }
              const errText = await putRes.text().catch(() => '');
              // Quark sequential OSS returns 409 PartAlreadyExist when the previous timed-out
              // attempt actually finished on the server; an OSS part's ETag is its uppercase MD5.
              if (putRes.status === 409 && /PartAlreadyExist/i.test(errText)) {
                console.warn(
                  `[quark-upload] ${fileName} part ${partNumber}/${totalParts} already persisted on OSS (409 PartAlreadyExist); continuing with computed MD5 ETag`
                );
                etagQuoted = formatOssQuotedEtag('', partMd5Hex);
                lastErr = undefined;
                break;
              }
              lastErr = new Error(
                `OSS PUT failed for ${fileName} part ${partNumber}/${totalParts} (HTTP ${putRes.status})${errText ? `: ${errText.slice(0, 240)}` : ''}`
              );
            } catch (err) {
              lastErr = new Error(
                `OSS PUT error for ${fileName} part ${partNumber}/${totalParts} (attempt ${attempt}/5): ${err?.message || err}`
              );
            }
            if (attempt < 5) {
              console.warn(`[quark-upload] retrying: ${lastErr?.message || lastErr}`);
              await new Promise((r) => setTimeout(r, 2500 * attempt));
            }
          }
          if (lastErr) {
            throw lastErr;
          }
          uploadedParts.push({ partNumber, etag: etagQuoted });
        }
      } finally {
        await fh.close();
      }

      const xmlBody = buildCompleteMultipartXml(uploadedParts);
      const xmlBytes = Buffer.from(xmlBody, 'utf8');
      const xmlMd5Base64 = crypto.createHash('md5').update(xmlBytes).digest('base64');
      const callbackBase64 = pre.callback
        ? Buffer.from(JSON.stringify(pre.callback), 'utf8').toString('base64')
        : '';

      let completeErr;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const commitDate = new Date().toUTCString();
          const canonicalOssHeaders =
            (callbackBase64 ? `x-oss-callback:${callbackBase64}\n` : '') +
            `x-oss-date:${commitDate}\n` +
            `x-oss-user-agent:${OSS_SDK_UA}\n`;
          const commitAuthMeta =
            `POST\n${xmlMd5Base64}\napplication/xml\n${commitDate}\n` +
            `${canonicalOssHeaders}/${pre.bucket}/${pre.obj_key}?uploadId=${pre.upload_id}`;

          const commitAuthJson = await apiJson('file/upload/auth', {
            method: 'POST',
            body: {
              auth_info: pre.auth_info,
              auth_meta: commitAuthMeta,
              task_id: pre.task_id,
            },
          });
          const commitAuthKey = commitAuthJson?.data?.auth_key;
          if (!commitAuthKey) {
            throw new Error(`Quark CompleteMultipartUpload auth_key missing for ${fileName}`);
          }

          const completeHeaders = {
            'User-Agent': QUARK_PC_UA,
            'Content-Type': 'application/xml',
            Authorization: commitAuthKey,
            'Content-MD5': xmlMd5Base64,
            'x-oss-date': commitDate,
            'x-oss-user-agent': OSS_SDK_UA,
          };
          if (callbackBase64) {
            completeHeaders['x-oss-callback'] = callbackBase64;
          }

          const completeUrl = `${ossBaseUrl}?uploadId=${encodeURIComponent(pre.upload_id)}`;
          const completeRes = await fetchImpl(completeUrl, {
            method: 'POST',
            headers: completeHeaders,
            body: xmlBytes,
            signal: AbortSignal.timeout(45_000),
          });
          if (completeRes.ok) {
            completeErr = undefined;
            break;
          }
          const errText = await completeRes.text().catch(() => '');
          completeErr = new Error(
            `OSS CompleteMultipartUpload failed for ${fileName} (HTTP ${completeRes.status}): ${errText.slice(0, 300)}`
          );
        } catch (err) {
          completeErr = err;
        }
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
      }
      if (completeErr) {
        throw completeErr;
      }

      const finishJson = await apiJson('file/upload/finish', {
        method: 'POST',
        body: {
          obj_key: pre.obj_key,
          task_id: pre.task_id,
        },
      });
      newFid = finishJson?.data?.fid || newFid;
    }

    const fidsToDelete = oldFids.filter((fid) => fid && fid !== newFid);
    if (fidsToDelete.length > 0) {
      await apiJson('file/delete', {
        method: 'POST',
        body: {
          action_type: 2,
          filelist: fidsToDelete,
          exclude_fids: [],
        },
      }).catch((err) => {
        console.warn(`[quark-upload] cleanup duplicate fids for ${fileName} failed:`, err.message);
      });
    }

    return { fileName, size, fid: newFid, status };
  };

  const deleteFids = async (fids) => {
    const unique = [...new Set((fids || []).filter(Boolean))];
    if (unique.length === 0) return 0;
    await apiJson('file/delete', {
      method: 'POST',
      body: {
        action_type: 2,
        filelist: unique,
        exclude_fids: [],
      },
    });
    return unique.length;
  };

  const moveFids = async (fids, toPdirFid) => {
    const unique = [...new Set((fids || []).filter(Boolean))];
    if (unique.length === 0) return 0;
    await apiJson('file/move', {
      method: 'POST',
      body: {
        action_type: 1,
        to_pdir_fid: toPdirFid,
        filelist: unique,
        exclude_fids: [],
      },
    });
    return unique.length;
  };

  const pruneOldReleases = async (parentFid, currentTag, currentVersionFid = '') => {
    const entries = await listDir(parentFid);
    const stale = selectOldReleaseEntriesToPrune(entries, currentTag, currentVersionFid);
    if (stale.length === 0) return [];
    await deleteFids(stale.map((item) => item.fid));
    return stale;
  };

  /**
   * Flat-folder per-platform reconciliation:
   *  1. If any legacy version subfolders (e.g. `v1.5.5/`) still exist in `parentFid`,
   *     promote any missing platform slots from the newest legacy folder into `parentFid`
   *     so releasing a single platform (e.g. Android only) never loses other platforms.
   *  2. Delete legacy version subfolders once safe.
   *  3. Delete strictly older (or duplicate) installer files in `parentFid` per slot,
   *     keeping exactly one latest installer for every platform.
   */
  const reconcileFlatLatestFolder = async (parentFid, uploadedRecords = []) => {
    const initialEntries = await listDir(parentFid);
    const rootSlots = new Map();

    for (const rec of uploadedRecords) {
      const parsed = parseInstallerSlot(rec?.fileName);
      if (parsed) rootSlots.set(parsed.slotKey, parsed.versionTag);
    }
    for (const item of initialEntries) {
      const isDir = item.dir === true || (item.file === false && item.dir !== false);
      if (isDir) continue;
      const parsed = parseInstallerSlot(item.file_name);
      if (!parsed) continue;
      const prev = rootSlots.get(parsed.slotKey);
      if (!prev || compareSemVerTags(parsed.versionTag, prev) > 0) {
        rootSlots.set(parsed.slotKey, parsed.versionTag);
      }
    }

    const legacyDirs = initialEntries
      .filter((item) => {
        const isDir = item.dir === true || (item.file === false && item.dir !== false);
        return isDir && item.fid && isReleaseVersionTag(item.file_name);
      })
      .sort((a, b) => compareSemVerTags(b.file_name, a.file_name));

    const migratedFiles = [];
    const safeDirsToDelete = [];

    for (const dirItem of legacyDirs) {
      const children = await listDir(dirItem.fid);
      const fidsToPromote = [];
      const namesToPromote = [];
      for (const child of children) {
        const childIsDir = child.dir === true || (child.file === false && child.dir !== false);
        if (childIsDir || !child.fid) continue;
        const parsed = parseInstallerSlot(child.file_name);
        if (!parsed) continue;
        const existingVer = rootSlots.get(parsed.slotKey);
        if (!existingVer || compareSemVerTags(parsed.versionTag, existingVer) > 0) {
          fidsToPromote.push(child.fid);
          namesToPromote.push(String(child.file_name || '').trim());
          rootSlots.set(parsed.slotKey, parsed.versionTag);
        }
      }

      if (fidsToPromote.length > 0) {
        try {
          await moveFids(fidsToPromote, parentFid);
          migratedFiles.push(...namesToPromote);
          safeDirsToDelete.push({ fid: dirItem.fid, name: String(dirItem.file_name || '').trim() });
        } catch (err) {
          console.warn(
            `[quark-upload] preserving legacy folder ${dirItem.file_name} because promoting ${fidsToPromote.length} slot(s) failed:`,
            err?.message || err
          );
        }
      } else {
        safeDirsToDelete.push({ fid: dirItem.fid, name: String(dirItem.file_name || '').trim() });
      }
    }

    if (safeDirsToDelete.length > 0) {
      await deleteFids(safeDirsToDelete.map((d) => d.fid));
    }

    const refreshedEntries =
      migratedFiles.length > 0 || safeDirsToDelete.length > 0
        ? await listDir(parentFid)
        : initialEntries;
    const staleFiles = selectStaleSlotFilesToPrune(refreshedEntries, uploadedRecords);
    if (staleFiles.length > 0) {
      await deleteFids(staleFiles.map((s) => s.fid));
    }

    return {
      migratedFiles,
      prunedDirs: safeDirsToDelete,
      prunedFiles: staleFiles,
    };
  };

  return {
    apiJson,
    listDir,
    ensureChildDir,
    ensureDirPath,
    uploadFile,
    deleteFids,
    moveFids,
    pruneOldReleases,
    reconcileFlatLatestFolder,
  };
}

function parseArgs(argv) {
  const out = { tag: '', dir: '', dryRun: false, force: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--tag' && argv[i + 1]) {
      out.tag = argv[++i];
    } else if (arg === '--dir' && argv[i + 1]) {
      out.dir = argv[++i];
    } else if (arg === '--dry-run') {
      out.dryRun = true;
    } else if (arg === '--force') {
      out.force = true;
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.tag || !args.dir) {
    console.error(
      'Usage: node scripts/upload-release-quark.mjs --tag <tag> --dir <assets_dir> [--dry-run] [--force]'
    );
    process.exit(2);
  }

  const absDir = path.resolve(args.dir);
  const allEntries = await fsp.readdir(absDir);
  const selected = selectUserFacingAssets(allEntries);

  if (selected.length === 0) {
    console.log(`[quark-upload] No user-facing installers found in ${absDir}; nothing to upload.`);
    return;
  }

  console.log(`[quark-upload] Tag=${args.tag}, selected ${selected.length} installer(s):`);
  for (const name of selected) {
    const stat = await fsp.stat(path.join(absDir, name));
    console.log(`  - ${name} (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`);
  }

  if (args.dryRun) {
    console.log('[quark-upload] --dry-run enabled; skipping actual upload.');
    return;
  }

  const cookie = String(process.env.QUARK_COOKIE || '').trim();
  if (!cookie) {
    console.log('[quark-upload] QUARK_COOKIE secret is not configured; skipping Quark upload.');
    return;
  }

  const releaseDir = String(process.env.QUARK_RELEASE_DIR || '').trim() || DEFAULT_RELEASE_DIR;
  const fixedFolderFid = String(process.env.QUARK_RELEASE_FOLDER_FID || '').trim();

  const client = createQuarkClient(cookie);
  const parentFid = fixedFolderFid
    ? fixedFolderFid
    : await client.ensureDirPath(releaseDir, '0');

  console.log(
    `[quark-upload] Target flat latest Quark folder ready: ${fixedFolderFid ? `fid:${fixedFolderFid}` : releaseDir} (fid=${parentFid})`
  );

  const uploadedRecords = new Array(selected.length);
  let nextFileIndex = 0;
  const fileWorkerCount = Math.min(MAX_CONCURRENT_FILES, selected.length);
  await Promise.all(
    Array.from({ length: fileWorkerCount }, async () => {
      while (true) {
        const idx = nextFileIndex;
        if (idx >= selected.length) break;
        nextFileIndex += 1;
        const name = selected[idx];
        const fullPath = path.join(absDir, name);
        const t0 = Date.now();
        const res = await client.uploadFile(parentFid, fullPath, {
          skipIfSameSize: !args.force,
        });
        uploadedRecords[idx] = res;
        const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(
          `[quark-upload] [${res.status}] ${res.fileName} (${(res.size / (1024 * 1024)).toFixed(1)} MB) in ${elapsedSec}s`
        );
      }
    })
  );

  console.log(`[quark-upload] Completed syncing ${selected.length} file(s) for ${args.tag}.`);

  const summary = await client.reconcileFlatLatestFolder(parentFid, uploadedRecords);
  if (summary.migratedFiles.length > 0) {
    console.log(
      `[quark-upload] Preserved ${summary.migratedFiles.length} other-platform file(s) from legacy subfolder: ${summary.migratedFiles.join(', ')}`
    );
  }
  if (summary.prunedDirs.length > 0) {
    console.log(
      `[quark-upload] Pruned ${summary.prunedDirs.length} legacy version subfolder(s): ${summary.prunedDirs.map((d) => d.name).join(', ')}`
    );
  }
  if (summary.prunedFiles.length > 0) {
    console.log(
      `[quark-upload] Pruned ${summary.prunedFiles.length} outdated installer(s): ${summary.prunedFiles.map((f) => f.name).join(', ')}`
    );
  }
  if (summary.prunedDirs.length === 0 && summary.prunedFiles.length === 0) {
    console.log('[quark-upload] Only latest installers per platform remain; nothing to prune.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[quark-upload] Error:', err?.message || err);
    process.exit(1);
  });
}
