'use strict';

// Shared set-up for the tests/scenario-*.test.js files. A scenario runs the real command
// (`node scripts/issues.js ...`) against a throw-away git repository whose "origin" is a bare repository in a
// temp folder, with a fake `gh` first on PATH. Nothing here touches the real home folder, a real remote or GitHub:
// HOME / USERPROFILE / HAKU_HOME point into the temp folder and git ignores the user's and the system's config.

const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'scripts', 'issues.js');

// The fake gh is a node script behind a small sh wrapper. Node cannot start a .cmd wrapper without a shell, so the
// scenarios that need gh are skipped on Windows; the reason is passed to node:test and shows in its output.
// tests/gh-skip-guard.test.js fails any test that feeds or reads the fake gh without { skip: GH_SKIP }.
const GH_SKIP = process.platform === 'win32'
  ? 'skipped on Windows: the fake gh is an sh wrapper around a node script (a .cmd file cannot be started without a shell)'
  : false;

const FAKE_GH = `#!/usr/bin/env node
'use strict';
// Fake gh for haku's scenario tests. It answers only the read calls haku makes, from the JSON file named by
// FAKE_GH_STATE, and records every call in FAKE_GH_LOG. A write or an unknown call fails loudly.
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + '\\n');
const state = JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
const say = value => { process.stdout.write(JSON.stringify(value)); process.exit(0); };
const fail = text => { process.stderr.write('fake gh: ' + text + '\\n'); process.exit(1); };
const flag = name => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1]; };
const [group, verb] = args;

if (group === 'repo' && verb === 'view') {
  const fields = flag('--json') || '';
  if (fields.includes('defaultBranchRef')) say({ defaultBranchRef: { name: state.defaultBranch } });
  if (fields.includes('nameWithOwner')) say({ nameWithOwner: state.slug });
}
if (group === 'issue' && verb === 'view') {
  const issue = state.issues[args[2]];
  if (!issue) fail('no issue ' + args[2]);
  say({
    number: Number(args[2]),
    title: issue.title,
    body: issue.body || '',
    state: issue.state,
    labels: (issue.labels || []).map(name => ({ name })),
    assignees: [],
    url: 'https://github.com/' + state.slug + '/issues/' + args[2]
  });
}
if (group === 'pr' && verb === 'list') {
  const head = flag('--head');
  say((state.prs || []).filter(pr => pr.headRefName === head).map(pr => ({
    number: pr.number, state: pr.state, mergedAt: pr.mergedAt || null, headRefOid: pr.headRefOid
  })));
}
if (group === 'pr' && verb === 'view') {
  const pr = (state.prs || []).find(p => String(p.number) === args[2]);
  if (!pr) fail('no pull request ' + args[2]);
  say({ number: pr.number, state: pr.state, closingIssuesReferences: (pr.closes || []).map(n => ({ number: n, repository: { owner: { login: state.slug.split('/')[0] }, name: state.slug.split('/')[1] } })) });
}
if (group === 'api') {
  const route = args.slice(1).find(a => !a.startsWith('-') && a !== 'graphql') || '';
  if (args.includes('graphql')) {
    const merged = (state.prs || []).filter(pr => pr.state === 'MERGED');
    say({ data: { repository: { pullRequests: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: merged.map(pr => ({
        number: pr.number, body: pr.body || '', headRefName: pr.headRefName, headRefOid: pr.headRefOid,
        mergedAt: pr.mergedAt, mergeCommit: { oid: pr.headRefOid },
        closingIssuesReferences: { pageInfo: { hasNextPage: false }, nodes: (pr.closes || []).map(number => ({ number })) }
      }))
    } } } });
  }
  const m = route.match(/\\/issues\\/(\\d+)\\/comments\\?.*page=(\\d+)/);
  if (m) {
    const all = (state.comments && state.comments[m[1]]) || [];
    say(m[2] === '1' ? all.map((c, i) => ({ id: i + 1, body: c.body, author_association: c.association, created_at: '2026-01-01T00:00:00Z' })) : []);
  }
}
fail('unsupported call: ' + args.join(' '));
`;

