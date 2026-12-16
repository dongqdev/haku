'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { overlapWarnings, publish } = require('../scripts/lib/publish');

const cli = path.join(__dirname, '..', 'scripts', 'issues.js');

const draft = (tasks) => ({
  assignee: 'a',
  story: { id: 's', title: 'S', verify: { kind: 'T3' } },
  milestones: [{ id: 'm', title: 'M', verify: { kind: 'T3' }, tasks: tasks.map(([scope, dependsOn], i) => ({
    id: `t${i}`, title: `T${i}`, acceptance: ['x'], scope, verify: { kind: 'T3' }, ...(dependsOn ? { dependsOn } : {})
  })) }]
});
const plugin = ['.claude-plugin/plugin.json', 'src/a.js'];
const plain = ['src/a.js'];
const count = (tasks, files = plain) => overlapWarnings(draft(tasks), files).length;

test('same concrete path in two unordered tasks warns, naming both tasks and the entry', () => {
  const w = overlapWarnings(draft([[['README.md', 'a.js']], [['README.md', 'b.js']]]), plain);
  assert.strictEqual(w.length, 1);
  assert.match(w[0], /tasks t0 and t1/);
  assert.ok(w[0].includes('README.md'));
});

test('glob overlap approximation: prefix folders, ** and concrete paths under a glob', () => {
  assert.strictEqual(count([[['src/**']], [['src/lib/a.js']]]), 1);
  assert.strictEqual(count([[['src/**']], [['src/lib/**']]]), 1);
  assert.strictEqual(count([[['src/']], [['src/a.js']]]), 1);
  assert.strictEqual(count([[['src/*.js']], [['src/a.js']]]), 1);
  assert.strictEqual(count([[['src/*.js']], [['src/a.css']]]), 0);
  assert.strictEqual(count([[['src/**']], [['test/**']]]), 0);
  assert.strictEqual(count([[['extension/**', 'test/**']], [['.github/workflows/**', 'package.json']]]), 0);
  assert.strictEqual(count([[['src/a.js']], [['src/b.js']]]), 0);
});

test('a folder entry overlaps a glob with a shorter literal prefix; backslash paths match', () => {
  assert.strictEqual(count([[['src/lib']], [['src/**/*.test.js']]]), 1);
  assert.strictEqual(count([[['src/lib/']], [['src/**/*.test.js']]]), 1);
  assert.strictEqual(count([[['extension/']], [['**/*.js']]]), 1);
  assert.strictEqual(count([[['docs/x']], [['src/**/*.js']]]), 0);
  assert.strictEqual(count([[['.\\src\\a.js']], [['src/a.js']]]), 1);
});

test('folder vs glob with a wildcard before the last segment; a file is not a folder', () => {
  assert.strictEqual(count([[['src/lib']], [['src/*/index.js']]]), 1);
  assert.strictEqual(count([[['src/lib']], [['src/{lib,util}/a.js']]]), 1);
  assert.strictEqual(count([[['src/lib']], [['src/?ib/a.js']]]), 1);
  assert.strictEqual(count([[['src/lib']], [['src/*.js']]]), 0);
  assert.strictEqual(count([[['README.md']], [['**/*.test.js']]]), 0);
  assert.strictEqual(count([[['src/a.css']], [['src/**/*.js']]]), 0);
  assert.strictEqual(count([[['src/a.js']], [['src/**/*.js']]]), 1);
});

test('a dotted or dot-led folder is still a folder when a glob lies under it', () => {
  assert.strictEqual(count([[['.github']], [['.github/workflows/**']]]), 1);
  assert.strictEqual(count([[['docs/v1.2']], [['docs/v1.2/*.md']]]), 1);
  assert.strictEqual(count([[['.claude-plugin']], [['.claude-plugin/**']]], plain), 1);
  assert.strictEqual(count([[['README.md']], [['**/*.test.js']]]), 0);
});

test('dependsOn orders a pair, directly or transitively, in either direction', () => {
  assert.strictEqual(count([[['a.js']], [['a.js'], ['t0']]]), 0);
  assert.strictEqual(count([[['a.js'], ['t1']], [['b.js']]]), 0);
  const chain = [[['a.js']], [['b.js'], ['t0']], [['a.js'], ['t1']]];
  assert.strictEqual(count(chain), 0);
  assert.strictEqual(count([[['a.js']], [['b.js']], [['a.js']]]), 1);
});

test('plugin repository: shared default entries do not overlap; other repository: README.md does', () => {
  const tasks = [[['README.md', 'README.en.md', '.claude-plugin/**', 'a.js']], [['README.md', 'README.en.md', '.claude-plugin/**', 'b.js']]];
  assert.strictEqual(count(tasks, plugin), 0);
  assert.ok(count(tasks, null) >= 1, 'unknown tree counts shared entries');
  assert.strictEqual(count(tasks, plain), 1);
  assert.ok(overlapWarnings(draft(tasks), plain)[0].includes('README.md'));
});

test('a lockfile overlap is called out as frequently conflicting', () => {
  const w = overlapWarnings(draft([[['package-lock.json']], [['package-lock.json', 'package.json']]]), plain);
  assert.match(w[0], /lockfile.*frequently conflicting/);
  assert.ok(!/lockfile/.test(overlapWarnings(draft([[['a.js']], [['a.js']]]), plain)[0]));
});

test('publish returns the overlap warning in the dry run and never blocks', () => {
  const r = publish(null, draft([[['a.js']], [['a.js']]]), { files: plain });
  assert.strictEqual(r.ok, true);
  assert.ok(r.warnings.some(x => /tasks t0 and t1/.test(x)));
});

function runCli(d) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haku-overlap-'));
  const file = path.join(dir, 'draft.json');
  fs.writeFileSync(file, JSON.stringify(d));
  const r = spawnSync(process.execPath, [cli, 'publish', file], { cwd: dir, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}

test('real CLI: unordered overlapping tasks warn; the same draft with dependsOn does not', () => {
  const warned = runCli(draft([[['src/app.js']], [['src/app.js']]]));
  assert.strictEqual(warned.status, 0, warned.stderr + warned.stdout);
  assert.match(warned.stdout, /tasks t0 and t1: scopes overlap \(src\/app\.js\)/);
  const ordered = runCli(draft([[['src/app.js']], [['src/app.js'], ['t0']]]));
  assert.strictEqual(ordered.status, 0, ordered.stderr + ordered.stdout);
  assert.ok(!/scopes overlap/.test(ordered.stdout));
});
