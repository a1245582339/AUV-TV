#!/usr/bin/env node
/**
 * Android DEX Bytecode Safety Gate for 地道影视 · AUV
 *
 * Prevents Android ART `java.lang.VerifyError` crashes caused by oversized
 * Compose/Kotlin methods crossing the 256-register ART verifier cliff
 * (e.g. `copy1 v21<-v303 type=Reference: androidx.compose.ui.Modifier cat=1`).
 *
 * Zero external dependencies: parses APK (ZIP) + every `classes*.dex` directly
 * using Node built-ins (`node:fs`, `node:zlib`).
 *
 * Usage:
 *   node scripts/verify-android-dex.mjs [apk1.apk apk2.apk ...]
 *   node scripts/verify-android-dex.mjs --max-regs=200 --max-insns=16000
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DEFAULT_MAX_REGS = 200;
const DEFAULT_MAX_INSNS = 16000;
const TARGET_PREFIX = 'Lcom/auv/';

function parseArgs(argv) {
  let maxRegs = DEFAULT_MAX_REGS;
  let maxInsns = DEFAULT_MAX_INSNS;
  const apkPaths = [];

  for (const arg of argv) {
    if (arg.startsWith('--max-regs=')) {
      maxRegs = Number(arg.slice('--max-regs='.length));
    } else if (arg.startsWith('--max-insns=')) {
      maxInsns = Number(arg.slice('--max-insns='.length));
    } else if (!arg.startsWith('--')) {
      apkPaths.push(arg);
    }
  }

  if (!Number.isFinite(maxRegs) || maxRegs <= 0 || maxRegs >= 256) {
    throw new Error(`Invalid --max-regs=${maxRegs}; must be in (0, 256).`);
  }
  if (!Number.isFinite(maxInsns) || maxInsns <= 0) {
    throw new Error(`Invalid --max-insns=${maxInsns}; must be > 0.`);
  }
  return { maxRegs, maxInsns, apkPaths };
}

function findDefaultApks(rootDir) {
  const roots = [
    path.join(rootDir, 'android/app-mobile/build/outputs/apk'),
    path.join(rootDir, 'android/app-tv/build/outputs/apk'),
  ];
  const found = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.apk') && !entry.name.includes('androidTest')) {
        found.push(full);
      }
    }
  }
  for (const r of roots) walk(r);
  return found.sort();
}

/**
 * Minimal ZIP reader extracting `classes*.dex` buffers from an APK.
 */
