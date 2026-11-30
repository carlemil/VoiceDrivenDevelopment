import test from 'node:test';
import assert from 'node:assert';
import { run } from './harness/run.js';
test('the program starts', () => { assert.strictEqual(run('hello').code, 0); });
