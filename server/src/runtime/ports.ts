import net from 'node:net';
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
 * Picks four free ports for a project. Ports already claimed by other projects are skipped.
 * `preferred` (from session.json) is kept when all four are still free.
 */
export async function allocatePorts(base: number, span: number, claimed: Set<number>, preferred?: Ports): Promise<Ports> {
  if (preferred) {
    const list = [preferred.web, preferred.api, preferred.testWeb, preferred.testApi];
    const ok = await Promise.all(list.map(p => (claimed.has(p) ? Promise.resolve(false) : isPortFree(p))));
    if (ok.every(Boolean)) return preferred;
  }
  const found: number[] = [];
  for (let p = base; p < base + span && found.length < 4; p++) {
    if (claimed.has(p)) continue;
    if (await isPortFree(p)) found.push(p);
  }
  if (found.length < 4) throw new Error(`No four free ports in ${base}-${base + span - 1}.`);
  const [web, api, testWeb, testApi] = found;
  return { web, api, testWeb, testApi };
}
