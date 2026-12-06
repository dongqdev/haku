'use strict';

const { prRefs, SUMMARY_MARKER, parseVerifiedMarker, isTrustedAuthor } = require('./model');
const { harnessField } = require('./evidence');

// A worker may be deleted only when all of this holds for its task issue:
//   merged-pr               a PR tied to the issue is merged into the default branch
//   issue-closed            the issue is closed
//   worker-summary          the worker left its summary comment (its memory outlives it)
//   post-merge-verification a passing verification was recorded after the merge (a T1 one when the task's
//                           Verify-Kind is T1)
function doneCheck(host, issueNumber) {
  const base = host.defaultBranch();
  // By number: a list can show an issue as still open for seconds after it was closed by the merge.
  let issue = null;
  try {
    issue = host.getIssue(issueNumber);
  } catch (err) {
    issue = null;
  }
  if (!issue) return { ok: false, missing: ['issue-not-found'], base };

  const missing = [];
  // Several merged pull requests can refer to one issue (a follow-up fix); the newest one is the last word.
  const merged = host.listMergedPrs(base).filter(pr => prRefs(pr).has(issueNumber)).sort((a, b) => b.number - a.number)[0];
  if (!merged) missing.push('merged-pr');
  if (issue.state !== 'closed') missing.push('issue-closed');

  const comments = host.listComments(issueNumber);
  const wantsT1 = String(harnessField(issue.body, 'Verify-Kind')).toUpperCase() === 'T1';
  if (!comments.some(c => String(c.body).includes(SUMMARY_MARKER))) missing.push('worker-summary');
  // A pass counts only when written by someone with write access; a marker from anyone else (or from an unknown
  // author) is set aside and named in `reasons`.
  const passes = comments
    .map(c => ({ c, v: parseVerifiedMarker(c.body) }))
    .filter(x => x.v && x.v.status === 'pass' && (!wantsT1 || x.v.kind === 'T1'));
  const verified = passes.some(x => isTrustedAuthor(x.c));
  const reasons = {};
  if (!verified) {
    const ignored = passes.length;
    // The cause rides in the entry itself, because the text output of done-check and the refusal of worker-rm print `missing` only.
    missing.push(ignored ? 'post-merge-verification (marker not counted: author is not an owner, member or collaborator)' : 'post-merge-verification');
    reasons['post-merge-verification'] = ignored
      ? `${ignored} verification marker(s) found but not counted: the author is not an owner, member or collaborator of the repository (or is unknown)`
      : 'no passing verification marker' + (wantsT1 ? ' of kind T1' : '') + ' found';
  }

  const result = {
    ok: missing.length === 0,
    missing,
    base,
    pr: merged ? merged.number : null,
    prHead: merged ? merged.headRefOid || null : null
  };
  if (Object.keys(reasons).length) result.reasons = reasons;
  return result;
}

module.exports = { doneCheck };
