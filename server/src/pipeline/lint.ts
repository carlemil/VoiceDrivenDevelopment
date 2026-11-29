import fs from 'node:fs';
import path from 'node:path';
import type { Claim, StackManifest } from '@tdd/shared';
import { matchAny } from '../../../hooks/rules.mjs';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const withClaim = (pattern: string, claimId: string) => pattern.split('${claimId}').join(esc(claimId));

/**
 * Rules that keep tests refactor-tolerant, run over each claim's files after test authoring; violations are
 * sent back to the test author once. The generic rules hold for every stack (one file per claim, ids in titles,
 * no reaching into the program's own files); the stack adds its own patterns in stack.json "lint".
 */
export function lintClaimTests(projectDir: string, stack: StackManifest, claim: Claim, specFile: string, locatorFile?: string): string[] {
  const problems: string[] = [];
  const lint = stack.lint;
  const read = (rel: string) => {
    const p = path.join(projectDir, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
  };
  const spec = read(specFile);
  if (spec === undefined) return [`${specFile} does not exist`];
  if (!specFile.includes(claim.id)) problems.push(`${specFile}: file name must contain ${claim.id}`);
  if (!matchAny(specFile, stack.paths.tests)) problems.push(`${specFile}: tests belong in ${stack.paths.tests.join(', ')}`);
  if (locatorFile && !matchAny(locatorFile, stack.paths.locators)) problems.push(`${locatorFile}: locator modules belong in ${stack.paths.locators.join(', ')}`);

  const files: { rel: string; src: string | undefined; kind: 'spec' | 'locator' }[] = [
    { rel: specFile, src: spec, kind: 'spec' },
    ...(locatorFile ? [{ rel: locatorFile, src: read(locatorFile), kind: 'locator' as const }] : []),
  ];
  const importRe = lint.importPattern ? new RegExp(lint.importPattern, 'g') : undefined;
  const allow = lint.importAllow.map(p => new RegExp(withClaim(p, claim.id)));
  const deny = lint.importDeny.map(p => new RegExp(withClaim(p, claim.id)));
  const applies = (r: { in?: string; evidence?: string }, kind: string) =>
    (!r.in || r.in === 'all' || r.in === kind) && (!r.evidence || r.evidence === claim.evidence);

  for (const f of files) {
    if (f.src === undefined) { problems.push(`${f.rel} does not exist`); continue; }
    // Generic: tests reach the program only through its public surface, never by naming its source files.
    for (const app of stack.paths.app) {
      const dir = app.replace(/\/?\*\*.*$/, '').replace(/\*.*$/, '');
      if (dir && new RegExp(`(^|[\\s'"\`(/])${esc(dir)}/`).test(f.src)) problems.push(`${f.rel}: refers to the program's own files (${dir}/); use the public surface instead`);
    }
    if (importRe) {
      for (const m of f.src.matchAll(importRe)) {
        const imp = m.slice(1).find(Boolean);
        if (!imp) continue;
        const ok = !allow.length || allow.some(re => re.test(imp));
        if (!ok || deny.some(re => re.test(imp))) problems.push(`${f.rel}: import "${imp}" is not allowed`);
      }
    }
    for (const r of lint.forbidden) if (applies(r, f.kind) && new RegExp(r.pattern).test(f.src)) problems.push(`${f.rel}: ${r.why}`);
    for (const r of lint.required) if (applies(r, f.kind) && !new RegExp(r.pattern).test(f.src)) problems.push(`${f.rel}: ${r.why}`);
  }

  if (lint.titlePattern) {
    const titles = [...spec.matchAll(new RegExp(lint.titlePattern, 'g'))].map(m => m.groups?.title ?? m[1] ?? '');
    if (!titles.length) problems.push(`${specFile}: no test found`);
    for (const t of titles) if (!t.startsWith(`[${claim.id}]`)) problems.push(`${specFile}: title "${t}" must start with [${claim.id}]`);
  } else if (!spec.includes(`[${claim.id}]`)) {
    problems.push(`${specFile}: the test's name must start with [${claim.id}]`);
  }
  return [...new Set(problems)];
}
