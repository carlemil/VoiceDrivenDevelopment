import { Router } from 'express';
import { todos } from './todos';

// Mounted under /api by the host.
export function routes(): Router {
  const router = Router();

  router.get('/hello', (_req, res) => {
    res.json({ message: 'hello' });
  });
  router.use('/todos', todos());

  return router;
}
