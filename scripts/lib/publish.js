'use strict';

const { BASE_LABEL, typeLabel, kindLabel, WORK_KINDS, withPrefix, stripPrefix } = require('./model');
const { WORKER_MODES } = require('./config');
const { matcher, tidy } = require('./weaken');
const { reasonProblem, hasHarnessLine, isOneLine } = require('./worker-mode');
const { negativeClaimWarnings } = require('./negative-claims');
const { UNRESOLVED_MARKERS, findMarker } = require('./markers');

// GitHub rejects titles over 256 characters; the prefix adds up to 12, so a draft title may use 244.
const MAX_TITLE = 244;

const KINDS = ['T1', 'T2', 'T3'];

// A draft is the locally written, user-approved plan:
// { assignee, sprint?, story:{id,title,body?,verify}, milestones:[{id,title,body?,verify,
//   tasks:[{id,title,body?,acceptance:[..],verify,scope:[..],dependsOn?:[ids]}]}] }
// Every story, milestone and task may carry kind: design|dev|bug|docs|research|chore (becomes a kind:<name> label).
function validateDraft(draft) {
  const errors = [];
  const ids = new Set();
  const need = (cond, msg) => { if (!cond) errors.push(msg); };

  need(draft && typeof draft.assignee === 'string' && draft.assignee.trim(), 'assignee is required (the host login that owns this story)');
  need(draft && draft.story && draft.story.title, 'story.title is required');
  // A title must say something besides a kind prefix, and must still fit once the prefix is added.
  const checkTitle = (where, title) => {
    if (!title) return;
    need(stripPrefix(title).trim().length > 0, `${where}: title is empty after the kind prefix`);
    need(String(title).length <= MAX_TITLE, `${where}: title is longer than ${MAX_TITLE} characters`);
  };
  if (draft && draft.story) checkTitle('story', draft.story.title);
  if (draft && draft.story && draft.story.mergeMode !== undefined) need(['approve-each', 'auto-when-verified'].includes(draft.story.mergeMode), 'story.mergeMode must be approve-each or auto-when-verified'); 
  need(draft && Array.isArray(draft.milestones) && draft.milestones.length > 0, 'at least one milestone is required');
  if (errors.length) return errors;

  const checkVerify = (where, v) => {
    if (!v || !KINDS.includes(v.kind)) {
      errors.push(`${where}: verify.kind must be one of ${KINDS.join('|')}`);
      return;
    }
    if (v.profile !== undefined && !isOneLine(v.profile)) errors.push(`${where}: verify.profile must be one plain line`);
    if ((v.kind === 'T1' || v.kind === 'T2') && !v.profile) {
      errors.push(`${where}: verify.profile is required for ${v.kind} (a name defined in .haku/verify.json)`);
    }
  };
  // The kind of work (design, dev, ...) is optional so older drafts still publish; when given it must be known.
  const checkKind = (where, node) => {
    if (node.kind !== undefined && !WORK_KINDS.includes(node.kind)) {
      errors.push(`${where}: kind must be one of ${WORK_KINDS.join('|')}`);
    }
  };
  // The free text goes above the Harness section; a harness line in it (copied from a stranger's issue, say) must not pass for one.
  const bodyCheck = (where, node) => {
    if (hasHarnessLine(node.body)) errors.push(`${where}: body must not contain a harness line (Scope:, Worker-Mode:, Depends-On: ...); those are written from the fields`);
  };
  // Every text that becomes issue text is scanned. A marker inside a code fence or backticks counts too, with no
  // exception: an example in a draft would reach the issue and confuse a worker.
  const markerCheck = (where, label, text) => {
    const m = findMarker(text);
    if (m) errors.push(`${where}: ${label} still has an unresolved marker ${m}`);
  };
  const markerNode = (where, node) => {
    markerCheck(where, 'title', node.title);
    markerCheck(where, 'body', node.body);
    if (node.verify) markerCheck(where, 'verify.profile', node.verify.profile);
  };
  const uniq = (where, id) => {
    const m = findMarker(id);
    if (m) errors.push(`${where}: id still has an unresolved marker ${m}`);
    if (!id) errors.push(`${where}: id is required`);
    else if (ids.has(id)) errors.push(`${where}: duplicate id ${id}`);
    else ids.add(id);
  };

  uniq('story', draft.story.id);
  bodyCheck('story', draft.story);
  checkKind('story', draft.story);
  checkVerify('story', draft.story.verify);
  markerNode('story', draft.story);

  const taskIds = new Set();
  for (const m of draft.milestones) {
    uniq(`milestone ${m.id || '?'}`, m.id);
    need(m.title, `milestone ${m.id}: title is required`);
    checkTitle(`milestone ${m.id}`, m.title);
    checkVerify(`milestone ${m.id}`, m.verify);
    checkKind(`milestone ${m.id}`, m);
    bodyCheck(`milestone ${m.id}`, m);
    markerNode(`milestone ${m.id}`, m);
    need(Array.isArray(m.tasks) && m.tasks.length > 0, `milestone ${m.id}: needs at least one task`);
    for (const t of m.tasks || []) {
      const where = `task ${t.id || '?'}`;
      uniq(where, t.id);
      taskIds.add(t.id);
      need(t.title, `${where}: title is required`);
      checkTitle(where, t.title);
      need(Array.isArray(t.acceptance) && t.acceptance.length > 0, `${where}: acceptance criteria are required`);
      need(Array.isArray(t.scope) && t.scope.length > 0, `${where}: scope (files this task may touch) is required`);
      checkVerify(where, t.verify);
      checkKind(where, t);
      if (t.newFiles !== undefined && !(Array.isArray(t.newFiles) && t.newFiles.every(isOneLine))) errors.push(`${where}: newFiles must be a list of plain one-line paths`);
      bodyCheck(where, t);
      markerNode(where, t);
      (Array.isArray(t.acceptance) ? t.acceptance : []).forEach((a, i) => markerCheck(where, `acceptance[${i}]`, a));
      (Array.isArray(t.scope) ? t.scope : []).forEach((g, i) => markerCheck(where, `scope[${i}]`, g));
      markerCheck(where, 'workerReason', t.workerReason);
      if (t.workerMode !== undefined) {
        if (!WORKER_MODES.includes(t.workerMode)) errors.push(`${where}: workerMode must be one of ${WORKER_MODES.join('|')}`);
        else if (t.workerMode === 'session') {
          const bad = reasonProblem(t.workerReason);
          if (bad) errors.push(`${where}: workerMode session: ${bad}`);
        } else if (t.workerReason !== undefined) errors.push(`${where}: workerReason only goes with workerMode session`);
      } else if (t.workerReason !== undefined) errors.push(`${where}: workerReason needs workerMode session`);
      // Every value that becomes a line of the Harness section must be one plain line, or it could carry another harness line.
      for (const g of t.scope || []) if (!isOneLine(g)) errors.push(`${where}: a scope entry must be one plain line`);
    }
  }
  for (const m of draft.milestones) {
    for (const t of m.tasks || []) {
      for (const dep of t.dependsOn || []) {
        if (!taskIds.has(dep)) errors.push(`task ${t.id}: dependsOn ${dep} is not a task in this draft`);
      }
    }
  }
  return errors;
}

