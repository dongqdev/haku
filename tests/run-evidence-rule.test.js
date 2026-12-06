'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

// Each rule: file, a phrase that must be present, and its meaning.
const RULES = [
  ['skills/plan/SKILL.md', '- **Run evidence:**', 'plan asks for a run command and expected output'],
  ['skills/plan/SKILL.md', 'exempt, because there is no behaviour to run', 'plan exempts docs/tests with a reason'],
  ['agents/worker.md', 'a line `- 실행 확인: `command``', 'worker writes the 실행 확인 line'],
  ['agents/worker.md', 'write "확인하지 못함"', 'worker admits an unrun check'],
  ['agents/worker.md', '`실행 확인 해당 없음: <specific reason>`', 'worker opt-out form'],
  ['skills/build/SKILL.md', 're-run the `실행 확인` command from the PR body yourself', 'build re-runs before the merge question'],
  ['skills/build/SKILL.md', 'then run the same `실행 확인` command in that worktree', 'build re-runs after the merge'],
  ['agents/reviewer.md', 'has nothing to do with the change, mark the matching criterion unclear with 실행 필요', 'reviewer stage 1'],
  ['agents/reviewer.md', 'a behaviour change with no `실행 확인` at all', 'reviewer stage 2 severe'],
  ['agents/reviewer.md', 'really changes only documentation or tests', 'reviewer judges the opt-out'],
];

test('run evidence rules are present', () => {
  for (const [f, phrase, why] of RULES) assert.ok(read(f).includes(phrase), why);
});

test('mutation: a copy without the rule line fails', () => {
  for (const [f, phrase] of RULES) {
    const mutated = read(f).split(phrase).join('');
    assert.ok(!mutated.includes(phrase));
    assert.notStrictEqual(mutated, read(f));
  }
});

test('build: post-merge run comes before verify-record', () => {
  const b = read('skills/build/SKILL.md');
  assert.ok(b.indexOf('then run the same `실행 확인`') < b.indexOf('Record the outcome: `issues.js verify-record'));
});

test('build: unrun check never claims completion', () => {
  const b = read('skills/build/SKILL.md');
  assert.ok(b.includes('"확인하지 못함" and do not claim it is ready'));
  assert.ok(b.includes('no completion is claimed'));
});
