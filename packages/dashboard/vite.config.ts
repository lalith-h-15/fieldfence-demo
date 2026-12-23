import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Dev: the Vite server proxies /api to the backend so the session cookie stays same-origin.
// Production: `npm run build` emits dist/, which the backend serves itself (FIELDFENCE_STATIC_DIR).
const backend = process.env.FIELDFENCE_DEV_BACKEND ?? 'http://127.0.0.1:4200';
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, host: process.env.FIELDFENCE_DEV_HOST ?? '127.0.0.1', proxy: { '/api': { target: backend, changeOrigin: false }, '/healthz': backend } },
  build: { outDir: 'dist', sourcemap: false },
  test: { environment: 'jsdom', globals: true, setupFiles: ['./test/setup.ts'], css: false, restoreMocks: true },
});
