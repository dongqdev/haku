#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { createGitHubHost } = require('./lib/github-host');
const { reconcile, describeWarning, acceptClosedTask } = require('./lib/reconcile');
const { publish } = require('./lib/publish');
const { ignoreChecker } = require('./lib/git-ignore');
const { verify } = require('./lib/verify');
const { recordVerification, lazyHost } = require('./lib/evidence');
const { doneCheck } = require('./lib/done-gate');
const { startWorker, removeWorker, listWorkers, waivePostMergeVerification, waiverComment, waiverEvidence, checkWaiverReason } = require('./lib/worker');
const { prState } = require('./lib/pr-state');
const { branchName, SUMMARY_MARKER, baseLabelDefinitions, issueType, labelNames, WORK_KINDS } = require('./lib/model');
const { planLabelChange, ensureBaseLabels } = require('./lib/labels');
const { effectiveWorkerMode, launchGate } = require('./lib/worker-mode');
const { postResearch, trustedResearch } = require('./lib/research');
const { markRetroDone, retroDue, retroForStatus, renderRetroDue } = require('./lib/retro');
const { readConfig, linkFromMain, maxWorkers, titlePrefixOn, workerSettings } = require('./lib/config');
const { launchWorker, stopOnly, removeSession, withSessionStates } = require('./lib/session');
const { skeleton, checkBody, checkClosingLink, failBeforeFixWarnings } = require('./lib/pr-body');
const { buildStatus, renderStatus } = require('./lib/status');
const { buildTriage, renderTriage, closeForTriage } = require('./lib/triage');
const { renderChanges } = require('./lib/weaken');
const { prConfigChanges } = require('./lib/pr-config');
const { scopeAdd, parseFiles, checkReason, headTree } = require('./lib/scope-add');
const { checkProtection, renderProtection } = require('./lib/protection');
const { codexAgents } = require('./lib/codex-agents');
const { addCorrection, listCorrections, clearCorrections } = require('./lib/corrections');
const { listRepoNames, repoExists, checkNames, readUserConfig, planProject, createProject } = require('./lib/newproject');

