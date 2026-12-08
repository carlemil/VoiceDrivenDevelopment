import { expectedStatus, type ApiLogEntry, type Claim } from '@tdd/shared';

function parse(body: unknown): unknown {
  if (typeof body !== 'string') return body;
  try { return JSON.parse(body); } catch { return body; }
}

/** Whether a response body has a field: a dotted path in a JSON object, or the first item of a list. */
function hasField(body: unknown, field: string): boolean {
  if (typeof body === 'string') {
    // A long body is stored cut short as text; look for the last key of the path in it.
    const key = field.split('.').at(-1)!;
    return body.includes(`"${key}":`);
  }
  let v: unknown = Array.isArray(body) ? body[0] : body;
  for (const part of field.split('.')) {
    if (Array.isArray(v)) v = v[0];
    if (v === null || typeof v !== 'object' || !(part in v)) return false;
    v = (v as Record<string, unknown>)[part];
  }
  return true;
}

/**
 * Checks a claim against the API requests made since it was proposed.
 * Returns why it fails, or undefined when a request did what the claim says.
 */
export function checkApiLog(claim: Pick<Claim, 'text' | 'verifyHow' | 'apiLogFilter'>, entries: ApiLogEntry[]): string | undefined {
  const filter = claim.apiLogFilter;
  if (!filter) return undefined;
  const status = expectedStatus(claim);
  const what = `${filter.method.toUpperCase()} ${filter.pathPattern}`;
  if (!entries.length) {
    return `the prototype made no ${what} request after this claim was proposed, so it did not reach the backend as described`;
  }
  const fields = filter.responseFields ?? [];
  const problems = entries.map(e => {
    // A browser asking again gets 304 Not Modified for an unchanged 200; the log still has the body.
    const answered = e.status === 304 && status === 200 ? 200 : e.status;
    if (status ? answered !== status : answered >= 400) {
      return `${e.method} ${e.path} answered ${e.status}, expected ${status ?? 'a success status'}`;
    }
    const body = parse(e.resBody);
    const missing = fields.filter(f => !hasField(body, f));
    return missing.length ? `${e.method} ${e.path} answered ${e.status} but the response has no ${missing.join(', ')}` : undefined;
  });
  if (problems.some(p => p === undefined)) return undefined;
  const last = problems.at(-1)!;
  return entries.length === 1 ? last : `none of the ${entries.length} ${what} requests matched; the latest: ${last}`;
}
