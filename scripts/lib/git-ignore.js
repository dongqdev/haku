'use strict';

const { spawnSync } = require('child_process');

// Returns a function telling whether a path (from the repository root, "/" separated, a folder with a trailing "/")
// is left out of git: an ignore rule matches it and nothing tracked sits at or under it. true, false, or null when
// git cannot answer (no repository, a path outside it, no git at all); a caller then reports nothing.
function ignoreChecker(cwd = process.cwd()) {
  const git = (dir, args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) return () => null;
  const root = top.stdout.trim();
  return file => {
    // "./" keeps a leading "-" or ":" from being read as an option or as pathspec magic.
    const arg = `./${file}`;
    // --no-index asks the ignore rules alone: with the index, git would read "[id]" as a pattern over tracked files.
    const rule = git(root, ['check-ignore', '-q', '--no-index', '--', arg]);
    if (rule.status === 1) return false;
    if (rule.status !== 0) return null;
    const tracked = git(root, ['--literal-pathspecs', 'ls-files', '-z', '--', arg]);
    return tracked.status === 0 ? tracked.stdout === '' : null;
  };
}

module.exports = { ignoreChecker };
