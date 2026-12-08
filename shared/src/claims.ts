import { z } from 'zod';

export const ClaimIdSchema = z.string().regex(/^C-\d{4,}$/, 'claim ids look like C-0001');
export type ClaimId = z.infer<typeof ClaimIdSchema>;

export const EvidenceSchema = z.enum(['ui', 'api-log', 'persisted']);
export type Evidence = z.infer<typeof EvidenceSchema>;

export const ClaimStatusSchema = z.enum([
  'proposed',                 // shown to the user, no verdict yet
  'confirmed',                // user said Works, test not yet written
  'failed',                   // user said Fails
  'skipped',                  // user skipped with a reason
  'deprecated',               // user said newer information in the chat makes this claim obsolete
  'tested',                   // confirmed and guarded by a passing test
  'test_failed_at_authoring', // a freshly written test did not pass
  'superseded',               // replaced by a newer confirmed claim
  'broken',                   // user rejected a locator repair
  'regressed',                // a later build broke its test and repair was impossible
]);
export type ClaimStatus = z.infer<typeof ClaimStatusSchema>;

export const ApiLogFilterSchema = z.object({
  method: z.string(),
  pathPattern: z.string(),
  /** The status the request must answer with; checked by the host when the user presses Works. */
  status: z.number().int().min(100).max(599).optional(),
  /** Fields the response body must have (dotted paths; for a list, its first item). */
  responseFields: z.array(z.string()).optional(),
});
export type ApiLogFilter = z.infer<typeof ApiLogFilterSchema>;

export const VerdictKindSchema = z.enum(['works', 'fails', 'skipped', 'deprecated']);
export type VerdictKind = z.infer<typeof VerdictKindSchema>;

export const VerdictSchema = z.object({
  verdict: VerdictKindSchema,
  comment: z.string().optional(),
  ts: z.string(),
});
export type Verdict = z.infer<typeof VerdictSchema>;

export const ClaimSchema = z.object({
  id: ClaimIdSchema,
  iteration: z.number().int(),
  text: z.string(),
  verifyHow: z.array(z.string()),
  evidence: EvidenceSchema,
  apiLogFilter: ApiLogFilterSchema.optional(),
  supersedes: z.array(ClaimIdSchema),
  status: ClaimStatusSchema,
  /** Why the host last changed the status, when it said (for example which test still fails). */
  statusReason: z.string().optional(),
  verdict: VerdictSchema.optional(),
  testFiles: z.array(z.string()),
  decisionIds: z.array(z.string()),
});
export type Claim = z.infer<typeof ClaimSchema>;

/** Statuses that mean "this behaviour is accepted and must be preserved". */
export const PROTECTED_STATUSES: ClaimStatus[] = ['confirmed', 'tested', 'regressed', 'broken', 'test_failed_at_authoring'];

/** "POST /api/todos → 201, with id, text": what the host checks in the API log when the user presses Works. */
export function describeApiCheck(filter: ApiLogFilter, status = filter.status): string {
  const fields = filter.responseFields?.length ? `, with ${filter.responseFields.join(', ')}` : '';
  return `${filter.method.toUpperCase()} ${filter.pathPattern}${status ? ` → ${status}` : ''}${fields}`;
}

/** The status a claim expects: given by the builder, or read from the claim's own words ("answers 201"). */
export function expectedStatus(claim: { text: string; verifyHow: string[]; apiLogFilter?: ApiLogFilter }): number | undefined {
  if (claim.apiLogFilter?.status) return claim.apiLogFilter.status;
  const words = [claim.text, ...claim.verifyHow].join('\n');
  const m = words.match(/\b(?:status(?: code)?|answers?(?: with)?|returns?|responds?(?: with)?|→|->)\s*([1-5]\d\d)\b/i);
  return m ? Number(m[1]) : undefined;
}

/** A verify step that sends the user to the API log; the host does that check now, so the UI leaves it out. */
export const isApiLogStep = (step: string) => /\bAPI log\b/i.test(step);

export function formatClaimId(n: number): ClaimId {
  return `C-${String(n).padStart(4, '0')}`;
}
