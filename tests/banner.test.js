'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// Every skill runs scripts/banner.js and prints the output inside a code block (outside one the phone app collapses whitespace and drops backslashes).
const LABELS = { setup: 'SETUP', sniff: 'SNIFF', plan: 'PLAN', build: 'BUILD', retro: 'RETRO', status: 'STATUS', triage: 'TRIAGE' };
const SENTENCE = 'inside a ```text code block';
const TAGLINE = '`haku - Harness Assistant Keeping Users in the loop`';
const skillText = name => fs.readFileSync(path.join(__dirname, '..', 'skills', name, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
const bannerProblems = (text, name) => {
  const problems = [];
  const sec = text.match(/^## Banner\n([\s\S]*?)(?=^## )/m);
  if (!sec) return ['banner section missing'];
  const call = 'node "${CLAUDE_PLUGIN_ROOT}/scripts/banner.js" "' + LABELS[name] + '"';
  if (!sec[1].includes(call)) problems.push('banner.js call with the right label missing');
  if (!sec[1].includes(SENTENCE)) problems.push('sentence about the code block missing');
  if (!sec[1].includes('`haku ' + name + '`')) problems.push('fallback line missing');
  if (name === 'setup' && !sec[1].includes(TAGLINE)) problems.push('tagline missing');
  if (name === 'setup' && !sec[1].includes('always print the plain line ' + TAGLINE + ' after the art, or after the fallback line when banner.js failed')) problems.push('tagline sentence missing');
  return problems;
};

test('all seven skills have a Banner section that runs banner.js with the right label', () => {
  for (const name of Object.keys(LABELS)) assert.deepStrictEqual(bannerProblems(skillText(name), name), [], name);
});

// A plain line may wrap on a phone without harm, but keep it short. Emoji count as 2 columns.
const MAX_COLUMNS = 56;
const columns = line => [...line].reduce((n, ch) => n + (ch.codePointAt(0) > 0xFFFF ? 2 : 1), 0);

test(`the setup tagline line fits ${MAX_COLUMNS} columns (emoji count 2)`, () => {
  const line = TAGLINE.replaceAll('`', '');
  assert.ok(skillText('setup').includes(line));
  assert.ok(columns(line) <= MAX_COLUMNS, columns(line) + ' columns');
});

test('mutation: a setup skill without the tagline sentence fails the banner check', () => {
  const text = skillText('setup');
  const broken = text.replace('always print the plain line', 'print the plain line');
  assert.notStrictEqual(broken, text);
  assert.ok(bannerProblems(broken, 'setup').length > 0);
});

test('the Banner section sits before the first numbered or procedure step', () => {
  for (const name of Object.keys(LABELS)) {
    const text = skillText(name);
    const first = text.search(/^## (\d|Procedure|Loop)/m);
    assert.ok(text.indexOf('## Banner') > 0 && text.indexOf('## Banner') < first, name);
  }
});

test('plan and build no longer carry pasted art', () => {
  for (const name of ['plan', 'build']) {
    const text = skillText(name);
    assert.doesNotMatch(text, /^ {16}\|/m, name);
    assert.ok(!text.includes('( o_o  )_'), name);
    assert.ok(!text.includes('> ^ <'), name);
    assert.ok(!text.includes('## Verdict and merge art'), name);
  }
});

test('mutation: a plan skill without the code-block sentence fails the banner check', () => {
  const text = skillText('plan');
  const broken = text.replace(SENTENCE, 'somewhere');
  assert.notStrictEqual(broken, text);
  assert.ok(bannerProblems(broken, 'plan').length > 0);
  assert.ok(bannerProblems(text.replace('"PLAN"', '"START PLAN"'), 'plan').length > 0);
});

test('the worker prints a one-line PR banner', () => {
  const worker = fs.readFileSync(path.join(__dirname, '..', 'agents', 'worker.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(worker.includes('`haku PR ready #N`'));
  assert.ok(!worker.includes('( o w o )'));
});

test('no ASCII face is left in any skill or the worker', () => {
  for (const f of [...Object.keys(LABELS).map(n => 'skills/' + n + '/SKILL.md'), 'agents/worker.md']) {
    assert.ok(!fs.readFileSync(path.join(__dirname, '..', f), 'utf8').includes('( o w o )'), f);
  }
});

test('the reviewer verdict lines start with the verdict word', () => {
  const reviewer = fs.readFileSync(path.join(__dirname, '..', 'agents', 'reviewer.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(reviewer.includes('`LGTM - 심각 0') && reviewer.includes('`NACK - 심각'));
});

// The dog emoji is built from its code point so that this file does not hold it itself.
const DOG_EMOJI = String.fromCodePoint(0x1F436);
const SCANNED = ['skills', 'agents', 'scripts', 'tests'];
const REPO = path.join(__dirname, '..');
// Only tracked files: a stray local file must not fail here while CI passes. Throws when git cannot answer.
// A tracked file that was deleted in the working tree has no content to scan.
function trackedFiles(root, dirs, command = 'git') {
  const r = spawnSync(command, ['ls-files', '-z', '--', ...dirs], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.error || r.status !== 0) throw new Error(`git ls-files failed: ${r.error ? r.error.message : r.stderr.trim()}`);
  return r.stdout.split('\0').filter(f => f && fs.existsSync(path.join(root, f)));
}
const readRepo = f => fs.readFileSync(path.join(REPO, f), 'utf8');
const dogFiles = (files, read) => files.filter(f => read(f).includes(DOG_EMOJI));

test('no dog emoji is left in skills, agents, scripts or tests', () => {
  const files = trackedFiles(REPO, SCANNED);
  for (const f of ['skills/setup/SKILL.md', 'agents/worker.md', 'scripts/lib/version-check.js', 'tests/banner.test.js']) {
    assert.ok(files.includes(f), f);
  }
  assert.deepStrictEqual(dogFiles(files, readRepo), []);
});

test('mutation: a copy of a file with the dog emoji is reported by the scan', () => {
  const read = f => readRepo(f) + (f === 'agents/worker.md' ? DOG_EMOJI : '');
  assert.deepStrictEqual(dogFiles(['agents/reviewer.md', 'agents/worker.md'], read), ['agents/worker.md']);
});

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eh-dog-'));
const put = (root, f, text) => {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  fs.writeFileSync(path.join(root, f), text);
};

test('mutation: in a git repository a tracked file with the dog emoji is reported, an untracked one is not', () => {
  const repo = tempDir();
  const run = (...args) => assert.strictEqual(spawnSync('git', args, { cwd: repo }).status, 0, args.join(' '));
  run('init', '-q');
  put(repo, 'skills/tracked.md', DOG_EMOJI);
  put(repo, 'skills/clean.md', 'clean');
  put(repo, 'skills/gone.md', 'gone');
  run('add', '-A');
  fs.rmSync(path.join(repo, 'skills/gone.md'));
  put(repo, 'skills/untracked.md', DOG_EMOJI);
  const files = trackedFiles(repo, SCANNED);
  assert.deepStrictEqual(files.sort(), ['skills/clean.md', 'skills/tracked.md']);
  assert.deepStrictEqual(dogFiles(files, f => fs.readFileSync(path.join(repo, f), 'utf8')), ['skills/tracked.md']);
});

test('the dog emoji scan fails when git cannot be used', () => {
  const broken = tempDir();
  put(broken, '.git', 'not a git directory');
  assert.throws(() => trackedFiles(broken, SCANNED), /git ls-files failed/);
  assert.throws(() => trackedFiles(REPO, SCANNED, path.join(broken, 'no-such-git')), /git ls-files failed/);
});
