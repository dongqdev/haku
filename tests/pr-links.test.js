'use strict';

const test = require('node:test');
const assert = require('node:assert');

// Key phrases of the build skill pinned by this file: pin() checks one phrase on the text a test reads. The last test
// of the file reads this file's own pin() calls, so it does not depend on the order the tests run in.
const pin = (text, re, message) => assert.match(text, re, message);
const fs = require('fs');
const path = require('path');
const { createGitHubHost } = require('../scripts/lib/github-host');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');
const build = read('skills/build/SKILL.md');
const setup = read('skills/setup/SKILL.md');
const step = (text, start, end) => {
  const i = text.indexOf(start);
  assert.ok(i !== -1, `missing ${start}`);
  const j = text.indexOf(end, i);
  return text.slice(i, j === -1 ? undefined : j);
};

test('build opens the merge approval message with the pull request\'s full address and its state', () => {
  const approval = step(build, '5. **Merge approval.**', '\n6. **After the merge:**');
  pin(approval, /\*\*Start the message that carries the question with the pull request's full address\*\*/);
  pin(approval, /`gh pr view <n> --json url --jq \.url`/);
  pin(approval, /never inside a code block or only as `#<n>`/);
  pin(approval, /neither can be tapped to open the page/);
  pin(approval, /whether the checks passed and whether the merge state is `CLEAN`/);
  pin(approval, /`gh pr view <n> --json mergeStateStatus --jq \.mergeStateStatus`/);
  pin(approval, /so the user can tap once and merge/);
});

test('the wait for the user\'s merge carries the same address, so the message is not just "please wait"', () => {
  const waiting = step(build, '10. **Waiting on state that sends no notification.**', '\n\n## ');
  pin(waiting, /when the wait is for the user's merge, that message also opens with the pull request's full address/);
});

test('setup gives the setup pull request\'s full address and whether it can be merged now', () => {
  const finish = step(setup, '## 4. Finish', '\n## ');
  assert.match(finish, /give its full address \(`gh pr view <n> --json url --jq \.url`\) in the body/);
  assert.match(finish, /never inside a code block or only as `#<n>`/);
  assert.match(finish, /whether the checks passed and whether it can be merged now/);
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

test('mutation: each pinned phrase occurs exactly once in the real build skill, and without it the pin fails', () => {
  const fs = require('fs');
  const real = fs.readFileSync(require('path').join(__dirname, '..', 'skills', 'build', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
  const source = fs.readFileSync(__filename, 'utf8');
  const pins = [...source.matchAll(/^\s*pin\(\w+, (\/(?:\\.|[^\/\\\n])+\/[a-z]*)\)/gm)].map(m => new Function('return ' + m[1])());
  assert.ok(pins.length > 0 && pins.length === (source.match(/^\s*pin\(\w+, \//gm) || []).length, 'every pin() call must carry a regex literal');
  for (const re of pins) {
    assert.match(real, re);
    const g = new RegExp(re.source, re.flags.replace('g', '') + 'g');
    assert.strictEqual((real.match(g) || []).length, 1, `the phrase must occur once in the file: ${re}`);
    assert.doesNotMatch(real.replace(g, ''), re);
  }
});
