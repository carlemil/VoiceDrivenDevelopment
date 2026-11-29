// Host-owned. Wipes the test instance's data store.
import type { APIRequestContext } from '@playwright/test';

export async function reset(request: APIRequestContext) {
  const res = await request.post('/__tdd/reset');
  if (!res.ok()) throw new Error(`reset failed: ${res.status()}`);
}
