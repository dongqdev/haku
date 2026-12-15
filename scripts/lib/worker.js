'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { slugify, stripPrefix, issueType, labelNames, dependsOn, stripNonClaims, BASE_LABEL } = require('./model');
const { harnessSection } = require('./worker-mode');
const { scopeOf } = require('./weaken');
const { closureDetail, mergeTimes } = require('./reconcile');
const { DEFAULT_MAX_WORKERS } = require('./config');

const GIT_TIMEOUT_MS = 60000;

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

// Worktrees live under a short root (default ~/.haku/w) so Windows' 260-char path limit
// is not hit by deep repo paths; override with HAKU_HOME.
function workerRoot(home) {
  return path.join(home || process.env.HAKU_HOME || path.join(os.homedir(), '.haku'), 'w');
}

function recordDir(cwd) {
  const common = path.resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir']));
  return path.join(common, 'haku');
}

function listWorkers(cwd) {
  const dir = recordDir(cwd);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => /^worker-\d+\.json$/.test(f))
    .map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
    .sort((a, b) => a.issue - b.issue);
}

// With a host, the issue must exist, be open and be a task: workers never own stories or milestones.
// The issue is read by its number, not through the list: a list can lag for seconds after an issue is created.
function assertTaskIssue(host, issue) {
  let found;
  try {
    found = host.getIssue(issue);
  } catch (err) {
    throw new Error(`issue #${issue} not found or not readable: ${String(err.message).split('\n')[0]}`);
  }
  if (!found) throw new Error(`issue #${issue} not found`);
  // `gh issue view` also answers for pull requests and for issues of other tools: only a haku issue is work.
  if (/\/pull\/\d+/.test(String(found.url || ''))) throw new Error(`#${issue} is a pull request, not an issue`);
  if (!labelNames(found).includes(BASE_LABEL)) throw new Error(`issue #${issue} is not a haku issue (no "${BASE_LABEL}" label)`);
  if (issueType(found) !== 'task') throw new Error(`issue #${issue} is not a task (type: ${issueType(found) || 'none'})`);
  if (found.state !== 'open') throw new Error(`issue #${issue} is not open`);
  return found;
}

// The first line of whatever a host threw: not every throw is an Error, and the result is never empty.
const firstLine = err => String((err && err.message) || err || '').split(/[\r\n]/)[0] || 'unknown error';

// A task must not start while an issue on its "Depends-On:" line is open: its branch would be cut from a base that
// lacks that work. The line is read from the Harness section (the whole body of a hand-written issue without one),
// with the same parser `status` uses. A dependency that cannot be read is a refusal too, never a pass.
// Returns the dependencies that are closed, as read, for closedDependencyWarnings.
function assertDependenciesClosed(host, task, issue) {
  const body = String(task.body || '');
  const section = harnessSection(stripNonClaims(body));
  const open = [];
  const unreadable = [];
  const closed = [];
  for (const n of new Set(dependsOn({ body: section === null ? body : section }))) {
    let state = null;
    let found = null;
    let why = 'no state in the answer';
    try {
      found = host.getIssue(n);
      if (found) state = found.state;
      else why = 'not found';
    } catch (err) {
      why = firstLine(err);
    }
    if (state === 'open') open.push(`#${n}`);
    // "merged" is how gh answers when the number is a merged pull request: that work is in
    else if (state === 'closed') closed.push({ number: n, found });
    else if (state !== 'merged') unreadable.push(`#${n} (${state ? `unknown state "${state}"` : why})`);
  }
  const reasons = [];
  if (open.length) reasons.push(`it depends on open issue(s) ${open.join(', ')} (Depends-On); finish and close them first`);
  if (unreadable.length) reasons.push(`its dependency could not be read: ${unreadable.join(', ')}`);
  if (reasons.length) throw new Error(`refusing to start a worker for #${issue}; ${reasons.join('; ')}`);
  return closed;
}

const CLOSURE_REASONS = {
  accepted: 'it was recorded as closed on purpose without a merged pull request',
  'open-pr': 'it is closed without a merged pull request (a linked pull request is still open)',
  'closed-pr': 'it is closed without a merged pull request into the default branch (linked pull requests were closed unmerged or merged elsewhere)',
  none: 'it is closed without a merged pull request'
};

