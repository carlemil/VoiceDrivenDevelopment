// Host-owned bootstrap. Builder routes live in ./routes and are mounted under /api.
import express, { type NextFunction, type Request, type Response } from 'express';
import { apiLog } from './host/apiLog';
import { mountHealth } from './host/health';
import { mountDevRoutes } from './host/reset';
import { routes } from './routes/index';

const port = Number(process.env.PORT ?? 3001);
const app = express();

app.use(express.json({ limit: '1mb' }));
app.use(apiLog);
mountHealth(app);
if (process.env.TDD_DEV === '1') mountDevRoutes(app);
app.use('/api', routes());

app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'not found' });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error('[api] unhandled error:', message);
  res.status(500).json({ error: message });
});

app.listen(port, '127.0.0.1', () => {
  console.log(`[api] listening on http://127.0.0.1:${port} pid=${process.pid}`);
});
