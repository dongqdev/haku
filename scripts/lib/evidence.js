'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { verifiedMarker, issueType, prRefs } = require('./model');
const { harnessSection, visibleText } = require('./worker-mode');
const { closureDetail, mergeTimes, childIndex, tasksUnder } = require('./reconcile');

// What `verify` really ran, kept per commit under the git common directory: never committed, and shared by every
// worktree of one clone. `verify-record` accepts a T1 pass only on the strength of such a record.

const KINDS = ['T1', 'T2', 'T3'];
const STATUSES = ['pass', 'fail'];
const MIN_SHA = 7;
const VERIFY_COMMAND = 'issues.js verify --profile <name> --base <ref> --cwd <dir>';
const REMOTE = 'refs/remotes/origin/';

// Every refusal says what to run next.
const refusal = why => new Error(`verification not recorded: ${why}. Run \`${VERIFY_COMMAND}\` on a clean checkout of the merged commit first, and point verify-record at that clone with --cwd <dir>`);
const firstLine = err => String(err.message).split('\n')[0];

const tryGit = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function git(cwd, args) {
  const r = tryGit(cwd, args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${String(r.stderr || (r.error && r.error.message) || '').trim()}`);
  return r.stdout.trim();
}

function evidenceDir(cwd) {
  return path.join(path.resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir'])), 'haku', 'verify');
}

const headSha = cwd => git(cwd, ['rev-parse', '--verify', 'HEAD']);

// A revision's commit sha, or null when it names no commit here.
function commitOf(cwd, rev) {
  const r = tryGit(cwd, ['rev-parse', '--verify', '-q', `${rev}^{commit}`]);
  return r.status === 0 ? r.stdout.trim() : null;
}

// The flag is given explicitly: a repository set to hide untracked files must not make a dirty tree look clean.
const changes = (cwd, untracked) => git(cwd, ['status', '--porcelain', '--ignore-submodules=none', `--untracked-files=${untracked}`]);

function save(cwd, record) {
  const dir = evidenceDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${record.sha}.json`), JSON.stringify(record, null, 2));
}

// Called right before the command runs. The earlier record of this commit is replaced at once, so a run that is
// interrupted or throws leaves no old pass behind (the latest run wins). Returns the function that stores the result.
// Storing never stops the verification itself (a read-only git directory): it only means there is no evidence.
function startEvidence({ cwd, profile, base, trustWorkingCopy }) {
  let sha = null;
  let baseSha = null;
  let note = null;
  const unreadable = err => `the state of the checkout could not be read: ${firstLine(err)}`;
  try {
    sha = headSha(cwd);
    baseSha = commitOf(cwd, base);
    if (trustWorkingCopy) note = 'the command was read from the working copy, not from the base branch';
    else if (changes(cwd, 'normal')) note = 'the working tree had uncommitted or untracked files';
  } catch (err) {
    note = unreadable(err);
  }
  // null when stored (or when there is no commit to store it under), else why not
  const store = result => {
    if (!sha) return null;
    try {
      save(cwd, { sha, profile, base, baseSha, ...result });
      return null;
    } catch (err) {
      return `the evidence could not be written: ${firstLine(err)}`;
    }
  };
  store({ status: 'incomplete', exitCode: null, note });
  return ({ status, exitCode }) => {
    try {
      // The commit must still be what was tested. New untracked files left by the run itself (reports) do not matter.
      if (!note && (headSha(cwd) !== sha || changes(cwd, 'no'))) note = 'the run left uncommitted or untracked changes to tracked files, or moved HEAD';
    } catch (err) {
      note = unreadable(err);
    }
    const why = store({ status, exitCode, note, time: new Date().toISOString() }) || note;
    return { sha, evidence: !why, ...(why ? { evidenceNote: why } : {}) };
  };
}

function readRecord(dir, name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  } catch (err) {
    return null;
  }
}

// The stored verification that allows a T1 pass; throws with the reason otherwise.
function requireEvidence({ cwd, sha, reviewed }) {
  if (!sha) throw refusal('--sha <sha> is required to record a T1 pass');
  const wanted = String(sha).toLowerCase();
  if (!/^[0-9a-f]+$/.test(wanted) || wanted.length < MIN_SHA) throw refusal(`--sha needs a commit sha of at least ${MIN_SHA} characters`);
  let dir;
  try {
    dir = evidenceDir(cwd);
  } catch (err) {
    throw refusal(`no git repository can be read at ${cwd}: ${firstLine(err)}`);
  }
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => n.startsWith(wanted) && n.endsWith('.json')) : [];
  if (!names.length) throw refusal(`there is no stored verification of ${wanted}`);
  if (names.length > 1) throw refusal(`${wanted} matches more than one verified commit; give a longer sha`);
  const found = readRecord(dir, names[0]);
  if (!found) throw refusal(`the stored verification of ${wanted} cannot be read`);
  if (found.note) throw refusal(`the latest verification of ${wanted} does not count: ${found.note}`);
  if (found.status === 'pass') return found;
  if (found.status === 'review' && found.exitCode === 0) {
    if (reviewed) return found;
    throw refusal(`the latest verification of ${wanted} asks for review; read the diff and add --reviewed, or verify again`);
  }
  throw refusal(`the latest verification of ${wanted} ended as "${found.status}"`);
}

