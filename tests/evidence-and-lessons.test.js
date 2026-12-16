'use strict';

const test = require('node:test');
const assert = require('node:assert');

// Key phrases of the build skill, the worker agent and the retro skill: pin(SECTION, /phrase/) checks one phrase inside
// the section of the file where the rule lives. The last test of the file reads this file's own pin() calls and proves
// each fails on a copy of the file without its phrase.
const fs = require('fs');
const { readDoc, sec, pin, checkPinMutations } = require('./scenario-helpers');

const read = readDoc;
const S = {
  EVID: sec('skills/build/SKILL.md', /^## Evidence for every claim of completion/),
  WORKER_FINISH: sec('agents/worker.md', /^7\. Finish with a summary/, /^Right before the URL/),
  LESSON: sec('skills/retro/SKILL.md', /^## 2\. Sort/)
};
const { EVID: EVID_SEC, WORKER_FINISH, LESSON } = S;
const BUILD = read('skills/build/SKILL.md');
const EVID = EVID_SEC.text();

test('build: evidence section exists before Never', () => {
  const a = BUILD.indexOf('## Evidence for every claim of completion\n');
  const b = BUILD.indexOf('## Never\n');
  assert.ok(a >= 0 && b >= 0 && a < b);
});

test('build: evidence section is short', () => {
  assert.ok(EVID.trim().split('\n').length < 12);
});

test('build: a claim of completion names its evidence in the same message', () => {
  pin(EVID_SEC, /names its evidence in the same message/);
  pin(EVID_SEC, /the command that was run and its result/);
  pin(EVID_SEC, /check list and the verification record/);
  pin(EVID_SEC, /ready to merge, verified, CI passed/);
});

test('build: an impression is never evidence', () => {
  pin(EVID_SEC, /An impression is never evidence/);
});

test('build: missing evidence says the Korean fallback and does not claim completion', () => {
  pin(EVID_SEC, /missing or could not be read, the message says "확인하지 못함" and does not claim completion/);
});

test('build: the rule also applies when reporting to another session', () => {
  pin(EVID_SEC, /same applies when reporting to another session/);
});

test('worker: a passed-tests claim needs the real command and its output', () => {
  pin(WORKER_FINISH, /statement that tests passed must come with the real command and its output in the report/);
  pin(WORKER_FINISH, /the last lines are enough/);
  pin(WORKER_FINISH, /"tests pass" alone is not accepted/);
  pin(WORKER_FINISH, /each acceptance criterion as met or unmet with evidence/);
});

test('retro: lesson criteria sit in the Sort step and buckets stay', () => {
  pin(LESSON, /### Lesson criteria/);
  pin(LESSON, /\*\*Personal preference\*\*/);
  pin(LESSON, /\*\*Immediate fix\*\*/);
  pin(LESSON, /\*\*Rule candidate\*\*/);
});

test('retro: kept only if all four criteria hold', () => {
  pin(LESSON, /is kept only if all four hold/);
});

test('retro: criterion a, not obvious', () => {
  pin(LESSON, /- \(a\) Not obvious: it took something to learn/);
});

test('retro: criterion b, six months', () => {
  pin(LESSON, /- \(b\) It would help someone who hits the same problem in six months/);
});

test('retro: criterion c, about haku and not a personal preference', () => {
  pin(LESSON, /- \(c\) It is about haku itself, not a personal preference of the user/);
});

test('retro: criterion d, not already written', () => {
  pin(LESSON, /- \(d\) It is not already written in a skill, an agent file or the README/);
});

test('retro: each proposal says in one line why it passes the four', () => {
  pin(LESSON, /Each proposal states in one line why it passes the four/);
});

test('retro: failing items go to a dropped list shown with the proposals', () => {
  pin(LESSON, /An item that fails any of them is not proposed/);
  pin(LESSON, /separate short "dropped" list with the criterion it failed/);
  pin(LESSON, /Show the dropped list to the user together with the proposals/);
});

test('mutation: each pinned phrase occurs exactly once in its section of the real file, and without it the same pin fails', () => {
  const source = fs.readFileSync(__filename, 'utf8');
  assert.ok(checkPinMutations(source, { EVID_SEC, WORKER_FINISH, LESSON }) >= 20);
});
