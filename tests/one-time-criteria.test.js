'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');

const { sec, pin, checkPinMutations } = require('./scenario-helpers');

// A criterion checked once against the current state is marked `(한 번 확인)`, so it does not become a permanent assertion.
const S = {
  PLAN: sec('skills/plan/SKILL.md', /^- \*\*One-time criteria:\*\*/, /^- Choose the verification tier per task:/),
  WORKER: sec('agents/worker.md', /^ {3}- \*\*One-time criteria:\*\*/, /^ {3}- \*\*Blocked push or PR:\*\*/)
};

const { PLAN, WORKER } = S;

test('plan rule: a one-time criterion ends with the marker', () => {
  pin(PLAN, /an acceptance criterion to be checked once against the current state \(a margin over the current value, a current measurement\) ends with `\(한 번 확인\)`/);
  pin(PLAN, /to tell it apart from a condition that must keep holding \(which becomes a test\)/);
});

test('worker rule: a marked criterion is reported, not asserted for good', () => {
  pin(WORKER, /a criterion marked `\(한 번 확인\)` is reported in the PR body as a checked result \(value and command\)/);
  pin(WORKER, /never made into a permanent test assertion/);
});

test('every pin is exactly once in its section and fails without the phrase', () => {
  const n = checkPinMutations(fs.readFileSync(__filename, 'utf8'), S);
  assert.ok(n >= 4);
});