// The remote default branch: origin/HEAD, else the remote branch the verification used as its base.
function remoteDefault(cwd, base) {
  const head = tryGit(cwd, ['symbolic-ref', '-q', `${REMOTE}HEAD`]);
  const named = String(base || '').replace(/^(refs\/remotes\/origin\/|refs\/heads\/|origin\/)/, '');
  const candidates = [head.status === 0 ? head.stdout.trim() : null, named && named !== 'HEAD' ? `${REMOTE}${named}` : null];
  const ref = candidates.find(c => c && c.startsWith(REMOTE) && commitOf(cwd, c));
  if (!ref) throw refusal('the default branch of origin cannot be determined; run `git fetch origin` and `git remote set-head origin --auto`');
  return { ref, name: ref.slice(REMOTE.length) };
}

const isAncestor = (cwd, sha, ref) => tryGit(cwd, ['merge-base', '--is-ancestor', sha, ref]).status === 0;

// A T1 pass speaks about merged code: the verified commit is on the remote default branch, and so is its base.
function requireMerged(cwd, found) {
  const { ref, name } = remoteDefault(cwd, found.base);
  if (!isAncestor(cwd, found.sha, ref)) {
    throw refusal(`${found.sha} is not on origin/${name}; verify the merge commit, not the task branch (run \`git fetch origin\` if it was just merged)`);
  }
  const byName = [name, `origin/${name}`, `refs/heads/${name}`, `${REMOTE}${name}`].includes(found.base);
  const byCommit = /^[0-9a-f]{7,64}([~^]\d*)*$/i.test(String(found.base)) && Boolean(found.baseSha) && isAncestor(cwd, found.baseSha, ref);
  if (!byName && !byCommit) throw refusal(`the verification used the base "${found.base}", not the default branch ${name} or a commit on it`);
}

// A "Name: value" line the task carries (its Harness section, else a visible line of a hand-written issue); null when none.
function harnessField(body, name) {
  const text = visibleText(String(body || ''));
  const section = harnessSection(text);
  const m = (section === null ? text : section).match(new RegExp(`^${name}:[ \\t]*(.*?)[ \\t\\r]*$`, 'im'));
  return m && m[1] ? m[1] : null;
}

// The issue the pass is recorded on, after checking that the verification ran the profile it asks for.
function requireProfile(host, number, found) {
  let issue;
  let wanted;
  try {
    issue = host.getIssue(number);
    wanted = harnessField(issue.body, 'Verify-Profile');
  } catch (err) {
    throw refusal(`issue #${number} could not be read for its Verify-Profile: ${firstLine(err)}`);
  }
  if (wanted && wanted !== found.profile) throw refusal(`issue #${number} asks for the profile "${wanted}", the verification ran "${found.profile}"`);
  return issue;
}

// The merged pull request tied to an issue that was merged last (by number when the times do not tell them apart).
function lastMerged(prs, number) {
  const when = pr => Date.parse(pr.mergedAt) || 0;
  return prs.filter(pr => prRefs(pr).has(number)).sort((a, b) => when(b) - when(a) || b.number - a.number)[0] || null;
}

const RETRY = 'if it was merged just now, run `git fetch origin` and retry in a moment';

// The pull request whose work closed this issue: the one the last close names, else (closed by hand after the merge,
// as reconcile does) the last merged one that refers to it.
function closingMerge(host, number, base, prs) {
  const { kind, closedByPr } = closureDetail(host, number, base, mergeTimes(prs).get(number));
  const last = lastMerged(prs, number);
  if (!closedByPr && !last) throw refusal(`no merged pull request into ${base} closes issue #${number}; ${RETRY}`);
  if (kind !== 'merged') throw refusal(`issue #${number} is closed, but merged work is not confirmed as what closed it (${kind}); ${RETRY}`);
  if (!closedByPr) return last;
  const named = prs.find(p => p.number === closedByPr);
  if (!named) throw refusal(`pull request #${closedByPr} closed issue #${number}, but it is not in the list of merged pull requests into ${base}; ${RETRY}`);
  return named;
}

