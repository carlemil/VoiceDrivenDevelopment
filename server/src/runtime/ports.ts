import net from 'node:net';
import { testPortKey } from '@tdd/shared';
import type { Ports } from '../projects/session.ts';

export function isPortFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });
}

export function waitForPort(port: number, timeoutMs: number, host = '127.0.0.1'): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      const sock = net.connect(port, host);
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > deadline) resolve(false);
        else setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

/**
 * Picks free ports for a project: each named port once for the live instance and once for the test
 * instance (under testPortKey(name)). Ports claimed by other projects are skipped. `preferred`
 * (from session.json) is kept when it has every key and all of them are still free.
 */
export async function allocatePorts(base: number, span: number, claimed: Set<number>, names: string[], preferred?: Ports): Promise<Ports> {
  const keys = [...names, ...names.map(testPortKey)];
  if (!keys.length) return {};
  if (preferred && keys.every(k => preferred[k] !== undefined)) {
    const list = keys.map(k => preferred[k]);
    const ok = await Promise.all(list.map(p => (claimed.has(p) ? Promise.resolve(false) : isPortFree(p))));
    if (ok.every(Boolean)) return Object.fromEntries(keys.map(k => [k, preferred[k]]));
  }
  const found: number[] = [];
  for (let p = base; p < base + span && found.length < keys.length; p++) {
    if (claimed.has(p)) continue;
    if (await isPortFree(p)) found.push(p);
  }
  if (found.length < keys.length) throw new Error(`No ${keys.length} free ports in ${base}-${base + span - 1}.`);
  return Object.fromEntries(keys.map((k, i) => [k, found[i]]));
}
