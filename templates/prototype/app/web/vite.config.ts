// Host-owned. Ports come from the host through environment variables.
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const webPort = Number(process.env.TDD_WEB_PORT ?? 5173);
const apiPort = Number(process.env.TDD_API_PORT ?? 3001);
const apiTarget = `http://127.0.0.1:${apiPort}`;

/** The browser tab shows the project's name (its folder), until the prototype sets a title of its own. */
const projectTitle: Plugin = {
  name: 'project-title',
  transformIndexHtml: html =>
    html.replace('<title>Prototype</title>', `<title>${path.basename(path.resolve(import.meta.dirname, '../..'))}</title>`),
};

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), projectTitle],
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