// Why a closed dependency may not have delivered its work, or null when merged work closed it. The verdict is
// reconcile's own audit. The list of merged pull requests is read only when the closing event alone does not show a
// merge (reconcile closes tasks by hand after their pull request merged), and once for all dependencies.
// A story or milestone is closed by roll-up and never by a pull request, so only "not planned" is said about it.
function closureConcern(host, number, found, mergedInfo) {
  if (/\/pull\/\d+/.test(String(found.url || ''))) return 'it is a pull request that was closed without being merged';
  const unchecked = why => `whether its work was merged could not be checked${why ? ` (${why})` : ''}`;
  let base;
  try {
    base = host.defaultBranch();
  } catch (err) {
    return unchecked(firstLine(err));
  }
  let detail = closureDetail(host, number, base);
  if (detail.kind === 'merged') return null;
  if (detail.stateReason === 'not_planned') return 'it was closed as not planned';
  if (detail.kind === 'unknown') return unchecked('its closing history could not be read');
  if (['story', 'milestone'].includes(issueType(found))) return null;
  const merged = mergedInfo(base);
  if (merged.error) return unchecked(merged.error);
  // Without a merged pull request that names it the audit would get the same inputs, so the host is not asked again.
  const mergedAt = merged.times.get(number);
  if (mergedAt !== undefined) detail = closureDetail(host, number, base, mergedAt);
  if (detail.kind === 'merged') return null;
  return detail.kind === 'unknown' ? unchecked('its closing history could not be read') : CLOSURE_REASONS[detail.kind];
}

// Warnings only: a closed dependency never blocks a start. Advice must not fail it either.
function closedDependencyWarnings(host, closed) {
  let cache = null;
  const mergedInfo = base => {
    if (!cache) {
      try {
        cache = { times: mergeTimes(host.listMergedPrs(base)) };
      } catch (err) {
        cache = { error: firstLine(err) };
      }
    }
    return cache;
  };
  const warnings = [];
  for (const { number, found } of closed) {
    const concern = closureConcern(host, number, found, mergedInfo);
    if (concern) warnings.push(`dependency #${number} (Depends-On) is closed, but ${concern}; the new branch may lack the work this task expects`);
  }
  return warnings;
}

// Adds facts to a worker's record (for example the session it runs in).
function updateRecord(cwd, issue, patch) {
  const file = path.join(recordDir(cwd), `worker-${issue}.json`);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...record, ...patch }, null, 2));
  return { ...record, ...patch };
}

// The main checkout, even when cwd is itself a linked worktree.
const mainCheckout = cwd => path.dirname(path.resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir'])));

// Links git-ignored dependency folders (node_modules ...) from the main checkout into a fresh worktree so the
// worker's tests and `verify --cwd` run without setup. A symlink is not matched by a "node_modules/" ignore rule,
// so the name is added to the repository's local info/exclude (never committed) to keep `git add -A` and the
// worker-rm uncommitted-file check away from it. Names missing in the main checkout are skipped.
function linkDependencies(cwd, dir, names) {
  const linked = [];
  const top = mainCheckout(cwd);
  for (const name of names) {
    const src = path.resolve(top, name);
    const dest = path.resolve(dir, name);
    // A symlinked parent could point outside the repository: only real paths inside it are linked.
    let real;
    try { real = fs.realpathSync(src); } catch (e) { continue; }
    if (path.relative(fs.realpathSync(top), real).startsWith('..') || path.relative(top, src).startsWith('..') || fs.existsSync(dest)) continue;
    // A convenience must not abort worker creation: a link that cannot be made is skipped.
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.symlinkSync(src, dest, process.platform === 'win32' ? 'junction' : 'dir');
      linked.push(name);
    } catch (e) {
      console.error(`[haku] warning: could not link ${name} into the worktree: ${e.message}`);
    }
  }
  if (linked.length) {
    const exclude = path.resolve(cwd, git(cwd, ['rev-parse', '--git-path', 'info/exclude']));
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    const have = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8').split('\n') : [];
    const add = linked.map(n => `/${n.replace(/\\/g, '/')}`).filter(l => !have.includes(l));
    if (add.length) fs.appendFileSync(exclude, `${have.length && have[have.length - 1] !== '' ? '\n' : ''}${add.join('\n')}\n`);
  }
  return linked;
}