// An issue that still shows as open (right after the merge, or reopened) is judged by the last merged pull request
// that refers to it, which must be newer than the last reopen: work from before it was found wanting.
function openMerge(host, number, base, prs) {
  const pr = lastMerged(prs, number);
  if (!pr) throw refusal(`no merged pull request into ${base} closes issue #${number}; ${RETRY}`);
  let reopenedAt;
  try {
    reopenedAt = host.issueClosers(number).reopenedAt;
  } catch (err) {
    throw refusal(`the reopen history of #${number} could not be read: ${firstLine(err)}; retry in a moment`);
  }
  if (reopenedAt && !(Date.parse(pr.mergedAt) > Date.parse(reopenedAt))) {
    throw refusal(`issue #${number} was reopened after pull request #${pr.number} was merged, or their order cannot be told; merge the new work first (${RETRY})`);
  }
  return pr;
}

// A T1 pass on a task contains the work of that task: the merge commit of the pull request that closed it.
function requireTaskMerge(host, cwd, number, issue, found) {
  let base;
  let prs;
  try {
    base = host.defaultBranch();
    prs = host.listMergedPrs(base);
  } catch (err) {
    throw refusal(`the merged pull request that closed #${number} could not be confirmed: ${firstLine(err)}; retry in a moment`);
  }
  const pr = (issue.state === 'closed' ? closingMerge : openMerge)(host, number, base, prs);
  if (!pr.mergeCommit) throw refusal(`the host gives no merge commit of pull request #${pr.number}; ${RETRY}`);
  if (!isAncestor(cwd, pr.mergeCommit, found.sha)) {
    throw refusal(`${found.sha} does not contain ${pr.mergeCommit}, the merge commit of pull request #${pr.number} that closed #${number}; verify that commit or a later one (${RETRY})`);
  }
}

// A failed read of the host is null; a mistake in the code (for example a host without the method) is not.
function hostRead(read) {
  try {
    return read();
  } catch (err) {
    if (err instanceof TypeError || err instanceof ReferenceError) throw err;
    return null;
  }
}

// The merged work of the closed tasks under a story or milestone, as far as the host can tell; nothing otherwise.
function childMerges(host, issue, number) {
  const issues = hostRead(() => host.listIssues());
  if (!issues) return [];
  const closed = tasksUnder({ ...issue, number }, childIndex(issues), new Map(issues.map(i => [i.number, i])))
    .filter(t => t.state === 'closed');
  if (!closed.length) return [];
  const prs = hostRead(() => host.listMergedPrs(host.defaultBranch()));
  if (!prs) return [];
  return closed.map(t => ({ task: t.number, pr: lastMerged(prs, t.number) })).filter(m => m.pr && m.pr.mergeCommit);
}

// A story or milestone is closed by roll-up and has no pull request of its own: it answers for its closed tasks.
function requireChildMerges(host, cwd, number, issue, found) {
  for (const { task, pr } of childMerges(host, issue, number)) {
    if (!isAncestor(cwd, pr.mergeCommit, found.sha)) {
      throw refusal(`${found.sha} does not contain ${pr.mergeCommit}, the merge commit of pull request #${pr.number} of the closed task #${task}; verify a commit after the last merge (${RETRY})`);
    }
  }
}

function requireWork(host, cwd, number, issue, found) {
  // Only a story or a milestone answers for its children; anything else, labelled or not, is judged as a task.
  const check = ['story', 'milestone'].includes(issueType(issue)) ? requireChildMerges : requireTaskMerge;
  check(host, cwd, number, issue, found);
}

// A host that is made only when it is first asked for something.
function lazyHost(create) {
  let host = null;
  return new Proxy({}, {
    get: (target, name) => (...args) => {
      if (!host) host = create();
      return host[name](...args);
    }
  });
}

// Posts the verification marker on the task. Only a T1 pass needs stored evidence: T2 is judged by CI, T3 by the user.
function recordVerification({ host, cwd, issue, kind, status, sha, reviewed }) {
  if (!KINDS.includes(kind)) throw refusal(`--kind must be one of ${KINDS.join(', ')}`);
  if (!STATUSES.includes(status)) throw refusal(`--status must be one of ${STATUSES.join(', ')}`);
  if (sha !== undefined && /\s/.test(sha)) throw refusal('--sha must not contain spaces');
  let recorded = sha;
  if (kind === 'T1' && status === 'pass') {
    const found = requireEvidence({ cwd, sha, reviewed });
    requireMerged(cwd, found);
    requireWork(host, cwd, issue, requireProfile(host, issue, found), found);
    recorded = found.sha;
  }
  host.commentIssue(issue, `${verifiedMarker({ kind, status, sha: recorded })}\nVerification ${status} (${kind}).`);
  return { issue, kind, status, sha: recorded || null };
}

module.exports = { startEvidence, requireEvidence, recordVerification, evidenceDir, harnessField, lazyHost };