function extractDexEntriesFromApk(apkBuffer) {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the tail.
  const minEocdOffset = Math.max(0, apkBuffer.length - 65557);
  let eocdOffset = -1;
  for (let i = apkBuffer.length - 22; i >= minEocdOffset; i--) {
    if (apkBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid APK/ZIP archive: missing EOCD record');
  }

  const cdEntries = apkBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = apkBuffer.readUInt32LE(eocdOffset + 16);
  const dexEntries = [];

  let ptr = cdOffset;
  for (let i = 0; i < cdEntries; i++) {
    if (apkBuffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error(`Corrupt central directory entry at offset ${ptr}`);
    }
    const method = apkBuffer.readUInt16LE(ptr + 10);
    const compSize = apkBuffer.readUInt32LE(ptr + 20);
    const nameLen = apkBuffer.readUInt16LE(ptr + 28);
    const extraLen = apkBuffer.readUInt16LE(ptr + 30);
    const commentLen = apkBuffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = apkBuffer.readUInt32LE(ptr + 42);
    const name = apkBuffer.toString('utf8', ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    if (!/^classes\d*\.dex$/.test(name)) continue;

    if (apkBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupt local file header for ${name}`);
    }
    const lNameLen = apkBuffer.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = apkBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const rawSlice = apkBuffer.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = rawSlice;
    } else if (method === 8) {
      data = zlib.inflateRawSync(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    dexEntries.push({ name, data });
  }

  return dexEntries;
}

function readUleb128(buf, posObj) {
  let result = 0;
  let shift = 0;
  while (true) {
    const b = buf[posObj.pos++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return result >>> 0;
}

function decodeDexString(buf, stringDataOff) {
  const posObj = { pos: stringDataOff };
  readUleb128(buf, posObj); // utf16_size (MUTF-8 is null-terminated)
  let end = posObj.pos;
  while (end < buf.length && buf[end] !== 0) end++;
  return buf.toString('utf8', posObj.pos, end);
}

/**
 * Inspects every method in TARGET_PREFIX inside a DEX buffer and returns
 * [{ className, methodName, regs, insns }].
 */
function inspectDexMethods(dexBuf, dexName) {
  const magic = dexBuf.toString('ascii', 0, 4);
  if (magic !== 'dex\n') {
    throw new Error(`${dexName}: invalid DEX magic "${magic}"`);
  }

  const stringIdsSize = dexBuf.readUInt32LE(56);
  const stringIdsOff = dexBuf.readUInt32LE(60);
  const typeIdsSize = dexBuf.readUInt32LE(64);
  const typeIdsOff = dexBuf.readUInt32LE(68);
  const methodIdsSize = dexBuf.readUInt32LE(88);
  const methodIdsOff = dexBuf.readUInt32LE(92);
  const classDefsSize = dexBuf.readUInt32LE(96);
  const classDefsOff = dexBuf.readUInt32LE(100);

  const stringCache = new Map();
  const getString = (idx) => {
    if (idx >= stringIdsSize) return '';
    let s = stringCache.get(idx);
    if (s === undefined) {
      const strOff = dexBuf.readUInt32LE(stringIdsOff + idx * 4);
      s = decodeDexString(dexBuf, strOff);
      stringCache.set(idx, s);
    }
    return s;
  };

  const getType = (idx) => {
    if (idx >= typeIdsSize) return '';
    const descIdx = dexBuf.readUInt32LE(typeIdsOff + idx * 4);
    return getString(descIdx);
  };

  const getMethodName = (methodIdx) => {
    if (methodIdx >= methodIdsSize) return '<unknown>';
    const nameIdx = dexBuf.readUInt32LE(methodIdsOff + methodIdx * 8 + 4);
    return getString(nameIdx);
  };

  const methods = [];

  for (let c = 0; c < classDefsSize; c++) {
    const defOff = classDefsOff + c * 32;
    const classIdx = dexBuf.readUInt32LE(defOff);
    const className = getType(classIdx);
    if (!className.startsWith(TARGET_PREFIX)) continue;

    const classDataOff = dexBuf.readUInt32LE(defOff + 24);
    if (classDataOff === 0) continue;

    const p = { pos: classDataOff };
    const staticFieldsSize = readUleb128(dexBuf, p);
    const instanceFieldsSize = readUleb128(dexBuf, p);
    const directMethodsSize = readUleb128(dexBuf, p);
    const virtualMethodsSize = readUleb128(dexBuf, p);

    for (let i = 0; i < staticFieldsSize + instanceFieldsSize; i++) {
      readUleb128(dexBuf, p); // field_idx_diff
      readUleb128(dexBuf, p); // access_flags
    }

    const scanMethodList = (count) => {
      let methodIdx = 0;
      for (let i = 0; i < count; i++) {
        methodIdx += readUleb128(dexBuf, p);
        readUleb128(dexBuf, p); // access_flags
        const codeOff = readUleb128(dexBuf, p);
        if (codeOff === 0) continue;

        const regs = dexBuf.readUInt16LE(codeOff);
        const insns = dexBuf.readUInt32LE(codeOff + 12);
        methods.push({
          dexName,
          className,
          methodName: getMethodName(methodIdx),
          regs,
          insns,
        });
      }
    };

    scanMethodList(directMethodsSize);
    scanMethodList(virtualMethodsSize);
  }

  return methods;
}

export function verifyApkDex(apkPath, { maxRegs = DEFAULT_MAX_REGS, maxInsns = DEFAULT_MAX_INSNS } = {}) {
  const buf = fs.readFileSync(apkPath);
  const dexEntries = extractDexEntriesFromApk(buf);
  if (dexEntries.length === 0) {
    throw new Error(`No classes*.dex entries found inside ${apkPath}`);
  }

  const allMethods = [];
  for (const entry of dexEntries) {
    allMethods.push(...inspectDexMethods(entry.data, entry.name));
  }
  if (allMethods.length === 0) {
    throw new Error(`No ${TARGET_PREFIX} methods found in ${apkPath} — refusing silent pass.`);
  }

  allMethods.sort((a, b) => b.regs - a.regs || b.insns - a.insns);
  const violations = allMethods.filter((m) => m.regs > maxRegs || m.insns > maxInsns);
  return {
    apkPath,
    dexCount: dexEntries.length,
    methodCount: allMethods.length,
    topMethods: allMethods.slice(0, 10),
    violations,
  };
}

function main() {
  const { maxRegs, maxInsns, apkPaths } = parseArgs(process.argv.slice(2));
  const targets = apkPaths.length > 0 ? apkPaths : findDefaultApks(process.cwd());
  if (targets.length === 0) {
    console.error('❌ No APK files found to inspect. Pass APK paths or assemble APKs first.');
    process.exit(1);
  }

  let hasFailures = false;
  for (const apkPath of targets) {
    if (!fs.existsSync(apkPath)) {
      console.error(`❌ APK not found: ${apkPath}`);
      hasFailures = true;
      continue;
    }

    const report = verifyApkDex(apkPath, { maxRegs, maxInsns });
    const label = path.relative(process.cwd(), apkPath) || apkPath;
    console.log(
      `\n🔍 DEX Bytecode Audit: ${label} (${report.dexCount} dex files, ${report.methodCount} ${TARGET_PREFIX} methods; limits: regs<=${maxRegs}, insns<=${maxInsns})`,
    );
    for (const m of report.topMethods) {
      const flag = m.regs > maxRegs || m.insns > maxInsns ? '❌ FAIL' : '✅ ok  ';
      console.log(
        `  ${flag}  regs=${String(m.regs).padStart(3)}  insns=${String(m.insns).padStart(5)}  ${m.className}->${m.methodName}`,
      );
    }

    if (report.violations.length > 0) {
      hasFailures = true;
      console.error(
        `\n❌ ${label}: ${report.violations.length} method(s) exceeded safe ART DEX ceilings (regs<=${maxRegs}, insns<=${maxInsns})!`,
      );
      console.error(
        '   Split oversized @Composable functions into smaller private @Composable helpers so Kotlin/Compose inlining stays far below the 256-register ART verifier cliff.',
      );
    } else {
      console.log(
        `✅ PASS ${label}: max regs=${report.topMethods[0]?.regs ?? 0}/${maxRegs}, max insns=${Math.max(...report.topMethods.map((m) => m.insns))}/${maxInsns}`,
      );
    }
  }

  if (hasFailures) {
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
