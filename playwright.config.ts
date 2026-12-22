import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const PROTO = 'http';
const LOOPBACK = '127.0.0.1';
const DEV_SERVER_PORT = 45173;

function findCachedHeadlessShell(): string | undefined {
  const cacheRoot = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!fs.existsSync(cacheRoot)) return undefined;
  const entries = fs
    .readdirSync(cacheRoot)
    .filter((d) => d.startsWith('chromium_headless_shell-'))
    .sort()
    .reverse();
  for (const dir of entries) {
    const candidate = path.join(
      cacheRoot,
      dir,
      'chrome-headless-shell-mac-arm64',
      'chrome-headless-shell'
    );
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

const cachedExecutable = findCachedHeadlessShell();

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 150000,
  expect: {
    timeout: 30000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    viewport: { width: 1440, height: 860 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      executablePath: cachedExecutable,
      args: [
        '--single-process',
        '--no-zygote',
        '--no-sandbox',
        '--disable-gpu',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 860 } },
    },
  ],
  webServer: {
    command: `TVBOX_ALLOW_LOCAL_FIXTURE=1 npx vite --host ${LOOPBACK} --port ${DEV_SERVER_PORT} --strictPort`,
    url: `${PROTO}://${LOOPBACK}:${DEV_SERVER_PORT}`,
    reuseExistingServer: false,
    timeout: 30000,
  },
});
