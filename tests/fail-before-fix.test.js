'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { createSandbox, sec, pin, checkPinMutations } = require('./scenario-helpers');
const { failBeforeFixWarnings } = require('../scripts/lib/pr-body');

// A defect fix must show that its new tests fail on the code before the fix (FAIL_TO_PASS); the reproduction
// test is never deleted as a temporary artifact.
const S = {
  WORKER: sec('agents/worker.md', /^ {3}- \*\*Fail before the fix:\*\*/, /^ {3}- \*\*Blocked push or PR:\*\*/),
  BUILD: sec('skills/build/SKILL.md', /^ {3}- \*\*Fail before the fix:\*\*/, /^ {3}- \*\*Check-weakening files:\*\*/)
};

const { WORKER, BUILD } = S;

test('worker rule: fail before the fix', () => {
  pin(WORKER, /for a defect fix \(a task of kind bug, or the fix of a review finding\)/);
  pin(WORKER, /temporary worktree where the test files are the new ones but the target source is reverted to the commit before the fix/);
  pin(WORKER, /`- 고치기 전 실패:` line in the PR body's `## 테스트` with the command and the result \(the names of the failing tests\)/);
  pin(WORKER, /the test does not catch the defect: fix the test/);
  pin(WORKER, /Never delete the reproduction test as a temporary artifact/);
});

test('build rule: the orchestrator checks the line', () => {
  pin(BUILD, /look for the `고치기 전 실패:` line in the `## 테스트` of the body/);
  pin(BUILD, /send it back to the worker or check it the same way yourself/);
  pin(BUILD, /`pr-check` only warns when the PR body of a kind bug task lacks the line; it never blocks/);
});

test('every pin is exactly once in its section and fails without the phrase', () => {
  const n = checkPinMutations(fs.readFileSync(__filename, 'utf8'), S);
  assert.ok(n >= 8);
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

test('real CLI: pr-check warns for a kind bug task without the line, not with it, not for other kinds', () => {
  const sb = createSandbox();
  try {
    const issue = kind => ({ title: 't', body: 'b', state: 'OPEN', labels: ['haku', 'type:task', ...(kind ? [`kind:${kind}`] : [])] });
    sb.setGh({ issues: { 7: issue('bug'), 8: issue('dev') } });
    const file = path.join(sb.root, 'body.md');
    const check = (n, body) => {
      fs.writeFileSync(file, body.replace('#7', `#${n}`));
      return sb.cli('pr-check', '--issue', String(n), '--file', file);
    };

    const without = check(7, bodyWith(''));
    assert.strictEqual(without.status, 0, without.output);
    assert.match(without.stdout, /PR 점검 통과/);
    assert.match(without.stdout, /경고: .*고치기 전 실패:/);

    const withLine = check(7, bodyWith(LINE));
    assert.strictEqual(withLine.status, 0, withLine.output);
    assert.doesNotMatch(withLine.stdout, /경고/);

    const other = check(8, bodyWith(''));
    assert.strictEqual(other.status, 0, other.output);
    assert.doesNotMatch(other.stdout, /경고/);

    fs.writeFileSync(file, bodyWith(''));
    const json = JSON.parse(sb.cli('pr-check', '--issue', '7', '--file', file, '--json').stdout);
    assert.strictEqual(json.ok, true);
    assert.strictEqual(json.warnings.length, 1);
  } finally {
    sb.cleanup();
  }
});