// Shipped behaviour (skills, agents, scripts) always updates the docs and bumps the plugin version, so a task whose
// scope names those folders but leaves out README.md, README.en.md or .claude-plugin/** gets flagged at the scope
// check later (measured: 22 of 391 writes on 42 tasks). A warning, never an error: a draft may leave them out on purpose.
// Only a plugin repository has these files: when the default branch tree (files) is known and its root has no
// .claude-plugin/, nothing is asked. An unreadable tree keeps the warning.
const SHIPPED = /^(?:\.\/)?(?:skills|agents|scripts)(?:\/|$)/;
const SHARED = ['README.md', 'README.en.md', '.claude-plugin/plugin.json'];

function defaultScopeWarnings(draft, files = null) {
  const warnings = [];
  if (Array.isArray(files) && !files.some(f => f.startsWith('.claude-plugin/'))) return warnings;
  for (const m of (draft && draft.milestones) || []) {
    for (const t of m.tasks || []) {
      const globs = (Array.isArray(t.scope) ? t.scope : []).filter(g => typeof g === 'string');
      const tests = globs.map(g => matcher(g, { anywhere: false }));
      const covers = file => tests.some(f => f(file));
      if (!globs.some(g => SHIPPED.test(g.trim()))) continue;
      const missing = SHARED.filter(f => !covers(f));
      if (missing.length) warnings.push(`task ${t.id}: scope changes shipped behaviour but leaves out ${missing.join(', ')} (docs and version bump); add them or leave as is on purpose`);
    }
  }
  return warnings;
}

