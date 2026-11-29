import type { Page } from '@playwright/test';

export function locators(page: Page) {
  return {
    newTodo: page.getByLabel('Add a todo'),
    add: page.getByRole('button', { name: 'Add' }),
    list: page.getByRole('list', { name: 'Todos' }),
  };
}
