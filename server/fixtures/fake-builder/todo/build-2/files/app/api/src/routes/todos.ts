import { Router } from 'express';
import { store } from '../host/store';

interface Todo { text: string; done: boolean }

export function todos(): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json(store.all<Todo>('todos'));
  });

  router.post('/', (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text) {
      res.status(400).json({ error: 'text is required' });
      return;
    }
    res.status(201).json(store.insert<Todo>('todos', { text, done: false }));
  });

  return router;
}
