'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { createSandbox, GH_SKIP, sec, pin, checkPinMutations } = require('./scenario-helpers');
const { failBeforeFixWarnings } = require('../scripts/lib/pr-body');

// A defect fix must show that its new tests fail on the code before the fix (FAIL_TO_PASS); the reproduction
// test is never deleted as a temporary artifact.
const S = {
  WORKER: sec('agents/worker.md', /^ {3}- \*\*Fail before the fix:\*\*/, /^ {3}- \*\*Blocked push or PR:\*\*/),
  BUILD: sec('skills/build/references/verification.md', /^ {3}- \*\*Fail before the fix:\*\*/, /^ {3}- \*\*When the run check failed:\*\*/)
};

const { WORKER, BUILD } = S;

test('worker rule: fail before the fix', () => {
  pin(WORKER, /for a defect fix \(a task of kind bug, or the fix of a review finding\)/);
  pin(WORKER, /temporary worktree where the test files are the new ones but the target source is reverted to the commit before the fix/);
  pin(WORKER, /`- 고치기 전 실패:` line in the PR body's `## 테스트` with the command and the failing test names/);
  pin(WORKER, /run `pr-check` with `--kind bug`/);
  pin(WORKER, /reverted to the commit before the fix; they must fail/);
  pin(WORKER, /Use `git worktree add --detach <dir> <commit before the fix>` \(<dir>: a new scratchpad folder\): never revert source in the task worktree, no stash or checkout there, never commit from the temporary one/);
  pin(WORKER, /Copy only the new test files in, run nothing destructive, push nothing/);
  pin(WORKER, /undo what you copied \(`git -C <dir> checkout -- <files>`, delete added ones\), then remove only that worktree with `git worktree remove <dir>` without `--force`/);
  pin(WORKER, /the test misses the defect: fix the test/);
  pin(WORKER, /Never delete the reproduction test as a temporary artifact/);
});

test('build rule: the orchestrator checks the line', () => {
  pin(BUILD, /look for the `고치기 전 실패:` line in the `## 테스트` of the body/);
  pin(BUILD, /send it back to the worker or check it the same way yourself/);
  pin(BUILD, /it only warns when the PR body of a kind bug task lacks the line, never blocks/);
  pin(BUILD, /run in a clean temporary worktree as in step 6 \(`git worktree add --detach <dir in your scratchpad> <commit before the fix>`, copy only the new test files in, nothing destructive, no push, no commit, undo the copied files there first, then remove it with `git worktree remove <dir>` without `--force`\)/);
  pin(BUILD, /runs with `--file` \(plus `--pr` for the label\)/);
  pin(BUILD, /`--kind bug` states the kind offline, and with `--pr` and no `--kind` it reads the issue's `kind:` label through gh/);
});

test('every pin is exactly once in its section and fails without the phrase', () => {
  const n = checkPinMutations(fs.readFileSync(__filename, 'utf8'), S);
  assert.ok(n >= 13);
});

const bodyWith = extra => {
  const sections = ['요약', '이유', '변경 내용', '테스트', '위험과 영향']
    .map(n => `## ${n}\n이 항목에는 한글로 쓴 충분한 설명이 들어 있습니다.\n${n === '테스트' ? `- 실행 확인: \`node a.js\`\n\`\`\`\nok 1\n\`\`\`\n${extra}` : ''}`).join('\n');
  return `${sections}\n## 닫히는 이슈\nCloses #7\n`;
};
const LINE = '- 고치기 전 실패: `node --test tests/a.test.js` -> not ok 1 - a catches the bug\n';

test('failBeforeFixWarnings: missing, empty, in a code block or outside 테스트 all warn; a real line does not', () => {
  assert.strictEqual(failBeforeFixWarnings(bodyWith('')).length, 1);
  assert.strictEqual(failBeforeFixWarnings(bodyWith('- 고치기 전 실패:\n')).length, 1);
  assert.strictEqual(failBeforeFixWarnings(bodyWith(`\`\`\`\n${LINE}\`\`\`\n`)).length, 1);
  assert.strictEqual(failBeforeFixWarnings(`${bodyWith('')}${LINE}`).length, 1);
  assert.deepStrictEqual(failBeforeFixWarnings(bodyWith(LINE)), []);
});

// The fake gh is an sh wrapper that Windows cannot start (see GH_SKIP in scenario-helpers.js), so a test that needs gh
// to answer is skipped there, as the scenario-*.test.js files do; the offline --kind test below runs everywhere.
const withSandbox = fn => {
  const sb = createSandbox();
  try {
    const issue = kind => ({ title: 't', body: 'b', state: 'OPEN', labels: ['haku', 'type:task', ...(kind ? [`kind:${kind}`] : [])] });
    sb.setGh({ issues: { 7: issue('bug'), 8: issue('dev') } });
    const file = path.join(sb.root, 'body.md');
    const check = (n, body, ...more) => {
      fs.writeFileSync(file, body.replace('#7', `#${n}`));
      return sb.cli('pr-check', '--issue', String(n), '--file', file, ...more);
    };
    fn(sb, check);
  } finally {
    sb.cleanup();
  }
};

test('real CLI: --kind bug warns offline (no gh call); no flag means no gh call and no warning', () => withSandbox((sb, check) => {
  const before = sb.ghCalls().length;
  const without = check(7, bodyWith(''), '--kind', 'bug');
  assert.strictEqual(without.status, 0, without.output);
  assert.match(without.stdout, /경고: .*고치기 전 실패:/, without.output);
  const withLine = check(7, bodyWith(LINE), '--kind', 'bug');
  assert.strictEqual(withLine.status, 0, withLine.output);
  assert.doesNotMatch(withLine.stdout, /경고/, withLine.output);
  const dev = check(8, bodyWith(''), '--kind', 'dev');
  assert.doesNotMatch(dev.stdout, /경고/, dev.output);
  const bare = check(7, bodyWith(''));
  assert.strictEqual(bare.status, 0, bare.output);
  assert.doesNotMatch(bare.stdout, /경고/, bare.output);
  assert.strictEqual(sb.ghCalls().length, before, '--file must not call gh');

  const bad = check(7, bodyWith(''), '--kind', 'bogus');
  assert.strictEqual(bad.status, 1, bad.output);
  assert.match(bad.stderr, /--kind must be one of/, bad.output);
}));

test('real CLI: with --pr and no --kind the label is read through gh', { skip: GH_SKIP }, () => withSandbox((sb, check) => {
  sb.setGh({ prs: [{ number: 5, state: 'OPEN', closes: [7] }] });
  const before = sb.ghCalls().length;
  const viaPr = check(7, bodyWith(''), '--pr', '5');
  assert.match(viaPr.stdout, /경고: kind:bug 작업인데 .*고치기 전 실패:/, viaPr.output);
  assert.ok(sb.ghCalls().length > before, 'the label is read through gh');
  const viaPrDev = check(8, bodyWith(''), '--pr', '5');
  assert.doesNotMatch(viaPrDev.stdout, /경고: .*고치기 전/, viaPrDev.output);

  // a failed lookup (no such issue) is a skip warning, not a failure and not the missing-line warning
  const lost = check(99, bodyWith(''), '--pr', '5');
  assert.match(lost.stdout, /경고: 이슈 #99의 kind를 읽지 못해 "고치기 전 실패:" 점검을 건너뜁니다/, lost.output);
  assert.doesNotMatch(lost.stdout, /kind:bug 작업인데/, lost.output);
}));
