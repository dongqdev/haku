'use strict';

const { prRefs, SUMMARY_MARKER, parseVerifiedMarker } = require('./model');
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
  const verified = comments
    .map(c => parseVerifiedMarker(c.body))
    .filter(Boolean)
    .some(v => v.status === 'pass' && (!wantsT1 || v.kind === 'T1'));
  if (!verified) missing.push('post-merge-verification');

  return {
    ok: missing.length === 0,
    missing,
    base,
    pr: merged ? merged.number : null,
    prHead: merged ? merged.headRefOid || null : null
  };
}

module.exports = { doneCheck };
