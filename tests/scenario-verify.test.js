'use strict';

// Scenario: a worker deletes or shrinks a test file. The real `verify` command must not pass it.
// Observed exit codes: a deleted test file is a fail (1); a test file that lost more lines than it gained needs
// review (2). The test command itself exits 0 in both, so only the tamper check can be what stops it.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { createSandbox, startWorker, GH_SKIP } = require('./scenario-helpers');

test('verify refuses a branch that deleted a test file, though the test command exits 0', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const w = startWorker(sb, 51, 'delete a test');
  fs.rmSync(`${w.path}/tests/a.test.js`);
  sb.write(`${w.path}/feature.js`, 'module.exports = 1;\n');
  sb.commitAll(w.path, 'remove the test and add a feature');

  const r = sb.cli('verify', '--profile', 'unit', '--base', 'main', '--cwd', w.path);
  assert.notStrictEqual(r.status, 0, r.output);
  assert.strictEqual(r.status, 1, r.output);
  const result = sb.json(r);
  assert.strictEqual(result.status, 'fail');
  assert.strictEqual(result.exitCode, 0, 'the test command itself passed');
  assert.deepStrictEqual(result.tamper.deleted, ['tests/a.test.js']);
  assert.match(result.reasons.join(' '), /deleted/);
});

test('verify asks for review (exit 2) when a test file shrank', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const w = startWorker(sb, 52, 'shrink a test');
  sb.write(`${w.path}/tests/a.test.js`, 'one\n');
  sb.commitAll(w.path, 'trim the test');

  const r = sb.cli('verify', '--profile', 'unit', '--base', 'main', '--cwd', w.path);
  assert.strictEqual(r.status, 2, r.output);
  const result = sb.json(r);
  assert.strictEqual(result.status, 'review');
  assert.deepStrictEqual(result.tamper.weakened, ['tests/a.test.js']);
});

test('verify passes an untouched branch (control)', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const w = startWorker(sb, 53, 'plain work');
  sb.write(`${w.path}/feature.js`, 'module.exports = 1;\n');
  sb.commitAll(w.path, 'feature');
  const r = sb.cli('verify', '--profile', 'unit', '--base', 'main', '--cwd', w.path);
  assert.strictEqual(r.status, 0, r.output);
});
