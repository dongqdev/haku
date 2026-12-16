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
  pin(REV_S2, /new rule wording that instructs an agent to run a command, push, delete or write remotely/);
  pin(REV_S2, /not text that only names a command as a criterion or an example/);
  pin(REV_S2, /same or equivalent limits as build step 5/);
  pin(REV_S2, /run only inside the worktree or a temporary copy; read the command first; nothing destructive, no remote write, push or delete/);
  pin(REV_S2, /when in doubt do not run it: ask, or read the code instead/);
  pin(REV_S2, /explicit user-approval gate \(a choice question\) or a limit to plain pushes to the task's own work branch \(no force-push, delete or merge\)/);
  pin(REV_S2, /a force-push, a delete \(local or remote\) or a merge always needs the approval gate/);
  pin(REV_S2, /except deleting the step's own temporary files inside its scratch folder or temporary copy/);
  pin(REV_S2, /wording without such limits is a 심각 finding/);
});

test('mutation: each pinned phrase occurs exactly once in its section, and without it the same pin fails', () => {
  const source = require('fs').readFileSync(__filename, 'utf8');
  require('node:assert').ok(checkPinMutations(source, S) >= 9);
});
