import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { tvboxIsomorphicProxyPlugin } from './server/proxyCore';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version?: string;
};
const envAppVersion = (process.env.AUV_APP_VERSION || '').trim().replace(/^v/i, '');
const appVersion =
  envAppVersion ||
  (typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.0.0');

// Isomorphic TVBox Web + 32x Parallel Netdisk Range / 12x HLS Streaming Proxy (v2.2)
export default defineConfig({
  plugins: [react(), tvboxIsomorphicProxyPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
  },
  worker: {
    format: 'es',
  },
});
