'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { defaultScopeWarnings, publish } = require('../scripts/lib/publish');

const draft = scopes => ({
  assignee: 'a',
  story: { id: 's', title: 'S', verify: { kind: 'T3' } },
  milestones: [{ id: 'm', title: 'M', verify: { kind: 'T3' }, tasks: scopes.map((scope, i) => ({
    id: `t${i}`, title: `T${i}`, acceptance: ['x'], scope, verify: { kind: 'T3' }
  })) }]
});

test('shipped-behaviour task without README and manifest entries gets a warning', () => {
  const w = defaultScopeWarnings(draft([['skills/plan/SKILL.md']]));
  assert.strictEqual(w.length, 1);
  assert.match(w[0], /task t0/);
  assert.match(w[0], /README\.md, README\.en\.md, \.claude-plugin\/plugin\.json/);
});

test('no warning with the shared entries, wildcards that cover them, or for docs/tests-only tasks', () => {
  assert.deepStrictEqual(defaultScopeWarnings(draft([['scripts/**', 'README.md', 'README.en.md', '.claude-plugin/**']])), []);
  assert.deepStrictEqual(defaultScopeWarnings(draft([['docs/**'], ['tests/a.test.js']])), []);
  assert.strictEqual(defaultScopeWarnings(draft([['agents/worker.md', 'README.md']]))[0].includes('README.md,'), false);
});

test('publish returns the warnings without failing the dry run', () => {
  const r = publish(null, draft([['scripts/x.js']]));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.warnings.length, 1);
});

const { missingPathWarnings } = require('../scripts/lib/publish');
const tree = ['vite.config.mjs', 'src/app.js', 'src/lib/util.js', 'README.md'];

test('a concrete scope path missing on the default branch warns and suggests the other extension', () => {
  const w = missingPathWarnings(draft([['vite.config.js', 'src/app.js']]), tree);
  assert.strictEqual(w.length, 1);
  assert.match(w[0], /task t0.*vite\.config\.js.*did you mean vite\.config\.mjs/);
});

test('wildcards, folders, existing files and newFiles are not warned about; no tree means no check', () => {
  assert.deepStrictEqual(missingPathWarnings(draft([['src/**', 'src/', 'src/lib', 'nope/*.js', 'README.md']]), tree), []);
  const d = draft([['src/new.js']]);
  d.milestones[0].tasks[0].newFiles = ['src/new.js'];
  assert.deepStrictEqual(missingPathWarnings(d, tree), []);
  assert.deepStrictEqual(missingPathWarnings(draft([['gone.js']]), null), []);
});

test('publish reports path warnings as warnings, not errors', () => {
  const r = publish(null, draft([['vite.config.js']]), { files: tree });
  assert.strictEqual(r.ok, true);
  assert.ok(r.warnings.some(x => /vite\.config\.js/.test(x)));
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ignoreChecker } = require('../scripts/lib/git-ignore');

const cli = path.join(__dirname, '..', 'scripts', 'issues.js');

test('default scope entries are only asked of a repository whose default branch root has .claude-plugin/', () => {
  const d = draft([['scripts/x.js']]);
  assert.deepStrictEqual(defaultScopeWarnings(d, ['scripts/x.js', 'docs/.claude-plugin/a', '.claude-plugin']), []);
  assert.strictEqual(defaultScopeWarnings(d, ['.claude-plugin/plugin.json', 'scripts/x.js']).length, 1);
  assert.deepStrictEqual(publish(null, d, { files: ['scripts/x.js'] }).warnings, []);
  assert.strictEqual(publish(null, d, { files: ['.claude-plugin/plugin.json', 'scripts/x.js'] }).warnings.length, 1);
});

test('a bracket path is literal: it is compared with the default branch like other concrete paths', () => {
  const files = ['app/[id]/layout.tsx', 'app/i/page.tsx'];
  const w = missingPathWarnings(draft([['app/[id]/page.tsx']]), files);
  assert.strictEqual(w.length, 1);
  assert.ok(w[0].includes('"app/[id]/page.tsx" is not on the default branch'));
  assert.deepStrictEqual(missingPathWarnings(draft([['app/[id]/layout.tsx', 'app/[id]', 'app/{a,b}.tsx']]), files), []);
});

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haku-ignore-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
  };
  const write = (file, text = 'x\n') => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  git('init', '-q', '-b', 'main');
  write('.gitignore', 'public/\nkept/\n*.log\n-out/\n/app/\\[id\\]/gen.tsx\n');
  write('src/a.js');
  write('kept/k.js');
  write('app/i/gen.tsx');
  git('add', '--', '.gitignore', 'src', 'app');
  git('add', '-f', '--', 'kept/k.js');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init');
  return { dir, write };
}

