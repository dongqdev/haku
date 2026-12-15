'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { startEvidence } = require('./evidence');
const { tailOutput } = require('./output-tail');

const CONFIG_PATH = '.haku/verify.json';
const DEFAULT_TEST_FILE = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[a-z0-9]+$|_test\.[a-z0-9]+$/i;

function git(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8' });
}

// The command to run is read from the BASE branch, never from the worker's branch or
// the issue text. Otherwise a worker could edit verify.json to `true` and pass itself.
function loadConfig({ cwd, base, trustWorkingCopy = false }) {
  let raw;
  if (trustWorkingCopy) {
    raw = fs.readFileSync(path.join(cwd, CONFIG_PATH), 'utf8');
  } else {
    const r = git(['show', `${base}:${CONFIG_PATH}`], cwd);
    if (r.status !== 0) {
      throw new Error(`${CONFIG_PATH} not found on ${base}; commit it to the default branch first`);
    }
    raw = r.stdout;
  }
  const config = JSON.parse(raw);
  if (!config.profiles || typeof config.profiles !== 'object') {
    throw new Error(`${CONFIG_PATH}: "profiles" object is required`);
  }
  return config;
}

function checkTamper({ cwd, base, testFile = DEFAULT_TEST_FILE }) {
  const deleted = [];
  const weakened = [];
  const names = git(['diff', '--name-status', `${base}...HEAD`], cwd);
  if (names.status !== 0) throw new Error(`git diff against ${base} failed: ${names.stderr.trim()}`);
  for (const line of names.stdout.split('\n').filter(Boolean)) {
    const [code, file] = line.split('\t');
    if (code === 'D' && testFile.test(file)) deleted.push(file);
  }
  const nums = git(['diff', '--numstat', `${base}...HEAD`], cwd);
  for (const line of nums.stdout.split('\n').filter(Boolean)) {
    const [added, removed, file] = line.split('\t');
    if (!testFile.test(file) || deleted.includes(file)) continue;
    if (Number(removed) > Number(added)) weakened.push(file);
  }
  return { deleted, weakened };
}

const DEFAULT_TIMEOUT_MS = 600000;
const MAX_TIMEOUT_MS = 6 * 60 * 60 * 1000;

function checkTimeout(value, what) {
  let n = value;
  if (typeof value === 'string') n = /^\d+$/.test(value) ? Number(value) : NaN; // digits only: no 1e3, 0x10, 1.5
  if (!Number.isInteger(n) || n < 1 || n > MAX_TIMEOUT_MS) {
    throw new Error(`${what} must be an integer from 1 to ${MAX_TIMEOUT_MS} (milliseconds), got ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`);
  }
  return n;
}

// Runs in its own node process so the command gets its own process group and the whole group can be killed on
// timeout, on a signal, or when this runner loses its parent (spawnSync alone kills only the direct child). The
// result goes through a file, not stdout, so nothing can be cut off by exiting early. Output is capped to its tail.
// On Windows the tree is stopped with taskkill /T /F; that path is not exercised by the tests.
const RUNNER = `
const o = JSON.parse(process.argv[1]);
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const win = process.platform === 'win32';
const CAP = 32 * 1024 * 1024;
let out = '', err = '', done = false;
const kill = () => { try { if (win) spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F']); else process.kill(-c.pid, 'SIGKILL'); } catch (e) { try { c.kill('SIGKILL'); } catch (e2) {} } };
const finish = r => { if (done) return; done = true; fs.writeFileSync(o.resultFile, JSON.stringify({ stdout: out, stderr: err, ...r })); process.exit(0); };
const c = spawn(o.bin, o.args, { cwd: o.cwd, shell: o.shell, detached: !win, stdio: ['ignore', 'pipe', 'pipe'] });
c.stdout.setEncoding('utf8'); c.stderr.setEncoding('utf8');
c.stdout.on('data', d => { out += d; if (out.length > CAP) out = out.slice(-CAP); });
c.stderr.on('data', d => { err += d; if (err.length > CAP) err = err.slice(-CAP); });
c.on('error', e => finish({ status: null, error: e.message }));
c.on('close', (status, signal) => finish({ status, signal }));
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { kill(); process.exit(1); });
const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) { kill(); process.exit(1); } }, 500).unref();
setTimeout(() => { kill(); finish({ status: null, timedOut: true }); }, o.timeoutMs);
`;

