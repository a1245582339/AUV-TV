import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { tvboxIsomorphicProxyPlugin } from './server/proxyCore';

// Isomorphic TVBox Web + 32x Parallel Netdisk Range / 12x HLS Streaming Proxy (v2.2)
export default defineConfig({
  plugins: [react(), tvboxIsomorphicProxyPlugin()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
  },
  worker: {
    format: 'es',
  },
});
