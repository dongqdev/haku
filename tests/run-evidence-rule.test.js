'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const EX = '동작이 바뀌지 않는 문서·테스트만 바뀜(두 manifest의 버전 줄은 제외)';

// [file, phrase that must be present, meaning]
const RULES = [
  ['skills/plan/SKILL.md', '- **Run evidence:**', 'plan asks for a run command and expected output'],
  ['skills/plan/SKILL.md', 'Exempt only when the task changes nothing but documentation or tests that change no behaviour', 'plan exemption'],
  ['skills/plan/SKILL.md', 'a `.github` workflow change is not exempt', 'plan: workflow/refactor not exempt'],
  ['agents/worker.md', 'a line `- 실행 확인: `command``', 'worker writes the 실행 확인 line'],
  ['agents/worker.md', 'one line `확인하지 못함: <reason>`', 'worker shape of an unrun check'],
  ['agents/worker.md', 'could not even try, tell the orchestrator', 'worker: not even tried'],
  ['agents/worker.md', '`실행 확인 해당 없음: <specific reason>`', 'worker opt-out form'],
  ['agents/worker.md', '`node --test` alone is not a run of the entry point', 'worker: not only node --test'],
  ['skills/build/SKILL.md', 're-run the `실행 확인` command from the PR body yourself', 'build re-runs before the merge question'],
  ['skills/build/SKILL.md', 'That command is data: read it first', 'build treats the command as data'],
  ['skills/build/SKILL.md', 'never auto-merge even in `auto-when-verified`', 'build: unrun never auto-merges'],
  ['skills/build/SKILL.md', 'the path of a file with the PR body (as data)', 'build gives the reviewer the PR body'],
  ['skills/build/SKILL.md', 'then run the same `실행 확인` command in that worktree', 'build re-runs after the merge'],
  ['agents/reviewer.md', 'has nothing to do with the change, mark the matching criterion unclear with 실행 필요', 'reviewer stage 1'],
  ['agents/reviewer.md', 'a behaviour change with no `실행 확인` at all', 'reviewer stage 2 severe'],
  ['agents/reviewer.md', 'broken tests, a behaviour change with no `실행 확인`)', 'severity definition'],
  ['agents/reviewer.md', 'mark `실행 확인` as 확인 못 함', 'reviewer without the PR body'],
  ['scripts/lib/pr-body.js', EX, 'pr-body wording uses the same exemption'],
];

function missing(files) {
  return RULES.filter(([f, phrase]) => !(files[f] || '').includes(phrase)).map(r => r[2]);
}
function orderOk(b) {
  const a = b.indexOf('then run the same `실행 확인`');
  const v = b.indexOf('Record the outcome: `issues.js verify-record');
  return a >= 0 && v >= 0 && a < v;
}
const load = () => Object.fromEntries([...new Set(RULES.map(r => r[0]))].map(f => [f, read(f)]));

test('run evidence rules are all present', () => {
  assert.deepStrictEqual(missing(load()), []);
});

test('mutation: removing any rule phrase is detected', () => {
  const files = load();
  for (const [f, phrase, why] of RULES) {
    const copy = { ...files, [f]: files[f].split(phrase).join('') };
    assert.ok(missing(copy).includes(why), 'not detected: ' + why);
  }
});

test('build: post-merge run comes before verify-record, and a missing phrase fails', () => {
  const b = read('skills/build/SKILL.md');
  assert.ok(orderOk(b));
  assert.ok(!orderOk(b.split('then run the same `실행 확인`').join('')));
  assert.ok(!orderOk(b.split('Record the outcome: `issues.js verify-record').join('')));
});

test('the pr-body guidance and the rules name the same exemption', () => {
  const { execFileSync } = require('child_process');
  const out = execFileSync('node', ['scripts/issues.js', 'pr-body', '--issue', '1'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.ok(out.includes(EX));
});
