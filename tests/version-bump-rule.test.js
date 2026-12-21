'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { sec, pin, checkPinMutations } = require('./scenario-helpers');

// The re-bump procedure lives only in build step 5; workers never bump. The last test proves each pin fails on a
// copy of the file without its phrase.
const S = {
  APPROVAL: sec('skills/build/references/verification.md', /^## Before the merge/, /^## After the merge/),
  VERIFY: sec('skills/build/SKILL.md', /^   - \*\*T2:\*\*/, /^   - \*\*T3/),
  WATCH: sec('skills/build/references/waiting.md', /^10\. \*\*Waiting on state/, /^## /),
  LIGHT: sec('skills/build/SKILL.md', /^   - \*\*Light path:\*\*/, /^3\. /),
  WORKER: sec('agents/worker.md', /^- Never bump the version/, /^- A test never pins/)
};
const { APPROVAL, LIGHT, WORKER, VERIFY, WATCH } = S;

test('build step 5 bumps the version once, right before the merge approval question', () => {
  pin(APPROVAL, /\*\*Version bump \(the only place this is written; workers never bump\):\*\*/);
  pin(APPROVAL, /right before the question \(or before an automatic merge\), merge the latest default branch into the task branch/);
  pin(APPROVAL, /run `node scripts\/bump-version\.js` \(base `origin\/<default branch>`\)/);
  pin(APPROVAL, /changes only the version lines of the three manifests/);
  pin(APPROVAL, /push only when it exits 0/);
  pin(APPROVAL, /`git merge origin\/<default branch> --no-edit`; bump only after a clean merge/);
  pin(APPROVAL, /If the merge conflicts, run `git merge --abort` and send it back to the worker as in step 10/);
  pin(APPROVAL, /If the merge was clean but the checks fail after the push, just send it back to the worker; the pushed commits stay and are never force-pushed/);
  pin(APPROVAL, /A clean merge and this version-only commit are not reviewed again/);
  pin(APPROVAL, /The CI version check fails until this commit, which is expected/);
  pin(APPROVAL, /the question states that the version-only commit was not reviewed again and names the new version/);
});

test('T2 and the CI watcher call a failing version check before the bump expected', () => {
  pin(VERIFY, /a failing version check before the bump of step 5 is expected and is no failure of the task/);
  pin(WATCH, /a failing version check before the bump of step 5 is expected, not a task failure/);
});

test('the light path points to the same bump', () => {
  pin(LIGHT, /The version bump of step 5 applies to it unchanged/);
});

test('workers never bump the version', () => {
  pin(WORKER, /Never bump the version and never run `node scripts\/bump-version\.js`/);
  pin(WORKER, /the orchestrator does it once, right before the merge approval/);
  for (const f of ['agents/worker.md']) {
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /After the last commit of a shipped change, run `node scripts\/bump-version/);
  }
});

test('the bump command is not spelled out as a step anywhere else in skills or agents', () => {
  const hits = [];
  for (const d of ['skills', 'agents']) {
    const walk = p => fs.readdirSync(p, { withFileTypes: true }).forEach(e => {
      const f = `${p}/${e.name}`;
      if (e.isDirectory()) return walk(f);
      if (/run `node scripts\/bump-version\.js` \(base/.test(fs.readFileSync(f, 'utf8'))) hits.push(f);
    });
    walk(d);
  }
  assert.deepStrictEqual(hits, ['skills/build/references/verification.md']);
});

test('worker keeps the rule that tests never pin the version to one value', () => {
  assert.match(fs.readFileSync('agents/worker.md', 'utf8'), /never pins the current version to one value/);
});

test('mutation: each pinned phrase occurs exactly once in its section, and without it the same pin fails', () => {
  assert.ok(checkPinMutations(fs.readFileSync(__filename, 'utf8'), S) >= 10);
});