// A fresh worktree of a Node project whose main checkout is installed but which has no node_modules itself fails
// its first test run in a way that looks like unrelated environment trouble, so it is said up front, with the
// remedy. Nothing is installed or run here. Null when there is nothing to warn about, or when that cannot be told:
// advice must never fail a worker start that has already made its worktree.
function dependencyWarning(cwd, dir, configured) {
  try {
    return missingModulesAdvice(cwd, dir, configured);
  } catch (e) {
    return null;
  }
}

function missingModulesAdvice(cwd, dir, configured) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const declares = ['dependencies', 'devDependencies'].some(k => {
    const field = pkg && pkg[k];
    return field !== null && typeof field === 'object' && !Array.isArray(field) && Object.keys(field).length > 0;
  });
  if (!declares || fs.existsSync(path.join(dir, 'node_modules')) || !fs.existsSync(path.join(mainCheckout(cwd), 'node_modules'))) return null;
  const start = `the new worktree ${dir} has no node_modules although package.json declares dependencies, so tests and verify there will likely fail with missing modules. `;
  if (configured.includes('node_modules')) return `${start}"linkFromMain" names node_modules but it could not be linked: install the dependencies in the worktree.`;
  const names = [...configured, 'node_modules'].map(n => JSON.stringify(n)).join(', ');
  return `${start}Remedy: put "linkFromMain": [${names}] in .haku/config.json (it applies to workers started afterwards), or install the dependencies in the worktree.`;
}

// Removes only the links startWorker made (and only if they are still symlinks): the main checkout's folders stay.
function unlinkDependencies(dir, names) {
  for (const name of names || []) {
    const p = path.join(dir, name);
    try { if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p); } catch (e) { /* already gone */ }
  }
}

function startWorker({ cwd, issue, title, base, home, host, maxWorkers = DEFAULT_MAX_WORKERS, linkFromMain = [] }) {
  const found = host ? assertTaskIssue(host, issue) : null;
  const closed = found ? assertDependenciesClosed(host, found, issue) : [];
  const existing = listWorkers(cwd);
  if (existing.some(w => w.issue === issue)) throw new Error(`worker for #${issue} already exists`);
  if (existing.length >= maxWorkers) {
    const held = existing.map(w => `#${w.issue}`).join(', ');
    throw new Error(`worker limit reached (${existing.length}/${maxWorkers}, held by ${held}); finish or remove one first. `
      + 'One may be a stale worker whose pull request is already merged but which was never removed: check with '
      + '`issues.js worker-list`, `issues.js pr-state --issue N` for each listed worker (state "merged"), '
      + 'and `issues.js reconcile` (dry-run: merged work whose issue is still open)');
  }
  const repoName = path.basename(git(cwd, ['rev-parse', '--show-toplevel'])).slice(0, 12);
  const branch = `task/${issue}-${slugify(stripPrefix(title))}`;
  const dir = path.join(workerRoot(home), `${repoName}-${issue}`);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  git(cwd, ['worktree', 'add', '-b', branch, dir, base]);

  // The Scope as the task declared it when work began: the worker can edit the issue later, so the merge check
  // compares against this copy.
  const scope = found ? scopeOf(found.body) : null;
  const linked = linkDependencies(cwd, dir, linkFromMain);
  const record = { issue, branch, path: dir, base, startedAt: new Date().toISOString(), ...(scope ? { scope } : {}), ...(linked.length ? { linked } : {}) };
  const rdir = recordDir(cwd);
  fs.mkdirSync(rdir, { recursive: true });
  fs.writeFileSync(path.join(rdir, `worker-${issue}.json`), JSON.stringify(record, null, 2));
  const warnings = [...closedDependencyWarnings(host, closed), dependencyWarning(cwd, dir, linkFromMain)].filter(Boolean);
  return warnings.length ? { ...record, warnings } : record;
}

