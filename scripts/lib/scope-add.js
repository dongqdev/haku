'use strict';

const { harnessSection, visibleText, isOneLine } = require('./worker-mode');
const { scopeParts, scopeEntries, expandBraces, matcher } = require('./weaken');
const { assertTaskIssue } = require('./worker');
const { storyOf } = require('./status');
const { issueType } = require('./model');

// Adds files to the "Scope:" line of an approved task: the one recorded way to widen a scope after the plan.
const SCOPE_ADD_MARKER = '<!-- haku:scope-add -->';

const SCOPE_LINE = /^Scope:/i;
// Text that would open or close a hidden or quoted region of the issue body.
const BREAKS_MARKDOWN = /`|~~~|<!--|-->/;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function balancedBraces(text) {
  let depth = 0;
  for (const c of text) {
    if (c === '{') depth += 1;
    if (c === '}') depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

// The entries of --files, each exactly as the Scope parser will read it back.
function parseFiles(files) {
  if (typeof files !== 'string' || !files.trim()) throw new Error('--files <a,b> is required');
  if (!isOneLine(files)) throw new Error('--files must be one plain line (no line breaks, tabs or control characters)');
  const entries = scopeEntries(files).map(e => e.raw.trim()).filter(Boolean);
  if (!entries.length) throw new Error('--files names no file');
  for (const entry of entries) {
    const read = scopeParts(`Scope: ${entry}`);
    if (BREAKS_MARKDOWN.test(entry) || !balancedBraces(entry) || read.ignored.length || !same(read.globs, [entry])) {
      const hint = read.globs && !read.ignored.length && read.globs[0] !== entry ? ` (it would be read as "${read.globs.join(', ')}")` : '';
      throw new Error(`--files entry "${entry}" is not a path pattern the Scope line can hold as written${hint}`);
    }
  }
  return [...new Set(entries)];
}

function checkReason(reason) {
  if (typeof reason !== 'string' || !reason.trim()) throw new Error('--reason <text> is required: say why the scope grows');
  // a hidden comment in the posted text could pose as one of haku's own markers
  if (reason.includes('<!--')) throw new Error('--reason must not contain an HTML comment');
  return reason.trim();
}

const scopeLines = body => {
  const section = harnessSection(visibleText(body));
  return section === null ? [] : section.split('\n').filter(l => SCOPE_LINE.test(l));
};

// The new body and the old and new values of the Harness section's Scope line. Only that one line changes;
// every other byte, line endings included, stays as it was.
function widenBody(body, number, entries) {
  if ((body.match(/^[ \t]*(?:```|~~~)/gm) || []).length % 2 === 1) {
    throw new Error(`#${number} has an unclosed code fence; close it so what the page shows is what is read`);
  }
  const lines = scopeLines(body);
  const value = lines.length ? lines[0].replace(SCOPE_LINE, '').trim() : '';
  if (!value) throw new Error(`#${number} has no Scope line in its Harness section`);
  if (lines.length > 1) throw new Error(`#${number}: Scope appears more than once in the Harness section`);

  const old = scopeParts(`Scope: ${value}`);
  const current = scopeParts(body);
  if (!same(current, old)) throw new Error(`#${number}: a Scope line outside the Harness section is read first; remove it before adding files`);
  const added = entries.filter(e => !(old.globs || []).includes(e));
  if (!added.length) return { added, previous: value, scope: value, body };

  const kept = lines[0].replace(/[ \t]+$/, '');
  const line = `${kept}${kept.endsWith(',') ? ' ' : ', '}${added.join(', ')}${lines[0].slice(kept.length)}`;
  // odd elements are the line endings
  const parts = body.split(/(\r\n|\n|\r)/);
  const candidates = [];
  parts.forEach((part, i) => {
    if (i % 2 || part !== lines[0]) return;
    const next = [...parts.slice(0, i), line, ...parts.slice(i + 1)].join('');
    // the same text may also sit in a comment or a code block: only the edit a reader sees counts
    if (same(scopeLines(next), [line])) candidates.push(next);
  });
  if (candidates.length !== 1) throw new Error(`#${number}: the Scope line cannot be located safely in the issue body (hidden text on or around it)`);

  const read = scopeParts(candidates[0]);
  if (!same(read.globs, [...(old.globs || []), ...added]) || !same(read.ignored, old.ignored)) {
    throw new Error(`#${number}: the new Scope line would be read differently than intended; fix the line by hand first`);
  }
  return { added, previous: value, scope: line.replace(SCOPE_LINE, '').trim(), body: candidates[0] };
}

