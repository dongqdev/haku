'use strict';

// Scenario: a verify command runs too long. The real CLI must stop it and its children, say why, and reject bad limits.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'scripts', 'issues.js');
const POSIX = process.platform !== 'win32';

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
}

function repoWith(profile) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-vt-'));
  git(repo, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, '.haku'));
  fs.writeFileSync(path.join(repo, '.haku', 'verify.json'), JSON.stringify({ profiles: { slow: profile } }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  return repo;
}

const verifyCli = (repo, ...extra) => spawnSync(process.execPath, [CLI, 'verify', '--profile', 'slow', '--base', 'main', '--cwd', repo, ...extra], { encoding: 'utf8' });

function alive(marker) {
  return spawnSync('pgrep', ['-f', marker], { encoding: 'utf8' }).stdout.trim() !== '';
}

test('a timed out command fails fast with the cause, and no child process is left', { skip: !POSIX }, t => {
  const marker = `sleep ${30 + (process.pid % 1000) / 1000}`;
  const repo = repoWith({ cmd: ['sh', '-c', `${marker} & ${marker}`] });
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const started = Date.now();
  const r = verifyCli(repo, '--timeout-ms', '1000');
  assert.ok(Date.now() - started < 8000, 'finished soon after the limit');
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.strictEqual(result.status, 'fail');
  assert.match(result.reasons.join(' '), /timed out after 1s/);
  assert.doesNotMatch(result.reasons.join(' '), /command exited/);
  assert.strictEqual(alive(marker), false, 'the sleep processes were killed');
});

test('a profile timeoutMs applies, and --timeout-ms overrides it', { skip: !POSIX }, t => {
  const repo = repoWith({ cmd: ['sleep', '20'], timeoutMs: 500 });
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  assert.match(JSON.parse(verifyCli(repo).stdout).reasons.join(' '), /timed out after 0\.5s/);
  assert.match(JSON.parse(verifyCli(repo, '--timeout-ms', '1000').stdout).reasons.join(' '), /timed out after 1s/);
});

test('out-of-range limits are rejected with a clear error', t => {
  const repo = repoWith({ cmd: ['node', '-e', '0'], timeoutMs: 0 });
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  assert.match(verifyCli(repo).stderr, /timeoutMs must be an integer from 1 to 21600000/);
  for (const bad of ['0', '-5', '1.5', 'abc', '21600001']) {
    const r = verifyCli(repo, '--timeout-ms', bad);
    assert.notStrictEqual(r.status, 0, bad);
    assert.match(r.stderr, /--timeout-ms must be an integer from 1 to 21600000/, bad);
  }
});

test('a raised limit still lets a fast command pass and keeps shrink detection', t => {
  const repo = repoWith({ cmd: ['node', '-e', '0'], timeoutMs: 120000 });
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  fs.mkdirSync(path.join(repo, 'tests'));
  fs.writeFileSync(path.join(repo, 'tests', 'a.test.js'), 'one\ntwo\nthree\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'add test');
  git(repo, 'update-ref', 'refs/heads/base', 'HEAD');
  fs.writeFileSync(path.join(repo, 'tests', 'a.test.js'), 'one\n');
  git(repo, 'commit', '-qam', 'shrink');
  const r = spawnSync(process.execPath, [CLI, 'verify', '--profile', 'slow', '--base', 'base', '--cwd', repo, '--timeout-ms', '3600000'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  assert.strictEqual(JSON.parse(r.stdout).status, 'review');
});