const gitTry = (cwd, args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
};

const list = (lines, max = 10) => {
  const shown = lines.slice(0, max).map(l => `    ${l}`).join('\n');
  return lines.length > max ? `${shown}\n    ... and ${lines.length - max} more` : shown;
};

// Commits of `tip` that the merged head does not contain, as "sha subject" lines. Anything that cannot
// be checked is a refusal, never a pass: an unknown commit might be work that would be lost.
function commitsBeyond(cwd, prHead, tip, what) {
  if (tip === prHead) return [];
  if (!gitTry(cwd, ['cat-file', '-e', `${tip}^{commit}`]).ok || !gitTry(cwd, ['cat-file', '-e', `${prHead}^{commit}`]).ok) {
    throw new Error(`the ${what} (${tip.slice(0, 7)}) or the merged head (${prHead.slice(0, 7)}) is not in this repository; fetch and retry`);
  }
  const r = gitTry(cwd, ['log', '--format=%h %s', `${prHead}..${tip}`]);
  if (!r.ok) throw new Error(`could not compare the ${what} with the merged head: ${r.err}`);
  return r.out ? r.out.split('\n') : [];
}

// What a git operation in progress means for the worktree: a half-done rebase or merge holds work that
// `status` can show as clean (an amended commit during `rebase -i`, for instance).
const IN_PROGRESS = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'];

function operationInProgress(worktree) {
  for (const name of IN_PROGRESS) {
    const r = gitTry(worktree, ['rev-parse', '--git-path', name]);
    if (r.ok && fs.existsSync(path.resolve(worktree, r.out))) return name;
  }
  return null;
}

// "sha refname" lines of `git ls-remote` for exactly refs/heads/<branch>. ls-remote matches by name
// suffix, so `a/task/7-x` would also answer a query for `task/7-x`; only the exact ref counts.
function remoteBranchTip(cwd, branch) {
  const r = gitTry(cwd, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]);
  if (!r.ok) return { ok: false, err: r.err };
  const hit = r.out.split('\n').map(l => l.split(/\s+/)).find(([, ref]) => ref === `refs/heads/${branch}`);
  return { ok: true, tip: hit ? hit[0] : null };
}

// Deletes the remote branch only if it still points at the commit that was just checked. Someone pushing in
// between (the accident this gate exists for) makes the lease fail and the branch stays.
function deleteRemoteBranch(cwd, branch, expectedTip) {
  const r = gitTry(cwd, ['push', 'origin', `--force-with-lease=refs/heads/${branch}:${expectedTip}`, '--delete', branch]);
  return { deleted: r.ok, error: r.ok ? null : r.err };
}

