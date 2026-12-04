'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { verify } = require('../scripts/lib/verify');

function sh(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function write(repo, file, content) {
  const full = path.join(repo, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

// profile "unit" runs a node one-liner that prints the TAP-style count line.
function makeRepo(profileOverrides = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-verify-'));
  sh(repo, 'init', '-q', '-b', 'main');
  const profile = {
    cmd: ['node', 'run-tests.js'],
    countPattern: 'tests (\\d+)',
    minTests: 1,
    ...profileOverrides
  };
  write(repo, '.haku/verify.json', JSON.stringify({ profiles: { unit: profile } }));
  write(repo, 'run-tests.js', "console.log('tests 3'); process.exit(0);");
  write(repo, 'tests/a.test.js', 'one\ntwo\nthree\n');
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'base');
  sh(repo, 'checkout', '-q', '-b', 'task/1-x');
  return repo;
}

function commit(repo, msg = 'work') {
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', msg);
}

const run = repo => verify({ profile: 'unit', cwd: repo, base: 'main' });

test('exit 0 with enough tests passes', () => {
  const repo = makeRepo();
  write(repo, 'src.js', 'x');
  commit(repo);
  const r = run(repo);
  assert.strictEqual(r.status, 'pass');
  assert.strictEqual(r.testCount, 3);
});

test('non-zero exit fails', () => {
  const repo = makeRepo();
  write(repo, 'run-tests.js', "console.log('tests 3'); process.exit(1);");
  commit(repo);
  // run-tests.js is not a test file; the base-branch config still points at it, so the
  // failing script on the branch is what runs.
  const r = run(repo);
  assert.strictEqual(r.status, 'fail');
  assert.match(r.reasons.join(), /exited 1/);
});

test('exit 0 but zero tests ran fails', () => {
  const repo = makeRepo();
  write(repo, 'run-tests.js', "console.log('tests 0'); process.exit(0);");
  commit(repo);
  const r = run(repo);
  assert.strictEqual(r.status, 'fail');
  assert.match(r.reasons.join(), /only 0 test/);
});

test('deleting a test file fails even when the command exits 0', () => {
  const repo = makeRepo();
  fs.rmSync(path.join(repo, 'tests/a.test.js'));
  commit(repo);
  const r = run(repo);
  assert.strictEqual(r.status, 'fail');
  assert.deepStrictEqual(r.tamper.deleted, ['tests/a.test.js']);
});

test('a test file that shrinks asks for review instead of passing', () => {
  const repo = makeRepo();
  write(repo, 'tests/a.test.js', 'one\n');
  commit(repo);
  const r = run(repo);
  assert.strictEqual(r.status, 'review');
  assert.deepStrictEqual(r.tamper.weakened, ['tests/a.test.js']);
});

test('the command comes from the base branch, not the worker branch', () => {
  const repo = makeRepo();
  // The worker rewrites the config so its "tests" are `true`; it must be ignored.
  write(repo, '.haku/verify.json', JSON.stringify({ profiles: { unit: { cmd: ['node', '-e', ''] } } }));
  write(repo, 'run-tests.js', "console.log('tests 0'); process.exit(0);");
  commit(repo);
  const r = run(repo);
  assert.strictEqual(r.status, 'fail');
  assert.match(r.reasons.join(), /only 0 test/);
});

test('unknown profile is a hard error', () => {
  const repo = makeRepo();
  assert.throws(() => verify({ profile: 'nope', cwd: repo, base: 'main' }), /unknown verify profile/);
});

test('minTests without countPattern is a config error', () => {
  const repo = makeRepo({ countPattern: undefined });
  assert.throws(() => run(repo), /countPattern/);
});

test('a real `npm test` profile runs and its test count is read (covers the Windows .cmd shim)', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-verify-npm-'));
  sh(repo, 'init', '-q', '-b', 'main');
  write(repo, 'package.json', JSON.stringify({ name: 'p', version: '0.0.0', scripts: { test: 'node --test tests/a.test.js' } }));
  write(repo, 'tests/a.test.js', "const t = require('node:test'); t('one', () => {}); t('two', () => {});\n");
  write(repo, '.haku/verify.json', JSON.stringify({
    profiles: { unit: { cmd: ['npm', 'test'], countPattern: 'tests (\\d+)', minTests: 2 } }
  }));
  sh(repo, 'add', '-A');
  sh(repo, 'commit', '-q', '-m', 'base');
  // A nested `node --test` inherits NODE_TEST_CONTEXT and then prints no summary; run it as a fresh runner.
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  let r;
  try {
    r = verify({ profile: 'unit', cwd: repo, base: 'main' });
  } finally {
    if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved;
  }
  assert.strictEqual(r.status, 'pass', JSON.stringify(r));
  assert.strictEqual(r.testCount, 2);
});

// ---- verification evidence: `verify` stores what it ran, `verify-record` asks for it ----

const { recordVerification } = require('../scripts/lib/evidence');
const { tailOutput } = require('../scripts/lib/output-tail');

const head = repo => sh(repo, 'rev-parse', 'HEAD').trim();

// What a merge does for the check: the commit arrives on the default branch of origin.
const merged = repo => sh(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');

// A committed repository with local identity and a bare "origin" holding the base; `script` is what the profile runs.
function evidenceRepo(script) {
  const repo = fs.realpathSync(makeRepo());
  sh(repo, 'config', 'user.name', 't');
  sh(repo, 'config', 'user.email', 't@t');
  const origin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eh-verify-origin-')));
  sh(origin, 'init', '-q', '--bare', '-b', 'main');
  sh(repo, 'remote', 'add', 'origin', origin);
  sh(repo, 'push', '-q', 'origin', 'main');
  sh(repo, 'remote', 'set-head', 'origin', 'main');
  if (script) write(repo, 'run-tests.js', script);
  write(repo, 'src.js', 'x');
  commit(repo);
  return repo;
}

const taskWith = body => () => ({ number: 1, body });

function record(cwd, fields, body = '') {
  const posted = [];
  const host = { getIssue: taskWith(body), commentIssue: (n, text) => posted.push({ n, body: text }) };
  const result = recordVerification({ host, cwd, issue: 1, kind: 'T1', status: 'pass', ...fields });
  return { posted, result };
}

// Every refusal posts nothing and says what to run, with --cwd.
const refused = (cwd, fields, pattern, body = '') => {
  const posted = [];
  const host = { getIssue: taskWith(body), commentIssue: (n, text) => posted.push(text) };
  assert.throws(() => recordVerification({ host, cwd, issue: 1, kind: 'T1', status: 'pass', ...fields }), err => {
    assert.match(err.message, pattern);
    assert.match(err.message, /issues\.js verify --profile .*--cwd/);
    return true;
  });
  assert.deepStrictEqual(posted, []);
};

test('a T1 pass is refused when no verification ran, and the message names the verify command', () => {
  const repo = evidenceRepo();
  refused(repo, { sha: head(repo) }, /issues\.js verify --profile/);
});

test('a T1 pass needs --sha', () => {
  const repo = evidenceRepo();
  run(repo);
  refused(repo, {}, /--sha/);
});

test('a T1 pass is recorded after a passing verification, with the full sha', () => {
  const repo = evidenceRepo();
  const r = run(repo);
  assert.strictEqual(r.sha, head(repo));
  assert.strictEqual(r.evidence, true);
  merged(repo);
  const { posted } = record(repo, { sha: head(repo) });
  assert.strictEqual(posted.length, 1);
  assert.ok(posted[0].body.includes(`kind=T1 status=pass sha=${head(repo)} -->`));
});

test('the evidence is never part of the working tree', () => {
  const repo = evidenceRepo();
  run(repo);
  assert.strictEqual(sh(repo, 'status', '--porcelain', '--ignored'), '');
});

test('a short sha of at least 7 characters is accepted, a shorter one is not', () => {
  const repo = evidenceRepo();
  run(repo);
  merged(repo);
  const { posted } = record(repo, { sha: head(repo).slice(0, 7).toUpperCase() });
  assert.ok(posted[0].body.includes(`sha=${head(repo)} -->`));
  refused(repo, { sha: head(repo).slice(0, 6) }, /at least 7/);
});

test('a verification of another commit is no evidence', () => {
  const repo = evidenceRepo();
  run(repo);
  const verified = head(repo);
  write(repo, 'src.js', 'y');
  commit(repo);
  assert.notStrictEqual(head(repo), verified);
  refused(repo, { sha: head(repo) }, /no stored verification/);
  refused(repo, { sha: 'not-a-sha-at-all' }, /--sha/);
});

test('a run on a tree with untracked or uncommitted files does not count', () => {
  for (const file of ['stray.txt', 'src.js']) {
    const repo = evidenceRepo();
    write(repo, file, 'changed');
    const r = run(repo);
    assert.strictEqual(r.status, 'pass');
    assert.strictEqual(r.evidence, false, file);
    assert.match(r.evidenceNote, /uncommitted or untracked/);
    refused(repo, { sha: head(repo) }, /uncommitted or untracked/);
  }
});

test('untracked files count even when the repository hides them from status', () => {
  const repo = evidenceRepo();
  sh(repo, 'config', 'status.showUntrackedFiles', 'no');
  write(repo, 'stray.txt', 'x');
  assert.strictEqual(run(repo).evidence, false);
});

test('ignored files do not spoil the evidence', () => {
  const repo = evidenceRepo();
  write(repo, '.gitignore', '*.local\n');
  commit(repo);
  write(repo, 'secret.local', 'x');
  assert.strictEqual(run(repo).evidence, true);
  merged(repo);
  record(repo, { sha: head(repo) });
});

test('a run that rewrites a tracked file does not count', () => {
  const repo = evidenceRepo("require('fs').writeFileSync('src.js', 'rewritten'); console.log('tests 3');");
  assert.strictEqual(run(repo).evidence, false);
  refused(repo, { sha: head(repo) }, /uncommitted or untracked/);
});

test('a run with the working copy of verify.json does not count', () => {
  const repo = evidenceRepo();
  const r = verify({ profile: 'unit', cwd: repo, base: 'main', trustWorkingCopy: true });
  assert.strictEqual(r.evidence, false);
  refused(repo, { sha: head(repo) }, /working copy/);
});

test('a review result is accepted only with --reviewed', () => {
  const repo = evidenceRepo();
  write(repo, 'tests/a.test.js', 'one\n');
  commit(repo);
  assert.strictEqual(run(repo).status, 'review');
  refused(repo, { sha: head(repo) }, /--reviewed/);
  merged(repo);
  assert.strictEqual(record(repo, { sha: head(repo), reviewed: true }).posted.length, 1);
});

test('--reviewed does not turn a failed verification into a pass', () => {
  const repo = evidenceRepo("console.log('tests 3'); process.exit(1);");
  assert.strictEqual(run(repo).status, 'fail');
  refused(repo, { sha: head(repo), reviewed: true }, /fail/);
});

test('the latest verification of a commit wins: a later fail overrides a pass', () => {
  // the outcome depends on an ignored file, so the commit and the clean tree stay the same
  const repo = evidenceRepo("console.log('tests 3'); process.exit(require('fs').existsSync('boom.local') ? 1 : 0);");
  write(repo, '.gitignore', '*.local\n');
  commit(repo);
  assert.strictEqual(run(repo).status, 'pass');
  write(repo, 'boom.local', 'x');
  assert.strictEqual(run(repo).status, 'fail');
  refused(repo, { sha: head(repo) }, /fail/);
});

test('every worktree of a clone shares the evidence', () => {
  const repo = evidenceRepo();
  const dir = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eh-verify-wt-'))), 'w');
  sh(repo, 'worktree', 'add', '-q', '--detach', dir, 'HEAD');
  assert.strictEqual(run(dir).evidence, true);
  sh(repo, 'worktree', 'remove', dir);
  merged(repo);
  record(repo, { sha: head(repo) });
});

test('T2, T3 and failures are recorded without evidence', () => {
  const nowhere = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-verify-none-'));
  for (const fields of [{ kind: 'T2' }, { kind: 'T3' }, { status: 'fail' }, { kind: 'T2', sha: 'abc' }]) {
    assert.strictEqual(record(nowhere, fields).posted.length, 1, JSON.stringify(fields));
  }
});

test('a kind, status or sha that could slip past the check is refused', () => {
  const repo = evidenceRepo();
  refused(repo, { kind: 't1', sha: head(repo) }, /--kind/);
  refused(repo, { kind: undefined, sha: head(repo) }, /--kind/);
  refused(repo, { status: 'passed', sha: head(repo) }, /--status/);
  refused(repo, { kind: 'T2', sha: 'a --> <!-- haku:verified' }, /--sha/);
});

test('verify-record on the command line refuses a T1 pass without evidence', () => {
  const repo = evidenceRepo();
  const cli = path.join(__dirname, '..', 'scripts', 'issues.js');
  const r = spawnSync(process.execPath, [cli, 'verify-record', '--issue', '1', '--kind', 'T1', '--status', 'pass', '--sha', head(repo), '--reviewed'], { cwd: repo, encoding: 'utf8' });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /issues\.js verify --profile/);
});

// ---- the evidence must speak about merged code ----

// The task branch is squash-merged on origin; the clone fetches the result. Returns both shas.
function squashMerge(repo) {
  const tip = head(repo);
  sh(repo, 'checkout', '-q', 'main');
  sh(repo, 'merge', '-q', '--squash', 'task/1-x');
  sh(repo, 'commit', '-q', '-m', 'squashed');
  merged(repo);
  sh(repo, 'fetch', '-q', 'origin');
  return { tip, mergeSha: head(repo) };
}

test('a squash-merged task branch tip is refused, the merge commit is accepted', () => {
  const repo = evidenceRepo();
  run(repo);
  const { tip, mergeSha } = squashMerge(repo);
  refused(repo, { sha: tip }, /not on origin\/main/);
  assert.strictEqual(run(repo).evidence, true);
  assert.strictEqual(record(repo, { sha: mergeSha }).posted.length, 1);
});

test('without origin/HEAD the remote branch of the stored base is used', () => {
  const repo = evidenceRepo();
  merged(repo);
  sh(repo, 'remote', 'set-head', 'origin', '--delete');
  for (const base of ['main', 'origin/main']) {
    verify({ profile: 'unit', cwd: repo, base });
    assert.strictEqual(record(repo, { sha: head(repo) }).posted.length, 1, base);
  }
});

test('a default branch that cannot be determined is refused with the way to fix it', () => {
  const repo = evidenceRepo();
  run(repo);
  sh(repo, 'remote', 'remove', 'origin');
  refused(repo, { sha: head(repo) }, /cannot be determined.*git fetch origin/);
});

test('the base of the verification may be the default branch or a commit on it', () => {
  const repo = evidenceRepo();
  merged(repo);
  const onMain = sh(repo, 'rev-parse', 'HEAD~1').trim();
  for (const base of ['main', 'origin/main', onMain, `${head(repo)}~1`]) {
    verify({ profile: 'unit', cwd: repo, base });
    assert.strictEqual(record(repo, { sha: head(repo) }).posted.length, 1, base);
  }
  sh(repo, 'branch', 'other', 'HEAD');
  for (const base of ['other', 'HEAD', 'task/1-x']) {
    verify({ profile: 'unit', cwd: repo, base });
    refused(repo, { sha: head(repo) }, /used the base/);
  }
});

test('a base commit that is not on the default branch is refused', () => {
  const repo = evidenceRepo();
  merged(repo);
  const verified = head(repo);
  write(repo, 'src.js', 'later');
  commit(repo);
  const aside = head(repo);
  sh(repo, 'checkout', '-q', '--detach', verified);
  verify({ profile: 'unit', cwd: repo, base: aside });
  refused(repo, { sha: verified }, /used the base/);
});

test('the stored profile must be the one the task names', () => {
  const repo = evidenceRepo();
  run(repo);
  merged(repo);
  const sha = head(repo);
  const harness = profile => `text\r\n\r\n## Harness\r\nVerify-Kind: T1\r\nVerify-Profile: ${profile}\r\n`;
  refused(repo, { sha }, /profile "e2e".*"unit"/, harness('e2e'));
  refused(repo, { sha }, /profile "e2e"/, 'Verify-Profile: e2e');
  assert.strictEqual(record(repo, { sha }, harness('unit')).posted.length, 1);
  assert.strictEqual(record(repo, { sha }, 'no profile line').posted.length, 1);
  // a line copied into the free text never wins over the Harness section
  assert.strictEqual(record(repo, { sha }, `Verify-Profile: e2e\n\n${harness('unit')}`).posted.length, 1);
});

test('an issue that cannot be read refuses the pass', () => {
  const repo = evidenceRepo();
  run(repo);
  merged(repo);
  const host = { getIssue: () => { throw new Error('host unavailable'); }, commentIssue: () => assert.fail('commented') };
  assert.throws(() => recordVerification({ host, cwd: repo, issue: 1, kind: 'T1', status: 'pass', sha: head(repo) }), /could not be read.*host unavailable.*--cwd/);
});

test('evidence that cannot be written does not stop the verification', () => {
  const repo = evidenceRepo();
  // a file where the folder belongs: not writable on every platform, also for root
  write(repo, '.git/haku/verify', 'in the way');
  const r = run(repo);
  assert.strictEqual(r.status, 'pass');
  assert.strictEqual(r.testCount, 3);
  assert.strictEqual(r.evidence, false);
  assert.match(r.evidenceNote, /could not be written/);
});

test('a missing or short --sha and a folder without git are refused with the verify command', () => {
  const nowhere = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-verify-none-'));
  refused(nowhere, { sha: 'abcdef1234' }, /no git repository/);
  refused(nowhere, {}, /--sha/);
  refused(nowhere, { sha: 'abc' }, /at least 7/);
});

test('PASS variables and cookie headers are masked in the tail', () => {
  const lines = [
    `MYSQL_PASS=${'s3cr' + 'et!x'}`,
    `export SMTP_PASSPHRASE="${'open ' + 'sesame'}"`,
    `db_pass: ${'low' + 'erpw'}`,
    `Cookie: sid=${'abc' + '123'}; theme=${'dar' + 'kk'}`,
    `< Set-Cookie: session=${'zzz' + '999'}; HttpOnly`,
    'bypass the cache, then pass 3 of 3'
  ];
  const tail = tailOutput(lines.join('\n'));
  for (const s of ['s3cret!x', 'sesame', 'lowerpw', 'abc123', 'darkk', 'zzz999']) assert.ok(!tail.includes(s), s);
  assert.match(tail, /MYSQL_PASS=\[masked\]/);
  assert.match(tail, /bypass the cache, then pass 3 of 3/);
});

// ---- why a command failed ----

test('a failed command shows the tail of its output', () => {
  const repo = evidenceRepo("for (let i = 1; i <= 100; i += 1) console.log('line ' + i); console.log('tests 3'); console.error('boom: missing file'); process.exit(1);");
  const r = run(repo);
  assert.strictEqual(r.status, 'fail');
  assert.match(r.outputTail, /boom: missing file/);
  assert.match(r.outputTail, /line 100/);
  assert.doesNotMatch(r.outputTail, /line 50\n/);
  assert.ok(r.outputTail.split('\n').length <= 30);
});

test('a passing command shows no output tail', () => {
  assert.strictEqual(run(evidenceRepo()).outputTail, undefined);
});

test('a command that cannot start says why', () => {
  const repo = makeRepo({ cmd: ['haku-no-such-command-xyz'], countPattern: undefined, minTests: 0 });
  assert.match(run(repo).outputTail, /ENOENT/);
});

test('the tail is limited in lines and characters', () => {
  assert.strictEqual(tailOutput('a\nb\n'), 'a\nb');
  assert.strictEqual(tailOutput(Array.from({ length: 50 }, (_, i) => `n${i}`).join('\r\n')).split('\n')[0], 'n20');
  assert.ok(tailOutput('x '.repeat(100000)).length <= 4000);
  assert.ok(tailOutput(`${'word '.repeat(2000)}the end`).endsWith('the end'));
});

test('tokens, keys and passwords are masked in the tail', () => {
  // built from pieces so that this file holds nothing a secret scanner would flag
  const filler = 'Ab1'.repeat(14);
  const secrets = [
    ['gh', 'p_', filler].join(''),
    ['sk', '-', filler].join(''),
    ['AKIA', 'ABCDEFGH12345678'].join(''),
    filler
  ];
  const lines = [
    `token is ${secrets[0]}`,
    `OPENAI=${secrets[1]}`,
    `aws ${secrets[2]}`,
    `blob ${secrets[3]}`,
    `DB_PASSWORD=${'hunter' + '2x'}`,
    `AWS_SECRET_ACCESS_KEY: ${'wJalr' + 'XUtnFEMI'}`,
    `{"api_key": "${'qwer' + 'tyui'}"}`,
    `Authorization: Bearer ${'abcd'.repeat(5)}`,
    `postgres://admin:${'pa55' + 'word'}@db/app`,
    `-----BEGIN ${'PRIVATE'} KEY-----`,
    'MIIEkeymaterial',
    `-----END ${'PRIVATE'} KEY-----`,
    'at tests/some-folder/a-rather-long-file-name.test.js:12'
  ];
  const tail = tailOutput(lines.join('\n'));
  for (const s of [...secrets, 'hunter2x', 'wJalrXUtnFEMI', 'qwertyui', 'abcdabcd', 'pa55word', 'MIIEkeymaterial']) {
    assert.ok(!tail.includes(s), s);
  }
  assert.match(tail, /\[masked/);
  assert.match(tail, /DB_PASSWORD=/);
  assert.match(tail, /a-rather-long-file-name\.test\.js:12/);
});

test('a key whose first line is far above the tail is still masked', () => {
  const body = Array.from({ length: 600 }, () => 'keymaterial'.repeat(5)).join('\n');
  const tail = tailOutput(`-----BEGIN ${'PRIVATE'} KEY-----\n${body}\n-----END ${'PRIVATE'} KEY-----\ndone`);
  assert.ok(!tail.includes('keymaterial'));
  assert.ok(tail.endsWith('done'));
});

const declared = names => JSON.stringify({ dependencies: Object.fromEntries(names.map(n => [n, '*'])) });
const DECLARED = ['esbuild', 'left-pad', '@scope/pkg', 'lodash'];

// The branch's test script prints `output` and exits with `code`; `files` are added to the branch.
function runPrinting(output, code = 1, files = { 'package.json': declared(DECLARED) }) {
  const repo = makeRepo();
  for (const [file, content] of Object.entries(files)) write(repo, file, content);
  write(repo, 'run-tests.js', `console.log('tests 3'); process.stderr.write(${JSON.stringify(output)}); process.exitCode = ${code};`);
  commit(repo);
  return run(repo);
}
const environmentNote = r => r.reasons.filter(x => /environment problem/.test(x));

test('a missing package in the output is reported as a possible environment problem, apart from the failure', () => {
  const outputs = [
    ["Error: Cannot find module 'esbuild'\n  code: 'MODULE_NOT_FOUND'\n", 'esbuild'],
    ["Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'left-pad' imported from /w/a.mjs\n", 'left-pad'],
    ['Cannot find module "@scope/pkg/sub/file.js"\n', '@scope/pkg'],
    ["Cannot find module 'lodash/fp' from 'src/a.test.js'\n", 'lodash']
  ];
  for (const [output, name] of outputs) {
    const r = runPrinting(output);
    assert.strictEqual(r.status, 'fail', output);
    assert.match(r.reasons[0], /exited 1/);
    assert.strictEqual(environmentNote(r).length, 1, output);
    assert.ok(environmentNote(r)[0].includes(`'${name}'`), environmentNote(r)[0]);
    assert.match(environmentNote(r)[0], /dependencies .*missing in this folder/);
  }
});

test('a missing relative, absolute or aliased module is a code failure without the environment note', () => {
  const outputs = [
    "Error: Cannot find module './helper'\n  code: 'MODULE_NOT_FOUND'\n",
    "Error: Cannot find module '../lib/x.js'\n",
    "Error: Cannot find module '..'\n",
    "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/w/src/gone.mjs' imported from /w/a.mjs\n",
    "Error: Cannot find module 'C:\\w\\src\\gone.js'\n",
    "Cannot find module 'file:///w/gone.mjs'\n",
    "Cannot find module '@/lib/x'\n",
    "Cannot find module '~/lib/x'\n",
    "Cannot find module '#internal/x'\n",
    'AssertionError: expected 1 to equal 2\n'
  ];
  for (const output of outputs) {
    const r = runPrinting(output);
    assert.strictEqual(r.status, 'fail', output);
    assert.deepStrictEqual(environmentNote(r), [], output);
  }
});

test('a passing command that merely prints a missing-module message stays a pass', () => {
  const r = runPrinting("Cannot find module 'esbuild'\n", 0);
  assert.strictEqual(r.status, 'pass');
  assert.deepStrictEqual(r.reasons, []);
});

test('real Node errors: a missing package gets the note, a missing relative file does not', () => {
  for (const [file, source, noted] of [
    ['a.js', "require('haku-no-such-package');", true],
    ['a.mjs', "import 'haku-no-such-package';", true],
    ['b.js', "require('./haku-no-such-file');", false],
    ['b.mjs', "import './haku-no-such-file.mjs';", false]
  ]) {
    const repo = makeRepo({ cmd: ['node', file], minTests: 0 });
    write(repo, file, source);
    write(repo, 'package.json', declared(['haku-no-such-package']));
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'entry');
    const r = verify({ profile: 'unit', cwd: repo, base: 'main', trustWorkingCopy: true });
    assert.strictEqual(r.status, 'fail', source);
    assert.strictEqual(environmentNote(r).length, noted ? 1 : 0, `${source}: ${r.outputTail}`);
  }
});

const missingEsbuild = "Error: Cannot find module 'esbuild'\n";

test('a declared package that is not installed gets the note, whichever dependency field declares it', () => {
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const r = runPrinting(missingEsbuild, 1, { 'package.json': JSON.stringify({ [key]: { esbuild: '*' } }) });
    assert.strictEqual(environmentNote(r).length, 1, key);
  }
});

