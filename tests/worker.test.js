'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { startWorker, removeWorker, listWorkers } = require('../scripts/lib/worker');

function sh(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function setup() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-worker-repo-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-worker-home-'));
  sh(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'init');
  return { repo, home };
}

test('start creates a worktree on task/<issue>-<slug> under the short root', () => {
  const { repo, home } = setup();
  const w = startWorker({ cwd: repo, issue: 7, title: 'Add Login', base: 'main', home });
  assert.strictEqual(w.branch, 'task/7-add-login');
  assert.ok(w.path.startsWith(path.join(home, 'w')));
  assert.ok(fs.existsSync(path.join(w.path, 'a.txt')));
  assert.deepStrictEqual(listWorkers(repo).map(x => x.issue), [7]);
});

test('worker limit is enforced', () => {
  const { repo, home } = setup();
  startWorker({ cwd: repo, issue: 1, title: 'a', base: 'main', home, maxWorkers: 2 });
  startWorker({ cwd: repo, issue: 2, title: 'b', base: 'main', home, maxWorkers: 2 });
  assert.throws(
    () => startWorker({ cwd: repo, issue: 3, title: 'c', base: 'main', home, maxWorkers: 2 }),
    /worker limit reached/
  );
});

test('duplicate worker for the same issue is refused', () => {
  const { repo, home } = setup();
  startWorker({ cwd: repo, issue: 1, title: 'a', base: 'main', home });
  assert.throws(() => startWorker({ cwd: repo, issue: 1, title: 'a', base: 'main', home }), /already exists/);
});

test('remove is refused without a passing gate and leaves everything intact', () => {
  const { repo, home } = setup();
  const w = startWorker({ cwd: repo, issue: 4, title: 'x', base: 'main', home });
  assert.throws(
    () => removeWorker({ cwd: repo, issue: 4, gate: { ok: false, missing: ['worker-summary'] } }),
    /missing: worker-summary/
  );
  assert.ok(fs.existsSync(w.path));
  assert.strictEqual(listWorkers(repo).length, 1);
});

test('remove with a passing gate deletes worktree, branch and record', () => {
  const { repo, home } = setup();
  const w = startWorker({ cwd: repo, issue: 5, title: 'y', base: 'main', home });
  removeWorker({ cwd: repo, issue: 5, gate: { ok: true, missing: [], prHead: sh(repo, 'rev-parse', w.branch) } });
  assert.ok(!fs.existsSync(w.path));
  assert.strictEqual(listWorkers(repo).length, 0);
  assert.ok(!sh(repo, 'branch', '--list', w.branch));
});

test('abandon deletes without a gate (caller must have recorded why)', () => {
  const { repo, home } = setup();
  const w = startWorker({ cwd: repo, issue: 6, title: 'z', base: 'main', home });
  removeWorker({ cwd: repo, issue: 6, gate: null, abandon: true });
  assert.ok(!fs.existsSync(w.path));
});

// Issues are read by number (a list lags right after creation); an unknown number is an error like gh's.
const fakeHost = issues => ({
  getIssue: n => { const i = issues.find(x => x.number === n); if (!i) throw new Error('Could not resolve to an issue\nwith more detail'); return i; }
});
const issue = (number, type, state = 'open') => ({ number, state, labels: [{ name: 'haku' }, { name: `type:${type}` }] });

test('start refuses issues that are not open tasks', () => {
  const { repo, home } = setup();
  const host = fakeHost([issue(1, 'story'), issue(2, 'milestone'), issue(3, 'task', 'closed'), issue(4, 'task')]);
  assert.throws(() => startWorker({ cwd: repo, issue: 1, title: 'x', base: 'main', home, host }), /not a task/);
  assert.throws(() => startWorker({ cwd: repo, issue: 2, title: 'x', base: 'main', home, host }), /not a task/);
  assert.throws(() => startWorker({ cwd: repo, issue: 3, title: 'x', base: 'main', home, host }), /not open/);
  assert.throws(() => startWorker({ cwd: repo, issue: 9, title: 'x', base: 'main', home, host }), /not found/);
  assert.strictEqual(startWorker({ cwd: repo, issue: 4, title: 'ok', base: 'main', home, host }).issue, 4);
  assert.strictEqual(listWorkers(repo).length, 1);
});

test('remove deletes the remote task branch only after a passing gate', () => {
  const { repo, home } = setup();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-worker-remote-'));
  sh(remote, 'init', '-q', '--bare', '-b', 'main');
  sh(repo, 'remote', 'add', 'origin', remote);
  sh(repo, 'push', '-q', 'origin', 'main');
  const w = startWorker({ cwd: repo, issue: 5, title: 'Push Me', base: 'main', home });
  sh(w.path, 'push', '-q', 'origin', w.branch);
  assert.ok(sh(repo, 'ls-remote', '--heads', 'origin', w.branch));
  const r = removeWorker({ cwd: repo, issue: 5, gate: { ok: true, prHead: sh(repo, 'rev-parse', w.branch) }, deleteRemote: true });
  assert.strictEqual(r.remoteBranchDeleted, true);
  assert.strictEqual(sh(repo, 'ls-remote', '--heads', 'origin', w.branch), '');
});

