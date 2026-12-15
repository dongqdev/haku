'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const FILE = 'skills/build/SKILL.md';
const read = () => fs.readFileSync(path.join(__dirname, '..', FILE), 'utf8').replace(/\r\n/g, '\n');

const RULES = [
  ['after merging a pull request that changes check rules, tests or format checks', 'after-merge trigger'],
  ['merge the default branch into each other open task pull request (in its worktree)', 'after-merge: merge into other open PRs'],
  ['run `issues.js verify` again there and read the result', 'after-merge: verify again'],
  ["send it back to that pull request's worker", 'after-merge: send failure back'],
  ['When another pull request was merged since this one was last verified', 'step 5 trigger'],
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
