'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', 'hooks', 'worker-stop.js');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'haku-ws-'));
const run = input => spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env: { ...process.env, HAKU_WORKER_STOP_DIR: DIR } });
let n = 0;
const ev = o => JSON.stringify({ agent_id: 'a' + (n++), agent_type: 'worker', stop_hook_active: false, last_assistant_message: 'done.', ...o });

test('a worker that ends with no pull request and no summary is sent back once (exit 2, reason on stderr)', () => {
  const r = run(ev({}));
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /pull request/);
  assert.strictEqual(run(ev({ agent_type: 'haku:worker' })).status, 2);
});

test('stop_hook_active is checked first: a second stop always passes', () => {
  assert.strictEqual(run(ev({ stop_hook_active: true })).status, 0);
});

test('a report with a pull request address, a summary, a question or a block passes', () => {
  for (const m of ['https://github.com/o/r/pull/12', 'PR opened', '요약: 끝', 'Summary: x', 'blocked on a permission', '어떻게 할까요?'])
    assert.strictEqual(run(ev({ last_assistant_message: m })).status, 0, m);
});

test('the reason text explains the handoff of a blocked push', () => {
  const r = run(ev({}));
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /do not work around it/);
  assert.match(r.stderr, /state that pushing was blocked and give the commit hash and the PR body file path/);
});

test('a handoff report of a blocked push passes, also in words the result check does not know', () => {
  for (const m of [
    'Pushing was blocked. Commit 1a2b3c4, body file /tmp/x/body.md.',
    'The push was denied by a guard hook. commit: 9f8e7d6c5b4a, body: C:\\t\\body.md',
    'git push refused. HEAD 0123456789abcdef0123456789abcdef01234567; file body-191.md',
    '푸시가 거부되었습니다. 커밋 abc1234, 본문 파일 /tmp/b.md',
    'A guard refused the push. Commit 1a2b3c4. PR body:\n/tmp/x/handoff.md',
    '훅이 거부해 푸시하지 못했습니다. 커밋 abc1234, 본문: /tmp/b.md'
  ]) assert.strictEqual(run(ev({ last_assistant_message: m })).status, 0, m);
});

test('an ordinary completion report is not a handoff: it is still sent back', () => {
  for (const m of [
    '푸시 완료. 커밋 1a2b3c4, 마지막으로 README.md 수정.',
    'Pushed commit 1a2b3c4; fixed a code block in README.md. Done.',
    'Pushed commit 1a2b3c4. Access was denied once, body file /tmp/body.md.',
    'push done and the old test that expected a refused value now passes, commit 1a2b3c4, body /tmp/body.md',
    'push denied, commit 1a2b3c4, last edit in README.md',
    'unpushed rejected, commit 1a2b3c4, body file /tmp/body.md',
    '푸시 후 마지막 정리. 커밋 1a2b3c4, 본문 파일 /tmp/body.md'
  ]) assert.strictEqual(run(ev({ last_assistant_message: m })).status, 2, m);
});

test('part of a handoff is not enough: an empty report is no easier to pass', () => {
  for (const m of [
    'push denied.',
    'push denied, commit 1a2b3c4',
    'push denied, body file /tmp/body.md',
    'commit 1a2b3c4, body file /tmp/body.md, push done',
    'denied: commit 1a2b3c4, file /tmp/body.md',
    'push denied, commit defaced, body file /tmp/body.md',
    'push denied, commit 1a2b3c4, body file .md'
  ]) assert.strictEqual(run(ev({ last_assistant_message: m })).status, 2, m);
});

test('a long report that almost matches is judged quickly', () => {
  for (const m of ['a'.repeat(500000), 'push denied 1a2b3c4 ' + 'x'.repeat(500000), 'a '.repeat(250000), 'push '.repeat(100000), 'body '.repeat(100000)]) {
    const start = Date.now();
    assert.strictEqual(run(ev({ last_assistant_message: m })).status, 2);
    assert.ok(Date.now() - start < 5000);
  }
});

test('docs/hooks.md describes the handoff of a blocked push', () => {
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'hooks.md'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(doc, /A handoff because pushing was blocked is a normal end without a pull request/);
  assert.match(doc, /do not work\s+around the block; state that pushing was blocked and give the commit\s+hash and the PR body file path/);
  assert.match(doc, /푸시가 막혀서 넘기는 보고/);
  assert.match(doc, /close together in one sentence/);
  assert.match(doc, /names a `\.md` file as the PR body/);
  assert.match(doc, /Whether the\s+orchestrator may publish for the worker depends on the block message/);
});

test('not a worker, or nothing to judge, passes', () => {
  for (const o of [{ agent_type: 'reviewer' }, { agent_type: 'myworker' }, { agent_type: undefined }, { last_assistant_message: undefined }, { last_assistant_message: 5 }])
    assert.strictEqual(run(ev(o)).status, 0, JSON.stringify(o));
});

test('broken input, empty input and an oversized input pass', () => {
  for (const i of ['', 'not json', 'null', '[]', '"x"', 'x'.repeat(1100 * 1024)]) assert.strictEqual(run(i).status, 0, i.slice(0, 10));
});

test('without stop_hook_active in the input it blocks an agent once, then passes; no id means no block', () => {
  const one = JSON.stringify({ agent_id: 'same', agent_type: 'worker', last_assistant_message: 'done.' });
  assert.strictEqual(run(one).status, 2);
  assert.strictEqual(run(one).status, 0);
  assert.strictEqual(run(JSON.stringify({ agent_type: 'worker', last_assistant_message: 'done.' })).status, 0);
});

test('the session id alone is never a key: other workers of the same session are not skipped', () => {
  const s = o => JSON.stringify({ session_id: 'sess', agent_type: 'worker', last_assistant_message: 'done.', ...o });
  assert.strictEqual(run(s({})).status, 0);
  assert.strictEqual(run(s({ agent_id: 'w-one' })).status, 2);
  assert.strictEqual(run(s({ agent_id: 'w-two' })).status, 2);
});
