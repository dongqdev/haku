'use strict';

// Scenario: a hook makes every push fail. The worker is stuck on a local commit; what it can still do is write the
// pull request body with `pr-body` and check it with `pr-check --file`, which need neither a push nor GitHub.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createSandbox, startWorker, GH_SKIP } = require('./scenario-helpers');

const filled = body => body
  .split(/\r?\n/)
  .map(line => {
    if (line.startsWith('<!--')) return '이 항목에는 한글로 쓴 충분한 설명이 들어 있습니다.';
    // the skeleton's run-check item needs a command in code and an output block (the pr-check form check)
    if (/^- 실행 확인:\s*$/.test(line)) return '- 실행 확인: `node scripts/issues.js pr-state --issue 71`\n```\n{"state":"none"}\n```';
    return line;
  })
  .join('\n');

test('with a push-blocking hook the worker stops at a local commit and continues with pr-body and pr-check --file', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const hook = path.join(sb.repo, '.git', 'hooks', 'pre-push');
  fs.writeFileSync(hook, '#!/bin/sh\necho "push blocked by the scenario hook" >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);

  const w = startWorker(sb, 71, 'blocked push');
  sb.write(`${w.path}/change.txt`, 'change\n');
  const local = sb.commitAll(w.path, 'local commit');

  // the push fails, the commit stays local
  const push = sb.gitTry(w.path, 'push', 'origin', w.branch);
  assert.notStrictEqual(push.status, 0);
  assert.match(push.stderr, /push blocked by the scenario hook/);
  assert.strictEqual(sb.git(sb.repo, 'ls-remote', '--heads', 'origin', w.branch).trim(), '');
  assert.strictEqual(sb.git(w.path, 'rev-parse', 'HEAD').trim(), local);

  // haku still sees the worker and no pull request: pushing is not forbidden by pr-state, the hook is what stops it
  const list = sb.json(sb.cli('worker-list'));
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].branch, w.branch);
  const state = sb.cli('pr-state', '--issue', '71');
  assert.strictEqual(state.status, 0, state.output);
  assert.strictEqual(sb.json(state).state, 'none');

  // pr-body gives the skeleton with the closing line; the untouched skeleton is refused
  const skeleton = sb.cli('pr-body', '--issue', '71');
  assert.strictEqual(skeleton.status, 0, skeleton.output);
  assert.match(skeleton.stdout, /Closes #71/);
  const file = path.join(sb.root, 'pr71.md');
  fs.writeFileSync(file, skeleton.stdout);
  const callsBefore = sb.ghCalls().length;
  const bare = sb.cli('pr-check', '--issue', '71', '--file', file);
  assert.strictEqual(bare.status, 1, bare.output);
  assert.match(bare.stdout, /비어 있습니다/);

  // a filled body passes, and it is checked without asking GitHub anything
  fs.writeFileSync(file, filled(skeleton.stdout));
  const good = sb.cli('pr-check', '--issue', '71', '--file', file);
  assert.strictEqual(good.status, 0, good.output);
  assert.strictEqual(sb.ghCalls().length, callsBefore, 'pr-check --file must not call gh');

  // a body that closes another issue is caught
  fs.writeFileSync(file, filled(skeleton.stdout).replace('Closes #71', 'Closes #72'));
  assert.strictEqual(sb.cli('pr-check', '--issue', '71', '--file', file).status, 1);
});
