import { z } from 'zod';
import { ApiLogFilterSchema, ClaimIdSchema, EvidenceSchema } from './claims.ts';
import { StackManifestSchema } from './stack.ts';

export const ModeSchema = z.enum(['setup', 'build', 'test-author', 'test-repair', 'summarize']);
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

/** A package the builder asks the host to add to the stack's package list (npm package.json, pip requirements). */
export const DependencySchema = z.object({
  /** Web preset only: which package the dependency belongs to. */
  workspace: z.enum(['app/web', 'app/api']).optional(),
  /** npm name (optionally @scope/), or a PyPI name, optionally with extras: "Markdown", "uvicorn[standard]". */
  name: z.string().regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[A-Za-z0-9][A-Za-z0-9-._~]*(\[[A-Za-z0-9-._,]+\])?$/, 'package name'),
  /** npm range ("^5.1.0") or pip specifier (">=3.5,<4"); a bare version means exactly that one. */
  version: z.string().regex(/^[^\r\n#;]*$/, 'one line, no comments').optional(),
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
    /** How the test reaches the program, in the stack's own words (e2e, api, cli, test port …). */
    kind: z.string(),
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

/** Setup round of a project whose stack the builder chooses: the skeleton and harness are written, the manifest returned. */
export const SetupOutputSchema = z.object({
  /** 2-4 sentences for the user: which stack, and why it fits what they asked for. */
  summary: z.string(),
  /** How the host works with the project. It is written to stack.json only after the user approves it. */
  manifest: StackManifestSchema,
  changedFiles: z.array(z.string()),
});
export type SetupOutput = z.infer<typeof SetupOutputSchema>;

export const SummarizeOutputSchema = z.object({ summary: z.string() });
export type SummarizeOutput = z.infer<typeof SummarizeOutputSchema>;
