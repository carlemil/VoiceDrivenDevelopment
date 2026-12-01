import fs from 'node:fs';
import path from 'node:path';
import type { Claim } from '@tdd/shared';

/**
 * Static rules that keep tests refactor-tolerant. Run over the files of each claim after test authoring;
 * violations are sent back to the test author once.
 */
const FORBIDDEN: [RegExp, string][] = [
  [/\.locator\s*\(/, 'uses .locator(...) (CSS/XPath); use getByRole/getByLabel/getByText/getByTestId'],
  [/\$\$?\s*\(/, 'uses page.$ / $$ selectors'],
  [/waitForTimeout\s*\(/, 'uses waitForTimeout; rely on web-first assertions'],
  [/\.nth\s*\(/, 'uses nth(); filter by role/name/text instead'],
  [/page\.evaluate\s*\(/, 'uses page.evaluate against app internals'],
  [/(xpath=|css=|\/\/div|\bclassName\b|\.class)/, 'refers to CSS/XPath/class names'],
];

function importsOf(src: string): string[] {
  return [...src.matchAll(/(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1] ?? m[2]);
}

export function lintClaimTests(projectDir: string, claim: Claim, specFile: string, locatorFile?: string): string[] {
  const problems: string[] = [];
  const read = (rel: string) => {
    const p = path.join(projectDir, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
  };
  const spec = read(specFile);
  if (spec === undefined) return [`${specFile} does not exist`];
  if (!specFile.includes(claim.id)) problems.push(`${specFile}: file name must contain ${claim.id}`);

  for (const [rel, src] of [[specFile, spec], ...(locatorFile ? [[locatorFile, read(locatorFile)] as const] : [])] as const) {
    if (src === undefined) { problems.push(`${rel} does not exist`); continue; }
    for (const imp of importsOf(src)) {
      const ok = imp === '@playwright/test' || imp === 'zod'
        || /^\.\.\/fixtures\/[a-z]+$/.test(imp)
        || imp === `../locators/${claim.id}`
        || /contracts\/testids\.json$/.test(imp);
      if (!ok || /(^|\/)app\//.test(imp)) problems.push(`${rel}: import "${imp}" is not allowed`);
    }
    for (const [re, why] of FORBIDDEN) if (re.test(src)) problems.push(`${rel}: ${why}`);
  }

  const titles = [...spec.matchAll(/\btest(?:\.only)?\s*\(\s*(['"`])(.*?)\1/g)].map(m => m[2]);
  if (!titles.length) problems.push(`${specFile}: no test(...) found`);
  for (const t of titles) if (!t.startsWith(`[${claim.id}]`)) problems.push(`${specFile}: title "${t}" must start with [${claim.id}]`);
  if (/\btest\.only\s*\(/.test(spec)) problems.push(`${specFile}: test.only is not allowed`);
  if (!/api\.reset\s*\(/.test(spec)) problems.push(`${specFile}: must call await api.reset() first`);
  if (claim.evidence === 'persisted' && !/api\.restart\s*\(/.test(spec)) {
    problems.push(`${specFile}: persisted claim must call await api.restart() and check the data afterwards`);
  }
  return problems;
}
