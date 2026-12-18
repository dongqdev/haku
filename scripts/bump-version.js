#!/usr/bin/env node
'use strict';

// Usage: bump-version.js [base-ref]   (default origin/main; run in a checkout that has <base-ref>)
// Sets plugin.json, marketplace.json and .codex-plugin/plugin.json to the base's patch + 1 when shipped files changed (committed,
// staged, unstaged or untracked and not ignored; untracked files under .haku/ and .claude/ do not count)
// and the version does not already beat the base. The single output line says why the version was not
// raised and what to do next, or names the files when only uncommitted ones made it rise.
// Safe to run again after a rebase: it never lowers or double-bumps.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { targetVersion, notRaisedReason, uncommittedOnlyNote } = require('./lib/version-check');

const git = (...args) => {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  return r.stdout;
};

// Untracked files here are haku's own drafts and the tool's local folders, not something about to ship.
const LOCAL_FOLDERS = /^\.(?:haku|claude)\//;

// For the uncommitted files only: NUL-separated names relative to the repository root, so that running from a
// subdirectory or a non-ASCII name changes nothing there. The committed diff in main() does not use -z.
const names = (...args) => git('-c', 'diff.relative=false', ...args).split('\0').filter(Boolean);
const uncommitted = () => [
  ...names('diff', '--name-only', '--no-renames', '-z', '--cached'),
  ...names('diff', '--name-only', '--no-renames', '-z'),
  ...names('ls-files', '--others', '--exclude-standard', '--full-name', '-z', '--', ':/').filter(f => !LOCAL_FOLDERS.test(f))
];

// Replace only the version value so the files keep their formatting.
const setVersion = (file, name, version) => {
  const text = fs.readFileSync(file, 'utf8');
  const json = JSON.parse(text);
  const holder = json.plugins ? json.plugins.find(p => p.name === name) : json;
  if (!holder) throw new Error(`${file} has no entry for "${name}"`);
  const re = new RegExp(`("name"\\s*:\\s*"${name}"[^{}]*?"version"\\s*:\\s*")[^"]+(")`);
  const alt = /("version"\s*:\s*")[^"]+(")/;
  const next = re.test(text) ? text.replace(re, `$1${version}$2`) : text.replace(alt, `$1${version}$2`);
  fs.writeFileSync(file, next);
};

// Real top-level folder of the repository that holds `dir`, or null when `dir` is not inside one.
const topLevel = dir => {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) return null;
  return fs.realpathSync.native(r.stdout.trim());
};

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

function main(base = 'origin/main') {
  const root = path.join(__dirname, '..');
  // The git calls below use the cwd while the files written are this script's own: refuse a mismatch.
  const own = topLevel(__dirname);
  const here = topLevel(process.cwd());
  if (!here) throw new Error(`refused: the current folder (${process.cwd()}) is not inside a git repository; run it inside ${own}`);
  if (!own || !samePath(own, here)) throw new Error(`refused: the current folder is in the repository ${here}, but this script belongs to ${own}; run it inside ${own}`);
  const pluginFile = path.join(root, '.claude-plugin/plugin.json');
  const marketFile = path.join(root, '.claude-plugin/marketplace.json');
  const codexFile = path.join(root, '.codex-plugin/plugin.json');
  const plugin = JSON.parse(fs.readFileSync(pluginFile, 'utf8'));
  const baseVersion = JSON.parse(git('show', `${base}:.claude-plugin/plugin.json`)).version;
  const changedFiles = git('diff', '--name-only', '--no-renames', `${base}...HEAD`).split('\n').filter(Boolean);
  const uncommittedFiles = uncommitted();
  const version = targetVersion({ changedFiles: [...changedFiles, ...uncommittedFiles], baseVersion, version: plugin.version });
  setVersion(pluginFile, plugin.name, version);
  setVersion(marketFile, plugin.name, version);
  setVersion(codexFile, plugin.name, version);
  const note = version === plugin.version
    ? `: not raised, ${notRaisedReason({ changedFiles, uncommittedFiles, base, baseVersion, version })}`
    : uncommittedOnlyNote({ changedFiles, uncommittedFiles });
  console.log(`[version] ${baseVersion} (base) -> ${version}${note}`);
  return 0;
}

try {
  process.exit(main(process.argv[2]));
} catch (err) {
  console.error(`[version] ${err.message}`);
  process.exit(1);
}
