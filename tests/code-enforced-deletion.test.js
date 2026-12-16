'use strict';

const test = require('node:test');

const { sec, pin, checkPinMutations } = require('./scenario-helpers');

// A rule sentence deleted because "the code enforces it" must be backed by the code that really decides: the worker
// names the function and file:line in the PR body, and the reviewer checks that it makes the same decision.
const WORKER = 'agents/worker.md';
const REV = 'agents/reviewer.md';
const S = {
  WORKER_S4: sec(WORKER, /^4\. Commit/, /^5\. /),
  REV_S2: sec(REV, /^4\. Stage 2/, /^5\. /)
};
const { WORKER_S4, REV_S2 } = S;

test('worker step 4: a deletion justified by "the code enforces it" names function and file:line', () => {
  pin(WORKER_S4, /when you delete or shorten a rule sentence because "the code enforces it"/);
  pin(WORKER_S4, /the PR body names the function and the file:line that actually makes that decision/);
  pin(WORKER_S4, /that a command exists is not evidence/);
});

test('reviewer stage 2: the named code must make the same decision, else it is a deletion that changes meaning', () => {
  pin(REV_S2, /a deleted or shortened rule sentence justified by "the code enforces it"/);
  pin(REV_S2, /check that the function and file:line named in the PR body make the same decision as the deleted sentence/);
  pin(REV_S2, /a command that merely exists or exits 0 is not evidence/);
  pin(REV_S2, /treat it as a deletion that changes meaning and judge its severity by what is lost/);
  pin(REV_S2, /losing a safety, approval or merge rule this way is always 심각/);
  pin(REV_S2, /a PR body that claims "the code enforces it" without naming a function and file:line counts the same as wrong evidence/);
});

test('mutation: each pinned phrase occurs exactly once in its section, and without it the same pin fails', () => {
  const source = require('fs').readFileSync(__filename, 'utf8');
  require('node:assert').ok(checkPinMutations(source, S) >= 9);
});