// gate is the result of done-gate.doneCheck. Nothing is deleted without a passing gate, and even with one
// not while the worktree holds uncommitted files, a rebase or merge is half done, HEAD is not on the task
// branch (or holds commits beyond the merged head), or the branch holds commits the merged pull request did
// not contain. Every check runs before the first deletion, so a refusal leaves everything in place.
// abandon skips the gate; discard is the explicit "throw the uncommitted files away".
// With deleteRemote and a passing gate the remote task branch is deleted too (a branch the host already
// deleted is not an error); abandoned work keeps its remote branch.
function removeWorker({ cwd, issue, gate, abandon = false, discard = false, deleteRemote = false, sessions = null }) {
  const record = listWorkers(cwd).find(w => w.issue === issue);
  if (!record) throw new Error(`no worker for #${issue}`);
  if (!abandon && !(gate && gate.ok)) {
    const missing = gate && gate.missing ? gate.missing.join(', ') : 'gate result';
    throw new Error(`refusing to delete worker #${issue}; missing: ${missing}`);
  }

  const present = fs.existsSync(record.path);
  // What the checks are about to look at, taken before the first of them: if it differs right before the deletion,
  // someone was still working and nothing is deleted.
  const snapshot = () => {
    const st = present ? gitTry(record.path, ['status', '--porcelain']) : { ok: true, out: '' };
    const tip = gitTry(cwd, ['rev-parse', record.branch]);
    const head = present ? gitTry(record.path, ['rev-parse', 'HEAD']) : { ok: true, out: '' };
    return [st, tip, head].map(r => (r.ok ? r.out : 'unreadable')).join('|');
  };
  const before = snapshot();
  const status = present ? gitTry(record.path, ['status', '--porcelain', '--ignored']) : { ok: true, out: '' };
  if (!status.ok) throw new Error(`refusing to delete worker #${issue}; could not read the worktree status: ${status.err}`);
  const lines = status.out ? status.out.split('\n') : [];
  const dirty = lines.filter(l => !l.startsWith('!! '));
  // Ignored files (for example a local .env) are deleted with the worktree; they are reported, not refused,
  // because build output such as node_modules would otherwise block every cleanup.
  const ignored = lines.filter(l => l.startsWith('!! ')).map(l => l.slice(3));
  if (dirty.length && !discard) {
    throw new Error(`refusing to delete worker #${issue}; ${dirty.length} uncommitted file(s) would be lost:\n${list(dirty, 20)}\n`
      + '    commit them, or pass --discard to throw them away');
  }
  const ongoing = present ? operationInProgress(record.path) : null;
  if (ongoing && !discard) {
    throw new Error(`refusing to delete worker #${issue}; a ${ongoing} operation is in progress in the worktree and may hold work that is not committed yet`);
  }

  let discarded = { commits: 0, files: dirty.length };
  if (!abandon) {
    if (!gate.prHead) throw new Error(`refusing to delete worker #${issue}; the gate did not report the merged pull request's head commit`);
    const tip = git(cwd, ['rev-parse', record.branch]);
    const extra = commitsBeyond(cwd, gate.prHead, tip, 'local branch');
    if (extra.length) {
      throw new Error(`refusing to delete worker #${issue}; ${extra.length} commit(s) on ${record.branch} came after the merged pull request and would be lost:\n${list(extra)}\n`
        + '    put them in a follow-up pull request first');
    }
    // The worktree's own HEAD. Checked out on another branch, its commits live on that branch, which
    // the removal does not touch. Detached, they belong to no branch and would be lost.
    if (present) {
      const onBranch = gitTry(record.path, ['symbolic-ref', '-q', 'HEAD']);
      if (!onBranch.ok) {
        const head = gitTry(record.path, ['rev-parse', 'HEAD']);
        if (!head.ok) throw new Error(`refusing to delete worker #${issue}; could not read the worktree's HEAD: ${head.err}`);
        const lost = commitsBeyond(cwd, gate.prHead, head.out, "worktree's HEAD");
        if (lost.length) {
          throw new Error(`refusing to delete worker #${issue}; the worktree's HEAD is detached and holds ${lost.length} commit(s) that no branch contains:\n${list(lost)}`);
        }
      }
    }
  } else {
    // Commits reachable from the branch or from the worktree's HEAD that the base does not have. null means
    // "could not be counted", which is reported as unknown rather than as zero.
    const count = gitTry(present ? record.path : cwd, ['rev-list', '--count', record.branch, ...(present ? ['HEAD'] : []), `^${record.base}`]);
    discarded.commits = count.ok ? Number(count.out) : null;
  }

  let remoteTip = null;
  if (!abandon && deleteRemote && /^task\//.test(record.branch)) {
    const remote = remoteBranchTip(cwd, record.branch);
    if (!remote.ok) throw new Error(`refusing to delete worker #${issue}; could not read the remote branch: ${remote.err}`);
    remoteTip = remote.tip;
    if (remoteTip) {
      const beyond = commitsBeyond(cwd, gate.prHead, remoteTip, 'remote branch');
      if (beyond.length) {
        throw new Error(`refusing to delete worker #${issue}; ${beyond.length} commit(s) on origin/${record.branch} came after the merged pull request:\n${list(beyond)}`);
      }
    }
  }

  // A session still running in the worktree could commit between the checks above and the deletion below. So it is
  // stopped first, and what the checks looked at is compared once more: if anything moved, nothing is deleted.
  const sessionResult = { stopped: null, removed: null, error: null };
  if (record.sessionId && sessions) {
    const stop = sessions.stop(record.sessionId);
    sessionResult.stopped = stop.stopped;
    sessionResult.error = stop.error || null;
    // A session that cannot be stopped may still be writing into the worktree: delete nothing.
    if (!stop.stopped) {
      throw new Error(`refusing to delete worker #${issue}; its session ${record.sessionId} could not be stopped (${stop.error || 'unknown reason'}); stop it yourself with: claude stop ${record.sessionId}`);
    }
  }
  if (snapshot() !== before) {
    throw new Error(`refusing to delete worker #${issue}; the worktree changed while it was being checked (a session or a subagent was still working), so nothing was deleted (run worker-rm again to check the new state)`);
  }

  if (present) unlinkDependencies(record.path, record.linked);
  if (present) git(cwd, ['worktree', 'remove', '--force', record.path]);
  else git(cwd, ['worktree', 'prune']);
  // Squash/rebase merges leave the branch unmerged from git's point of view, hence -D.
  git(cwd, ['branch', '-D', record.branch]);
  fs.rmSync(path.join(recordDir(cwd), `worker-${issue}.json`), { force: true });
  let remoteBranchDeleted = false;
  let remoteBranchKept = null;
  if (remoteTip) {
    const r = deleteRemoteBranch(cwd, record.branch, remoteTip);
    remoteBranchDeleted = r.deleted;
    if (!r.deleted) remoteBranchKept = r.error;
  }
  // The worktree is gone, so deleting the stopped session cannot lose anything; trouble is reported, not thrown.
  if (record.sessionId && sessions) {
    const rm = sessions.remove(record.sessionId);
    sessionResult.removed = rm.removed;
    sessionResult.error = sessionResult.error || rm.error || null;
  }
  if (record.briefFile) fs.rmSync(record.briefFile, { force: true });
  const session = record.sessionId && sessions ? sessionResult : null;
  return { ...record, remoteBranchDeleted, remoteBranchKept, discarded, ignoredFilesDeleted: ignored.slice(0, 20), session };
}

