import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const uiPort = Number(process.env.TDD_UI_PORT ?? 4801);
const hostPort = Number(process.env.TDD_HOST_PORT ?? 4800);
const target = `http://127.0.0.1:${hostPort}`;

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: uiPort,
    strictPort: true,
    proxy: {
      '/api': { target, changeOrigin: false },
      '/ws': { target: target.replace('http', 'ws'), ws: true },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
