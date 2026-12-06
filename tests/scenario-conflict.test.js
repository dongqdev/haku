'use strict';

// Scenario: the default branch moved on and the worker's pull request conflicts. The worker merges the default
// branch into its branch, resolves the conflict and pushes; pr-state and the diff must then look normal. And a
// pull request that has been merged must stop a further push (pr-state exit 3).

const test = require('node:test');
const assert = require('node:assert');
const { createSandbox, startWorker, GH_SKIP } = require('./scenario-helpers');

test('a conflicted branch fixed by merging the default branch has a normal pr-state and diff', { skip: GH_SKIP }, t => {
  const sb = createSandbox({ repoFiles: { 'shared.txt': 'line one\nline two\n' } });
  t.after(sb.cleanup);
  const w = startWorker(sb, 41, 'conflict work');

  // the worker changes shared.txt and opens a pull request
  sb.write(`${w.path}/shared.txt`, 'line one\nworker version\n');
  sb.write(`${w.path}/worker.txt`, 'work\n');
  const first = sb.commitAll(w.path, 'worker change');
  sb.git(w.path, 'push', '-q', 'origin', w.branch);
  sb.setGh({ prs: [{ number: 7, state: 'OPEN', headRefName: w.branch, headRefOid: first, body: 'Closes #41', closes: [41] }] });

  // meanwhile main changes the same line
  sb.write(`${sb.repo}/shared.txt`, 'line one\nmain version\n');
  sb.write(`${sb.repo}/main-only.txt`, 'from main\n');
  sb.commitAll(sb.repo, 'main moves on');
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  sb.git(w.path, 'fetch', '-q', 'origin');

  // the merge conflicts, as the real situation did
  const merge = sb.gitTry(w.path, 'merge', 'origin/main', '--no-edit');
  assert.notStrictEqual(merge.status, 0, 'the merge should conflict');
  assert.match(sb.gitTry(w.path, 'status', '--porcelain').stdout, /^UU shared\.txt/m);

  // the worker resolves it and commits the merge
  sb.write(`${w.path}/shared.txt`, 'line one\nworker version and main version\n');
  const merged = sb.commitAll(w.path, 'Merge origin/main into the task branch');
  assert.strictEqual(sb.gitTry(w.path, 'merge-base', '--is-ancestor', 'origin/main', 'HEAD').status, 0);

  // before the push the pull request still shows the old head: pr-state says the local branch is ahead, and may be pushed
  const behind = sb.cli('pr-state', '--issue', '41');
  assert.strictEqual(behind.status, 0, behind.output);
  assert.strictEqual(sb.json(behind).matchesLocalTip, false);

  sb.git(w.path, 'push', '-q', 'origin', w.branch);
  sb.setGh({ prs: [{ number: 7, state: 'OPEN', headRefName: w.branch, headRefOid: merged, body: 'Closes #41', closes: [41] }] });

  const state = sb.cli('pr-state', '--issue', '41');
  assert.strictEqual(state.status, 0, state.output);
  const s = sb.json(state);
  assert.strictEqual(s.state, 'open');
  assert.strictEqual(s.safeToPush, true);
  assert.strictEqual(s.matchesLocalTip, true);

  // the diff against the default branch holds the worker's files only, not what main added
  const files = sb.git(w.path, 'diff', '--name-only', 'origin/main...HEAD').split('\n').filter(Boolean).sort();
  assert.deepStrictEqual(files, ['shared.txt', 'worker.txt']);
  assert.strictEqual(sb.git(w.path, 'status', '--porcelain').trim(), '');
  // and verify accepts the merged branch
  const v = sb.cli('verify', '--profile', 'unit', '--base', 'origin/main', '--cwd', w.path);
  assert.strictEqual(v.status, 0, v.output);
});

test('pr-state exits 3 for a merged pull request, 0 for an open one and for none', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const w = startWorker(sb, 42, 'merged work');
  sb.write(`${w.path}/done.txt`, 'done\n');
  const tip = sb.commitAll(w.path, 'finish');

  const none = sb.cli('pr-state', '--issue', '42');
  assert.strictEqual(none.status, 0, none.output);
  assert.strictEqual(sb.json(none).state, 'none');

  const pr = state => ({ number: 9, state, mergedAt: state === 'MERGED' ? '2026-01-02T00:00:00Z' : null, headRefName: w.branch, headRefOid: tip, body: 'Closes #42', closes: [42] });
  sb.setGh({ prs: [pr('OPEN')] });
  assert.strictEqual(sb.cli('pr-state', '--issue', '42').status, 0);

  sb.setGh({ prs: [pr('MERGED')] });
  const merged = sb.cli('pr-state', '--issue', '42');
  assert.strictEqual(merged.status, 3, merged.output);
  const s = sb.json(merged);
  assert.strictEqual(s.state, 'merged');
  assert.strictEqual(s.safeToPush, false);
  assert.strictEqual(s.number, 9);

  // a closed (unmerged) pull request is also a stop
  sb.setGh({ prs: [pr('CLOSED')] });
  assert.strictEqual(sb.cli('pr-state', '--issue', '42').status, 3);
});