test('abandon keeps the remote branch', () => {
  const { repo, home } = setup();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-worker-remote-'));
  sh(remote, 'init', '-q', '--bare', '-b', 'main');
  sh(repo, 'remote', 'add', 'origin', remote);
  sh(repo, 'push', '-q', 'origin', 'main');
  const w = startWorker({ cwd: repo, issue: 6, title: 'Keep Me', base: 'main', home });
  sh(w.path, 'push', '-q', 'origin', w.branch);
  const r = removeWorker({ cwd: repo, issue: 6, gate: null, abandon: true, deleteRemote: true });
  assert.strictEqual(r.remoteBranchDeleted, false);
  assert.ok(sh(repo, 'ls-remote', '--heads', 'origin', w.branch));
});

test('start finds an issue created a moment ago because it reads it by number, never through a list', () => {
  const { repo, home } = setup();
  let listCalls = 0;
  const host = {
    // a list that has not caught up with the new issue yet
    listIssues: () => { listCalls += 1; return []; },
    getIssue: n => ({ number: n, state: 'open', labels: [{ name: 'haku' }, { name: 'type:task' }] })
  };
  const w = startWorker({ cwd: repo, issue: 41, title: 'Brand new', base: 'main', home, host });
  assert.strictEqual(w.issue, 41);
  assert.strictEqual(listCalls, 0);
});

