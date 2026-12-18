'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { targetVersion } = require('../scripts/lib/version-check');

const scripts = path.join(__dirname, '..', 'scripts');

test('targetVersion: base patch + 1 only for shipped changes that do not already beat the base', () => {
  const shipped = ['skills/build/SKILL.md'];
  assert.strictEqual(targetVersion({ changedFiles: shipped, baseVersion: '0.2.0', version: '0.2.0' }), '0.2.1');
  assert.strictEqual(targetVersion({ changedFiles: shipped, baseVersion: '0.2.5', version: '0.2.3' }), '0.2.6');
  assert.strictEqual(targetVersion({ changedFiles: shipped, baseVersion: '0.2.0', version: '0.2.1' }), '0.2.1');
  assert.strictEqual(targetVersion({ changedFiles: ['README.md'], baseVersion: '0.2.0', version: '0.2.0' }), '0.2.0');
});

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

const write = (repo, file, content) => {
  const full = path.join(repo, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};

const manifests = v => ({
  plugin: `{\n  "name": "p",\n  "version": "${v}"\n}\n`,
  codex: `{\n  "name": "p",\n  "version": "${v}",\n  "skills": "./skills/"\n}\n`,
  market: `{\n  "name": "m",\n  "plugins": [\n    { "name": "p", "description": "d", "version": "${v}" }\n  ]\n}\n`
});

test('bump-version.js fixes both manifests, then check-version.js passes; a rerun changes nothing', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-bump-'));
  git(repo, 'init', '-q', '-b', 'main');
  fs.cpSync(scripts, path.join(repo, 'scripts'), { recursive: true });
  const m = manifests('0.2.0');
  write(repo, '.claude-plugin/plugin.json', m.plugin);
  write(repo, '.claude-plugin/marketplace.json', m.market);
  write(repo, '.codex-plugin/plugin.json', m.codex);
  write(repo, 'skills/build/SKILL.md', 'build');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'checkout', '-q', '-b', 'pr');
  write(repo, 'skills/build/SKILL.md', 'changed');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'change');
  const run = script => spawnSync(process.execPath, [path.join(repo, 'scripts', script), 'main'], { cwd: repo, encoding: 'utf8' });

  const bad = run('check-version.js');
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stderr, /bump-version\.js/);

  assert.strictEqual(run('bump-version.js').status, 0);
  const after = manifests('0.2.1');
  assert.strictEqual(fs.readFileSync(path.join(repo, '.claude-plugin/plugin.json'), 'utf8'), after.plugin);
  assert.strictEqual(fs.readFileSync(path.join(repo, '.claude-plugin/marketplace.json'), 'utf8'), after.market);
  assert.strictEqual(fs.readFileSync(path.join(repo, '.codex-plugin/plugin.json'), 'utf8'), after.codex);
  assert.strictEqual(run('check-version.js').status, 0);

  run('bump-version.js');
  assert.strictEqual(fs.readFileSync(path.join(repo, '.claude-plugin/plugin.json'), 'utf8'), after.plugin);
});

// A repository on a branch off main, with the scripts and both manifests at 0.2.0.
function branchRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-bump-'));
  git(repo, 'init', '-q', '-b', 'main');
  fs.cpSync(scripts, path.join(repo, 'scripts'), { recursive: true });
  const m = manifests('0.2.0');
  write(repo, '.claude-plugin/plugin.json', m.plugin);
  write(repo, '.claude-plugin/marketplace.json', m.market);
  write(repo, '.codex-plugin/plugin.json', m.codex);
  write(repo, 'skills/build/SKILL.md', 'build');
  write(repo, 'tests/a.test.js', 'a');
  write(repo, '.gitignore', 'ignored/\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'checkout', '-q', '-b', 'pr');
  return repo;
}

function bump(repo, cwd = '.') {
  const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'bump-version.js'), 'main'], { cwd: path.join(repo, cwd), encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 1, r.stdout);
  return lines[0];
}

