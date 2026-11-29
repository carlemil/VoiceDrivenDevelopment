import { z } from 'zod';
import { test, expect } from '../fixtures/api';

test('[C-0002] POST /api/todos answers 201 with id and text', async ({ api }) => {
  await api.reset();
  const res = await api.request.post('/api/todos', { data: { text: 'Buy milk' } });
  expect(res.status()).toBe(201);
  const body = z.object({ id: z.string(), text: z.literal('Buy milk') }).safeParse(await res.json());
  expect(body.success).toBe(true);
});
