import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { config } from './config.ts';
import { hub } from './ws.ts';
import { projects } from './projects/manager.ts';
import { registerPipelineRoutes } from './pipeline/routes.ts';
import { hostStatus, requestRestart, setAutoRestart, startRestartWatcher } from './hostRestart.ts';
import { refreshPath } from './stack/validate.ts';

// the PATH this process started with may be stale or missing standard folders; see refreshPath
refreshPath();

const app = Fastify({ logger: { level: process.env.TDD_LOG_LEVEL ?? 'warn' }, bodyLimit: 1024 * 1024 });

const allowedOrigins = new Set([
  `http://127.0.0.1:${config.uiPort}`,
  `http://localhost:${config.uiPort}`,
  `http://127.0.0.1:${config.apiPort}`,
  `http://localhost:${config.apiPort}`,
]);

/**
 * The prototype runs in an iframe on another localhost port. It must never be able to drive the host
 * (for instance confirm its own claims), so state-changing requests need the host UI's origin
 * (or no origin, as from curl or Playwright's request context) and a JSON content type.
 */
app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.has(origin)) {
    return reply.code(403).send({ error: `origin ${origin} is not allowed` });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.url.startsWith('/api/')) {
    const ct = req.headers['content-type'] ?? '';
    if (!ct.startsWith('application/json')) {
      return reply.code(415).send({ error: 'content-type must be application/json' });
    }
  }
});

app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  const code = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
  if (code >= 500) app.log.error(err);
  reply.code(code).send({ error: err.message });
});

await app.register(websocket);

app.get('/ws', { websocket: true }, (socket) => {
  hub.add(socket);
  socket.send(JSON.stringify({ kind: 'projects', projects: projects.list() }));
  socket.send(JSON.stringify({ kind: 'host', host: hostStatus() }));
});

app.get('/api/host', async () => hostStatus());

app.post<{ Body: { enabled?: boolean } }>('/api/host/auto-restart', async (req) => {
  setAutoRestart(Boolean(req.body?.enabled));
  return hostStatus();
});

/** Restart now, or as soon as no project is in the middle of a step. */
app.post('/api/host/restart', async () => {
  requestRestart();
  return hostStatus();
});

app.get('/api/health', async () => ({ ok: true, fakeBuilder: config.fakeBuilder, projectsDir: config.projectsDir }));

app.get('/api/projects', async () => projects.list());

app.post<{ Body: { name?: string; stack?: string } }>('/api/projects', async (req, reply) => {
  const name = String(req.body?.name ?? '').trim();
  const p = await projects.create(name, req.body?.stack ? String(req.body.stack) : undefined);
  reply.code(201);
  return p.state();
});

/** What Import project would do with this source (a GitHub address or a folder), and the name it suggests. */
app.get<{ Querystring: { source?: string } }>('/api/import/check', async (req) => projects.checkImport(String(req.query.source ?? '')));

/** A project from existing code: clones a repository (web or local) or copies a folder. */
app.post<{ Body: { name?: string; source?: string } }>('/api/projects/import', async (req, reply) => {
  const p = await projects.importProject(String(req.body?.name ?? ''), String(req.body?.source ?? ''));
  reply.code(201);
  return p.state();
});

/** Moves the project to .projects/.deleted (not erased). 409 while it is in the middle of a step. */
app.post<{ Params: { name: string } }>('/api/projects/:name/delete', async (req) => ({ ok: true, movedTo: await projects.remove(req.params.name) }));

app.get<{ Params: { name: string } }>('/api/projects/:name/state', async (req) => projects.get(req.params.name).state());

app.get<{ Params: { name: string }; Querystring: { since?: string } }>('/api/projects/:name/log', async (req) =>
  projects.get(req.params.name).log.since(Number(req.query.since ?? 0)));

app.get<{ Params: { name: string }; Querystring: { since?: string } }>('/api/projects/:name/api-log', async (req) =>
  projects.get(req.params.name).apiLog.since(req.query.since));

app.get<{ Params: { name: string } }>('/api/projects/:name/decisions', async (req, reply) => {
  reply.type('text/markdown; charset=utf-8');
  return projects.get(req.params.name).decisionsMarkdown();
});

/** The project, or 409 while it has no approved stack (there is nothing to run yet). */
function withStack(name: string) {
  const p = projects.get(name);
  if (p.needsStack()) throw Object.assign(new Error('approve a stack first'), { statusCode: 409 });
  return p;
}

app.post<{ Params: { name: string } }>('/api/projects/:name/restart-api', async (req) => {
  const p = withStack(req.params.name);
  await p.ready;
  const pid = await p.restartLive();
  return { ok: true, pid };
});

app.get<{ Params: { name: string } }>('/api/projects/:name/output', async (req) => projects.get(req.params.name).output);

/** Run / Stop for programs that open their own window or only print output. */
app.post<{ Params: { name: string } }>('/api/projects/:name/live/start', async (req) => {
  const p = withStack(req.params.name);
  await p.ready;
  await p.startLive();
  p.pushState();
  return { ok: true };
});

app.post<{ Params: { name: string } }>('/api/projects/:name/live/stop', async (req) => {
  await projects.get(req.params.name).stopLive();
  return { ok: true };
});

app.post<{ Params: { name: string } }>('/api/projects/:name/reload', async (req) => {
  const p = projects.get(req.params.name);
  hub.broadcast({ kind: 'reload', project: p.name });
  return { ok: true };
});

app.post<{ Params: { name: string } }>('/api/projects/:name/restart-servers', async (req) => {
  const p = withStack(req.params.name);
  p.setPhase('starting', 'Restarting the prototype');
  try {
    await p.startLive();
    p.setPhase('idle');
  } catch (err) {
    p.fail(err instanceof Error ? err.message : String(err));
  }
  return { ok: true };
});

registerPipelineRoutes(app);

// Built host UI (npm run build). In development the Vite server on the UI port serves it instead.
const dist = path.join(config.hostRoot, 'web', 'dist');
if (fs.existsSync(dist)) {
  await app.register(fastifyStatic, { root: dist, wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.method !== 'GET') return reply.code(404).send({ error: 'not found' });
    return reply.sendFile('index.html');
  });
}

const stopEverything = async () => {
  await projects.stopAll();
  await app.close();
};
const shutdown = async () => {
  await stopEverything();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ host: config.host, port: config.apiPort });
startRestartWatcher(stopEverything);
console.log(`[host] API on http://${config.host}:${config.apiPort}  projects: ${config.projectsDir}  builder: ${config.fakeBuilder ? `fake (${config.fakeScenario})` : config.claudeBin}`);
