'use strict';

const test = require('node:test');
const assert = require('node:assert');

// Key phrases of the build and setup skills: pin(SECTION, /phrase/) checks one phrase inside the section of the file
// where the rule lives. The last test of the file reads this file's own pin() calls and proves each fails on a copy of
// the file without its phrase.
const fs = require('fs');
const { sec, pin, checkPinMutations } = require('./scenario-helpers');
const { createGitHubHost } = require('../scripts/lib/github-host');

const BUILD = 'skills/build/SKILL.md';
const S = {
  APPROVAL: sec(BUILD, /^5\. \*\*Merge approval\.\*\*/, /^6\. /),
  WAITING: sec('skills/build/references/waiting.md', /^10\. \*\*Waiting on state that sends no notification\.\*\*/, /^## /),
  SETUP_FINISH: sec('skills/setup/SKILL.md', /^## 4\. Finish/)
};
const { APPROVAL, WAITING, SETUP_FINISH } = S;

test('build opens the merge approval message with the pull request\'s full address and its state', () => {
  pin(APPROVAL, /\*\*Start the message that carries the question with the pull request's full address\*\*/);
  pin(APPROVAL, /`gh pr view <n> --json url --jq \.url`/);
  pin(APPROVAL, /never inside a code block or only as `#<n>`/);
  pin(APPROVAL, /neither can be tapped to open the page/);
  pin(APPROVAL, /whether the checks passed and whether the merge state is `CLEAN`/);
  pin(APPROVAL, /`gh pr view <n> --json mergeStateStatus --jq \.mergeStateStatus`/);
  pin(APPROVAL, /so the user can tap once and merge/);
});

test('the wait for the user\'s merge carries the same address, so the message is not just "please wait"', () => {
  pin(WAITING, /when the wait is for the user's merge, that message also opens with the pull request's full address/);
});

test('setup gives the setup pull request\'s full address and whether it can be merged now', () => {
  pin(SETUP_FINISH, /give its full address \(`gh pr view <n> --json url --jq \.url`\) in the body/);
  pin(SETUP_FINISH, /never inside a code block or only as `#<n>`/);
  pin(SETUP_FINISH, /whether the checks passed and whether it can be merged now/);
});

test('the merged pull request list carries each merge commit, null when the host gives none', () => {
  const node = (number, mergeCommit) => ({ number, body: '', headRefName: 'x', headRefOid: 'h', mergedAt: 'x', mergeCommit, closingIssuesReferences: { pageInfo: { hasNextPage: false }, nodes: [] } });
  const queries = [];
  const exec = (bin, args) => {
    queries.push(args.join(' '));
    return JSON.stringify({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node(1, { oid: 'abc' }), node(2, null)] } } } });
  };
  const prs = createGitHubHost({ repo: 'o/r', exec }).listMergedPrs('main');
  assert.deepStrictEqual(prs.map(p => p.mergeCommit), ['abc', null]);
  assert.match(queries[0], /mergeCommit\{oid\}/);
});

test('mutation: each pinned phrase occurs exactly once in its section of the real file, and without it the same pin fails', () => {
  const source = fs.readFileSync(__filename, 'utf8');
  assert.ok(checkPinMutations(source, S) >= 10);
});
