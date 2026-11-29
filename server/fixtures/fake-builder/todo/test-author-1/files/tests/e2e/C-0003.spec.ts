import { test, expect } from '../fixtures/api';
import { locators } from '../locators/C-0003';

test('[C-0003] todos are still listed after the API restarts', async ({ page, api }) => {
  await api.reset();
  const res = await api.request.post('/api/todos', { data: { text: 'Survive restart' } });
  expect(res.status()).toBe(201);
  await api.restart();
  await page.goto('/');
  await expect(locators(page).list.getByRole('listitem').filter({ hasText: 'Survive restart' })).toBeVisible();
});
