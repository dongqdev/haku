'use strict';

// Claude Code installs a plugin into a cache keyed by its version, so a merged change that keeps the
// version never reaches an installed copy. The marketplace source is the whole repository, so anything
// that is not clearly documentation, tests or CI counts as shipped and must come with a higher version.
// README.md and its translations (README.en.md, README.ko-KR.md, ...) are documentation.
const EXEMPT = /^(?:(?:README(?:\.[A-Za-z]{2,3}(?:-[A-Za-z]{2,4})?)?\.md|LICENSE|\.gitignore)$|(?:tests|\.github)\/)/;

const needsBump = files => files.some(f => !EXEMPT.test(f.replace(/\\/g, '/')));

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

// Negative when a < b. Both must be valid x.y.z.
function compareVersions(a, b) {
  const pa = a.match(SEMVER).slice(1).map(Number);
  const pb = b.match(SEMVER).slice(1).map(Number);
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

// plugin.json, the marketplace entry and the Codex manifest must name the same version.
function manifestProblems(plugin, marketplace, codex) {
  const entry = ((marketplace && marketplace.plugins) || []).find(p => p.name === plugin.name);
  if (!entry) return [`marketplace.json has no entry for "${plugin.name}"`];
  if (!codex) return ['.codex-plugin/plugin.json is missing'];
  if (entry.version === plugin.version && codex.version === plugin.version) return [];
  return [`version mismatch: plugin.json ${plugin.version}, marketplace.json ${entry.version}, .codex-plugin/plugin.json ${codex.version}`];
}

// The version must be x.y.z, never lower than the base's, and strictly higher when shipped files changed.
function bumpProblems({ changedFiles, baseVersion, version }) {
  if (!SEMVER.test(String(version))) return [`version "${version}" is not x.y.z`];
  if (!SEMVER.test(String(baseVersion))) return [`base version "${baseVersion}" is not x.y.z`];
  const cmp = compareVersions(version, baseVersion);
  if (cmp < 0) return [`version ${version} is lower than the base's ${baseVersion}`];
  if (needsBump(changedFiles) && cmp === 0) {
    return [`the plugin's files changed but the version is still ${version}; raise it in plugin.json and marketplace.json`];
  }
  return [];
}

// The version a PR should carry: the base's patch + 1 when shipped files changed and the current version
// does not already beat the base; otherwise unchanged. Computed from the base, so it survives a rebase.
function targetVersion({ changedFiles, baseVersion, version }) {
  if (!needsBump(changedFiles) || compareVersions(version, baseVersion) > 0) return version;
  const [major, minor, patch] = baseVersion.match(SEMVER).slice(1).map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

// One line for a bump run that left the version alone: why, and what to do next. changedFiles are the
// committed changes against the base, uncommittedFiles the staged, unstaged and untracked ones.
function notRaisedReason({ changedFiles, uncommittedFiles, base, baseVersion, version }) {
  if (!SEMVER.test(String(version)) || !SEMVER.test(String(baseVersion))) {
    return `a version is not x.y.z; next: fix it in the manifests, then run check-version.js ${base}`;
  }
  const cmp = compareVersions(version, baseVersion);
  if (cmp > 0) {
    return `the version already beats the base; next: commit the three manifests if they are not committed yet, then run check-version.js ${base}`;
  }
  const onlyUncommitted = !changedFiles.length && uncommittedFiles.length;
  const why = onlyUncommitted
    ? 'there are only uncommitted changes and no shipped file is among them'
    : 'no shipped files changed against the base (committed or uncommitted)';
  if (cmp < 0) return `${why}, but the version is lower than the base's; next: merge ${base} into this branch and run this again`;
  const next = onlyUncommitted ? 'commit them, no bump is needed' : 'nothing to do, run this again after changing a shipped file';
  return `${why}; next: ${next}`;
}

// What to add to the line of a raising run: when no committed change asked for it, name the files that did.
const NAMED = 3;
function uncommittedOnlyNote({ changedFiles, uncommittedFiles }) {
  if (needsBump(changedFiles)) return '';
  const files = [...new Set(uncommittedFiles)].filter(f => needsBump([f])).sort();
  const more = files.length > NAMED ? ` and ${files.length - NAMED} more` : '';
  return `: raised only for uncommitted files: ${files.slice(0, NAMED).join(', ')}${more}`;
}

module.exports = { needsBump, compareVersions, manifestProblems, bumpProblems, targetVersion, notRaisedReason, uncommittedOnlyNote };
