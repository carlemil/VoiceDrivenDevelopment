import { Router } from 'express';

// Mounted under /api by the host. Add your routes here or in sibling files.
export function routes(): Router {
  const router = Router();

  router.get('/hello', (_req, res) => {
    res.json({ message: 'hello' });
  });

  return router;
}
