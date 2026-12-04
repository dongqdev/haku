'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { verifiedMarker } = require('./model');

// What `verify` really ran, kept per commit under the git common directory: never committed, and shared by every
// worktree of one clone. `verify-record` accepts a T1 pass only on the strength of such a record.

const KINDS = ['T1', 'T2', 'T3'];
const STATUSES = ['pass', 'fail'];
const MIN_SHA = 7;
const VERIFY_COMMAND = 'issues.js verify --profile <name> --base <ref> --cwd <dir>';

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${String(r.stderr || (r.error && r.error.message) || '').trim()}`);
  return r.stdout.trim();
}

function evidenceDir(cwd) {
  return path.join(path.resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir'])), 'haku', 'verify');
}

const headSha = cwd => git(cwd, ['rev-parse', '--verify', 'HEAD']);

// The flag is given explicitly: a repository set to hide untracked files must not make a dirty tree look clean.
const changes = (cwd, untracked) => git(cwd, ['status', '--porcelain', '--ignore-submodules=none', `--untracked-files=${untracked}`]);

function save(cwd, record) {
  const dir = evidenceDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${record.sha}.json`), JSON.stringify(record, null, 2));
}

// Called right before the command runs. The earlier record of this commit is replaced at once, so a run that is
// interrupted or throws leaves no old pass behind (the latest run wins). Returns the function that stores the result.
function startEvidence({ cwd, profile, base, trustWorkingCopy }) {
  const sha = headSha(cwd);
  let note = null;
  if (trustWorkingCopy) note = 'the command was read from the working copy, not from the base branch';
  else if (changes(cwd, 'normal')) note = 'the working tree had uncommitted or untracked files';
  const entry = { sha, profile, base };
  save(cwd, { ...entry, status: 'incomplete', exitCode: null, note });
  return ({ status, exitCode }) => {
    // The commit must still be what was tested. New untracked files left by the run itself (reports) do not matter.
    if (!note && (headSha(cwd) !== sha || changes(cwd, 'no'))) note = 'the run left uncommitted or untracked changes to tracked files, or moved HEAD';
    save(cwd, { ...entry, status, exitCode, note, time: new Date().toISOString() });
    return { sha, evidence: !note, ...(note ? { evidenceNote: note } : {}) };
  };
}

function readRecord(dir, name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  } catch (err) {
    return null;
  }
}

// The full sha of the stored verification that allows a T1 pass; throws with the reason otherwise.
function requireEvidence({ cwd, sha, reviewed }) {
  if (!sha) throw new Error('--sha <sha> is required to record a T1 pass');
  const wanted = String(sha).toLowerCase();
  if (!/^[0-9a-f]+$/.test(wanted) || wanted.length < MIN_SHA) throw new Error(`--sha needs a commit sha of at least ${MIN_SHA} characters`);
  const refuse = why => new Error(`T1 pass not recorded: ${why}. Run \`${VERIFY_COMMAND}\` on a clean checkout of that commit first`);
  const dir = evidenceDir(cwd);
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => n.startsWith(wanted) && n.endsWith('.json')) : [];
  if (!names.length) throw refuse(`there is no stored verification of ${wanted}`);
  if (names.length > 1) throw refuse(`${wanted} matches more than one verified commit; give a longer sha`);
  const found = readRecord(dir, names[0]);
  if (!found) throw refuse(`the stored verification of ${wanted} cannot be read`);
  if (found.note) throw refuse(`the latest verification of ${wanted} does not count: ${found.note}`);
  if (found.status === 'pass') return found.sha;
  if (found.status === 'review' && found.exitCode === 0) {
    if (reviewed) return found.sha;
    throw refuse(`the latest verification of ${wanted} asks for review; read the diff and add --reviewed, or verify again`);
  }
  throw refuse(`the latest verification of ${wanted} ended as "${found.status}"`);
}

// Posts the verification marker on the task. Only a T1 pass needs stored evidence: T2 is judged by CI, T3 by the user.
function recordVerification({ host, cwd, issue, kind, status, sha, reviewed }) {
  if (!KINDS.includes(kind)) throw new Error(`--kind must be one of ${KINDS.join(', ')}`);
  if (!STATUSES.includes(status)) throw new Error(`--status must be one of ${STATUSES.join(', ')}`);
  if (sha !== undefined && /\s/.test(sha)) throw new Error('--sha must not contain spaces');
  const recorded = kind === 'T1' && status === 'pass' ? requireEvidence({ cwd, sha, reviewed }) : sha;
  host.commentIssue(issue, `${verifiedMarker({ kind, status, sha: recorded })}\nVerification ${status} (${kind}).`);
  return { issue, kind, status, sha: recorded || null };
}

module.exports = { startEvidence, requireEvidence, recordVerification, evidenceDir };
