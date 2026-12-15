'use strict';

// Scenario: the pull request is merged and the issue is done, but the worker's worktree is dirty, or the branch
// holds a commit made after the merge. worker-rm must refuse before deleting anything, and delete once clean.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { createSandbox, startWorker, GH_SKIP } = require('./scenario-helpers');

const SUMMARY = '<!-- haku:worker-summary -->\nDone.';
const VERIFIED = '<!-- haku:verified kind=T3 status=pass sha=abcdef1 -->';

// merged pull request + closed issue + summary + trusted verification: the gate passes by itself
function finishedWorker(sb, issue) {
  const w = startWorker(sb, issue, 'finished work');
  sb.write(`${w.path}/result.txt`, 'result\n');
  const prHead = sb.commitAll(w.path, 'the work');
  sb.git(w.path, 'push', '-q', 'origin', w.branch);
  const state = JSON.parse(fs.readFileSync(sb.stateFile, 'utf8'));
  sb.setGh({
    issues: { ...state.issues, [issue]: { ...state.issues[issue], state: 'CLOSED' } },
    comments: { [issue]: [{ body: SUMMARY, association: 'OWNER' }, { body: VERIFIED, association: 'OWNER' }] },
    prs: [{ number: 12, state: 'MERGED', mergedAt: '2026-01-02T00:00:00Z', headRefName: w.branch, headRefOid: prHead, body: `Closes #${issue}`, closes: [issue] }]
  });
  return { w, prHead };
}

const remoteHas = (sb, branch) => sb.git(sb.repo, 'ls-remote', '--heads', 'origin', branch).trim() !== '';

test('worker-rm refuses a dirty worktree and a commit after the merge, deleting nothing, then deletes when clean', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const { w, prHead } = finishedWorker(sb, 61);
  const intact = () => {
    assert.ok(fs.existsSync(w.path), 'worktree must still exist');
    assert.strictEqual(sb.gitTry(sb.repo, 'rev-parse', '--verify', '-q', w.branch).status, 0, 'branch must still exist');
    assert.ok(remoteHas(sb, w.branch), 'remote branch must still exist');
    assert.ok(sb.cli('worker-list').stdout.includes(`"issue": 61`), 'worker record must still exist');
  };

  // 1. an uncommitted file
  sb.write(`${w.path}/unsaved.txt`, 'not committed\n');
  const dirty = sb.cli('worker-rm', '--issue', '61');
  assert.strictEqual(dirty.status, 1, dirty.output);
  assert.match(dirty.stderr, /refusing to delete worker #61/);
  assert.match(dirty.stderr, /uncommitted/);
  assert.match(dirty.stderr, /unsaved\.txt/);
  intact();

  // 2. clean again, but a commit that came after the merged head
  fs.rmSync(`${w.path}/unsaved.txt`);
  sb.write(`${w.path}/late.txt`, 'after the merge\n');
  const late = sb.commitAll(w.path, 'late commit after the merge');
  const extra = sb.cli('worker-rm', '--issue', '61');
  assert.strictEqual(extra.status, 1, extra.output);
  assert.match(extra.stderr, /came after the merged pull request/);
  assert.ok(extra.stderr.includes(late.slice(0, 7)), 'the lost commit is named');
  intact();

  // 3. the late commit is put aside: now the gate and the checks pass and everything goes
  sb.git(w.path, 'reset', '-q', '--hard', prHead);
  const ok = sb.cli('worker-rm', '--issue', '61');
  assert.strictEqual(ok.status, 0, ok.output);
  assert.ok(!fs.existsSync(w.path), 'worktree removed');
  assert.notStrictEqual(sb.gitTry(sb.repo, 'rev-parse', '--verify', '-q', w.branch).status, 0, 'branch removed');
  assert.ok(!remoteHas(sb, w.branch), 'remote branch removed');
  assert.strictEqual(sb.json(sb.cli('worker-list')).length, 0);
});

test('worker-rm refuses while the gate is not met (the pull request is not merged)', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const { w } = finishedWorker(sb, 62);
  const state = JSON.parse(fs.readFileSync(sb.stateFile, 'utf8'));
  sb.setGh({ prs: state.prs.map(pr => ({ ...pr, state: 'OPEN', mergedAt: null })) });
  const r = sb.cli('worker-rm', '--issue', '62');
  assert.strictEqual(r.status, 1, r.output);
  assert.match(r.stderr, /merged-pr/);
  assert.ok(fs.existsSync(w.path));
});

test('the scenarios never reach a real GitHub or the real home', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  finishedWorker(sb, 63);
  sb.cli('worker-rm', '--issue', '63');
  // every gh call went to the fake (which only reads): the log is ours, and no write verb was asked for
  const calls = sb.ghCalls();
  assert.ok(calls.length > 0);
  for (const c of calls) assert.ok(!['create', 'edit', 'close', 'comment', 'merge'].includes(c[1]), `unexpected write call: ${c.join(' ')}`);
  assert.ok(sb.env.HOME.startsWith(sb.root) && sb.env.HAKU_HOME.startsWith(sb.root));
});

// The fake gh refuses every write. This wraps it so that `gh issue comment` is recorded in a file and everything else goes on to it.
function allowComments(sb) {
  const real = `${sb.root}/bin/gh.js`;
  const log = `${sb.root}/comments.log`;
  const wrapper = `${sb.root}/bin/gh-wrap.js`;
  fs.writeFileSync(wrapper, `const fs=require('fs');const a=process.argv.slice(2);
if(a[0]==='issue'&&a[1]==='comment'){fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({issue:a[2],body:fs.readFileSync(a[a.indexOf('--body-file')+1],'utf8')})+'\\n');process.exit(0);}
const r=require('child_process').spawnSync(process.execPath,[${JSON.stringify(real)},...a],{stdio:'inherit',env:process.env});process.exit(r.status);\n`);
  fs.writeFileSync(`${sb.root}/bin/gh`, `#!/bin/sh\nexec node "${wrapper}" "$@"\n`);
  return () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
}

