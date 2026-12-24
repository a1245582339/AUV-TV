#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, '..');
const RUNTIME_DIR = join(REPO_ROOT, 'java-spider-runtime');
const SRC_DIR = join(RUNTIME_DIR, 'src');
const DEPS_DIR = join(RUNTIME_DIR, '.deps');
const BUILD_DIR = join(RUNTIME_DIR, 'build');
const rawArgs = process.argv.slice(2);
let skipJre = false;
let customOutDir = '';
let customJmodsDir = (process.env.JAVA_TARGET_JMODS || '').trim();

for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i];
  if (arg === '--skip-jre') {
    skipJre = true;
  } else if (arg === '--out-dir' && rawArgs[i + 1]) {
    customOutDir = rawArgs[++i];
  } else if (arg.startsWith('--out-dir=')) {
    customOutDir = arg.slice('--out-dir='.length);
  } else if (arg === '--jmods-dir' && rawArgs[i + 1]) {
    customJmodsDir = rawArgs[++i];
  } else if (arg.startsWith('--jmods-dir=')) {
    customJmodsDir = arg.slice('--jmods-dir='.length);
  }
}

const OUT_DIR = customOutDir
  ? resolve(REPO_ROOT, customOutDir)
  : join(REPO_ROOT, 'src-tauri', 'vendor', 'java-spider');

const MAVEN_DEPS = [
  {
    name: 'gson-2.11.0.jar',
    url: 'https://repo1.maven.org/maven2/com/google/code/gson/gson/2.11.0/gson-2.11.0.jar',
  },
  {
    name: 'json-20240303.jar',
    url: 'https://repo1.maven.org/maven2/org/json/json/20240303/json-20240303.jar',
  },
  {
    name: 'jsoup-1.18.1.jar',
    url: 'https://repo1.maven.org/maven2/org/jsoup/jsoup/1.18.1/jsoup-1.18.1.jar',
  },
  {
    name: 'okhttp-4.12.0.jar',
    url: 'https://repo1.maven.org/maven2/com/squareup/okhttp3/okhttp/4.12.0/okhttp-4.12.0.jar',
  },
  {
    name: 'okio-jvm-3.6.0.jar',
    url: 'https://repo1.maven.org/maven2/com/squareup/okio/okio-jvm/3.6.0/okio-jvm-3.6.0.jar',
  },
  {
    name: 'kotlin-stdlib-1.9.25.jar',
    url: 'https://repo1.maven.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/1.9.25/kotlin-stdlib-1.9.25.jar',
  },
  {
    name: 'asm-9.5.jar',
    url: 'https://repo1.maven.org/maven2/org/ow2/asm/asm/9.5/asm-9.5.jar',
  },
  {
    name: 'asm-tree-9.5.jar',
    url: 'https://repo1.maven.org/maven2/org/ow2/asm/asm-tree/9.5/asm-tree-9.5.jar',
  },
  {
    name: 'asm-commons-9.5.jar',
    url: 'https://repo1.maven.org/maven2/org/ow2/asm/asm-commons/9.5/asm-commons-9.5.jar',
  },
  {
    name: 'asm-analysis-9.5.jar',
    url: 'https://repo1.maven.org/maven2/org/ow2/asm/asm-analysis/9.5/asm-analysis-9.5.jar',
  },
];

const DEX2JAR_ZIP_URL =
  'https://github.com/pxb1988/dex2jar/releases/download/v2.4/dex-tools-v2.4.zip';
const DEX2JAR_CORE_JARS = [
  'dex-translator-v2.4.jar',
  'dex-ir-v2.4.jar',
  'dex-reader-v2.4.jar',
  'dex-reader-api-v2.4.jar',
  'dex-writer-v2.4.jar',
];

function run(cmd, cmdArgs, opts = {}) {
  execFileSync(cmd, cmdArgs, { stdio: 'inherit', ...opts });
}

function resolveJdkTool(toolName) {
  const ext = process.platform === 'win32' ? '.exe' : '';
  if (process.env.JAVA_HOME) {
    const candidate = join(process.env.JAVA_HOME, 'bin', `${toolName}${ext}`);
    if (existsSync(candidate)) return candidate;
  }
  return `${toolName}${ext}`;
}

