'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { render, STAGES } = require('../scripts/banner.js');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'banner.js');
const run = args => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

// The full picture of every stage, written out character by character.
const GOLDEN = {
  SETUP: [' /\\_/\\', '( o.o )   [SETUP]', ' > ^ <    준비할게요'],
  SNIFF: [' /\\_/\\', '( o.O )   [SNIFF]', ' > ^ <    킁킁, 알아볼게요'],
  PLAN: [' /\\_/\\', '( o.o )   [PLAN]', ' > ^ <    계획 세울게요!'],
  BUILD: [' /\\_/\\', '( >.< )   [BUILD]', ' > ^ <    만들어 볼게요!'],
  RETRO: [' /\\_/\\', '( -.- )   [RETRO]', ' > ^ <    돌아볼까요'],
  STATUS: [' /\\_/\\', '( o.o )   [STATUS]', ' > ^ <    지금 상태예요'],
  TRIAGE: [' /\\_/\\', '( @.@ )   [TRIAGE]', ' > ^ <    정리해 볼게요'],
  LGTM: [' /\\_/\\', '( ^.^ )   [LGTM]', ' > ^ <    통과예요!'],
  NACK: [' /\\_/\\', '( T.T )   [NACK]', ' > ^ <    고쳐야 해요'],
  MERGED: [' /\\_/\\', '( ^o^ )   [MERGED]', ' > ^ <    합쳤어요!'],
};
const goldenText = stage => GOLDEN[stage].join('\n') + '\n';

// Returns a list of layout problems: the label and the message must start in column 10 (0-based).
function layoutProblems(text) {
  const problems = [];
  if (!text.endsWith('\n') || text.endsWith('\n\n')) problems.push('exactly one final LF');
  if (text.includes('\r')) problems.push('CR found');
  const lines = text.replace(/\n$/, '').split('\n');
  if (lines.length !== 3) return problems.concat('line count ' + lines.length);
  if (lines.some(line => /\s$/.test(line))) problems.push('trailing space');
  if (lines[1].indexOf('[') !== 10) problems.push('label column ' + lines[1].indexOf('['));
  if (!/^ > \^ < {4}\S/.test(lines[2])) problems.push('message column');
  return problems;
}

test('the stage table holds exactly the ten stages', () => {
  assert.deepStrictEqual(Object.keys(STAGES), Object.keys(GOLDEN));
});

for (const stage of Object.keys(GOLDEN)) {
  test('render and CLI print the exact picture for ' + stage, () => {
    assert.strictEqual(render(stage), goldenText(stage));
    const r = run([stage]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stderr, '');
    assert.strictEqual(r.stdout, goldenText(stage));
  });

  test('label and message are aligned for ' + stage, () => {
    assert.deepStrictEqual(layoutProblems(render(stage)), []);
  });
}

test('mutation: a shifted message, a shifted label, a trailing space or a lost final LF fails the layout check', () => {
  const good = render('PLAN');
  for (const broken of [
    good.replace('<    ', '<   '),
    good.replace(')   [', ')  ['),
    good.replace(']\n', '] \n'),
    good.slice(0, -1),
  ]) {
    assert.notStrictEqual(broken, good);
    assert.ok(layoutProblems(broken).length > 0, JSON.stringify(broken));
  }
});

const BAD = [
  [],
  [''],
  ['START PLAN'],
  ['BUILD START'],
  ['LGTM!!!'],
  ['MERGED!'],
  ['plan'],
  [' PLAN'],
  ['constructor'],
  ['__proto__'],
  ['--shape'],
  ['--shape', 'A'],
  ['PLAN', '--shape', 'A'],
  ['PLAN', 'extra'],
  ['PLAN', 'PLAN'],
];

test('CLI rejects everything but one of the ten stages with a short English message and exit 1', () => {
  for (const args of BAD) {
    const r = run(args);
    assert.strictEqual(r.status, 1, JSON.stringify(args));
    assert.strictEqual(r.stdout, '', JSON.stringify(args));
    assert.match(r.stderr, /^Error: [\x20-\x7e]{1,150}\n$/, JSON.stringify(args));
  }
});

test('render throws for an unknown stage', () => {
  for (const stage of [undefined, '', 'START PLAN', 'toString']) {
    assert.throws(() => render(stage), /Unknown stage/, String(stage));
  }
});

test('requiring the script prints nothing', () => {
  const r = spawnSync(process.execPath, ['-e', 'require(process.argv[1])', SCRIPT], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout + r.stderr, '');
});
