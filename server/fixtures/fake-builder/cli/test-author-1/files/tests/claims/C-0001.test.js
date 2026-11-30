import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../harness/run.js';
import { greet } from '../locators/C-0001.js';

test('[C-0001] greeting someone by name prints Hello and the name', () => {
  const r = run(...greet('Ada'));
  assert.equal(r.code, 0);
  assert.equal(r.out.trim(), 'Hello, Ada!');
});