// A scope entry without wildcards names one file; if the default branch has no such file (and the task does not
// list it in newFiles) the draft probably misspells it (vite.config.js vs vite.config.mjs). A warning, never an error.
// files: every path of the default branch tree. A same-folder file that differs only by extension is suggested.
// [ and ] are literal, as in the scope matcher (weaken.js): app/[id]/page.tsx names one file.
const hasWildcard = g => /[*?{]/.test(g);
function missingPathWarnings(draft, files) {
  const warnings = [];
  if (!Array.isArray(files)) return warnings;
  const have = new Set(files);
  const stem = f => f.replace(/\.[^./]+$/, '');
  for (const m of (draft && draft.milestones) || []) {
    for (const t of m.tasks || []) {
      const fresh = new Set((Array.isArray(t.newFiles) ? t.newFiles : []).map(x => String(x).replace(/^\.\//, '')));
      for (const raw of Array.isArray(t.scope) ? t.scope : []) {
        if (typeof raw !== 'string') continue;
        const g = raw.trim().replace(/^\.\//, '');
        // A folder entry (trailing slash, or an existing folder prefix) and wildcard entries are not compared.
        if (!g || hasWildcard(g) || g.endsWith('/') || fresh.has(g) || have.has(g)) continue;
        if (files.some(f => f.startsWith(`${g}/`))) continue;
        const sibling = files.filter(f => f !== g && stem(f) === stem(g) && f.slice(0, f.lastIndexOf('/') + 1) === g.slice(0, g.lastIndexOf('/') + 1));
        warnings.push(`task ${t.id}: scope "${g}" is not on the default branch${sibling.length ? ` (did you mean ${sibling.join(', ')}?)` : ''}; fix the name, or list it in the task's newFiles if the task creates it`);
      }
    }
  }
  return warnings;
}

// A worker cannot commit what git ignores. A scope entry (for a wildcard: its fixed folder prefix) that is ignored
// is a warning; a file the task says it will create there is an error. isIgnored: see git-ignore.js; only a clear
// "true" counts. A path the default branch already has is tracked, whatever the rules say.
function ignoredPathFindings(draft, isIgnored, files) {
  const errors = [];
  const warnings = [];
  if (!isIgnored) return { errors, warnings };
  const tree = Array.isArray(files) ? files : [];
  // The same tidying as the scope matcher (quotes, backticks, leading "./" or "/"); its "folder/**" for a trailing
  // slash is turned back into "folder/".
  const clean = raw => (tidy(raw) || '').replace(/\/\*\*$/, '/');
  const onBranch = p => tree.some(f => f === p || f.startsWith(p.endsWith('/') ? p : `${p}/`));
  const left = p => Boolean(p) && !onBranch(p) && isIgnored(p) === true;
  for (const m of (draft && draft.milestones) || []) {
    for (const t of m.tasks || []) {
      for (const raw of Array.isArray(t.newFiles) ? t.newFiles : []) {
        if (left(clean(raw))) errors.push(`task ${t.id}: newFiles "${raw}": git이 추적하지 않는 경로 (ignored by git, so the new file cannot be committed); choose another path or change the ignore rule`);
      }
      for (const raw of Array.isArray(t.scope) ? t.scope : []) {
        if (typeof raw !== 'string') continue;
        const parts = clean(raw).split('/');
        const wild = parts.findIndex(hasWildcard);
        const target = wild === -1 ? parts.join('/') : parts.slice(0, wild).map(x => `${x}/`).join('');
        if (left(target)) warnings.push(`task ${t.id}: scope "${raw}": git이 추적하지 않는 경로 ("${target}" is ignored by git); check that what the task changes there gets committed`);
      }
    }
  }
  return { errors, warnings };
}

// Parents first; tasks ordered so every dependency is created before its dependent.
function flatten(draft) {
  const nodes = [{ key: draft.story.id, type: 'story', node: draft.story, parent: null }];
  for (const m of draft.milestones) {
    nodes.push({ key: m.id, type: 'milestone', node: m, parent: draft.story.id });
  }
  const tasks = [];
  for (const m of draft.milestones) {
    for (const t of m.tasks) tasks.push({ key: t.id, type: 'task', node: t, parent: m.id });
  }
  const placed = new Set();
  let guard = tasks.length * tasks.length + 1;
  while (tasks.length && guard-- > 0) {
    const i = tasks.findIndex(t => (t.node.dependsOn || []).every(d => placed.has(d)));
    if (i === -1) throw new Error('dependsOn cycle between tasks');
    const [t] = tasks.splice(i, 1);
    placed.add(t.key);
    nodes.push(t);
  }
  return nodes;
}

function renderBody(entry, numbers, children = []) {
  const { node, type, parent, key } = entry;
  const lines = [];
  if (node.body) lines.push(node.body.trim(), '');
  if (type === 'task') {
    lines.push('## Acceptance');
    for (const a of node.acceptance) lines.push(`- [ ] ${a}`);
    lines.push('');
  }
  if (children.length) {
    lines.push('## Children');
    for (const c of children) lines.push(`- [ ] #${numbers.get(c.key)} ${c.node.title}`);
    lines.push('');
  }
  lines.push('## Harness');
  if (parent) lines.push(`Parent: #${numbers.get(parent)}`);
  lines.push(`Verify-Kind: ${node.verify.kind}`);
  if (node.verify.profile) lines.push(`Verify-Profile: ${node.verify.profile}`);
  if (type === 'story' && node.mergeMode) lines.push(`Merge-Mode: ${node.mergeMode}`);
  if (type === 'task' && node.workerMode) {
    lines.push(`Worker-Mode: ${node.workerMode}`);
    if (node.workerMode === 'session') lines.push(`Worker-Reason: ${node.workerReason.trim()}`);
  }
  if (node.scope) lines.push(`Scope: ${node.scope.join(', ')}`);
  if ((node.dependsOn || []).length) {
    lines.push(`Depends-On: ${node.dependsOn.map(d => `#${numbers.get(d)}`).join(', ')}`);
  }
  lines.push(`Draft-Id: ${key}`);
  return lines.join('\n');
}

// Two tasks whose scopes overlap and that no dependsOn path orders run in parallel and conflict at merge (measured:
// two tasks both listing README.md). A warning, never an error. Overlap is an approximation that errs on the side
// of warning: the same concrete path, a concrete folder that contains the other path, or a glob whose literal
// folder prefix (the text before the first wildcard, cut at the last "/") is a prefix of the other's. "**" and "*"
// match anything below their prefix, so "src/*.js" and "src/*.css" count as overlapping, and a glob without a
// folder ("*.md") overlaps every other glob. A glob against a concrete path: the glob matches it, or the glob lies under it (the path is then a folder), or it looks like a folder and the glob reaches below a shared prefix (see below).
// In a plugin repository (default branch root has .claude-plugin/) the shared default
// entries do not count, as for the default scope rule; elsewhere README.md counts.
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|composer\.lock|go\.sum|Pipfile\.lock)$/;
const tidyEntry = g => String(g).trim().replace(/\\/g, '/').replace(/^[`'"]+|[`'"]+$/g, '').replace(/^\.?\//, '');
const isShared = e => e === 'README.md' || e === 'README.en.md' || e === '.claude-plugin' || e.startsWith('.claude-plugin/');
const hasWild = e => /[*?{]/.test(e);
const globPrefix = e => { const lit = e.slice(0, e.search(/[*?{]/)); return lit.slice(0, lit.lastIndexOf('/') + 1); };
const folderOf = e => e.replace(/\/+$/, '');

function entriesOverlap(a, b) {
  const wa = hasWild(a);
  const wb = hasWild(b);
  if (!wa && !wb) {
    const x = folderOf(a);
    const y = folderOf(b);
    return x === y || y.startsWith(`${x}/`) || x.startsWith(`${y}/`);
  }
  if (wa && wb) {
    const x = globPrefix(a);
    const y = globPrefix(b);
    return x.startsWith(y) || y.startsWith(x);
  }
  const [g, raw] = wa ? [a, b] : [b, a];
  const c = folderOf(raw);
  const match = matcher(g, { anywhere: false })(c);
  // A concrete entry is a folder only when it ends with "/" or its last segment has no "." (a file such as
  // README.md or src/a.css overlaps a glob only when the glob matches it). A glob reaches below its literal prefix
  // only when a "/" follows its first wildcard ("src/**", "src/*/index.js", "src/{lib,util}/a.js"; not "src/*.js"),
  // so lean toward warning when the folder and that prefix lie on one path.
  const folder = /\/$/.test(raw) || !c.split('/').pop().includes('.');
  const gp = globPrefix(g);
  if (match || gp.startsWith(`${c}/`)) return true; // a glob under the entry proves it is a folder (".github", "docs/v1.2")
  const deep = g.slice(g.search(/[*?{]/)).includes('/');
  return folder && deep && `${c}/`.startsWith(gp);
}

function overlapWarnings(draft, files = null) {
  const warnings = [];
  // An unreadable tree (files null) counts the shared entries as overlap: a non-plugin repository without a
  // default branch must still be warned about README.md, and extra noise in a plugin repository is acceptable.
  const plugin = Array.isArray(files) && files.some(f => f.startsWith('.claude-plugin/'));
  const tasks = [];
  for (const m of (draft && draft.milestones) || []) {
    for (const t of m.tasks || []) {
      const scope = (Array.isArray(t.scope) ? t.scope : []).filter(g => typeof g === 'string').map(tidyEntry).filter(e => e && !(plugin && isShared(e)));
      tasks.push({ id: t.id, scope, deps: Array.isArray(t.dependsOn) ? t.dependsOn : [] });
    }
  }
  const byId = new Map(tasks.map(t => [t.id, t]));
  const reaches = (from, to, seen = new Set()) => {
    for (const d of (byId.get(from) || { deps: [] }).deps) {
      if (d === to) return true;
      if (!seen.has(d)) { seen.add(d); if (reaches(d, to, seen)) return true; }
    }
    return false;
  };
  for (let i = 0; i < tasks.length; i += 1) {
    for (let j = i + 1; j < tasks.length; j += 1) {
      const a = tasks[i];
      const b = tasks[j];
      if (reaches(a.id, b.id) || reaches(b.id, a.id)) continue;
      const hits = [];
      for (const x of a.scope) for (const y of b.scope) if (entriesOverlap(x, y)) hits.push(x === y ? x : `${x} / ${y}`);
      if (!hits.length) continue;
      const lock = hits.some(h => h.split(' / ').some(p => LOCKFILE.test(p)));
      warnings.push(`tasks ${a.id} and ${b.id}: scopes overlap (${[...new Set(hits)].join(', ')}) and no dependsOn orders them, so they run in parallel and may conflict at merge${lock ? '; a lockfile is a frequently conflicting file' : ''}; order them with dependsOn or split the scopes`);
    }
  }
  return warnings;
}

// state.numbers persists draftId -> issue number so an interrupted publish resumes
// without creating duplicates.
function publish(host, draft, { apply = false, state = { numbers: {} }, orchestrator = null, titlePrefix = true, files = null, isIgnored = null } = {}) {
  const errors = validateDraft(draft);
  if (errors.length) return { ok: false, errors };

  const ignored = ignoredPathFindings(draft, isIgnored, files);
  if (ignored.errors.length) return { ok: false, errors: ignored.errors };

  const entries = flatten(draft);
  const warnings = [...defaultScopeWarnings(draft, files), ...missingPathWarnings(draft, files), ...ignored.warnings,
    ...negativeClaimWarnings(draft), ...overlapWarnings(draft, files)];
  const numbers = new Map(Object.entries(state.numbers));
  const plan = entries.map(e => ({
    key: e.key,
    type: e.type,
    kind: e.node.kind || null,
    workerMode: e.type === 'task' ? (e.node.workerMode || null) : null,
    title: titlePrefix ? withPrefix(e.type, e.node.title) : e.node.title,
    exists: numbers.has(e.key)
  }));
  if (!apply) return { ok: true, dryRun: true, plan, errors: [], warnings };

  const labelsFor = e => {
    const l = [BASE_LABEL, typeLabel(e.type)];
    if (e.node.kind) l.push(kindLabel(e.node.kind));
    if (draft.sprint) l.push(`sprint:${draft.sprint}`);
    return l;
  };
  host.ensureLabels([...new Set(entries.flatMap(labelsFor))]);

  for (const e of entries) {
    if (numbers.has(e.key)) continue;
    // Parent line needs the parent's number, which exists because parents come first.
    let body = renderBody(e, numbers);
    if (e.type === 'story' && orchestrator) body += `\nOrchestrator: ${orchestrator}`;
    const title = titlePrefix ? withPrefix(e.type, e.node.title) : e.node.title;
    const number = host.createIssue({ title, body, labels: labelsFor(e), assignee: draft.assignee });
    numbers.set(e.key, number);
    state.numbers[e.key] = number;
  }

  // Parents list their children once every number is known.
  for (const e of entries.filter(x => x.type !== 'task')) {
    const kids = entries.filter(x => x.parent === e.key);
    let body = renderBody(e, numbers, kids);
    if (e.type === 'story' && orchestrator) body += `\nOrchestrator: ${orchestrator}`;
    host.updateIssueBody(numbers.get(e.key), body);
  }

  return { ok: true, dryRun: false, plan, errors: [], warnings, numbers: Object.fromEntries(numbers) };
}

module.exports = { UNRESOLVED_MARKERS, findMarker, validateDraft, defaultScopeWarnings, overlapWarnings, missingPathWarnings, ignoredPathFindings, flatten, renderBody, publish };