const versions = repo => {
  const read = f => JSON.parse(fs.readFileSync(path.join(repo, '.claude-plugin', f), 'utf8'));
  return [read('plugin.json').version, read('marketplace.json').plugins[0].version, JSON.parse(fs.readFileSync(path.join(repo, '.codex-plugin/plugin.json'), 'utf8')).version];
};

const uncommitted = {
  unstaged: repo => write(repo, 'skills/build/SKILL.md', 'changed'),
  staged: repo => {
    write(repo, 'skills/build/SKILL.md', 'changed');
    git(repo, 'add', '-A');
  },
  'staged and then reverted in the working tree': repo => {
    write(repo, 'skills/build/SKILL.md', 'changed');
    git(repo, 'add', '-A');
    write(repo, 'skills/build/SKILL.md', 'build');
  },
  untracked: repo => write(repo, 'skills/new/SKILL.md', 'new'),
  deleted: repo => fs.rmSync(path.join(repo, 'skills/build/SKILL.md'))
};

const raisedFor = files => `[version] 0.2.0 (base) -> 0.2.1: raised only for uncommitted files: ${files}`;

for (const [kind, change] of Object.entries(uncommitted)) {
  test(`an uncommitted shipped change raises the version: ${kind}`, () => {
    const repo = branchRepo();
    change(repo);
    assert.strictEqual(bump(repo), raisedFor(kind === 'untracked' ? 'skills/new/SKILL.md' : 'skills/build/SKILL.md'));
    assert.deepStrictEqual(versions(repo), ['0.2.1', '0.2.1', '0.2.1']);
  });
}

const assertNotRaised = (line, version, why, next) => {
  assert.ok(line.startsWith(`[version] 0.2.0 (base) -> ${version}: not raised, `), line);
  assert.match(line, why);
  assert.match(line, /; next: /);
  assert.match(line.split('; next: ')[1], next);
};

test('not raised: nothing changed at all', () => {
  const repo = branchRepo();
  assertNotRaised(bump(repo), '0.2.0', /no shipped files changed/, /after changing a shipped file/);
  assert.deepStrictEqual(versions(repo), ['0.2.0', '0.2.0', '0.2.0']);
});

test('not raised: only uncommitted changes, none of them shipped', () => {
  const repo = branchRepo();
  write(repo, 'tests/a.test.js', 'changed');
  write(repo, 'README.md', 'new');
  write(repo, 'ignored/skills.js', 'ignored');
  assertNotRaised(bump(repo), '0.2.0', /only uncommitted changes.*no shipped file/, /commit them/);
  assert.deepStrictEqual(versions(repo), ['0.2.0', '0.2.0', '0.2.0']);
});

test('not raised: committed changes touch no shipped files', () => {
  const repo = branchRepo();
  write(repo, 'tests/a.test.js', 'changed');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'tests only');
  assertNotRaised(bump(repo), '0.2.0', /no shipped files changed/, /after changing a shipped file/);
});

test('untracked exempt files stay exempt from a subdirectory and with non-ASCII names', () => {
  const repo = branchRepo();
  write(repo, 'tests/' + String.fromCodePoint(0xD55C) + '.test.js', 'new');
  assertNotRaised(bump(repo, 'tests'), '0.2.0', /no shipped file/, /commit them/);
  write(repo, 'skills/new/SKILL.md', 'new');
  assert.strictEqual(bump(repo, 'tests'), raisedFor('skills/new/SKILL.md'));
});

test('not raised: the version already beats the base', () => {
  const repo = branchRepo();
  write(repo, 'skills/build/SKILL.md', 'changed');
  bump(repo);
  assertNotRaised(bump(repo), '0.2.1', /already beats the base/, /commit the three manifests/);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'change');
  assertNotRaised(bump(repo), '0.2.1', /already beats the base/, /check-version\.js main/);
  assert.deepStrictEqual(versions(repo), ['0.2.1', '0.2.1', '0.2.1']);
});

