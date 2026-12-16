'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const FILE = 'skills/plan/SKILL.md';
const read = () => fs.readFileSync(path.join(__dirname, '..', FILE), 'utf8').replace(/\r\n/g, '\n');

const RULES = [
  ['**Existing commands behind acceptance:**', 'existing-command bullet heading'],
  ['states the exit code, output or behaviour of an existing command in the repository', 'trigger: criterion states command behaviour'],
  ['read the command and its code first', 'read the command and code first'],
  ['write what was confirmed into the task body in one line', 'record one line in the task body'],
  ['only inside a temporary scratch folder or worktree, never in the user\'s main checkout', 'run only in scratch or worktree'],
  ['never when it is destructive, a remote write, a push or a delete (confirm those by reading the code)', 'no run when destructive, remote write, push or delete'],
  ['when in doubt, read the code instead of running', 'doubt means read'],
  ['If it cannot be confirmed, keep the `[확인 필요]` marker on that criterion', 'keep the marker when unconfirmed'],
];

const missing = text => RULES.filter(([p]) => !text.includes(p)).map(r => r[1]);

test('existing-command confirmation phrases are present in plan SKILL.md', () => {
  assert.deepStrictEqual(missing(read()), []);
});

test('the outside-facts bullet is still present', () => {
  assert.ok(read().includes('**Outside facts behind acceptance:**'));
});

test('mutation: a copy with a phrase removed fails the matcher', () => {
  const text = read();
  for (const [phrase, why] of RULES) {
    assert.ok(missing(text.split(phrase).join('')).includes(why), 'not detected: ' + why);
  }
});