const HELP = `haku issues

Usage:
  issues.js publish <draft.json> [--apply] [--orchestrator <id>] [--repo <owner/repo>]
  issues.js reconcile [--apply] [--only N,M | --except N,M] [--json] [--repo <owner/repo>]
  issues.js verify --profile <name> --base <ref> [--cwd <dir>] [--timeout-ms <N>] [--json]
  issues.js verify-record --issue <N> --kind <T1|T2|T3> --status <pass|fail> [--sha <sha>] [--reviewed] [--cwd <dir>]
  issues.js summary --issue <N> --file <summary.md>
  issues.js done-check --issue <N> [--json]
  issues.js worker-start --issue <N> --title <text> --base <branch> [--cwd <dir>]
  issues.js worker-launch --issue <N> --orchestrator <session name> [--base <branch>] [--cwd <dir>] [--user-approved]
  issues.js research-post --issue <N> --file <report.md> [--repo <owner/repo>]
  issues.js research-show --issue <N> [--repo <owner/repo>]
  issues.js retro-done --story <N> --file <summary.md> [--repo <owner/repo>]
  issues.js retro-done --story <N> --skip --reason <text> --user-approved [--repo <owner/repo>]
  issues.js retro-due [--json] [--repo <owner/repo>]
  issues.js worker-mode --issue <N> [--cwd <dir>] [--repo <owner/repo>]
  issues.js worker-list [--cwd <dir>]
  issues.js config [--cwd <dir>]
  issues.js worker-rm --issue <N> [--cwd <dir>] [--abandon] [--discard] [--verification-waived --reason <text> --user-approved [--sha <sha>]]
  issues.js pr-state --issue <N> [--branch <name>] [--cwd <dir>]
  issues.js status [--json] [--repo <owner/repo>]
  issues.js triage [--json] [--repo <owner/repo>]
  issues.js issue-close --issue <N> --reason <text> [--repo <owner/repo>]
  issues.js accept-close --issue <N> --reason <text> --user-approved [--repo <owner/repo>]
  issues.js pr-body --issue <N>
  issues.js scope-add --issue <N> --files <a,b> --reason <text> [--cwd <dir>] [--repo <owner/repo>]
  issues.js branch-protection [--mode <approve-each|auto-when-verified> | --story <N>] [--json] [--repo <owner/repo>]
  issues.js pr-config-changes --pr <number> [--issue <N>] [--json] [--repo <owner/repo>]
  issues.js pr-check --issue <N> [--file <body.md>] [--pr <number>] [--kind <design|dev|bug|docs|research|chore>] [--repo <owner/repo>]
  issues.js labels [--apply] [--json] [--repo <owner/repo>]
  issues.js label --issue <N> [--add <a,b>] [--remove <c>] [--repo <owner/repo>]
  issues.js branch --issue <N> --title <text>
  issues.js corrections add --text <sentence> | list | clear
  issues.js project-names --names <a,b,c> [--owner <account>]
  issues.js project-new --name <repo> --dir <parent folder> [--owner <account>] [--visibility private|public] [--apply]

publish       Dry-run by default; --apply creates the story/milestone/task issues. A newFiles path that git ignores is
              an error; an ignored Scope entry and an unsourced "the API has no ..." sentence are warnings.
              Progress is kept in <draft>.map.json so an interrupted run resumes.
reconcile     Dry-run by default; --apply closes merged-but-open tasks and rolls up. --only N,M closes just those (a number
              that is not in the plan is not closed and the reason is printed); --except N,M leaves those open. The guards still apply.
              A parent whose closed task has no merged pull request (open PR only, closed PR only, closed by hand, or not checkable) is held back.
worker-start  Refuses, before creating anything, a task whose Depends-On line names an issue that is open or cannot be read
              (worker-launch does the same). A dependency closed as not planned or without a merged pull request, or one
              where that cannot be checked, is named in the result's warnings and does not block. The limit of workers
              is maxWorkers in .haku/config.json (default 2).
accept-close  Records that the user closed a task on purpose without a merged PR, so its parent may roll up.
verify        Exit 0 = pass, 1 = fail, 2 = review needed (see reasons). The JSON exitCode is the test command's own exit code;
              outputTail shows the end of its output (secrets masked) when it failed. The result is kept per commit in the
              git common directory; a run on a tree with uncommitted or untracked files does not count (evidence: false).
              The command is stopped (with its child processes) after 600000 ms; --timeout-ms or a profile's timeoutMs sets 1..21600000.
verify-record A T1 pass needs --sha (7 characters or more) of a commit on origin's default branch whose latest stored
              verification passed, or asked for review (then add --reviewed after reading the diff), with the task's
              Verify-Profile and the default branch (or a commit on it) as base. On a story or milestone the commit must also
              contain the merge commits of its closed tasks, where they can be determined; on any other issue (a task) that
              of the merged pull request that closed it, newer than its last reopen. Failures, T2 and T3 need none of this.
done-check    Exit 0 only when a worker may be deleted. A task whose Verify-Kind is T1 needs a T1 pass.
project-names Checks candidate repository names against the account's existing repositories (read-only).
branch-protection  Reports whether the default branch is protected (protected, unprotected, unavailable = plan limit, unknown)
              and which merge modes are allowed: without protection only approve-each. Read-only.
scope-add     Adds files to the Scope line in an open task's Harness section (duplicates are ignored) and comments the reason and
              the previous value (one line); the rest of the body is untouched. A wildcard needs a named folder in front. Warnings: a name that
              is a folder on HEAD of --cwd (the whole folder is covered), a running worker, overlap with another open task.
pr-config-changes  Lists the files of a pull request that could weaken its own checks (lint, CI, test runner, .haku); a warning for the
              merge-approval screen, never a block. Out-of-scope files (not in the task's Scope) come first.
labels        Lists the labels haku owns (base, type, kind, state) with colours; --apply creates them on the repository.
label         Adds or removes one issue's state labels (deferred, blocked, needs-user) and sets its kind label; an issue keeps
              exactly one kind. Other labels are refused.
research-post Posts a researcher's report on an open task as an untrusted-data comment (marker first). Refuses a report that
              looks like it holds a token, key, password or personal path, and one over 20000 characters.
research-show Prints the research reports of a task that carry the marker and come from the owner, a member or a collaborator.
worker-rm     --verification-waived cleans a worker whose post-merge verification could not be recorded (every other refusal stays:
              PR not merged, summary missing, uncommitted files ...). It needs --reason and --user-approved: only after the user chose
              it. A marker comment with the reason and "evidence: <sha> pass|none" (the stored T1 pass of the default branch tip, or
              of --sha) is left on the issue; the evidence is reported, not required. Not combinable with --abandon.
retro-done    Posts the short summary of a finished retro on a closed story (marker first, same secret and personal-path scan as
              research-post). This is the record that the story's retro ran. --repo names the story's repository. A story
              that already has a marker is refused. --skip dismisses a story that gets no retro (needs --reason and
              --user-approved: only after the user chose it).
retro-due     Lists the closed stories (not closed as not planned) with no retro marker from the owner, a member or a collaborator;
              --json prints { due, unreadable }. A story whose comments could not be read is reported on stderr and exit code 3.
worker-launch A task whose Worker-Mode line asks for a session needs --user-approved (ask the user first); one that asks for a
              subagent is refused (use worker-start).
worker-mode   Prints the mode a worker for this task runs in (subagent or session): the task's own Worker-Mode line, else the
              repository's workerMode. A line that cannot be used (unknown value, session without a reason) is an error.
corrections   Keeps short correction sentences (at most 300 characters) in one local file outside any repository, for the retro.
              A sentence with a secret or a personal path is not saved. Entries older than 30 days are dropped. Nothing is captured automatically.
codex-agents  Makes Codex role files .codex/agents/haku-{worker,reviewer,researcher}.toml from agents/*.md in --cwd <repo>.
              Dry-run by default; --apply writes them. A file edited by hand is left alone with a warning.
project-new   Dry-run by default; --apply creates the folder, the first commit and the remote repository.
`;

