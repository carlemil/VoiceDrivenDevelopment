import type { Page } from '@playwright/test';

export function locators(page: Page) {
  return {
    list: page.getByRole('list', { name: 'Todos' }),
  };
}
