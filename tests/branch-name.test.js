'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { slugify, branchName, assertSafeBranch, issueFromBranch, prRefs } = require('../scripts/lib/model');

test('slugify keeps ASCII words and is empty when nothing remains', () => {
  assert.strictEqual(slugify('Model'), 'model');
  assert.strictEqual(slugify('설정 화면과 연결 확인'), '');
  assert.strictEqual(slugify('GitHub Actions에서 e2e 시험'), 'github-actions-e2e');
  assert.strictEqual(slugify(''), '');
  assert.ok(!slugify('a'.repeat(39) + ' bbb').endsWith('-'));
});

test('branchName uses the number only when the slug is empty', () => {
  assert.strictEqual(branchName(5, '[Task] 설정 화면과 연결 확인, 토큰 안내'), 'task/5');
  assert.strictEqual(branchName(8, '[Task] GitHub Actions에서 e2e 시험 돌리기'), 'task/8-github-actions-e2e');
  assert.strictEqual(branchName(3, '[Task] Model'), 'task/3-model');
  assert.throws(() => branchName('x', 'a'), /invalid issue/);
});

test('assertSafeBranch rejects unsafe names', () => {
  for (const bad of ['task/1..2', 'task/1@{x', 'task/1.', 'task/1.lock', '-task/1', 'task/1\u0001', 'task/한글', 'task/1 a'])
    assert.throws(() => assertSafeBranch(bad), /unsafe/, bad);
  assert.strictEqual(assertSafeBranch('task/1-a'), 'task/1-a');
});

test('issueFromBranch and prRefs read task/<number> and task/<number>-slug', () => {
  assert.strictEqual(issueFromBranch('task/5'), 5);
  assert.strictEqual(issueFromBranch('task/5-task'), 5);
  assert.strictEqual(issueFromBranch('task/5-x'), 5);
  assert.strictEqual(issueFromBranch('task/5x'), null);
  assert.ok(prRefs({ headRefName: 'task/9', body: '' }).has(9));
});

test('issues.js branch prints the name', () => {
  const run = (n, t) => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'issues.js'), 'branch', '--issue', n, '--title', t], { encoding: 'utf8' }).trim();
  assert.strictEqual(run('5', '[Task] 설정 화면'), 'task/5');
});
