// Host-owned. Readiness probe used by the host and by the restart fixture.
import type { Express } from 'express';

const startedAt = new Date().toISOString();

export function mountHealth(app: Express) {
  app.get('/__tdd/health', (_req, res) => {
    res.json({ ok: true, pid: process.pid, startedAt });
  });
}
