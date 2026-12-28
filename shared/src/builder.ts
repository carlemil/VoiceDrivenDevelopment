import { z } from 'zod';
import { ApiLogFilterSchema, ClaimIdSchema, EvidenceSchema } from './claims.ts';

export const ModeSchema = z.enum(['build', 'test-author', 'test-repair', 'summarize', 'interview']);
export type Mode = z.infer<typeof ModeSchema>;

export const QuestionSchema = z.object({
  id: z.string(),
  text: z.string(),
  options: z.array(z.string()).optional(),
});
export type Question = z.infer<typeof QuestionSchema>;

export const ProposedClaimSchema = z.object({
  tmpId: z.string(),
  text: z.string(),
  verifyHow: z.array(z.string()).min(1).max(4),
  evidence: EvidenceSchema,
  apiLogFilter: ApiLogFilterSchema.optional(),
  supersedes: z.array(ClaimIdSchema).optional(),
});
export type ProposedClaim = z.infer<typeof ProposedClaimSchema>;

export const ProposedDecisionSchema = z.object({
  text: z.string(),
  kind: z.enum(['requirement', 'constraint', 'assumption']),
});

export const DependencySchema = z.object({
  workspace: z.enum(['app/web', 'app/api']),
  name: z.string().regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/, 'npm package name'),
  version: z.string().optional(),
  dev: z.boolean().optional(),
});
export type Dependency = z.infer<typeof DependencySchema>;

export const BuildOutputSchema = z.object({
  mode: z.enum(['interview', 'built']),
  summary: z.string(),
  questions: z.array(QuestionSchema).max(3).optional(),
  claims: z.array(ProposedClaimSchema).max(8).optional(),
  decisions: z.array(ProposedDecisionSchema).optional(),
  dependencies: z.array(DependencySchema).optional(),
  changedFiles: z.array(z.string()),
});
export type BuildOutput = z.infer<typeof BuildOutputSchema>;

export const TestAuthorOutputSchema = z.object({
  tests: z.array(z.object({
    claimId: ClaimIdSchema,
    specFile: z.string(),
    locatorFile: z.string().optional(),
    kind: z.enum(['e2e', 'api']),
  })),
  testidsAdded: z.array(z.string()),
  notes: z.string().optional(),
});
export type TestAuthorOutput = z.infer<typeof TestAuthorOutputSchema>;

export const TestRepairOutputSchema = z.object({
  claimId: ClaimIdSchema,
  locatorFile: z.string(),
  changed: z.boolean(),
  explanation: z.string(),
  cannotRepair: z.object({
    reason: z.enum(['behaviour_changed', 'element_missing', 'other']),
    detail: z.string(),
  }).optional(),
});
export type TestRepairOutput = z.infer<typeof TestRepairOutputSchema>;

/** What an interview ends in: the user approves it before anything is built. */
export const BriefSchema = z.object({
  title: z.string(),
  purpose: z.string(),
  users: z.string(),
  features: z.array(z.string()).min(1).max(10),
  leftOut: z.array(z.string()),
  assumptions: z.array(z.string()),
});
export type Brief = z.infer<typeof BriefSchema>;

/** One turn of the interviewer: the next question, or the brief. The host numbers the questions. */
export const InterviewOutputSchema = z.object({
  kind: z.enum(['question', 'brief']),
  question: QuestionSchema.omit({ id: true }).optional(),
  brief: BriefSchema.optional(),
}).refine(o => (o.kind === 'question' ? o.question?.text.trim() : o.brief), 'the question or brief named by kind is missing');
export type InterviewOutput = z.infer<typeof InterviewOutputSchema>;

export const SummarizeOutputSchema = z.object({ summary: z.string() });
export type SummarizeOutput = z.infer<typeof SummarizeOutputSchema>;
