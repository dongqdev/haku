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
  const r = spawnSync('ps', ['-eo', 'args='], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return null; // ps unavailable: the leftover check is skipped, with a message
  return r.stdout.split('\n').some(l => l.includes(marker) && !l.includes('ps -eo'));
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
  const left = alive(marker);
  if (left === null) t.diagnostic('ps is not available: leftover-process check skipped');
  else assert.strictEqual(left, false, 'the sleep processes were killed');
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
  for (const bad of ['0', '-5', '1.5', 'abc', '1e3', '0x10', '21600001']) {
    const r = verifyCli(repo, '--timeout-ms', bad);
    assert.notStrictEqual(r.status, 0, bad);
    assert.match(r.stderr, /--timeout-ms must be an integer from 1 to 21600000.*got "/, bad);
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

test('a large output is not cut off', t => {
  const repo = repoWith({ cmd: ['node', '-e', "process.stdout.write('x'.repeat(400000))"] });
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const r = verifyCli(repo);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(JSON.parse(r.stdout).status, 'pass');
});

test('a runner that cannot work is reported as a verify failure, not an exception', t => {
  const repo = repoWith({ cmd: ['node', '--version'] });
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const boom = path.join(repo, 'boom.js');
  fs.writeFileSync(boom, 'if (process.execArgv.includes("-e")) throw new Error("boom")');
  const r = spawnSync(process.execPath, [CLI, 'verify', '--profile', 'slow', '--base', 'main', '--cwd', repo], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: `--require ${boom}` } });
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  const result = JSON.parse(r.stdout);
  assert.strictEqual(result.status, 'fail');
  assert.match(result.reasons.join(' '), /verify runner failed/);
});

test('killing the verify CLI also kills the command it started', { skip: !POSIX }, async t => {
  const marker = `sleep ${40 + (process.pid % 1000) / 1000}`;
  const repo = repoWith({ cmd: ['sh', '-c', `${marker} & ${marker}`] });
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const { spawn } = require('child_process');
  const cli = spawn(process.execPath, [CLI, 'verify', '--profile', 'slow', '--base', 'main', '--cwd', repo], { stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 1500));
  if (alive(marker) === null) return t.skip('ps is not available');
  assert.strictEqual(alive(marker), true, 'the command is running');
  cli.kill('SIGKILL');
  await new Promise(r => setTimeout(r, 2500));
  assert.strictEqual(alive(marker), false, 'the command died with the CLI');
});
