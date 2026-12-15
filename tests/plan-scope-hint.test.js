'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const FILE = 'skills/plan/SKILL.md';
const read = () => fs.readFileSync(path.join(__dirname, '..', FILE), 'utf8').replace(/\r\n/g, '\n');

const RULES = [
  ['first check whether the local default branch is behind the remote', 'hint: check local branch behind remote'],
  ['`git fetch origin <default branch>:<default branch>`', 'hint: fetch command'],
  ['and run the validation again', 'hint: validate again'],
];

const missing = text => RULES.filter(([p]) => !text.includes(p)).map(r => r[1]);

test('scope-path warning hint phrases are present in plan SKILL.md', () => {
  assert.deepStrictEqual(missing(read()), []);
});

test('mutation: a copy with a phrase removed fails the matcher', () => {
  const text = read();
  for (const [phrase, why] of RULES) {
    assert.ok(missing(text.split(phrase).join('')).includes(why), 'not detected: ' + why);
  }
});