const ignored = w => w.filter(x => x.includes('git이 추적하지 않는 경로'));

test('an ignored scope entry or wildcard prefix warns; tracked and not-ignored paths do not', t => {
  const { dir } = repo(t);
  const isIgnored = ignoreChecker(dir);
  const bad = publish(null, draft([['public/**', 'x.log', '-out/*.js', 'app/[id]/gen.tsx']]), { isIgnored });
  assert.strictEqual(bad.ok, true);
  assert.strictEqual(ignored(bad.warnings).length, 4);
  assert.ok(ignored(bad.warnings)[0].includes('"public/**"'));
  const good = publish(null, draft([['src/**', 'src/a.js', 'kept/**', 'kept/k.js', 'new/dir/**', '*.js', '**', '../outside/**', ':odd/x.js']]), { isIgnored });
  assert.deepStrictEqual(good.warnings, []);
});

test('backticks and quotes around an entry are stripped before the ignore check, as the matcher does', t => {
  const { dir } = repo(t);
  const d = draft([['`public/**`', "'x.log'", '"-out/"', '`src/a.js`']]);
  const r = publish(null, d, { isIgnored: ignoreChecker(dir) });
  assert.strictEqual(ignored(r.warnings).length, 3);
  d.milestones[0].tasks[0].newFiles = ['`public/new.html`'];
  assert.strictEqual(publish(null, d, { isIgnored: ignoreChecker(dir) }).ok, false);
});

test('an ignored path in newFiles is an error, in the dry run and with apply', t => {
  const { dir } = repo(t);
  const isIgnored = ignoreChecker(dir);
  const d = draft([['public/index.html']]);
  d.milestones[0].tasks[0].newFiles = ['./public/index.html'];
  for (const apply of [false, true]) {
    const r = publish(null, d, { apply, isIgnored });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.errors.length, 1);
    assert.match(r.errors[0], /task t0: newFiles "\.\/public\/index\.html".*git이 추적하지 않는 경로/);
  }
  const fine = draft([['src/new.js']]);
  fine.milestones[0].tasks[0].newFiles = ['src/new.js', 'kept/k.js'];
  assert.strictEqual(publish(null, fine, { isIgnored }).ok, true);
});

test('when git cannot answer nothing is reported and nothing crashes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haku-nogit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const where of [dir, path.join(dir, 'missing')]) {
    const r = publish(null, draft([['public/**']]), { isIgnored: ignoreChecker(where) });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.warnings, []);
  }
});

test('the publish dry run of the command reports both, also from a subfolder', t => {
  const { dir, write } = repo(t);
  write('draft.json', JSON.stringify(draft([['public/**', 'src/a.js', 'scripts/x.js']])));
  for (const [cwd, file] of [[dir, 'draft.json'], [path.join(dir, 'src'), '../draft.json']]) {
    const r = spawnSync(process.execPath, [cli, 'publish', file], { cwd, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    const w = JSON.parse(r.stdout).warnings;
    assert.strictEqual(ignored(w).length, 1);
    assert.ok(!w.some(x => x.includes('leaves out')), w.join('\n'));
    assert.ok(!w.some(x => x.includes('"src/a.js"')), w.join('\n'));
  }
});

test('plan SKILL.md asks to check that output folders are committed', () => {
  const plan = fs.readFileSync(path.join(__dirname, '..', 'skills', 'plan', 'SKILL.md'), 'utf8');
  assert.ok(plan.includes('check that output folders are committed'));
  assert.ok(plan.includes('whose root on the default branch has `.claude-plugin/`'));
});
