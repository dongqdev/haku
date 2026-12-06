'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

const RULES = [
  ['skills/plan/SKILL.md', '- **Light path:**', 'plan: light path rule'],
  ['skills/plan/SKILL.md', 'exactly one task, whose `kind` is `docs`, `chore` or `bug`, with a scope of at most 5 files and T1 verification', 'plan: conditions'],
  ['skills/plan/SKILL.md', 'does not meet all of these takes the normal path', 'plan: otherwise normal path'],
  ['skills/build/SKILL.md', '   - **Light path:**', 'build: light path procedure'],
  ['skills/build/SKILL.md', 'start no worker agent: you make the change yourself in that worktree', 'build: no worker agent'],
  ['skills/build/SKILL.md', 'under the existing skip rule of the review gate', 'build: reviewer skip is the existing rule'],
  ['skills/build/SKILL.md', 'a behaviour change still needs the reviewer and the run check', 'build: behaviour change keeps reviewer and run check'],
  ['skills/build/SKILL.md', '`pr-check`, `pr-config-changes`, the merge approval, the summary comment, `verify-record` and `worker-rm` apply unchanged', 'build: gates unchanged'],
  ['skills/build/SKILL.md', 'never bypasses the merge gate or the evidence requirement', 'build: safeguards not bypassed'],
  ['skills/build/SKILL.md', 'The push-blocking hook binds workers only, so you follow the rules of `agents/worker.md` yourself', 'build: orchestrator follows worker rules'],
  ['skills/build/SKILL.md', 'push only the work branch `task/N-slug` and only after `issues.js pr-state --issue N` exits 0', 'build: pr-state before push'],
  ['skills/build/SKILL.md', 'a glob such as `docs/**` is not light-path', 'build: glob scope is not light'],
  ['skills/build/SKILL.md', 'go back to the normal path', 'build: falls back when scope or kind changes'],
  ['skills/build/SKILL.md', 'you take the worker\'s place', 'build: orchestrator takes the worker place'],
  ['skills/plan/SKILL.md', 'a glob such as `docs/**` makes it a normal story', 'plan: concrete paths only'],
];

const missing = files => RULES.filter(([f, p]) => !(files[f] || '').includes(p)).map(r => r[2]);
const load = () => Object.fromEntries([...new Set(RULES.map(r => r[0]))].map(f => [f, read(f)]));

test('light path rules are all present', () => {
  assert.deepStrictEqual(missing(load()), []);
});

test('mutation: removing any light path phrase is detected', () => {
  const files = load();
  for (const [f, phrase, why] of RULES) {
    const copy = { ...files, [f]: files[f].split(phrase).join('') };
    assert.ok(missing(copy).includes(why), 'not detected: ' + why);
  }
});
