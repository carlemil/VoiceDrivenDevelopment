import { test, expect } from '../fixtures/api';
import { locators } from '../locators/C-0001';

test('[C-0001] a typed todo appears in the Todos list after pressing Add', async ({ page, api }) => {
  await api.reset();
  await page.goto('/');
  const l = locators(page);
  await l.newTodo.fill('Buy milk');
  await l.add.click();
  await expect(l.list.getByRole('listitem').filter({ hasText: 'Buy milk' })).toBeVisible();
});
