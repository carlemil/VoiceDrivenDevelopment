import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../harness/run.js';

test('[C-0002] --version prints 1.0.0', () => {
  const r = run('--version');
  assert.equal(r.code, 0);
  assert.equal(r.out.trim(), '1.0.0');
});
