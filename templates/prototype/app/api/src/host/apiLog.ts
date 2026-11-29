// Host-owned. Prints one "@@API {json}" line per /api request so the host can show it in the API log panel.
import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

const LIMIT = 2048;

function clip(value: unknown): unknown {
  if (value === undefined) return undefined;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return undefined;
  if (text.length <= LIMIT) {
    if (typeof value === 'string') {
      try { return JSON.parse(value); } catch { return value; }
    }
    return value;
  }
  return text.slice(0, LIMIT) + '…(truncated)';
}

export function apiLog(req: Request, res: Response, next: NextFunction) {
  if (!req.path.startsWith('/api')) return next();
  const started = Date.now();
  const reqId = randomUUID().slice(0, 8);
  let body: unknown;
  const originalJson = res.json.bind(res);
  res.json = (data: unknown) => { body = data; return originalJson(data); };
  const originalSend = res.send.bind(res);
  res.send = (data: unknown) => { if (body === undefined) body = data; return originalSend(data); };
  res.on('finish', () => {
    const entry = {
      ts: new Date().toISOString(),
      reqId,
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      ms: Date.now() - started,
      reqBody: req.body && Object.keys(req.body).length ? clip(req.body) : undefined,
      resBody: clip(body),
    };
    process.stdout.write('@@API ' + JSON.stringify(entry) + '\n');
  });
  next();
}
