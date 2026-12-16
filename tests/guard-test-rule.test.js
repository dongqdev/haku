'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');

const { sec, pin, checkPinMutations } = require('./scenario-helpers');

// A check that watches other code or tests (a guard test, a rule-phrase pin test) must keep violation and valid
// samples in pairs and show that it fails on a temporary copy with the real watched target broken.
const S = {
  WORKER: sec('agents/worker.md', /^ {3}- \*\*Guard checks:\*\*/, /^5\. Never push/),
  BUILD: sec('skills/build/SKILL.md', /^ {5}- A pull request that changes only documentation and tests may skip the reviewer/, /^ {5}- The question of step 5 is asked only when/)
};

const { WORKER, BUILD } = S;

test('worker rule: samples in pairs and a failing broken copy', () => {
  pin(WORKER, /when you add or widen a check that watches other code or tests \(guard test, rule-phrase pin test\), keep violation samples \(cases it must catch\) and valid samples \(cases it must not\) as pairs in the test/);
  pin(WORKER, /a pin test on `checkPinMutations` already is that pair: the real file is the valid sample, the copy without the phrase the violation/);
  pin(WORKER, /make sure it fails on a temporary copy where the real repository's watched target is deliberately broken \(as in the source-mutation rule under Pitfalls\)/);
  pin(WORKER, /write a `- 어긴 사본에서 실패:` line in `## 테스트` with what you broke, the command and the failing test names/);
});

test('build rule: a skipped review still checks the line', () => {
  pin(BUILD, /Even when it skips, a pull request that adds or widens a guard test \(a check that watches other code or tests\) gets one more look/);
  pin(BUILD, /find the `어긴 사본에서 실패:` line in the `## 테스트` of the body/);
  pin(BUILD, /send it back to the worker or check it the same way yourself by running the test on a temporary copy in which the watched target is broken/);
});

test('every pin is exactly once in its section and fails without the phrase', () => {
  const n = checkPinMutations(fs.readFileSync(__filename, 'utf8'), S);
  assert.ok(n >= 7);
});