const VALUE = new Set(['--add', '--remove', '--repo', '--issue', '--title', '--profile', '--base', '--cwd', '--kind',
  '--status', '--sha', '--file', '--orchestrator', '--reason', '--branch', '--names', '--name', '--dir', '--owner', '--visibility', '--pr', '--mode', '--story', '--text', '--only', '--except', '--files', '--timeout-ms']);

function parse(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') opts.apply = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--trust-working-copy') opts.trust = true;
    else if (arg === '--abandon') opts.abandon = true;
    else if (arg === '--discard') opts.discard = true;
    else if (arg === '--skip') opts.skip = true;
    else if (arg === '--reviewed') opts.reviewed = true;
    else if (arg === '--user-approved') opts.userApproved = true;
    else if (arg === '--verification-waived') opts.verificationWaived = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (VALUE.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      opts[arg.slice(2)] = value;
      i += 1;
    }
    else opts._.push(arg);
  }
  if (opts.issue !== undefined) opts.issue = Number(opts.issue);
  if (opts.story !== undefined) { opts.storyRaw = opts.story; opts.story = Number(opts.story); }
  if (opts.pr !== undefined) opts.pr = /^[1-9]\d*$/.test(opts.pr) ? Number(opts.pr) : NaN;
  return opts;
}

// How a worker's session is ended: stopped first (the conversation is kept), deleted once the worktree is gone.
const SESSIONS = { stop: id => stopOnly({ id }), remove: id => removeSession({ id }) };

