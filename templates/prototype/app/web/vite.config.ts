// Host-owned. Ports come from the host through environment variables.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const webPort = Number(process.env.TDD_WEB_PORT ?? 5173);
const apiPort = Number(process.env.TDD_API_PORT ?? 3001);
const apiTarget = `http://127.0.0.1:${apiPort}`;

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: webPort,
    strictPort: true,
    proxy: {
      '/api': apiTarget,
      '/__tdd': apiTarget,
    },
  },
});