// Written on the task issue when the user chose to clean a worker although no post-merge verification could be recorded.
const VERIFICATION_WAIVED_MARKER = '<!-- haku:verification-waived -->';

// The gate result without its post-merge-verification item; every other item (merged PR, closed issue, summary) still counts.
function waivePostMergeVerification(gate) {
  const missing = ((gate && gate.missing) || []).filter(m => !String(m).startsWith('post-merge-verification'));
  return { ...gate, missing, ok: missing.length === 0 };
}

// What stored evidence exists for the default branch tip (or the sha the caller names): reported, never required.
// Returns { evidence: '<sha> pass' | 'none', sha }.
function waiverEvidence(cwd, sha) {
  let target = sha || null;
  if (!target) {
    for (const ref of ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master']) {
      const r = gitTry(cwd, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
      if (r.ok && r.out) { target = r.out; break; }
    }
  }
  if (!target) return { evidence: 'none', sha: null };
  try {
    const found = require('./evidence').requireEvidence({ cwd, sha: target });
    return { evidence: `${found.sha} pass`, sha: found.sha };
  } catch (err) {
    return { evidence: 'none', sha: null };
  }
}

// The reason is free text inside a comment that other code scans for haku markers.
function checkWaiverReason(reason) {
  if (!reason || !String(reason).trim()) throw new Error('--reason <text> is required with --verification-waived: say why the verification could not be recorded');
  if (/<!--|-->/.test(String(reason))) throw new Error('--reason must not contain "<!--" or "-->": a comment marker inside the reason could be read as a haku marker');
}

function waiverComment(reason, evidence = 'none') {
  return `${VERIFICATION_WAIVED_MARKER}\nThe post-merge verification was waived by the user's choice when the worker was removed: ${String(reason).trim()}\nevidence: ${evidence}`;
}

module.exports = { waiverEvidence, checkWaiverReason, VERIFICATION_WAIVED_MARKER, waivePostMergeVerification, waiverComment, assertTaskIssue, startWorker, removeWorker, listWorkers, updateRecord, recordDir, workerRoot, deleteRemoteBranch, remoteBranchTip, DEFAULT_MAX_WORKERS };
