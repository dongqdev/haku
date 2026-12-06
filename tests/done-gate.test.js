'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { doneCheck } = require('../scripts/lib/done-gate');
const { SUMMARY_MARKER, verifiedMarker } = require('../scripts/lib/model');

function host({ state = 'closed', prs = [], comments = [] } = {}) {
  return {
    defaultBranch: () => 'main',
    getIssue: n => { if (n !== 5) throw new Error('not found'); return { number: 5, state, body: '', labels: [] }; },
    listMergedPrs: () => prs,
    listComments: () => comments.map(c => (typeof c === 'string' ? { body: c, authorAssociation: 'OWNER' } : c))
  };
}

const mergedPr = { number: 9, body: '', headRefName: 'task/5-x', headRefOid: 'abc1234def', closingIssues: [] };
const summary = `${SUMMARY_MARKER}\nwhat I did`;
const passed = verifiedMarker({ kind: 'T1', status: 'pass', sha: 'abc' });

test('all four conditions met -> worker may be deleted', () => {
  const r = doneCheck(host({ prs: [mergedPr], comments: [summary, passed] }), 5);
  assert.deepStrictEqual(r, { ok: true, missing: [], base: 'main', pr: 9, prHead: 'abc1234def' });
});

test('each missing condition is reported separately', () => {
  assert.deepStrictEqual(doneCheck(host({ prs: [], comments: [summary, passed] }), 5).missing, ['merged-pr']);
  assert.deepStrictEqual(doneCheck(host({ state: 'open', prs: [mergedPr], comments: [summary, passed] }), 5).missing, ['issue-closed']);
  assert.deepStrictEqual(doneCheck(host({ prs: [mergedPr], comments: [passed] }), 5).missing, ['worker-summary']);
  assert.deepStrictEqual(doneCheck(host({ prs: [mergedPr], comments: [summary] }), 5).missing, ['post-merge-verification']);
});

test('a failed verification record does not count', () => {
  const failed = verifiedMarker({ kind: 'T1', status: 'fail', sha: 'abc' });
  const r = doneCheck(host({ prs: [mergedPr], comments: [summary, failed] }), 5);
  assert.deepStrictEqual(r.missing, ['post-merge-verification']);
});

const marker = kind => verifiedMarker({ kind, status: 'pass', sha: 'abc' });
const gateFor = (body, kinds) => {
  const h = host({ prs: [mergedPr], comments: [summary, ...kinds.map(marker)] });
  h.getIssue = () => ({ number: 5, state: 'closed', body, labels: [] });
  return doneCheck(h, 5).missing;
};
const harness = kind => `why\r\n\r\n## Harness\r\nVerify-Kind: ${kind}\r\n`;

test('a task whose Verify-Kind is T1 counts only a T1 pass', () => {
  for (const body of [harness('T1'), 'Verify-Kind: T1']) {
    assert.deepStrictEqual(gateFor(body, ['T2']), ['post-merge-verification'], body);
    assert.deepStrictEqual(gateFor(body, ['T3']), ['post-merge-verification'], body);
    assert.deepStrictEqual(gateFor(body, ['T2', 'T1']), [], body);
  }
  // a line copied into the free text never wins over the Harness section
  assert.deepStrictEqual(gateFor(`Verify-Kind: T2\n\n${harness('T1')}`, ['T2']), ['post-merge-verification']);
});

test('without Verify-Kind, or with T2 or T3, a pass of any kind counts', () => {
  for (const body of ['', 'no kind line', harness('T2'), harness('T3'), '```\nVerify-Kind: T1\n```']) {
    for (const kind of ['T1', 'T2', 'T3']) assert.deepStrictEqual(gateFor(body, [kind]), [], `${body} ${kind}`);
  }
});

test('unknown issue is refused', () => {
  assert.strictEqual(doneCheck(host(), 99).ok, false);
});

test('the gate reads the issue by number, so a freshly closed issue is not seen as open from a stale list', () => {
  const h = host({ prs: [mergedPr], comments: [summary, passed] });
  let listed = false;
  h.listIssues = () => { listed = true; return [{ number: 5, state: 'open' }]; };
  assert.deepStrictEqual(doneCheck(h, 5).missing, []);
  assert.strictEqual(listed, false);
});

test('an issue that cannot be read is reported as not found, never as a pass', () => {
  assert.deepStrictEqual(doneCheck(host({ prs: [mergedPr], comments: [summary, passed] }), 77).missing, ['issue-not-found']);
});

test('a verification marker from an author without write access does not count, and the reason is shown', () => {
  for (const authorAssociation of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'MANNEQUIN', undefined]) {
    const r = doneCheck(host({ prs: [mergedPr], comments: [summary, { body: passed, authorAssociation }] }), 5);
    assert.strictEqual(r.ok, false, String(authorAssociation));
    assert.match(r.missing[0], /^post-merge-verification .*not an owner, member or collaborator/);
    assert.match(r.reasons['post-merge-verification'], /not counted/);
  }
});

test('a marker from an owner, member or collaborator counts, even beside a stranger marker', () => {
  for (const authorAssociation of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    const r = doneCheck(host({ prs: [mergedPr], comments: [summary, { body: passed, authorAssociation: 'NONE' }, { body: passed, authorAssociation }] }), 5);
    assert.deepStrictEqual(r.missing, [], authorAssociation);
    assert.strictEqual(r.ok, true);
  }
});

test('with no marker at all the reason says none was found', () => {
  const r = doneCheck(host({ prs: [mergedPr], comments: [summary] }), 5);
  assert.deepStrictEqual(r.missing, ['post-merge-verification']);
  assert.match(r.reasons['post-merge-verification'], /no passing verification marker/);
});
