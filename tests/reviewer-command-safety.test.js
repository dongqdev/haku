'use strict';

const test = require('node:test');

const { sec, pin, checkPinMutations } = require('./scenario-helpers');

// The stage-2 checklist of the reviewer must make it check new rule wording that tells an agent to run commands,
// push, delete or write remotely for the safety limits of build step 5.
const REV = 'agents/reviewer.md';
const S = {
  REV_S2: sec(REV, /^4\. Stage 2/, /^5\. /)
};
const { REV_S2 } = S;

test('reviewer stage 2: new command-running wording must carry the build step 5 safety limits', () => {
  pin(REV_S2, /NEW rule wording that tells an agent to run a command, push, delete or write remotely/);
  pin(REV_S2, /same safety limits as build step 5/);
  pin(REV_S2, /run only inside the worktree; never a destructive command, a remote write, a push or a delete; when in doubt do not run it and ask/);
  pin(REV_S2, /wording without these limits is a 심각 finding/);
});

test('mutation: each pinned phrase occurs exactly once in its section, and without it the same pin fails', () => {
  const source = require('fs').readFileSync(__filename, 'utf8');
  require('node:assert').ok(checkPinMutations(source, S) >= 4);
});