function spawnProfile(cmd, cwd, timeoutMs) {
  const [bin, ...args] = cmd;
  // Windows ships npm/npx/pnpm/yarn as .cmd shims that cannot be spawned without a shell.
  // Commands come from the base-branch config (reviewed), not from issue text.
  const shim = process.platform === 'win32' && /^(npm|npx|pnpm|yarn)$/i.test(bin);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haku-verify-'));
  const resultFile = path.join(dir, 'result.json');
  try {
    const r = spawnSync(process.execPath, ['-e', RUNNER, JSON.stringify({ bin, args, cwd, shell: shim, timeoutMs, resultFile })], {
      encoding: 'utf8',
      timeout: timeoutMs + 15000,
      maxBuffer: 1024 * 1024
    });
    try {
      const res = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      return { ...res, error: res.error ? new Error(res.error) : undefined };
    } catch (e) {
      const why = r.error && r.error.code === 'ETIMEDOUT' ? `the runner did not finish within ${(timeoutMs + 15000) / 1000}s and was stopped`
        : r.error ? r.error.message
        : `the runner exited ${r.status === null ? `by signal ${r.signal}` : r.status} without a result${r.stderr ? `: ${r.stderr.trim().slice(-300)}` : ''}`;
      return { status: null, stdout: '', stderr: '', runnerFailure: why };
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function countTests(output, pattern) {
  if (!pattern) return null;
  const all = [...output.matchAll(new RegExp(pattern, 'g'))];
  return all.length ? Number(all[all.length - 1][1]) : 0;
}

// The package names a failed run reports as not found ("Cannot find module 'x'" with MODULE_NOT_FOUND, "Cannot
// find package 'x'" with ERR_MODULE_NOT_FOUND). Only names of packages count: a relative or absolute path, a URL
// or an alias such as "@/x" that cannot be found is a fault in the code, not a missing installation.
const NOT_FOUND = /Cannot find (?:module|package) ['"]([^'"\r\n]{1,300})['"]/g;
const PACKAGE_NAME = /^((?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9_-][a-z0-9._~-]*)(?:\/[^:\\]*)?$/i;

function missingPackages(output) {
  const names = [...output.matchAll(NOT_FOUND)].map(m => m[1].match(PACKAGE_NAME)).filter(Boolean).map(m => m[1]);
  return [...new Set(names)];
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// Of the packages not found, those this folder's package.json declares and no node_modules reachable from the folder
// holds: only these point to a missing installation. An undeclared name or a wrong path inside an installed package
// is a fault in the code. Without a readable package.json nothing is claimed.
function notInstalled(dir, names) {
  let pkg;
  try { pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch (e) { return []; }
  if (!isPlainObject(pkg)) return [];
  const declares = name => DEPENDENCY_FIELDS.some(k => isPlainObject(pkg[k]) && Object.prototype.hasOwnProperty.call(pkg[k], name));
  const installed = name => {
    for (let at = path.resolve(dir); ; at = path.dirname(at)) {
      if (fs.existsSync(path.join(at, 'node_modules', name))) return true;
      if (path.dirname(at) === at) return false;
    }
  };
  return names.filter(n => declares(n) && !installed(n));
}

// pass   : exit 0, enough tests ran, no test file deleted or net-shrunk
// review : exit 0 but a test file lost more lines than it gained (orchestrator must look)
// fail   : non-zero exit, too few tests ran, or a test file was deleted
function verify({ profile, cwd, base, trustWorkingCopy = false, timeoutMs }) {
  const config = loadConfig({ cwd, base, trustWorkingCopy });
  const p = config.profiles[profile];
  if (!p) throw new Error(`unknown verify profile "${profile}" (defined: ${Object.keys(config.profiles).join(', ') || 'none'})`);
  if (!Array.isArray(p.cmd) || p.cmd.length === 0) throw new Error(`profile "${profile}": cmd must be a non-empty array`);
  if (p.minTests && !p.countPattern) {
    throw new Error(`profile "${profile}": minTests needs countPattern (regex with one capture group)`);
  }

  const limit = checkTimeout(timeoutMs !== undefined ? timeoutMs : p.timeoutMs !== undefined ? p.timeoutMs : DEFAULT_TIMEOUT_MS,
    timeoutMs !== undefined ? '--timeout-ms' : `profile "${profile}": timeoutMs`);

  const finish = startEvidence({ cwd, profile, base, trustWorkingCopy });
  const runDir = path.join(cwd, p.cwd || '.');
  const run = spawnProfile(p.cmd, runDir, limit);
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  const exitCode = run.status === null ? -1 : run.status;
  const testCount = countTests(output, p.countPattern);
  const tamper = checkTamper({ cwd, base, testFile: p.testFilePattern ? new RegExp(p.testFilePattern, 'i') : DEFAULT_TEST_FILE });

  const reasons = [];
  if (run.runnerFailure) reasons.push(`verify runner failed (not a test result): ${run.runnerFailure}`);
  else if (run.timedOut) reasons.push(`timed out after ${limit / 1000}s (limit ${limit} ms; raise it with --timeout-ms or the profile's timeoutMs)`);
  else if (exitCode !== 0) reasons.push(`command exited ${exitCode}`);
  // Said next to the failure, never instead of it: the status stays fail.
  const missing = exitCode !== 0 ? notInstalled(runDir, missingPackages(output)) : [];
  if (missing.length) {
    reasons.push(`possible environment problem, not necessarily a test failure: dependencies may be missing in this folder (declared in package.json but not installed: ${missing.slice(0, 5).map(n => `'${n}'`).join(', ')}); `
      + 'install them here, or list node_modules under "linkFromMain" in .haku/config.json for new workers, then run verify again');
  }
  if (p.minTests && (testCount === null || testCount < p.minTests)) {
    reasons.push(`only ${testCount} test(s) ran, need at least ${p.minTests}`);
  }
  if (tamper.deleted.length) reasons.push(`test file(s) deleted: ${tamper.deleted.join(', ')}`);

  let status = 'pass';
  if (reasons.length) status = 'fail';
  else if (tamper.weakened.length) {
    status = 'review';
    reasons.push(`test file(s) lost more lines than they gained: ${tamper.weakened.join(', ')}`);
  }
  const result = { status, exitCode, testCount, tamper, reasons };
  // Why the command failed; a command that could not start or timed out has only the spawn error to show.
  if (exitCode !== 0) result.outputTail = tailOutput(run.error ? `${output}\n${run.error.message}` : output);
  return { ...result, ...finish(result) };
}

module.exports = { verify, checkTimeout, loadConfig, checkTamper, countTests, CONFIG_PATH };
