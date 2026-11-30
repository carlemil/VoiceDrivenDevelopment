import type { FastifyInstance } from 'fastify';
import { VerdictKindSchema, type VerdictKind } from '@tdd/shared';
import { projects } from '../projects/manager.ts';
import { orchestratorFor } from './orchestrator.ts';

type P = { Params: { name: string } };

/** Builder pipeline routes: everything the user does to drive the loop. */
export function registerPipelineRoutes(app: FastifyInstance) {
  const orch = (name: string) => orchestratorFor(projects.get(name));

  app.post<P & { Body: { text?: string; channel?: 'text' | 'voice' } }>('/api/projects/:name/utterance', async (req) => {
    orch(req.params.name).utterance(String(req.body?.text ?? ''), req.body?.channel === 'voice' ? 'voice' : 'text');
    return { ok: true };
  });

  app.post<P & { Body: { answers?: { questionId: string; text: string }[] } }>('/api/projects/:name/answers', async (req) => {
    orch(req.params.name).answers(Array.isArray(req.body?.answers) ? req.body.answers : []);
    return { ok: true };
  });

  app.post<P & { Body: { claimId?: string; verdict?: VerdictKind; comment?: string } }>('/api/projects/:name/verify', async (req, reply) => {
    const { claimId, verdict, comment } = req.body ?? {};
    if (!claimId || !verdict || !VerdictKindSchema.options.includes(verdict)) {
      return reply.code(400).send({ error: `claimId and verdict (${VerdictKindSchema.options.join('|')}) are required` });
    }
    orch(req.params.name).verify(claimId, verdict, comment);
    return { ok: true };
  });

  app.post<P>('/api/projects/:name/tests/run', async (req, reply) => {
    if (projects.get(req.params.name).needsStack()) return reply.code(409).send({ error: 'approve a stack first' });
    orch(req.params.name).runTestsManually();
    return { ok: true };
  });

  app.post<P & { Params: { claimId: string } }>('/api/projects/:name/repair/:claimId/accept', async (req) => {
    orch(req.params.name).acceptRepair(req.params.claimId);
    return { ok: true };
  });

  app.post<P & { Params: { claimId: string } }>('/api/projects/:name/repair/:claimId/reject', async (req) => {
    orch(req.params.name).rejectRepair(req.params.claimId);
    return { ok: true };
  });

  app.post<P & { Params: { id: string } }>('/api/projects/:name/decisions/:id/revoke', async (req) => {
    orch(req.params.name).revokeDecision(req.params.id);
    return { ok: true };
  });

  app.post<P & { Body: { hash?: string } }>('/api/projects/:name/stack/approve', async (req) => {
    orch(req.params.name).approveStack(String(req.body?.hash ?? ''));
    return { ok: true };
  });

  app.post<P & { Body: { hash?: string; comment?: string } }>('/api/projects/:name/stack/reject', async (req) => {
    orch(req.params.name).rejectStack(String(req.body?.hash ?? ''), String(req.body?.comment ?? ''));
    return { ok: true };
  });

  app.post<P & { Body: { claimIds?: unknown } }>('/api/projects/:name/tests/rewrite', async (req, reply) => {
    const ids = Array.isArray(req.body?.claimIds) ? req.body.claimIds.map(String) : [];
    if (!ids.length) return reply.code(400).send({ error: 'claimIds is required' });
    if (projects.get(req.params.name).needsStack()) return reply.code(409).send({ error: 'approve a stack first' });
    orch(req.params.name).rewriteTests(ids);
    return { ok: true };
  });

  app.post<P>('/api/projects/:name/retry', async (req) => {
    orch(req.params.name).retry();
    return { ok: true };
  });
}
