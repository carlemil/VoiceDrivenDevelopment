// Host-owned. Development-only endpoints, mounted only when TDD_DEV=1.
import type { Express } from 'express';
import { store } from './store';

export function mountDevRoutes(app: Express) {
  app.post('/__tdd/reset', (_req, res) => {
    store.clear();
    res.json({ ok: true });
  });

  // Used by the restart fixture: the process exits and the host respawns it.
  app.post('/__tdd/exit', (_req, res) => {
    res.json({ ok: true, pid: process.pid });
    setTimeout(() => process.exit(0), 50);
  });
}