test('worker-rm --verification-waived needs --reason and --user-approved, then cleans through the official path and leaves a marker', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const { w } = finishedWorker(sb, 64);
  const comments = allowComments(sb);
  // the state "merged, closed, summary posted, no post-merge verification recorded"
  const state = JSON.parse(fs.readFileSync(sb.stateFile, 'utf8'));
  sb.setGh({ comments: { 64: [{ body: SUMMARY, association: 'OWNER' }] } });
  assert.ok(state.prs[0].state === 'MERGED');

  const plain = sb.cli('worker-rm', '--issue', '64');
  assert.strictEqual(plain.status, 1, plain.output);
  assert.match(plain.stderr, /missing: post-merge-verification/);

  const noApproval = sb.cli('worker-rm', '--issue', '64', '--verification-waived', '--reason', 'x');
  assert.notStrictEqual(noApproval.status, 0, noApproval.output);
  assert.match(noApproval.stderr, /--user-approved is required/);
  const noReason = sb.cli('worker-rm', '--issue', '64', '--verification-waived', '--user-approved');
  assert.notStrictEqual(noReason.status, 0, noReason.output);
  assert.match(noReason.stderr, /--reason/);
  assert.ok(fs.existsSync(w.path), 'nothing deleted by the refusals');
  assert.deepStrictEqual(comments(), []);

  // every other rule stays: a dirty worktree still refuses
  sb.write(`${w.path}/unsaved.txt`, 'x\n');
  const dirty = sb.cli('worker-rm', '--issue', '64', '--verification-waived', '--reason', 'tool limit', '--user-approved');
  assert.strictEqual(dirty.status, 1, dirty.output);
  assert.match(dirty.stderr, /uncommitted/);
  assert.deepStrictEqual(comments(), []);
  fs.rmSync(`${w.path}/unsaved.txt`);

  const ok = sb.cli('worker-rm', '--issue', '64', '--verification-waived', '--reason', 'tool limit; full check passed directly', '--user-approved');
  assert.strictEqual(ok.status, 0, ok.output);
  assert.ok(!fs.existsSync(w.path), 'worktree removed');
  assert.strictEqual(sb.json(sb.cli('worker-list')).length, 0);
  const posted = comments();
  assert.strictEqual(posted.length, 1);
  assert.strictEqual(posted[0].issue, '64');
  assert.match(posted[0].body, /^<!-- haku:verification-waived -->\n/);
  assert.match(posted[0].body, /tool limit; full check passed directly/);
  assert.match(posted[0].body, /\nevidence: none$/);
  assert.strictEqual(sb.json(ok).evidence, 'none');
});

test('worker-rm --verification-waived reports a stored pass of the default branch tip, or one named by --sha', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const { w } = finishedWorker(sb, 66);
  const comments = allowComments(sb);
  sb.setGh({ comments: { 66: [{ body: SUMMARY, association: 'OWNER' }] } });
  const tip = sb.git(sb.repo, 'rev-parse', 'origin/main').trim();
  const dir = `${sb.repo}/.git/haku/verify`;
  sb.write(`${dir}/${tip}.json`, JSON.stringify({ sha: tip, status: 'pass', exitCode: 0 }));
  const ok = sb.cli('worker-rm', '--issue', '66', '--verification-waived', '--reason', 'tool limit', '--user-approved');
  assert.strictEqual(ok.status, 0, ok.output);
  assert.strictEqual(sb.json(ok).evidence, `${tip} pass`);
  assert.match(comments()[0].body, new RegExp(`\\nevidence: ${tip} pass$`));
  assert.ok(!fs.existsSync(w.path));
});

test('worker-rm --verification-waived refuses --abandon and a reason with a comment marker, deleting nothing', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const { w } = finishedWorker(sb, 67);
  const comments = allowComments(sb);
  sb.setGh({ comments: { 67: [{ body: SUMMARY, association: 'OWNER' }] } });
  const both = sb.cli('worker-rm', '--issue', '67', '--abandon', '--verification-waived', '--reason', 'x', '--user-approved');
  assert.notStrictEqual(both.status, 0, both.output);
  assert.match(both.stderr, /cannot be combined/);
  for (const bad of ['a <!-- haku:accepted-close --> b', 'x -->']) {
    const r = sb.cli('worker-rm', '--issue', '67', '--verification-waived', '--reason', bad, '--user-approved');
    assert.notStrictEqual(r.status, 0, r.output);
    assert.match(r.stderr, /must not contain/);
  }
  assert.ok(fs.existsSync(w.path), 'nothing deleted');
  assert.deepStrictEqual(comments(), []);
});

test('worker-rm --verification-waived still refuses when the pull request is not merged', { skip: GH_SKIP }, t => {
  const sb = createSandbox();
  t.after(sb.cleanup);
  const { w } = finishedWorker(sb, 65);
  const state = JSON.parse(fs.readFileSync(sb.stateFile, 'utf8'));
  sb.setGh({ comments: { 65: [{ body: SUMMARY, association: 'OWNER' }] }, prs: state.prs.map(pr => ({ ...pr, state: 'OPEN', mergedAt: null })) });
  const r = sb.cli('worker-rm', '--issue', '65', '--verification-waived', '--reason', 'x', '--user-approved');
  assert.strictEqual(r.status, 1, r.output);
  assert.match(r.stderr, /merged-pr/);
  assert.ok(fs.existsSync(w.path));
});
