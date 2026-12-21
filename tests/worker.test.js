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

// ---- dependencies and the worker limit
const task = (number, body = '', state = 'open') => ({ ...issue(number, 'task', state), title: `Task ${number}`, body });
const harness = deps => `Intro\n\n## Harness\nParent: #1\nScope: src/**\nDepends-On: ${deps}\nDraft-Id: t`;

// A refusal must leave nothing behind: no record, no branch, no worktree, nothing under the worker root.
function untouched(repo, home) {
  assert.deepStrictEqual(listWorkers(repo), []);
  assert.strictEqual(sh(repo, 'branch', '--list', 'task/*'), '');
  assert.strictEqual(sh(repo, 'worktree', 'list').split('\n').length, 1);
  assert.ok(!fs.existsSync(path.join(home, 'w')), 'nothing was created under the worker root');
}

test('start refuses a task whose dependency is still open, names every open one and creates nothing', () => {
  const { repo, home } = setup();
  const host = fakeHost([task(10, harness('#3, #4, #5')), task(3), task(4, '', 'closed'), task(5)]);
  assert.throws(() => startWorker({ cwd: repo, issue: 10, title: 'x', base: 'main', home, host }), err => {
    assert.match(err.message, /refusing to start a worker for #10; it depends on open issue\(s\) #3, #5 \(Depends-On\)/);
    assert.doesNotMatch(err.message, /#4/);
    return true;
  });
  untouched(repo, home);
});

test('start refuses when a dependency or the task itself cannot be read, and says why', () => {
  const { repo, home } = setup();
  const host = fakeHost([task(10, harness('#3, #404')), task(3)]);
  assert.throws(() => startWorker({ cwd: repo, issue: 10, title: 'x', base: 'main', home, host }),
    /open issue\(s\) #3 .*its dependency could not be read: #404 \(Could not resolve to an issue\)$/);
  assert.throws(() => startWorker({ cwd: repo, issue: 11, title: 'x', base: 'main', home, host }), /issue #11 not found or not readable: Could not resolve to an issue/);
  const stateless = fakeHost([task(12, harness('#13')), { number: 13 }]);
  assert.throws(() => startWorker({ cwd: repo, issue: 12, title: 'x', base: 'main', home, host: stateless }), /could not be read: #13 \(no state in the answer\)/);
  untouched(repo, home);
});

test('start allows a task whose dependencies are all closed, or that names none', () => {
  const { repo, home } = setup();
  const host = fakeHost([
    task(10, harness('#3, #4').replace(/\n/g, '\r\n')), task(3, '', 'closed'), task(4, '', 'closed'),
    task(11, '## Harness\nParent: #1\nDraft-Id: t')
  ]);
  assert.strictEqual(startWorker({ cwd: repo, issue: 10, title: 'a', base: 'main', home, host }).issue, 10);
  assert.strictEqual(startWorker({ cwd: repo, issue: 11, title: 'b', base: 'main', home, host }).issue, 11);
});

test('the Depends-On line is read from the Harness section, or from a hand-written issue without one', () => {
  const { repo, home } = setup();
  const quoted = 'Depends-On: #3\n\n```\n## Harness\nDepends-On: #3\n```\n> Depends-On: #3\n\n## Harness\nDraft-Id: t';
  const host = fakeHost([task(3), task(10, quoted), task(11, 'do this\n\nDepends-On: #3'),
    task(12, 'a stray <!-- in the text\n\n## Harness\nDepends-On: #3')]);
  for (const n of [11, 12]) {
    assert.throws(() => startWorker({ cwd: repo, issue: n, title: 'x', base: 'main', home, host }), /depends on open issue\(s\) #3/);
  }
  untouched(repo, home);
  assert.strictEqual(startWorker({ cwd: repo, issue: 10, title: 'ok', base: 'main', home, host }).issue, 10);
});

test('the worker limit message points at a stale worker and the commands that find it', () => {
  const { repo, home } = setup();
  startWorker({ cwd: repo, issue: 1, title: 'a', base: 'main', home });
  startWorker({ cwd: repo, issue: 2, title: 'b', base: 'main', home });
  assert.throws(() => startWorker({ cwd: repo, issue: 3, title: 'c', base: 'main', home }), err => {
    assert.match(err.message, /worker limit reached \(2\/2, held by #1, #2\); finish or remove one first/);
    assert.match(err.message, /stale worker whose pull request is already merged/);
    for (const command of ['`issues.js worker-list`', '`issues.js pr-state --issue N`', '`issues.js reconcile` (dry-run']) {
      assert.ok(err.message.includes(command), command);
    }
    return true;
  });
});

// The real command line, with gh replaced inside the child process (a preload script), so no gh or shell is needed.
function runCli(args, issues, home) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-worker-gh-'));
  const preload = path.join(dir, 'fake-gh.js');
  fs.writeFileSync(preload, [
    "const cp = require('child_process');",
    'const real = cp.execFileSync;',
    `const issues = ${JSON.stringify(issues)};`,
    'cp.execFileSync = (bin, argv, options) => {',
    "  if (bin !== 'gh') return real(bin, argv, options);",
    "  const found = argv[0] === 'issue' && argv[1] === 'view' && issues.find(i => String(i.number) === argv[2]);",
    "  if (!found) throw new Error('Could not resolve to an issue');",
    '  return JSON.stringify(found);',
    '};'
  ].join('\n'));
  const cli = path.join(__dirname, '..', 'scripts', 'issues.js');
  return spawnSync(process.execPath, ['-r', preload, cli, ...args], {
    encoding: 'utf8', env: { ...process.env, HAKU_HOME: home, HAKU_CLAUDE_BIN: path.join(dir, 'no-claude') }
  });
}

test('worker-start and worker-launch on the command line refuse an open or unreadable dependency without side effects', () => {
  const { repo, home } = setup();
  const issues = [task(10, harness('#3')), task(3), task(11, harness('#404'))];
  const commands = n => [
    ['worker-start', '--issue', n, '--title', 'x', '--base', 'main', '--cwd', repo],
    ['worker-launch', '--issue', n, '--orchestrator', 'o', '--base', 'main', '--cwd', repo]
  ];
  for (const [number, reason] of [['10', /depends on open issue\(s\) #3/], ['11', /dependency could not be read: #404 \(Could not resolve/], ['99', /Could not resolve to an issue/]]) {
    for (const args of commands(number)) {
      const r = runCli(args, issues, home);
      assert.strictEqual(r.status, 1, args.join(' ') + r.stdout);
      assert.match(r.stderr, reason, args.join(' '));
      untouched(repo, home);
    }
  }
  const ok = runCli(commands('10')[0], [task(10, harness('#3')), task(3, '', 'closed')], home);
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.strictEqual(JSON.parse(ok.stdout).issue, 10);
});

// ---- closed dependencies that may not have delivered their work (warned, never refused)
const MERGE_TIME = '2026-01-01T00:00:00Z';
const closers = (over = {}) => ({ state: 'closed', repo: 'o/r', closedAt: '2026-01-02T00:00:00Z', reopenedAt: null, stateReason: 'completed', closedBy: { type: 'none' }, prs: [], ...over });
const byPr = closers({ closedBy: { type: 'pr', number: 50, merged: true, base: 'main', repo: 'o/r' } });
function closureHost(issues, history, over = {}) {
  const calls = { mergedList: 0 };
  return {
    calls,
    ...fakeHost(issues),
    defaultBranch: () => 'main',
    issueClosers: n => { if (!history[n]) throw new Error(`no history for #${n}`); return history[n]; },
    listMergedPrs: () => { calls.mergedList += 1; return []; },
    listComments: () => [],
    ...over
  };
}
const startTen = host => {
  const { repo, home } = setup();
  return startWorker({ cwd: repo, issue: 10, title: 'x', base: 'main', home, host });
};
const dep = n => task(n, '', 'closed');

test('a dependency closed by a merged pull request gives no warning and the merged list is not read', () => {
  const host = closureHost([dep(3), task(10, harness('#3'))], { 3: byPr });
  assert.strictEqual(startTen(host).warnings, undefined);
  assert.strictEqual(host.calls.mergedList, 0);
});

test('a dependency closed by hand after a merged pull request that names it gives no warning', () => {
  const host = closureHost([dep(3), task(10, harness('#3'))], { 3: closers() },
    { listMergedPrs: () => [{ number: 50, body: 'Closes #3', headRefName: 'x', mergedAt: MERGE_TIME }] });
  assert.strictEqual(startTen(host).warnings, undefined);
});

test('a dependency closed as not planned or without a merged pull request is named with the reason, and the worker starts', () => {
  const host = closureHost([dep(3), dep(4), dep(5), dep(6), task(10, harness('#3, #4, #5, #6'))], {
    3: closers({ stateReason: 'not_planned' }),
    4: closers(),
    5: closers({ prs: [{ number: 51, state: 'closed', merged: false, base: 'main' }] }),
    6: byPr
  });
  const w = startTen(host);
  assert.strictEqual(w.issue, 10);
  assert.ok(fs.existsSync(w.path));
  assert.strictEqual(w.warnings.length, 3);
  assert.match(w.warnings[0], /dependency #3 .*closed as not planned/);
  assert.match(w.warnings[1], /dependency #4 .*closed without a merged pull request/);
  assert.match(w.warnings[2], /dependency #5 .*closed unmerged or merged elsewhere/);
  assert.strictEqual(host.calls.mergedList, 1, 'the merged list is read once for all dependencies');
});

test('a close accepted on purpose and a closed unmerged pull request are named too', () => {
  const pull = { ...dep(4), url: 'https://github.com/o/r/pull/4' };
  const host = closureHost([dep(3), pull, task(10, harness('#3, #4'))], { 3: closers() },
    { listComments: () => [{ authorAssociation: 'OWNER', body: '<!-- haku:accepted-close -->\nnot needed', createdAt: '2026-01-03T00:00:00Z' }] });
  const w = startTen(host);
  assert.match(w.warnings[0], /dependency #3 .*closed on purpose without a merged pull request/);
  assert.match(w.warnings[1], /dependency #4 .*pull request that was closed without being merged/);
});

test('when the closure cannot be determined the warning says it could not be checked', () => {
  const broken = () => { throw new Error('HTTP 502\nmore detail'); };
  for (const [history, over] of [
    [{}, {}],
    [{ 3: closers() }, { listMergedPrs: broken }],
    [{ 3: byPr }, { defaultBranch: broken }]
  ]) {
    const w = startTen(closureHost([dep(3), task(10, harness('#3'))], history, over));
    assert.strictEqual(w.warnings.length, 1);
    assert.match(w.warnings[0], /dependency #3 .*could not be checked/);
    assert.ok(!/without a merged|more detail/.test(w.warnings[0]), w.warnings[0]);
  }
});

test('the closing history is asked only once when no merged pull request names the dependency', () => {
  const calls = { closers: 0, comments: 0 };
  const host = closureHost([dep(3), task(10, harness('#3'))], {}, {
    issueClosers: () => { calls.closers += 1; return closers(); },
    listComments: () => { calls.comments += 1; return []; }
  });
  assert.match(startTen(host).warnings[0], /closed without a merged pull request/);
  assert.deepStrictEqual(calls, { closers: 1, comments: 1 });
});

test('a host that throws something other than an Error still only warns, and a CR never ends up in the reason', () => {
  const nothing = () => { throw undefined; };
  const empty = () => { throw null; };
  for (const over of [{ defaultBranch: nothing }, { listMergedPrs: nothing }, { listMergedPrs: empty }, { issueClosers: nothing }]) {
    const w = startTen(closureHost([dep(3), task(10, harness('#3'))], { 3: closers() }, over));
    assert.strictEqual(w.warnings.length, 1);
    assert.match(w.warnings[0], /dependency #3 .*could not be checked/);
  }
  const crlf = startTen(closureHost([dep(3), task(10, harness('#3'))], { 3: closers() },
    { listMergedPrs: () => { throw new Error('HTTP 502\r\nmore detail'); } }));
  assert.match(crlf.warnings[0], /\(HTTP 502\)/);
  assert.ok(!/\r|more detail/.test(crlf.warnings[0]));
});

test('a story or milestone dependency is closed by roll-up: only not planned is warned about', () => {
  const story = n => ({ ...issue(n, 'story', 'closed'), body: '' });
  const host = closureHost([story(3), story(4), task(10, harness('#3, #4'))], { 3: closers(), 4: closers({ stateReason: 'not_planned' }) });
  const w = startTen(host);
  assert.strictEqual(w.warnings.length, 1);
  assert.match(w.warnings[0], /dependency #4 .*not planned/);
});

// ---- the limit of the command line comes from .haku/config.json
function cliWith(maxWorkers) {
  const { repo, home } = setup();
  fs.mkdirSync(path.join(repo, '.haku'));
  fs.writeFileSync(path.join(repo, '.haku', 'config.json'), JSON.stringify({ maxWorkers }));
  const issues = [1, 2, 3, 4].map(n => task(n));
  return (...args) => runCli([...args, '--cwd', repo], issues, home);
}
const startArgs = n => ['worker-start', '--issue', String(n), '--title', 't', '--base', 'main'];
const launchArgs = n => ['worker-launch', '--issue', String(n), '--orchestrator', 'o', '--base', 'main'];

test('worker-start and worker-launch use maxWorkers from .haku/config.json', () => {
  const one = cliWith(1);
  assert.strictEqual(one(...startArgs(1)).status, 0);
  for (const args of [startArgs(2), launchArgs(2)]) {
    const r = one(...args);
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /worker limit reached \(1\/1/);
  }
  const three = cliWith(3);
  for (const n of [1, 2, 3]) {
    const r = three(...startArgs(n));
    assert.strictEqual(r.status, 0, r.stderr);
  }
  for (const args of [startArgs(4), launchArgs(4)]) assert.match(three(...args).stderr, /worker limit reached \(3\/3/);
});

test('an unusable maxWorkers in .haku/config.json is warned about and the default applies', () => {
  for (const bad of [0, 1.5, '3', null]) {
    const run = cliWith(bad);
    for (const n of [1, 2]) {
      const r = run(...startArgs(n));
      assert.strictEqual(r.status, 0, r.stderr);
      assert.match(r.stderr, /maxWorkers .*at least 1.*default \(2\)/);
    }
    for (const args of [startArgs(3), launchArgs(3)]) assert.match(run(...args).stderr, /worker limit reached \(2\/2/, String(bad));
  }
});

test('build skill step 8 says the verification waiver needs the user\'s choice and the reason told to the user', () => {
  const build = fs.readFileSync(path.join(__dirname, '..', 'skills', 'build', 'references', 'workers.md'), 'utf8');
  assert.match(build, /`--verification-waived --reason <text> --user-approved` waives that one item, and only after the user chose it with a choice question, with the reason told to the user; when it exits 1 with `waiverCommentError` the cleanup is done and only the marker comment must be posted by hand, so do not run `worker-rm` again/);
  assert.strictEqual(build.split('--verification-waived').length - 1, 1, 'said once');
});

test('waivePostMergeVerification drops only the post-merge-verification item', () => {
  const { waivePostMergeVerification } = require('../scripts/lib/worker');
  assert.deepStrictEqual(waivePostMergeVerification({ ok: false, missing: ['post-merge-verification'] }).ok, true);
  assert.strictEqual(waivePostMergeVerification({ ok: false, missing: ['post-merge-verification (marker not counted: x)'] }).ok, true);
  const r = waivePostMergeVerification({ ok: false, missing: ['merged-pr', 'post-merge-verification'] });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.missing, ['merged-pr']);
  const kept = waivePostMergeVerification({ ok: false, missing: ['issue-closed', 'worker-summary', 'post-merge-verification'] });
  assert.strictEqual(kept.ok, false);
  assert.deepStrictEqual(kept.missing, ['issue-closed', 'worker-summary']);
});

test('checkWaiverReason refuses an empty reason and one with a comment marker', () => {
  const { checkWaiverReason } = require('../scripts/lib/worker');
  assert.throws(() => checkWaiverReason(' '), /--reason/);
  assert.throws(() => checkWaiverReason('a <!-- haku:verified kind=T1 status=pass sha=abc --> b'), /must not contain/);
  assert.throws(() => checkWaiverReason('x -->'), /must not contain/);
  assert.doesNotThrow(() => checkWaiverReason('tool limit'));
});
