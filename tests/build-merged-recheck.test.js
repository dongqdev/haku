'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const FILE = 'skills/build/SKILL.md';
const read = () => fs.readFileSync(path.join(__dirname, '..', FILE), 'utf8').replace(/\r\n/g, '\n');

const RULES = [
  ['after merging a pull request that changes check rules, tests or format checks', 'after-merge trigger'],
  ['recheck each other open task pull request in a temporary detached worktree in your scratchpad', 'after-merge: temporary detached worktree'],
  ['merge the default branch there, run `issues.js verify --profile <Verify-Profile> --base <default branch> --cwd <dir>`', 'after-merge: merge and verify args'],
  ['Nothing is committed or pushed on the task branch', 'after-merge: no commit on task branch'],
  ["send the result back to that pull request's worker, who merges the default branch as in step 10", 'after-merge: conflict goes back to worker'],
  ['check out its head (`origin/<task branch>`)', 'after-merge: ref to check out'],
  ['install dependencies as in the clean-worktree bullet above', 'after-merge: dependencies by reference'],
  ['after a conflict run `git merge --abort`, then `git worktree remove <dir>`', 'after-merge: abort before remove'],
  ['the question is withdrawn: it goes through step 5 again', 'after-merge: open question withdrawn'],
  ['the earlier yes does not carry over', 'after-merge: earlier yes not carried'],
  ['When another pull request was merged since this one was last verified', 'step 5 trigger'],
  ['(temporary detached worktree, no commit on the task branch)', 'step 5: same method'],
  ['put that result in the question as one line', 'step 5: one line in the question'],
];

const missing = text => RULES.filter(([p]) => !text.includes(p)).map(r => r[1]);

test('merged-recheck rule phrases are present in build SKILL.md', () => {
  assert.deepStrictEqual(missing(read()), []);
});

test('mutation: a copy with a phrase removed fails the matcher', () => {
  const text = read();
  for (const [phrase, why] of RULES) {
    assert.ok(missing(text.split(phrase).join('')).includes(why), 'not detected: ' + why);
  }
});