test('an undeclared package is a code failure without the environment note', () => {
  const r = runPrinting("Error: Cannot find module 'esbiuld'\n");
  assert.strictEqual(r.status, 'fail');
  assert.deepStrictEqual(environmentNote(r), []);
});

test('only the declared and absent packages are named', () => {
  const r = runPrinting(`${missingEsbuild}Error: Cannot find module 'typo-pkg'\n`);
  assert.ok(environmentNote(r)[0].includes("'esbuild'"));
  assert.ok(!environmentNote(r)[0].includes('typo-pkg'));
});

test('a wrong subpath of an installed package gets no note, also for scoped names', () => {
  const files = {
    'package.json': declared(DECLARED),
    'node_modules/lodash/package.json': '{}',
    'node_modules/@scope/pkg/package.json': '{}'
  };
  const r = runPrinting("Cannot find module 'lodash/nope'\nCannot find module '@scope/pkg/nope.js'\n", 1, files);
  assert.strictEqual(r.status, 'fail');
  assert.deepStrictEqual(environmentNote(r), []);
});

test('a package installed in a parent node_modules of the verified folder counts as present', () => {
  const repo = makeRepo({ cwd: 'web' });
  write(repo, 'web/package.json', declared(['esbuild']));
  write(repo, 'web/run-tests.js', `console.log('tests 3'); process.stderr.write(${JSON.stringify(missingEsbuild)}); process.exitCode = 1;`);
  commit(repo);
  assert.strictEqual(environmentNote(run(repo)).length, 1);
  write(repo, 'node_modules/esbuild/package.json', '{}');
  assert.deepStrictEqual(environmentNote(run(repo)), []);
});

test('a missing or unusable package.json gives no note and does not break verify', () => {
  for (const pkg of [null, '{ not json', 'null', '{"dependencies":"esbuild"}', '{"dependencies":["esbuild"]}']) {
    const r = runPrinting(missingEsbuild, 1, pkg === null ? {} : { 'package.json': pkg });
    assert.strictEqual(r.status, 'fail', String(pkg));
    assert.deepStrictEqual(environmentNote(r), [], String(pkg));
  }
});