test('not raised: a version behind the base with no shipped change asks for the base', () => {
  const repo = branchRepo();
  const m = manifests('0.1.0');
  write(repo, '.claude-plugin/plugin.json', m.plugin);
  write(repo, '.claude-plugin/marketplace.json', m.market);
  write(repo, '.codex-plugin/plugin.json', m.codex);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'older');
  git(repo, 'branch', '-f', 'main', 'pr');
  git(repo, 'checkout', '-q', 'main');
  write(repo, '.claude-plugin/plugin.json', manifests('0.2.0').plugin);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base moves on');
  git(repo, 'checkout', '-q', 'pr');
  assertNotRaised(bump(repo), '0.1.0', /lower than the base/, /merge main/);
});

test('untracked files under .haku/ and .claude/ do not raise the version', () => {
  const repo = branchRepo();
  write(repo, '.haku/drafts/plan.md', 'draft');
  write(repo, '.claude/settings.local.json', '{}');
  assertNotRaised(bump(repo, 'tests'), '0.2.0', /no shipped files changed/, /after changing a shipped file/);
  assert.deepStrictEqual(versions(repo), ['0.2.0', '0.2.0', '0.2.0']);
  write(repo, 'skills/.claude/notes.md', 'shipped');
  write(repo, '.claude-extra/x.js', 'shipped');
  assert.strictEqual(bump(repo), raisedFor('.claude-extra/x.js, skills/.claude/notes.md'));
});

test('a tracked change under .haku/ still raises the version, committed or not', () => {
  const repo = branchRepo();
  write(repo, '.haku/config.json', '{}');
  git(repo, 'add', '-f', '.haku/config.json');
  assert.strictEqual(bump(repo), raisedFor('.haku/config.json'));
  git(repo, 'checkout', '-q', 'HEAD', '--', '.claude-plugin');
  git(repo, 'commit', '-q', '-m', 'config');
  assert.strictEqual(bump(repo), '[version] 0.2.0 (base) -> 0.2.1');
});

test('only a few uncommitted files are named, each once, and exempt ones are not', () => {
  const repo = branchRepo();
  for (const n of [1, 2, 3, 4, 5]) write(repo, `skills/s${n}.md`, 'new');
  write(repo, 'tests/b.test.js', 'new');
  git(repo, 'add', 'skills/s1.md');
  write(repo, 'skills/s1.md', 'edited again');
  assert.strictEqual(bump(repo), raisedFor('skills/s1.md, skills/s2.md, skills/s3.md and 2 more'));
});

test('a bump that committed changes already require does not list uncommitted files', () => {
  const repo = branchRepo();
  write(repo, 'skills/build/SKILL.md', 'changed');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'change');
  write(repo, 'skills/new/SKILL.md', 'new');
  assert.strictEqual(bump(repo), '[version] 0.2.0 (base) -> 0.2.1');
});

// Run the script of `repo` with another working folder; both manifests must stay as they were.
function bumpFrom(repo, cwd) {
  return spawnSync(process.execPath, [path.join(repo, 'scripts', 'bump-version.js'), 'main'], { cwd, encoding: 'utf8' });
}

test('refuses to run with a cwd in another repository: nothing changes, both paths are named', () => {
  const repo = branchRepo();
  write(repo, 'skills/build/SKILL.md', 'changed');
  const other = branchRepo();
  write(other, 'skills/build/SKILL.md', 'changed');
  const r = bumpFrom(repo, other);
  assert.notStrictEqual(r.status, 0);
  assert.strictEqual(r.stdout, '');
  assert.ok(r.stderr.includes(fs.realpathSync.native(repo)), r.stderr);
  assert.ok(r.stderr.includes(fs.realpathSync.native(other)), r.stderr);
  assert.deepStrictEqual(versions(repo), ['0.2.0', '0.2.0', '0.2.0']);
  assert.deepStrictEqual(versions(other), ['0.2.0', '0.2.0', '0.2.0']);
});

test('refuses to run with a cwd outside any repository: nothing changes', () => {
  const repo = branchRepo();
  write(repo, 'skills/build/SKILL.md', 'changed');
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'eh-bump-out-'));
  const r = bumpFrom(repo, outside);
  assert.notStrictEqual(r.status, 0);
  assert.strictEqual(r.stdout, '');
  assert.match(r.stderr, /not inside a git repository/);
  assert.deepStrictEqual(versions(repo), ['0.2.0', '0.2.0', '0.2.0']);
});