function git(cwd, args, env, { allowFail = false } = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env });
  if (!allowFail) assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r;
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// A sandbox: temp folder with origin.git, a clone called repo/, a fake gh, a fake home and a state file for gh.
// `repoFiles` are committed on main and pushed before anything else happens.
function createSandbox({ repoFiles = {}, slug = 'octo/demo' } = {}) {
  // realpath: on macOS the temp folder is a symlink and git prints the resolved path
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'haku-scenario-')));
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  const stateFile = path.join(root, 'gh-state.json');
  const logFile = path.join(root, 'gh-calls.log');
  fs.mkdirSync(home, { recursive: true });
  write(path.join(bin, 'gh.js'), FAKE_GH);
  write(path.join(bin, 'gh'), '#!/bin/sh\nexec node "$(dirname "$0")/gh.js" "$@"\n');
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  fs.writeFileSync(logFile, '');
  write(path.join(root, 'empty.gitconfig'), '');

  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    HOME: home,
    USERPROFILE: home,
    HAKU_HOME: path.join(root, 'haku-home'),
    GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Scenario', GIT_AUTHOR_EMAIL: 'scenario@example.invalid',
    GIT_COMMITTER_NAME: 'Scenario', GIT_COMMITTER_EMAIL: 'scenario@example.invalid',
    GIT_TERMINAL_PROMPT: '0',
    FAKE_GH_STATE: stateFile,
    FAKE_GH_LOG: logFile
  };
  delete env.NODE_TEST_CONTEXT; // a nested `node --test` would otherwise print no summary line
  const origin = path.join(root, 'origin.git');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(origin);
  git(origin, ['init', '-q', '--bare', '-b', 'main'], env);
  fs.mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main'], env);
  for (const [k, v] of [['core.autocrlf', 'false'], ['commit.gpgsign', 'false'], ['user.name', 'Scenario'], ['user.email', 'scenario@example.invalid']]) {
    git(repo, ['config', k, v], env);
  }
  git(repo, ['remote', 'add', 'origin', origin], env);

  const sb = {
    root, repo, origin, env, stateFile, logFile,
    git: (cwd, ...args) => git(cwd, args, env).stdout,
    gitTry: (cwd, ...args) => git(cwd, args, env, { allowFail: true }),
    write,
    commitAll: (cwd, message) => {
      git(cwd, ['add', '-A'], env);
      git(cwd, ['commit', '-q', '-m', message], env);
      return git(cwd, ['rev-parse', 'HEAD'], env).stdout.trim();
    },
    // the real command: node scripts/issues.js <args>
    cli: (...args) => {
      const r = spawnSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: 'utf8', env });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: `${r.stdout}${r.stderr}` };
    },
    json: r => JSON.parse(r.stdout),
    ghCalls: () => fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)),
    // what the fake gh knows: update with a patch applied to the previous state
    setGh: patch => {
      const prev = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { slug, defaultBranch: 'main', issues: {}, comments: {}, prs: [] };
      fs.writeFileSync(stateFile, JSON.stringify({ ...prev, ...patch }, null, 2));
    },
    cleanup: () => fs.rmSync(root, { recursive: true, force: true })
  };
  sb.setGh({});

  // the verify profile lives on the default branch; the "tests" are a script that prints a count
  const files = {
    '.haku/verify.json': JSON.stringify({ profiles: { unit: { cmd: ['node', 'run-tests.js'], countPattern: 'tests (\\d+)', minTests: 1 } } }),
    'run-tests.js': "console.log('tests 3');\n",
    'tests/a.test.js': 'one\ntwo\nthree\n',
    ...repoFiles
  };
  for (const [file, content] of Object.entries(files)) write(path.join(repo, file), content);
  sb.commitAll(repo, 'base');
  git(repo, ['push', '-q', 'origin', 'main'], env);
  git(repo, ['fetch', '-q', 'origin'], env);
  return sb;
}

// A task issue as `gh issue view` shows it, so `worker-start` accepts it.
function taskIssue(title = 'Scenario task', state = 'OPEN') {
  return { title, body: '## Harness\nScope: a.txt\n', state, labels: ['haku', 'type:task'] };
}

// Starts a worker through the real command and returns its record (branch, path ...).
function startWorker(sb, issue, title = 'scenario work') {
  sb.setGh({ issues: { ...JSON.parse(fs.readFileSync(sb.stateFile, 'utf8')).issues, [issue]: taskIssue(title) } });
  const r = sb.cli('worker-start', '--issue', String(issue), '--title', title, '--base', 'main');
  assert.strictEqual(r.status, 0, r.output);
  const record = sb.json(r);
  sb.git(record.path, 'config', 'commit.gpgsign', 'false');
  return record;
}


