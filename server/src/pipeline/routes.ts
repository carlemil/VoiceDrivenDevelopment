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

  app.post<P & { Body: { topic?: string; channel?: 'text' | 'voice' } }>('/api/projects/:name/interview', async (req) => {
    orch(req.params.name).startInterview(String(req.body?.topic ?? ''), req.body?.channel === 'voice' ? 'voice' : 'text');
    return { ok: true };
  });

  app.post<P & { Body: { questionId?: string; text?: string; delegate?: boolean } }>('/api/projects/:name/interview/answer', async (req) => {
    const { questionId, text, delegate } = req.body ?? {};
    orch(req.params.name).answerInterview(String(questionId ?? ''), String(text ?? ''), delegate === true);
    return { ok: true };
  });

  app.post<P>('/api/projects/:name/interview/enough', async (req) => {
    orch(req.params.name).enoughQuestions();
    return { ok: true };
  });

  app.post<P & { Body: { text?: string } }>('/api/projects/:name/interview/revise', async (req) => {
    orch(req.params.name).reviseBrief(String(req.body?.text ?? ''));
    return { ok: true };
  });

  app.post<P>('/api/projects/:name/interview/approve', async (req) => {
    orch(req.params.name).approveBrief();
    return { ok: true };
  });

  app.post<P>('/api/projects/:name/interview/cancel', async (req) => {
    orch(req.params.name).cancelInterview();
    return { ok: true };
  });

  app.post<P & { Body: { claimId?: string; verdict?: VerdictKind; comment?: string } }>('/api/projects/:name/verify', async (req, reply) => {
    const { claimId, verdict, comment } = req.body ?? {};
    if (!claimId || !verdict || !VerdictKindSchema.options.includes(verdict)) {
      return reply.code(400).send({ error: `claimId and verdict (${VerdictKindSchema.options.join('|')}) are required` });
    }
    // The verdict can change: Works on a claim whose API log check fails comes back as fails, with why.
    return { ok: true, ...orch(req.params.name).verify(claimId, verdict, comment) };
  });

  app.post<P>('/api/projects/:name/tests/run', async (req) => {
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

  app.post<P & { Body: { claimIds?: unknown } }>('/api/projects/:name/tests/rewrite', async (req, reply) => {
    const ids = Array.isArray(req.body?.claimIds) ? req.body.claimIds.map(String) : [];
    if (!ids.length) return reply.code(400).send({ error: 'claimIds is required' });
    orch(req.params.name).rewriteTests(ids);
    return { ok: true };
  });

  app.post<P>('/api/projects/:name/retry', async (req) => {
    orch(req.params.name).retry();
    return { ok: true };
  });
}
