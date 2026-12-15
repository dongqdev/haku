'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const FILE = 'skills/plan/SKILL.md';
const read = () => fs.readFileSync(path.join(__dirname, '..', FILE), 'utf8').replace(/\r\n/g, '\n');

const RULES = [
  ['`git ls-tree origin/<default branch> -- <path>` after the fetch', 'hint: how to check the path'],
  ['the check reads `origin/<default branch>`', 'hint: what the check reads'],
  ['so first run `git fetch origin` and run the validation again', 'hint: fetch and validate again'],
  ['do not move the local default branch for this', 'hint: local branch stays'],
];

const missing = text => RULES.filter(([p]) => !text.includes(p)).map(r => r[1]);

test('scope-path warning hint phrases are present in plan SKILL.md', () => {
  assert.deepStrictEqual(missing(read()), []);
});

test('the old advice (fetch into the local default branch) is not in the file', () => {
  assert.ok(!read().includes('git fetch origin <default branch>:<default branch>'));
});

test('mutation: a copy with a phrase removed fails the matcher', () => {
  const text = read();
  for (const [phrase, why] of RULES) {
    assert.ok(missing(text.split(phrase).join('')).includes(why), 'not detected: ' + why);
  }
});