// ---- Rule-text checks (used by the tests that pin key phrases of skills/ and agents/ files) ----
// A rule lives in one section of a file. A section starts at the first line that matches `start` and ends before the
// next line that matches `end`; without `end` it ends before the next markdown heading of the same or a higher level
// (so `start` must then be a heading). A pin checks one key phrase inside that section only, not anywhere in the file.
const DOC_ROOT = path.join(__dirname, '..');
const readDoc = f => fs.readFileSync(path.join(DOC_ROOT, f), 'utf8').replace(/\r\n/g, '\n');

// an end pattern for a section that runs to the end of the file
const TO_END = /(?!)/;

function cutSection(text, start, end) {
  const lines = text.split('\n');
  const from = lines.findIndex(l => start.test(l));
  if (from < 0) return null;
  let to = lines.length;
  let stop = end;
  if (!stop) {
    const level = (lines[from].match(/^(#+) /) || [])[1];
    if (!level) throw new Error(`a section without an end pattern must start at a heading: ${start}`);
    stop = new RegExp(`^#{1,${level.length}} `);
  }
  let found = false;
  for (let i = from + 1; i < lines.length; i++) if (stop.test(lines[i])) { to = i; found = true; break; }
  // an end pattern that matches nothing means the document changed shape: fail instead of running to the end of the file
  if (end && !found && end !== TO_END) throw new Error(`section end ${end} not found after ${start}`);
  return lines.slice(from, to).join('\n');
}

// sec('skills/build/SKILL.md', /^## Loop/) or sec(file, /^4\. \*\*Verify/, /^5\. /)
const sec = (file, start, end) => ({
  file, start, end,
  text: () => {
    const t = cutSection(readDoc(file), start, end);
    assert.ok(t !== null, `${file}: section ${start} not found`);
    return t;
  }
});

const pin = (section, re, message) => assert.match(section.text(), re, message);

// the same section of a copy of the file with `re` removed from it
const mutatedSection = (section, re) => {
  const whole = readDoc(section.file);
  const real = cutSection(whole, section.start, section.end);
  const g = new RegExp(re.source, re.flags.replace('g', '') + 'g');
  return { real, count: (real.match(g) || []).length, mutated: cutSection(whole.replace(real, () => real.replace(g, () => '')), section.start, section.end) };
};

// Reads the pin(NAME, /regex/) calls of a test file and, for each, checks that the phrase occurs exactly once in its
// section of the real file and that the same pin fails on a copy of the file without the phrase.
// `sections` maps the NAME used in the calls to a sec(...). Returns the number of pins checked.
function checkPinMutations(source, sections) {
  const calls = [...source.matchAll(/^\s*pin\((\w+), (\/(?:\\.|[^\/\\\n])+\/[a-z]*)[,)]/gm)];
  assert.ok(calls.length > 0 && calls.length === (source.match(/^\s*pin\(\w+, \//gm) || []).length, 'every pin() call must carry a regex literal');
  // every pin( call in the code must have been parsed, so a call written in another shape cannot escape the mutation check
  const mentioned = (source.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n').match(/\bpin\(/g) || []).length;
  assert.strictEqual(calls.length, mentioned, `a pin( call in this file was not parsed: ${mentioned} found, ${calls.length} parsed`);
  for (const [, name, literal] of calls) {
    const section = sections[name];
    assert.ok(section, `unknown section ${name}`);
    const re = new Function('return ' + literal)();
    assert.match(section.text(), re, `${name}: ${re}`);
    const { count, mutated } = mutatedSection(section, re);
    assert.strictEqual(count, 1, `${name}: the phrase must occur once in its section: ${re}`);
    // a copy that lost the section itself (the phrase was its first line) fails the pin as well
    assert.ok(mutated === null || !re.test(mutated), `${name}: the pin must fail on a copy without the phrase: ${re}`);
  }
  return calls.length;
}

module.exports = { createSandbox, startWorker, taskIssue, GH_SKIP, CLI, TO_END, readDoc, cutSection, sec, pin, mutatedSection, checkPinMutations };