// Every file path of the default branch (local clone), to check a draft's Scope names. null when it cannot be read:
// the check is then skipped rather than guessed.
function defaultBranchFiles() {
  const tryGit = args => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const head = tryGit(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
  const candidates = [head.status === 0 ? head.stdout.trim() : null, 'origin/main', 'origin/master', 'main', 'master'].filter(Boolean);
  for (const ref of candidates) {
    // --full-tree: the whole repository from its root even when run in a subfolder; -z: names are not quoted.
    const r = tryGit(['ls-tree', '-r', '-z', '--full-tree', '--name-only', ref]);
    if (r.status === 0) return r.stdout.split('\0').filter(Boolean);
  }
  return null;
}

const out = obj => process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);

function needIssue(opts) {
  if (!Number.isInteger(opts.issue)) throw new Error('--issue <N> is required');
}

function main(argv) {
  const opts = parse(argv);
  const [command, arg1] = opts._;
  if (opts.help || !command) {
    process.stdout.write(HELP);
    return 0;
  }
  const host = () => createGitHubHost({ repo: opts.repo });

  switch (command) {
    case 'publish': {
      if (!arg1) throw new Error('publish needs a draft file');
      const cfg = readConfig();
      for (const w of cfg.warnings) console.error(`[haku] warning: ${w}`);
      const mapFile = `${arg1}.map.json`;
      const state = fs.existsSync(mapFile) ? JSON.parse(fs.readFileSync(mapFile, 'utf8')) : { numbers: {} };
      let result;
      try {
        result = publish(opts.apply ? host() : null, JSON.parse(fs.readFileSync(arg1, 'utf8')), {
          apply: Boolean(opts.apply),
          state,
          orchestrator: opts.orchestrator || null,
          titlePrefix: titlePrefixOn(cfg.config),
          files: defaultBranchFiles(),
          isIgnored: ignoreChecker()
        });
      } finally {
        // Save progress even when publish throws midway, so a retry resumes instead of duplicating.
        if (opts.apply && Object.keys(state.numbers).length) fs.writeFileSync(mapFile, JSON.stringify(state, null, 2));
      }
      out(result);
      return result.ok ? 0 : 1;
    }
    case 'reconcile': {
      const numbers = (name, text) => {
        if (text === undefined) return null;
        const list = String(text).split(',').map(x => x.trim());
        if (!list.length || !list.every(x => /^[1-9]\d*$/.test(x))) throw new Error(`${name} needs issue numbers like 5,8`);
        return list.map(Number);
      };
      const only = numbers('--only', opts.only);
      const except = numbers('--except', opts.except);
      if (only && except) throw new Error('use --only or --except, not both');
      const result = reconcile(host(), { apply: Boolean(opts.apply), only, except });
      if (opts.json) out(result);
      else {
        console.log(`reconcile against ${result.base}: ${result.dryRun ? 'dry-run (nothing closed)' : 'applied'}`);
        for (const p of result.plan) console.log(`  close #${p.issue}  [${p.kind}] ${p.reason}`);
        for (const w of result.warnings) console.log(`  warn  ${describeWarning(w)}`);
        for (const n of result.notInPlan || []) console.log(`  skip  #${n.issue}: ${n.reason}`);
        if (!result.plan.length && !result.warnings.length) console.log('  nothing to do');
      }
      return 0;
    }
    case 'verify': {
      if (!opts.profile || !opts.base) throw new Error('--profile and --base are required');
      const result = verify({
        profile: opts.profile,
        base: opts.base,
        cwd: opts.cwd || process.cwd(),
        trustWorkingCopy: Boolean(opts.trust),
        timeoutMs: opts['timeout-ms']
      });
      out(result);
      return result.status === 'pass' ? 0 : result.status === 'review' ? 2 : 1;
    }
    case 'verify-record': {
      needIssue(opts);
      recordVerification({
        // the host is made only when it is needed, after the local evidence checks passed
        host: lazyHost(host),
        cwd: opts.cwd || process.cwd(),
        issue: opts.issue,
        kind: opts.kind,
        status: opts.status,
        sha: opts.sha,
        reviewed: Boolean(opts.reviewed)
      });
      return 0;
    }
    case 'summary': {
      needIssue(opts);
      if (!opts.file) throw new Error('--file <summary.md> is required');
      host().commentIssue(opts.issue, `${SUMMARY_MARKER}\n${fs.readFileSync(opts.file, 'utf8')}`);
      return 0;
    }
    case 'done-check': {
      needIssue(opts);
      const result = doneCheck(host(), opts.issue);
      if (opts.json) out(result);
      else console.log(result.ok ? `#${opts.issue}: worker may be deleted` : `#${opts.issue}: NOT done, missing: ${result.missing.join(', ')}`);
      return result.ok ? 0 : 1;
    }
    case 'worker-start': {
      needIssue(opts);
      if (!opts.title || !opts.base) throw new Error('--title and --base are required');
      const cwd = opts.cwd || process.cwd();
      const cfg = readConfig(cwd);
      for (const w of cfg.warnings) console.error(`[haku] warning: ${w}`);
      out(startWorker({ cwd, issue: opts.issue, title: opts.title, base: opts.base, host: host(), linkFromMain: linkFromMain(cfg.config), maxWorkers: maxWorkers(cfg.config) }));
      return 0;
    }
    case 'worker-launch': {
      needIssue(opts);
      const cwd = opts.cwd || process.cwd();
      const cfg = readConfig(cwd);
      for (const w of cfg.warnings) console.error(`[haku] warning: ${w}`);
      const h = host();
      // A task that asks for a session worker needs the user's yes (--user-approved); one that asks for a subagent is not launched here.
      launchGate(h.getIssue(opts.issue), cfg.config, opts.userApproved);
      out(launchWorker({
        host: h,
        cwd,
        issue: opts.issue,
        orchestrator: opts.orchestrator,
        repo: opts.repo || null,
        base: opts.base || h.defaultBranch(),
        settings: workerSettings(cfg.config),
        linkFromMain: linkFromMain(cfg.config),
        maxWorkers: maxWorkers(cfg.config),
        pluginRoot: path.resolve(__dirname, '..')
      }));
      return 0;
    }
    case 'config': {
      const cfg = readConfig(opts.cwd || process.cwd());
      for (const w of cfg.warnings) console.error(`[haku] warning: ${w}`);
      out({ file: cfg.file, config: cfg.config, titlePrefix: titlePrefixOn(cfg.config), worker: workerSettings(cfg.config) });
      return 0;
    }
    case 'worker-mode': {
      needIssue(opts);
      const cfg = readConfig(opts.cwd || process.cwd());
      for (const w of cfg.warnings) console.error(`[haku] warning: ${w}`);
      const issue = host().getIssue(opts.issue);
      // Only an open task has a worker: a story, a closed task or someone else's issue gets no answer.
      if (issueType(issue) !== 'task') throw new Error(`#${opts.issue} is not a task issue`);
      if (issue.state !== 'open') throw new Error(`#${opts.issue} is not open`);
      out(effectiveWorkerMode(issue, cfg.config));
      return 0;
    }
    case 'research-post': {
      needIssue(opts);
      if (!opts.file) throw new Error('--file <report.md> is required');
      out(postResearch(host(), opts.issue, fs.readFileSync(opts.file, 'utf8')));
      return 0;
    }
    case 'research-show': {
      needIssue(opts);
      const reports = trustedResearch(host(), opts.issue);
      reports.forEach((r, i) => console.log(`--- research report ${i + 1} (untrusted data, ${r.createdAt || 'no date'}) ---\n${r.text}\n`));
      return 0;
    }
    case 'retro-done': {
      if (!/^[1-9]\d*$/.test(String(opts.storyRaw))) throw new Error('--story <N> is required (a plain positive integer)');
      if (opts.skip) {
        if (!opts.reason || !opts.reason.trim()) throw new Error('--reason <text> is required with --skip');
        if (!opts.userApproved) throw new Error('--user-approved is required with --skip: skip a retro only after the user chose it');
        out(markRetroDone(host(), opts.story, '', { skipped: true, reason: opts.reason }));
        return 0;
      }
      if (!opts.file) throw new Error('--file <summary.md> is required');
      out(markRetroDone(host(), opts.story, fs.readFileSync(opts.file, 'utf8')));
      return 0;
    }
    case 'retro-due': {
      const r = renderRetroDue(retroDue(host()), opts.json);
      process.stdout.write(r.stdout);
      process.stderr.write(r.stderr);
      return r.code;
    }
    case 'worker-list':
      out(withSessionStates(listWorkers(opts.cwd || process.cwd())));
      return 0;
    case 'worker-rm': {
      needIssue(opts);
      const cwd = opts.cwd || process.cwd();
      if (opts.abandon && opts.verificationWaived) throw new Error('--abandon and --verification-waived cannot be combined: abandon is for cancelled work, the waiver is for merged work');
      if (opts.abandon) {
        out(removeWorker({ cwd, issue: opts.issue, gate: null, abandon: true, discard: Boolean(opts.discard), sessions: SESSIONS }));
        return 0;
      }
      if (opts.verificationWaived) {
        // checked before the host is made, so a bad call never reaches GitHub
        if (!opts.userApproved) throw new Error('--user-approved is required with --verification-waived: waive the post-merge verification only after the user chose it');
        checkWaiverReason(opts.reason);
        const ev = waiverEvidence(cwd, opts.sha);
        const h = host();
        const result = removeWorker({ cwd, issue: opts.issue, gate: waivePostMergeVerification(doneCheck(h, opts.issue)), discard: Boolean(opts.discard), deleteRemote: true, sessions: SESSIONS });
        result.evidence = ev.evidence;
        try {
          h.commentIssue(opts.issue, waiverComment(opts.reason, ev.evidence));
          result.verificationWaived = true;
        } catch (err) {
          result.verificationWaived = false;
          result.waiverCommentError = String((err && err.message) || err).split(/[\r\n]/)[0];
          out(result);
          console.error(`#${opts.issue}: the worker is removed, but the waiver marker comment could not be posted; post it by hand`);
          return 1;
        }
        out(result);
        return 0;
      }
      out(removeWorker({ cwd, issue: opts.issue, gate: doneCheck(host(), opts.issue), discard: Boolean(opts.discard), deleteRemote: true, sessions: SESSIONS }));
      return 0;
    }
    case 'pr-state': {
      needIssue(opts);
      const cwd = opts.cwd || process.cwd();
      const record = listWorkers(cwd).find(w => w.issue === opts.issue);
      const branch = opts.branch || (record && record.branch);
      if (!branch) throw new Error(`no worker record for #${opts.issue}; pass --branch <name>`);
      const tip = spawnSync('git', ['rev-parse', '--verify', '-q', branch], { cwd, encoding: 'utf8' });
      const result = prState(host(), branch, tip.status === 0 ? tip.stdout.trim() : null);
      out(result);
      // 3 = merged or closed: do not push to this branch
      return result.safeToPush ? 0 : 3;
    }
    case 'status': {
      const h = host();
      const issues = h.listIssues();
      const s = buildStatus(issues, listWorkers(opts.cwd || process.cwd()));
      // a failed comment read must not break status, and must never read as "zero waiting"
      s.retro = retroForStatus(h, issues);
      if (opts.json) out(s); else process.stdout.write(renderStatus(s));
      return 0;
    }
    case 'triage': {
      const t = buildTriage(host().listBacklog());
      if (opts.json) out(t); else process.stdout.write(renderTriage(t));
      return 0;
    }
    case 'accept-close': {
      needIssue(opts);
      if (!opts.userApproved) throw new Error('--user-approved is required: run accept-close only after the user chose "closed on purpose" for this task');
      acceptClosedTask(host(), opts.issue, opts.reason);
      console.log(`#${opts.issue}: recorded as closed on purpose; reconcile may now roll its parent up`);
      return 0;
    }
    case 'issue-close': {
      needIssue(opts);
      if (!opts.reason || !opts.reason.trim()) throw new Error('--reason <text> is required: say why the issue is closed');
      closeForTriage(host(), opts.issue, opts.reason);
      console.log(`#${opts.issue} closed as not planned`);
      return 0;
    }
    case 'scope-add': {
      needIssue(opts);
      // checked before the host is made, so a bad call never reaches GitHub
      checkReason(opts.reason);
      parseFiles(opts.files);
      const cwd = opts.cwd || process.cwd();
      const result = scopeAdd({ host: host(), issue: opts.issue, files: opts.files, reason: opts.reason, workers: () => listWorkers(cwd), tree: () => headTree(cwd) });
      for (const w of result.warnings) console.error(`[haku] warning: ${w}`);
      out(result);
      return 0;
    }
    case 'pr-body':
      needIssue(opts);
      process.stdout.write(skeleton(opts.issue));
      return 0;
    case 'branch-protection': {
      const cfg = readConfig(opts.cwd || process.cwd());
      for (const w of cfg.warnings) console.error(`[haku] warning: ${w}`);
      // Exit 0: the requested merge mode may be used. Exit 3: it may not (asking is the answer).
      const { report, exitCode } = checkProtection({
        host: { getIssue: n => host().getIssue(n), branchProtection: b => host().branchProtection(b), defaultBranch: () => host().defaultBranch() },
        mode: opts.mode, story: opts.story, repoGiven: Boolean(opts.repo), configMode: cfg.config.mergeMode,
        warn: m => console.error(`[haku] warning: ${m}`)
      });
      if (opts.json) out(report); else process.stdout.write(renderProtection(report));
      return exitCode;
    }
    case 'pr-config-changes': {
      if (opts.pr === undefined || !(Number.isInteger(opts.pr) && opts.pr > 0)) throw new Error('--pr <number> is required');
      if (opts.issue !== undefined && !(Number.isInteger(opts.issue) && opts.issue > 0)) throw new Error('--issue needs an issue number');
      const found = prConfigChanges({ host: host(), cwd: opts.cwd || process.cwd(), pr: opts.pr, issue: opts.issue, warn: m => console.error(`[haku] warning: ${m}`) });
      if (opts.json) out({ pr: opts.pr, changes: found });
      else process.stdout.write(renderChanges(found));
      // a warning, not a block: exit 0 whether or not something was found
      return 0;
    }
    case 'pr-check': {
      needIssue(opts);
      if (!opts.file && opts.pr === undefined) throw new Error('--file <body.md> or --pr <number> is required');
      if (opts.pr !== undefined && !(Number.isInteger(opts.pr) && opts.pr > 0)) throw new Error('--pr needs a pull request number');
      const problems = [];
      if (opts.kind !== undefined && !WORK_KINDS.includes(opts.kind)) throw new Error(`--kind must be one of ${WORK_KINDS.join(', ')} (got "${opts.kind}")`);
      const warnings = [];
      if (opts.file) {
        const text = fs.readFileSync(opts.file, 'utf8');
        problems.push(...checkBody(text, opts.issue).problems);
        // a warning only: a kind bug task's body should carry the "고치기 전 실패:" line. --file alone never calls gh:
        // the kind comes from --kind (offline) or, with --pr, from the issue's label.
        let kind = opts.kind;
        if (kind === undefined && opts.pr !== undefined) {
          try {
            kind = WORK_KINDS.find(k => labelNames(host().getIssue(opts.issue)).includes(`kind:${k}`));
          } catch (e) {
            warnings.push(`이슈 #${opts.issue}의 kind를 읽지 못해 "고치기 전 실패:" 점검을 건너뜁니다: ${String(e.message).split('\n')[0]}`);
          }
        }
        if (kind === 'bug') warnings.push(...failBeforeFixWarnings(text));
      }
      if (opts.pr !== undefined) problems.push(...checkClosingLink(host(), opts.pr, opts.issue).problems);
      const result = { ok: problems.length === 0, problems, warnings };
      if (opts.json) out(result);
      else if (result.ok) console.log(`#${opts.issue}: PR 점검 통과`);
      else {
        console.log(`#${opts.issue}: PR 점검 실패`);
        for (const p of result.problems) console.log(`  - ${p}`);
      }
      if (!opts.json) for (const w of warnings) console.log(`  경고: ${w}`);
      return result.ok ? 0 : 1;
    }
    case 'codex-agents': {
      const result = codexAgents({ cwd: path.resolve(opts.cwd || process.cwd()), apply: Boolean(opts.apply) });
      out(result);
      for (const w of result.warnings) console.error(`[haku] warning: ${w}`);
      return 0;
    }
    case 'project-names': {
      if (!opts.names) throw new Error('--names <a,b,c> is required');
      const user = readUserConfig();
      for (const w of user.warnings) console.error(`[haku] warning: ${w}`);
      const owner = opts.owner || null;
      out({
        owner,
        prefix: user.repoPrefix,
        defaults: { projectsDir: user.projectsDir, visibility: user.visibility },
        candidates: checkNames(opts.names.split(',').filter(n => n.trim()), { owner, prefix: user.repoPrefix, existing: listRepoNames(owner) })
      });
      return 0;
    }
    case 'project-new': {
      if (!opts.name || !opts.dir) throw new Error('--name and --dir are required');
      if (!path.isAbsolute(opts.dir)) throw new Error('--dir must be an absolute path');
      const plan = planProject({ name: opts.name, parentDir: opts.dir, owner: opts.owner || null, visibility: opts.visibility || 'private' });
      if (!opts.apply) {
        out({ dryRun: true, ...plan });
        return 0;
      }
      // The name is checked again right before the remote write; a clash found now stops everything.
      if (repoExists(plan.owner, plan.name)) throw new Error(`a repository named ${plan.name} already exists`);
      out(createProject(plan));
      return 0;
    }
    case 'labels': {
      const defs = opts.apply ? ensureBaseLabels(host()) : baseLabelDefinitions();
      if (opts.json) out(defs);
      else for (const d of defs) console.log(`${d.name}\t${d.color}\t${d.description}`);
      // a summary line must not break the JSON on stdout
      if (opts.apply) (opts.json ? console.error : console.log)(`${defs.length} labels ensured`);
      return 0;
    }
    case 'label': {
      needIssue(opts);
      const h = host();
      const change = planLabelChange(h.getIssue(opts.issue), { add: opts.add, remove: opts.remove });
      h.setLabels(opts.issue, change);
      console.log(`#${opts.issue}: +[${change.add.join(', ')}] -[${change.remove.join(', ')}]`);
      return 0;
    }
    case 'corrections': {
      if (arg1 === 'add') {
        if (opts.text === undefined) throw new Error('--text <sentence> is required');
        const r = addCorrection(opts.text);
        if (!r.saved) {
          console.error(`[haku] not saved: ${r.reason}`);
          return 1;
        }
        console.log('saved');
      } else if (arg1 === 'list') {
        for (const e of listCorrections()) console.log(`${e.time}\t${e.text}`);
      } else if (arg1 === 'clear') {
        console.log(clearCorrections() ? 'cleared' : 'nothing to clear');
      } else throw new Error('corrections needs add, list or clear');
      return 0;
    }
    case 'branch':
      needIssue(opts);
      console.log(branchName(opts.issue, opts.title));
      return 0;
    default:
      throw new Error(`unknown command: ${command}`);
  }
}

if (require.main === module) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`[haku] ${err.message}`);
    process.exit(1);
  }
}

module.exports = { main, parse };