async function downloadFile(url, destPath) {
  if (existsSync(destPath) && statSync(destPath).size > 1024) {
    return;
  }
  console.log(`[java-spider] Downloading ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, buf);
}

function collectFiles(dir, predicate, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, predicate, out);
    } else if (predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

async function ensureDex2JarCore() {
  const missing = DEX2JAR_CORE_JARS.filter((name) => !existsSync(join(DEPS_DIR, name)));
  if (missing.length === 0) return;

  const zipPath = join(DEPS_DIR, 'dex-tools-v2.4.zip');
  await downloadFile(DEX2JAR_ZIP_URL, zipPath);

  const extractDir = join(DEPS_DIR, '_d2j_extract');
  rmSync(extractDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });

  const jarTool = resolveJdkTool('jar');
  run(jarTool, ['xf', zipPath], { cwd: extractDir });

  const libDir = join(extractDir, 'dex-tools-v2.4', 'lib');
  for (const name of DEX2JAR_CORE_JARS) {
    const src = join(libDir, name);
    if (!existsSync(src)) {
      throw new Error(`Missing ${name} inside dex-tools-v2.4.zip`);
    }
    copyFileSync(src, join(DEPS_DIR, name));
  }
  rmSync(extractDir, { recursive: true, force: true });
}

function buildFatJar(classesDir, depJars, outJarPath) {
  const stageDir = join(BUILD_DIR, 'fat-stage');
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  const jarTool = resolveJdkTool('jar');

  // Unpack third-party jars first so our shim/runtime classes take precedence
  for (const depJar of depJars) {
    run(jarTool, ['xf', depJar], { cwd: stageDir });
    // Remove signature files & module-info from dependency jars
    const metaInf = join(stageDir, 'META-INF');
    if (existsSync(metaInf)) {
      for (const f of readdirSync(metaInf)) {
        if (/\.(SF|DSA|RSA|EC)$/i.test(f) || f === 'MANIFEST.MF') {
          rmSync(join(metaInf, f), { force: true });
        }
      }
    }
    rmSync(join(stageDir, 'module-info.class'), { force: true });
  }

  // Copy compiled project classes on top
  const compiledFiles = collectFiles(classesDir, () => true);
  for (const file of compiledFiles) {
    const rel = relative(classesDir, file);
    const dst = join(stageDir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(file, dst);
  }

  const manifestFile = join(BUILD_DIR, 'MANIFEST.MF');
  writeFileSync(
    manifestFile,
    'Manifest-Version: 1.0\nMain-Class: com.auv.spider.SpiderSidecarServer\n\n',
    'utf8'
  );

  mkdirSync(dirname(outJarPath), { recursive: true });
  rmSync(outJarPath, { force: true });
  run(jarTool, ['cfm', outJarPath, manifestFile, '-C', stageDir, '.']);
}

function resolveJmodsDir(rawDir) {
  if (!rawDir) return '';
  const candidates = [
    rawDir,
    join(rawDir, 'jmods'),
    join(rawDir, 'Contents', 'Home', 'jmods'),
  ];
  for (const cand of candidates) {
    if (existsSync(join(cand, 'java.base.jmod'))) {
      return cand;
    }
  }
  throw new Error(`Could not locate java.base.jmod under --jmods-dir / JAVA_TARGET_JMODS: ${rawDir}`);
}

function buildMinimalJre(jreOutDir) {
  rmSync(jreOutDir, { recursive: true, force: true });
  const jlinkTool = resolveJdkTool('jlink');
  const resolvedJmods = resolveJmodsDir(customJmodsDir);
  console.log(
    `[java-spider] Building minimal custom JRE via ${jlinkTool}${resolvedJmods ? ` (cross jmods: ${resolvedJmods})` : ''}...`
  );
  const jlinkArgs = [];
  if (resolvedJmods) {
    jlinkArgs.push('--module-path', resolvedJmods);
  }
  jlinkArgs.push(
    '--add-modules',
    'java.base,java.logging,java.xml,java.net.http,jdk.httpserver,jdk.crypto.ec,jdk.unsupported,java.naming,jdk.zipfs,jdk.charsets',
    '--strip-debug',
    '--no-man-pages',
    '--no-header-files',
    '--compress=2',
    '--output',
    jreOutDir
  );
  run(jlinkTool, jlinkArgs);

  // Ensure all JRE files/dirs are owner-writable (jlink creates 0444 legal files which breaks macOS xattr -cr)
  if (process.platform !== 'win32') {
    const makeWritable = (dir) => {
      try {
        const st = statSync(dir);
        chmodSync(dir, st.mode | 0o700);
      } catch {}
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          makeWritable(full);
        } else {
          try {
            const st = statSync(full);
            chmodSync(full, st.mode | 0o200);
          } catch {}
        }
      }
    };
    makeWritable(jreOutDir);
  }

  // Remove unnecessary CLI tools from bundled JRE (only java runtime binary + DLLs + subdirs like Windows bin/server are kept)
  const binDir = join(jreOutDir, 'bin');
  if (existsSync(binDir)) {
    for (const entry of readdirSync(binDir, { withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      const f = entry.name;
      const lower = f.toLowerCase();
      if (lower !== 'java' && lower !== 'java.exe' && lower !== 'javaw.exe' && !lower.endsWith('.dll')) {
        rmSync(join(binDir, f), { force: true });
      }
    }
  }

  if (process.platform === 'darwin') {
    const signIdentity = (process.env.APPLE_SIGNING_IDENTITY || '').trim() || '-';
    console.log(`[java-spider] Signing bundled macOS JRE binaries with identity: ${signIdentity}`);
    const files = collectFiles(jreOutDir, (p) => {
      if (p.endsWith('.dylib') || p.endsWith('.jnilib')) return true;
      if (p.startsWith(binDir + '/')) return true;
      const base = p.split('/').pop() || '';
      return base === 'java' || base === 'jspawnhelper' || base === 'jexec';
    });
    for (const f of files) {
      execFileSync('codesign', ['--force', '--sign', signIdentity, f], { stdio: 'ignore' });
    }
  }
}

function writeTauriOverlayConfig(hasJre) {
  const relDir = relative(join(REPO_ROOT, 'src-tauri'), OUT_DIR).replace(/\\/g, '/');
  const resources = {
    [`${relDir}/auv-spider-runtime.jar`]: 'java-spider/auv-spider-runtime.jar',
  };
  if (hasJre) {
    resources[`${relDir}/jre`] = 'java-spider/jre';
  }
  const overlay = {
    bundle: {
      resources,
    },
  };
  const overlayPath = join(OUT_DIR, 'tauri.bundle.json');
  writeFileSync(overlayPath, `${JSON.stringify(overlay, null, 2)}\n`, 'utf8');
  console.log(`[java-spider] Wrote Tauri bundle overlay: ${overlayPath}`);
}

async function main() {
  mkdirSync(DEPS_DIR, { recursive: true });
  mkdirSync(OUT_DIR, { recursive: true });

  for (const dep of MAVEN_DEPS) {
    await downloadFile(dep.url, join(DEPS_DIR, dep.name));
  }
  await ensureDex2JarCore();

  const depJars = [
    ...MAVEN_DEPS.map((d) => join(DEPS_DIR, d.name)),
    ...DEX2JAR_CORE_JARS.map((name) => join(DEPS_DIR, name)),
  ];

  const classesDir = join(BUILD_DIR, 'classes');
  rmSync(classesDir, { recursive: true, force: true });
  mkdirSync(classesDir, { recursive: true });

  const javaSources = collectFiles(SRC_DIR, (p) => p.endsWith('.java'));
  console.log(`[java-spider] Compiling ${javaSources.length} Java sources (--release 17)...`);

  const javacTool = resolveJdkTool('javac');
  const sep = process.platform === 'win32' ? ';' : ':';
  const argFile = join(BUILD_DIR, 'sources.argfile');
  writeFileSync(
    argFile,
    javaSources.map((s) => `"${s.replace(/\\/g, '\\\\')}"`).join('\n'),
    'utf8'
  );
  run(javacTool, ['--release', '17', '-encoding', 'UTF-8', '-cp', depJars.join(sep), '-d', classesDir, `@${argFile}`]);

  const outJarPath = join(OUT_DIR, 'auv-spider-runtime.jar');
  buildFatJar(classesDir, depJars, outJarPath);
  const jarMb = (statSync(outJarPath).size / (1024 * 1024)).toFixed(2);
  console.log(`[java-spider] Built ${outJarPath} (${jarMb} MiB)`);

  let hasJre = false;
  if (!skipJre) {
    const jreOutDir = join(OUT_DIR, 'jre');
    buildMinimalJre(jreOutDir);
    hasJre = true;
  }

  writeTauriOverlayConfig(hasJre);
  console.log('[java-spider] Build complete.');
}

main().catch((err) => {
  console.error('[java-spider] Build failed:', err);
  process.exit(1);
});