const hasWildcard = g => /[*?]/.test(g);
const literalStart = g => g.split(/[*?]/)[0].toLowerCase();

// Whether two Scope globs can name the same file. Deliberately generous for two wildcard patterns (their
// fixed beginnings are compared): this only leads to a warning.
function globsOverlap(a, b) {
  return expandBraces(a).some(x => expandBraces(b).some(y => {
    if (matcher(x, { anywhere: false })(y) || matcher(y, { anywhere: false })(x)) return true;
    if (!hasWildcard(x) || !hasWildcard(y)) return false;
    const p = literalStart(x);
    const q = literalStart(y);
    return p.startsWith(q) || q.startsWith(p);
  }));
}

function overlapWarnings(host, task, added) {
  let issues;
  try {
    issues = host.listIssues();
  } catch (err) {
    return [`overlap with other tasks could not be checked: ${String(err.message).split('\n')[0]}`];
  }
  const byNumber = new Map(issues.map(i => [i.number, i]));
  byNumber.set(task.number, task);
  const story = storyOf(task, byNumber);
  if (!story) return [`#${task.number} belongs to no story that can be read, so overlap with other tasks could not be checked`];
  const warnings = [];
  for (const other of [...byNumber.values()].sort((a, b) => a.number - b.number)) {
    if (other.number === task.number || other.state !== 'open' || issueType(other) !== 'task') continue;
    const theirStory = storyOf(other, byNumber);
    if (!theirStory || theirStory.number !== story.number) continue;
    const globs = scopeParts(other.body).globs || [];
    const hits = added.filter(a => globs.some(g => globsOverlap(a, g)));
    if (hits.length) warnings.push(`the added ${hits.join(', ')} may overlap the Scope of open task #${other.number}: check Depends-On between the two before running both`);
  }
  return warnings;
}

function workerWarnings(workers, number) {
  let record;
  try {
    record = workers().find(w => w.issue === number);
  } catch (err) {
    return [`could not check for a running worker: ${String(err.message).split('\n')[0]}`];
  }
  if (!record) return [];
  const shown = Array.isArray(record.scope)
    ? `its record keeps the Scope from the start (${record.scope.join(', ')}), so pr-config-changes will warn that the Scope on the issue changed after the worker started and mark a watched file among the added ones as 범위 밖`
    : 'its record holds no Scope, so pr-config-changes will use the Scope now on the issue';
  return [`a worker is running for #${number} (${record.branch}) and must be told about the new files; ${shown}`];
}

function commentText({ added, previous, reason }) {
  return `${SCOPE_ADD_MARKER}\nScope에 파일을 추가합니다.\n\n- 추가: ${added.map(a => `\`${a}\``).join(', ')}\n- 이유: ${reason}\n- 이전 값:\n\n~~~text\nScope: ${previous}\n~~~\n`;
}

// `workers` returns the local worker records. The comment is posted before the body is edited, so a scope never
// grows without its record.
function scopeAdd({ host, issue, files, reason, workers }) {
  const why = checkReason(reason);
  const entries = parseFiles(files);
  const task = assertTaskIssue(host, issue);
  const next = widenBody(String(task.body || ''), issue, entries);
  const result = { issue, changed: next.added.length > 0, added: next.added, previous: next.previous, scope: next.scope, warnings: [] };
  if (!result.changed) return result;
  host.commentIssue(issue, commentText({ added: next.added, previous: next.previous, reason: why }));
  try {
    host.updateIssueBody(issue, next.body);
  } catch (err) {
    throw new Error(`the comment on #${issue} was posted but the body was not changed; run scope-add again: ${String(err.message).split('\n')[0]}`);
  }
  result.warnings = [...workerWarnings(workers, issue), ...overlapWarnings(host, { ...task, body: next.body }, next.added)];
  return result;
}

module.exports = { scopeAdd, parseFiles, checkReason, widenBody, globsOverlap, SCOPE_ADD_MARKER };
