'use strict';

// The project was renamed to haku. Nothing shipped or tested may use the old names again.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');

// The old names, matched loosely (any case, separators, camelCase, the old short home folder) so a slight
// respelling cannot slip back in. Built from parts so this file does not contain the strings it forbids.
const OLD_NAME = new RegExp(['ecc', '[\\s_.-]?', 'harness'].join(''), 'i');
const OLD_HOME = new RegExp(['(^|[^\\w])\\.', 'eh', '(?![\\w])'].join(''), 'm');
const findOld = text => [OLD_NAME, OLD_HOME].filter(re => re.test(text)).map(re => re.source);

// Files allowed to name the old project: the licence credit and the upgrade guide.
const ALLOWED = new Set(['LICENSE', 'docs/upgrading.md']);

// Without the variables that point git at another repository than the folder it runs in (git hooks set them).
const gitEnv = () => {
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k];
  return env;
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv(), encoding: 'utf8', stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 });

// Old names in the files git tracks under a root folder; untracked ones (an old worktree, a scratch file) are not part
// of the project. Throws when the list cannot be had or is empty: checking nothing is never a pass.
function scan(dir) {
  const tracked = git(dir, 'ls-files', '-z').split('\0').filter(Boolean);
  if (!tracked.length) throw new Error(`no tracked files in ${dir}`);
  const hits = [];
  for (const rel of tracked) {
    if (ALLOWED.has(rel) || /\.(png|jpg|ico)$/.test(rel)) continue;
    let text;
    try {
      text = fs.readFileSync(path.join(dir, rel), 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') continue; // deleted in the working tree
      throw e;
    }
    const found = findOld(text);
    if (found.length) hits.push(`${rel}: ${found.join(', ')}`);
  }
  return { tracked, hits };
}

test('the detector catches every respelling of the old names', () => {
  const old = ['ecc', 'harness'];
  const spellings = [
    old.join('-'), old.join('_').toUpperCase(), old.join(' '), old.join(''), 'Ecc' + 'Harness', old.join('.'),
    "path.join(os.homedir(), '." + 'eh' + "')", 'C:\\Users\\<name>\\.' + 'eh' + '\\w', '~/.' + 'eh' + '/w', '.' + 'eh'
  ];
  for (const s of spellings) assert.ok(findOld(s).length > 0, `not detected: ${s}`);
  // the repository's previous name (built from parts: tests/repo-name.test.js keeps the literal out of every file)
  for (const ok of ['haku' + '-harness', '.haku/w', 'the ECC project', 'some.method()', 'whenever']) {
    assert.deepStrictEqual(findOld(ok), [], `false positive: ${ok}`);
  }
});

test('no old project names remain outside the licence credit and the upgrade guide', () => {
  const { tracked, hits } = scan(root);
  assert.ok(tracked.length > 50, 'expected the whole file list');
  assert.deepStrictEqual(hits, []);
});

const tempDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('mutation: a tracked file with an old name is reported, an untracked one is not', t => {
  const dir = tempDir(t, 'haku-rename-');
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  };
  const oldName = ['ecc', 'harness'].join('-');
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.name', 't');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'core.autocrlf', 'false');
  write('clean.md', 'fine\n');
  write('docs/tracked.md', `see ${oldName}\n`);
  write('home.txt', '~/.' + 'eh' + '/w\n');
  write('LICENSE', `${oldName}\n`); // allowed
  write('logo.png', `${oldName}\n`); // image
  write('gone.md', `${oldName}\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'x');
  fs.rmSync(path.join(dir, 'gone.md'));
  write('.claude/worktrees/old/README.md', `${oldName}\n`);
  write('scratch.md', `${oldName}\n`);
  assert.deepStrictEqual(scan(dir).hits.map(h => h.split(':')[0]), ['docs/tracked.md', 'home.txt']);
});

test('the scan fails, never passes, where git gives no file list', t => {
  const dir = tempDir(t, 'haku-rename-none-');
  fs.writeFileSync(path.join(dir, 'a.md'), 'fine\n');
  assert.throws(() => scan(dir), /git ls-files|no tracked files/, 'not a git repository');
  git(dir, 'init', '-q');
  assert.throws(() => scan(dir), /no tracked files/, 'nothing tracked');
});

test('plugin and marketplace use the new name and agree on it', () => {
  const read = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
  const plugin = read('.claude-plugin/plugin.json');
  const market = read('.claude-plugin/marketplace.json');
  assert.strictEqual(plugin.name, 'haku');
  assert.strictEqual(market.name, 'haku');
  assert.strictEqual(market.plugins[0].name, 'haku');
});
