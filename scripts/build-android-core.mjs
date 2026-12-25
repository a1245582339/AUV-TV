#!/usr/bin/env node
/**
 * Cross-compiles `crates/auv-core-ffi` for Android ABIs using Android NDK clang directly
 * (no external `cargo-ndk` plugin required) and regenerates UniFFI Kotlin bindings into
 * `android/core-engine/src/main/java`.
 *
 * Usage:
 *   node scripts/build-android-core.mjs                 # builds arm64-v8a + armeabi-v7a (+ x86_64 if --with-x86_64)
 *   node scripts/build-android-core.mjs --abis=arm64-v8a
 *   node scripts/build-android-core.mjs --release
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CRATES_MANIFEST = path.join(ROOT, 'crates', 'Cargo.toml');
const JNI_LIBS_DIR = path.join(ROOT, 'android', 'core-engine', 'src', 'main', 'jniLibs');
const KOTLIN_OUT_DIR = path.join(ROOT, 'android', 'core-engine', 'src', 'main', 'java');

const args = process.argv.slice(2);
const isRelease = args.includes('--release');
const abisArg = args.find((a) => a.startsWith('--abis='));
const requestedAbis = abisArg
  ? abisArg
      .slice('--abis='.length)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  : ['arm64-v8a', 'armeabi-v7a'];

const ABI_CONFIG = {
  'arm64-v8a': {
    rustTarget: 'aarch64-linux-android',
    clangPrefix: 'aarch64-linux-android24',
    cargoEnvKey: 'AARCH64_LINUX_ANDROID',
  },
  'armeabi-v7a': {
    rustTarget: 'armv7-linux-androideabi',
    clangPrefix: 'armv7a-linux-androideabi24',
    cargoEnvKey: 'ARMV7_LINUX_ANDROIDEABI',
  },
  x86_64: {
    rustTarget: 'x86_64-linux-android',
    clangPrefix: 'x86_64-linux-android24',
    cargoEnvKey: 'X86_64_LINUX_ANDROID',
  },
};

function findAndroidNdk() {
  if (process.env.ANDROID_NDK_HOME && fs.existsSync(process.env.ANDROID_NDK_HOME)) {
    return process.env.ANDROID_NDK_HOME;
  }
  const sdkRoot =
    process.env.ANDROID_HOME ||
    process.env.ANDROID_SDK_ROOT ||
    path.join(os.homedir(), 'Library', 'Android', 'sdk');
  const ndkParent = path.join(sdkRoot, 'ndk');
  if (!fs.existsSync(ndkParent)) {
    throw new Error(`Android NDK directory not found under ${ndkParent}`);
  }
  const versions = fs
    .readdirSync(ndkParent)
    .filter((d) => fs.statSync(path.join(ndkParent, d)).isDirectory())
    .sort()
    .reverse();
  if (versions.length === 0) {
    throw new Error(`No NDK version installed inside ${ndkParent}`);
  }
  return path.join(ndkParent, versions[0]);
}

function resolveHostTag(ndkRoot) {
  const prebuilt = path.join(ndkRoot, 'toolchains', 'llvm', 'prebuilt');
  const candidates =
    process.platform === 'darwin'
      ? ['darwin-arm64', 'darwin-x86_64']
      : process.platform === 'linux'
        ? ['linux-x86_64']
        : ['windows-x86_64'];
  for (const tag of candidates) {
    if (fs.existsSync(path.join(prebuilt, tag))) {
      return tag;
    }
  }
  const available = fs.readdirSync(prebuilt);
  if (available.length === 0) {
    throw new Error(`No LLVM prebuilt toolchain found under ${prebuilt}`);
  }
  return available[0];
}

function run(cmd, cmdArgs, extraEnv = {}, cwd = ROOT) {
  console.log(`> ${cmd} ${cmdArgs.join(' ')}`);
  execFileSync(cmd, cmdArgs, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
}

const ndkRoot = findAndroidNdk();
const hostTag = resolveHostTag(ndkRoot);
const toolchainBin = path.join(ndkRoot, 'toolchains', 'llvm', 'prebuilt', hostTag, 'bin');
console.log(`Using Android NDK: ${ndkRoot} (${hostTag})`);

// 1) Build host library + generate UniFFI Kotlin bindings
console.log('\n[1/2] Building host auv-core-ffi & generating UniFFI Kotlin bindings...');
run('cargo', ['build', '--manifest-path', CRATES_MANIFEST, '-p', 'auv-core-ffi']);

const hostLibExt = process.platform === 'darwin' ? 'dylib' : process.platform === 'win32' ? 'dll' : 'so';
const hostLibName = process.platform === 'win32' ? `auv_core_ffi.${hostLibExt}` : `libauv_core_ffi.${hostLibExt}`;
const hostLibPath = path.join(ROOT, 'crates', 'target', 'debug', hostLibName);

fs.mkdirSync(KOTLIN_OUT_DIR, { recursive: true });
run(
  'cargo',
  [
    'run',
    '--manifest-path',
    CRATES_MANIFEST,
    '-p',
    'auv-core-ffi',
    '--features',
    'bindgen-cli',
    '--bin',
    'uniffi-bindgen',
    '--',
    'generate',
    '--library',
    hostLibPath,
    '--language',
    'kotlin',
    '--out-dir',
    KOTLIN_OUT_DIR,
  ],
  {},
  path.join(ROOT, 'crates')
);

// 2) Cross-compile Android `.so` for each requested ABI
console.log(`\n[2/2] Cross-compiling auv-core-ffi for Android ABIs: ${requestedAbis.join(', ')}...`);
const profileDir = isRelease ? 'release' : 'debug';
const arBin = path.join(toolchainBin, 'llvm-ar');
const ranlibBin = path.join(toolchainBin, 'llvm-ranlib');

for (const abi of requestedAbis) {
  const cfg = ABI_CONFIG[abi];
  if (!cfg) {
    throw new Error(`Unsupported ABI: ${abi}`);
  }
  const clangBin = path.join(toolchainBin, `${cfg.clangPrefix}-clang`);
  const clangxxBin = path.join(toolchainBin, `${cfg.clangPrefix}-clang++`);
  if (!fs.existsSync(clangBin)) {
    throw new Error(`Missing NDK clang compiler: ${clangBin}`);
  }

  const targetLower = cfg.rustTarget.replace(/-/g, '_');
  const buildArgs = [
    'build',
    '--manifest-path',
    CRATES_MANIFEST,
    '-p',
    'auv-core-ffi',
    '--target',
    cfg.rustTarget,
  ];
  if (isRelease) buildArgs.push('--release');

  run('cargo', buildArgs, {
    [`CARGO_TARGET_${cfg.cargoEnvKey}_LINKER`]: clangBin,
    [`CARGO_TARGET_${cfg.cargoEnvKey}_AR`]: arBin,
    [`CC_${targetLower}`]: clangBin,
    [`CXX_${targetLower}`]: clangxxBin,
    [`AR_${targetLower}`]: arBin,
    [`RANLIB_${targetLower}`]: ranlibBin,
    // Ensure ring & cc-rs pick the right NDK clang
    TARGET_CC: clangBin,
    TARGET_AR: arBin,
  });

  const builtSo = path.join(
    ROOT,
    'crates',
    'target',
    cfg.rustTarget,
    profileDir,
    'libauv_core_ffi.so'
  );
  const destDir = path.join(JNI_LIBS_DIR, abi);
  fs.mkdirSync(destDir, { recursive: true });
  const destSo = path.join(destDir, 'libauv_core_ffi.so');
  fs.copyFileSync(builtSo, destSo);
  const sizeMb = (fs.statSync(destSo).size / (1024 * 1024)).toFixed(2);
  console.log(`  ✓ ${abi} -> ${path.relative(ROOT, destSo)} (${sizeMb} MiB)`);
}

console.log('\nAndroid Rust core build & UniFFI Kotlin bindings complete!');