test('start refuses an unknown or unreadable issue and one that is not a haku issue, with a clear reason', () => {
  const { repo, home } = setup();
  const host = fakeHost([{ number: 9, state: 'open', labels: [{ name: 'bug' }] }]);
  assert.throws(() => startWorker({ cwd: repo, issue: 404, title: 'x', base: 'main', home, host }), /issue #404 not found or not readable: Could not resolve to an issue/);
  assert.throws(() => startWorker({ cwd: repo, issue: 9, title: 'x', base: 'main', home, host }), /issue #9 is not a haku issue/);
  assert.strictEqual(listWorkers(repo).length, 0);
});

test('start refuses a pull request and an issue that is not a haku issue, even with a type label', () => {
  const { repo, home } = setup();
  const labels = names => names.map(name => ({ name }));
  const host = fakeHost([
    { number: 50, state: 'open', url: 'https://github.com/o/r/pull/50', labels: labels(['haku', 'type:task']) },
    { number: 51, state: 'open', url: 'https://github.com/o/r/issues/51', labels: labels(['type:task']) },
    { number: 52, state: 'open', url: 'https://github.com/o/r/issues/52', labels: labels(['haku', 'type:task']) }
  ]);
  assert.throws(() => startWorker({ cwd: repo, issue: 50, title: 'x', base: 'main', home, host }), /#50 is a pull request/);
  assert.throws(() => startWorker({ cwd: repo, issue: 51, title: 'x', base: 'main', home, host }), /issue #51 is not a haku issue/);
  assert.strictEqual(startWorker({ cwd: repo, issue: 52, title: 'x', base: 'main', home, host }).issue, 52);
});

test('linkFromMain links dependency folders, keeps them out of status, and worker-rm leaves the main copy', () => {
  const { repo, home } = setup();
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'ignore');
  fs.mkdirSync(path.join(repo, 'node_modules'));
  fs.writeFileSync(path.join(repo, 'node_modules', 'dep.txt'), 'x');
  const w = startWorker({ cwd: repo, issue: 9, title: 'deps', base: 'main', home, linkFromMain: ['node_modules', 'missing'] });
  assert.deepStrictEqual(w.linked, ['node_modules']);
  assert.ok(fs.existsSync(path.join(w.path, 'node_modules', 'dep.txt')));
  assert.strictEqual(sh(w.path, 'status', '--porcelain'), '');
  const gate = { ok: true, prHead: sh(repo, 'rev-parse', w.branch) };
  removeWorker({ cwd: repo, issue: 9, gate });
  assert.ok(!fs.existsSync(w.path));
  assert.ok(fs.existsSync(path.join(repo, 'node_modules', 'dep.txt')));
});

test('the worker record keeps Scope paths with parentheses', () => {
  const { repo, home } = setup();
  const body = 'Scope: src/app/(auth)/actions.ts, app/(shop)/** (장바구니, 결제)';
  const host = { getIssue: () => ({ number: 8, url: 'https://github.com/o/r/issues/8', state: 'open', body, labels: [{ name: 'haku' }, { name: 'type:task' }] }) };
  const w = startWorker({ cwd: repo, issue: 8, title: 'Route groups', base: 'main', home, host });
  assert.deepStrictEqual(w.scope, ['src/app/(auth)/actions.ts', 'app/(shop)/**']);
});

// A repo with a package.json (and optionally a node_modules in the main checkout), node_modules git-ignored.
function setupNode(pkg, { installed = true } = {}) {
  const { repo, home } = setup();
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  if (pkg !== null) fs.writeFileSync(path.join(repo, 'package.json'), typeof pkg === 'string' ? pkg : JSON.stringify(pkg));
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'node');
  if (installed) {
    fs.mkdirSync(path.join(repo, 'node_modules', 'dep', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'node_modules', 'dep', 'lib', 'index.js'), 'module.exports = 1;\n');
  }
  return { repo, home };
}

test('start warns, with the config line and the install remedy, when the new worktree lacks the dependencies', () => {
  for (const key of ['dependencies', 'devDependencies']) {
    const { repo, home } = setupNode({ [key]: { dep: '*' } });
    const w = startWorker({ cwd: repo, issue: 11, title: 'warn', base: 'main', home });
    assert.strictEqual(w.warnings.length, 1, key);
    assert.match(w.warnings[0], /node_modules/);
    assert.ok(w.warnings[0].includes('"linkFromMain": ["node_modules"]'), w.warnings[0]);
    assert.ok(w.warnings[0].includes('.haku/config.json'));
    assert.match(w.warnings[0], /install/i);
    // the warning is part of the result only, not of the stored record
    assert.strictEqual(listWorkers(repo)[0].warnings, undefined);
  }
});

test('the suggested linkFromMain line keeps the folders already configured', () => {
  const { repo, home } = setupNode({ dependencies: { dep: '*' } });
  fs.mkdirSync(path.join(repo, 'vendor'));
  const w = startWorker({ cwd: repo, issue: 12, title: 'keep', base: 'main', home, linkFromMain: ['vendor'] });
  assert.ok(w.warnings[0].includes('"linkFromMain": ["vendor", "node_modules"]'), w.warnings[0]);
});

test('no dependency warning when linking provided node_modules, nothing is declared, or nothing is installed', () => {
  const cases = [
    ['linked', { dependencies: { dep: '*' } }, {}, ['node_modules']],
    ['no package.json', null, {}, []],
    ['no dependencies', { name: 'x' }, {}, []],
    ['empty dependencies', { dependencies: {}, devDependencies: {} }, {}, []],
    ['unreadable package.json', '{ not json', {}, []],
    ['package.json is null', 'null', {}, []],
    ['string-valued dependencies', { dependencies: 'dep' }, {}, []],
    ['array-valued dependencies', { devDependencies: ['dep'] }, {}, []],
    ['main checkout not installed', { dependencies: { dep: '*' } }, { installed: false }, []]
  ];
  for (const [name, pkg, opts, link] of cases) {
    const { repo, home } = setupNode(pkg, opts);
    const w = startWorker({ cwd: repo, issue: 13, title: 'quiet', base: 'main', home, linkFromMain: link });
    assert.strictEqual(w.warnings, undefined, name);
  }
});

test('when linkFromMain names node_modules but linking did not provide it, only installing is advised', t => {
  const { repo, home } = setupNode({ dependencies: { dep: '*' } }, { installed: false });
  // a main node_modules that is a link to a folder outside the repository is never linked into a worktree
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-worker-outside-'));
  try {
    fs.symlinkSync(outside, path.join(repo, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (e) {
    t.skip(`cannot create a directory link: ${e.message}`);
    return;
  }
  const w = startWorker({ cwd: repo, issue: 16, title: 'unlinked', base: 'main', home, linkFromMain: ['node_modules'] });
  assert.strictEqual(w.linked, undefined);
  assert.strictEqual(w.warnings.length, 1);
  assert.match(w.warnings[0], /"linkFromMain" names node_modules but it could not be linked: install the dependencies in the worktree/);
  assert.ok(!w.warnings[0].includes('.haku/config.json'));
});

test('worker-rm removes only the dependency link: the target and its content survive, also when abandoning', () => {
  const { repo, home } = setupNode({ dependencies: { dep: '*' } });
  const target = path.join(repo, 'node_modules', 'dep', 'lib', 'index.js');
  for (const [issueNumber, abandon] of [[14, false], [15, true]]) {
    // linkDependencies makes a junction on Windows and a directory symlink elsewhere
    const w = startWorker({ cwd: repo, issue: issueNumber, title: 'rm', base: 'main', home, linkFromMain: ['node_modules'] });
    const link = path.join(w.path, 'node_modules');
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.strictEqual(fs.realpathSync(link), fs.realpathSync(path.join(repo, 'node_modules')));
    const gate = abandon ? null : { ok: true, prHead: sh(repo, 'rev-parse', w.branch) };
    removeWorker({ cwd: repo, issue: issueNumber, gate, abandon, discard: abandon });
    assert.ok(!fs.existsSync(w.path));
    assert.ok(!fs.lstatSync(path.join(repo, 'node_modules')).isSymbolicLink());
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'module.exports = 1;\n');
  }
});
