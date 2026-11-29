// Host-owned. Import `test` and `expect` from here in every spec.
//
//   import { test, expect } from '../fixtures/api';
//   test('[C-0001] ...', async ({ page, api }) => { await api.reset(); ... });
//
// `api.reset()` wipes the test instance's data, `api.restart()` really restarts the API process,
// `api.request` calls the backend through the same /api path the frontend uses.
import { test as base, expect, type APIRequestContext } from '@playwright/test';
import { reset } from './reset';
import { restart } from './restart';

export interface ApiFixture {
  request: APIRequestContext;
  reset(): Promise<void>;
  restart(): Promise<void>;
}

export const test = base.extend<{ api: ApiFixture }>({
  api: async ({ request }, use) => {
    await use({
      request,
      reset: () => reset(request),
      restart: () => restart(request),
    });
  },
});

export { expect };
