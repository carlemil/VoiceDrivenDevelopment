// Host-owned. Restarts the test API process for real (the host respawns it) and waits until it answers again.
import type { APIRequestContext } from '@playwright/test';

async function health(request: APIRequestContext): Promise<{ pid: number } | undefined> {
  try {
    const res = await request.get('/__tdd/health', { timeout: 1_000 });
    if (!res.ok()) return undefined;
    return (await res.json()) as { pid: number };
  } catch {
    return undefined;
  }
}

export async function restart(request: APIRequestContext, timeoutMs = 20_000) {
  const before = await health(request);
  if (!before) throw new Error('API is not running before restart');
  await request.post('/__tdd/exit');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 250));
    const now = await health(request);
    if (now && now.pid !== before.pid) return;
  }
  throw new Error('API did not come back after restart');
}
