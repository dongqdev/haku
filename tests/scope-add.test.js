'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { scopeAdd, headTree, SCOPE_ADD_MARKER } = require('../scripts/lib/scope-add');
const { scopeParts } = require('../scripts/lib/weaken');
const { createGitHubHost } = require('../scripts/lib/github-host');
const { judge } = require('../scripts/lib/hook-common');

const labels = type => [{ name: 'haku' }, { name: `type:${type}` }];
const taskBody = (scope, { parent = 1, eol = '\n' } = {}) => [
  '## Goal', 'Do the thing.  ', '', '## Harness', `Parent: #${parent}`, `Scope: ${scope}`, 'Verify-Kind: T1', ''
].join(eol);

function fakeHost(issues) {
  const calls = { edits: [], comments: [] };
  const byNumber = new Map(issues.map(i => [i.number, i]));
  return {
    calls,
    getIssue: n => {
      if (!byNumber.has(n)) throw new Error('not found');
      return { ...byNumber.get(n) };
    },
    listIssues: () => issues.map(i => ({ ...i })),
    updateIssueBody: (n, body) => { calls.edits.push({ n, body }); byNumber.get(n).body = body; },
    commentIssue: (n, body) => { calls.comments.push({ n, body }); }
  };
}

const story = { number: 1, title: 'story', body: '', state: 'open', labels: labels('story') };
const task = (number, body, extra = {}) => ({ number, title: `t${number}`, body, state: 'open', labels: labels('task'), ...extra });

const add = (host, extra = {}) => scopeAdd({ host, issue: 5, files: 'docs/a.md', reason: 'needed', workers: () => [], tree: () => [], ...extra });

test('adds only the new entries to the Scope line and records reason and previous value', () => {
  const host = fakeHost([story, task(5, taskBody('src/a.js, tests/**'))]);
  const r = add(host, { files: 'docs/a.md,src/a.js, docs/a.md,lib/{x,y}/**', reason: 'the docs moved' });
  assert.strictEqual(r.changed, true);
  assert.deepStrictEqual(r.added, ['docs/a.md', 'lib/{x,y}/**']);
  assert.strictEqual(r.previous, 'src/a.js, tests/**');
  assert.strictEqual(host.calls.edits[0].body, taskBody('src/a.js, tests/**, docs/a.md, lib/{x,y}/**'));
  assert.strictEqual(host.calls.comments.length, 1);
  const c = host.calls.comments[0].body;
  assert.ok(c.startsWith(SCOPE_ADD_MARKER));
  assert.match(c, /the docs moved/);
  assert.match(c, /src\/a\.js, tests\/\*\*/);
  assert.match(c, /lib\/\{x,y\}\/\*\*/);
});

test('the rest of a CRLF body stays byte for byte, trailing spaces included', () => {
  const before = `intro\r\n\r\nmixed\nline\r\n${taskBody('src/a.js  ', { eol: '\r\n' })}tail without newline`;
  const host = fakeHost([story, task(5, before)]);
  add(host);
  const expected = before.replace('Scope: src/a.js  \r\n', 'Scope: src/a.js, docs/a.md  \r\n');
  assert.notStrictEqual(expected, before);
  assert.ok(Buffer.from(host.calls.edits[0].body).equals(Buffer.from(expected)));
});

test('a Scope line outside the Harness section, in a comment or in a fence is never edited', () => {
  const hidden = '<!--\n## Harness\nScope: src/a.js\n-->\n```\n## Harness\nScope: src/a.js\n```\n';
  const body = `${hidden}${taskBody('src/a.js')}`;
  const host = fakeHost([story, task(5, body)]);
  add(host);
  assert.strictEqual(host.calls.edits[0].body, `${hidden}${taskBody('src/a.js, docs/a.md')}`);
});

test('nothing to add means no write and no comment', () => {
  const host = fakeHost([story, task(5, taskBody('src/a.js, docs/a.md'))]);
  const r = add(host);
  assert.strictEqual(r.changed, false);
  assert.deepStrictEqual(r.added, []);
  assert.deepStrictEqual(host.calls, { edits: [], comments: [] });
});

const refuses = (host, extra, pattern) => {
  assert.throws(() => add(host, extra), pattern);
  assert.deepStrictEqual(host.calls, { edits: [], comments: [] });
};

test('refuses a body without a Scope line in the Harness section', () => {
  for (const body of ['## Goal\nScope: src/a.js\n', 'Scope: x\n\n## Harness\nParent: #1\n', '## Harness\nScope:   \n']) {
    refuses(fakeHost([story, task(5, body)]), {}, /no Scope line/);
  }
});

test('refuses when two Scope lines compete', () => {
  refuses(fakeHost([story, task(5, '## Harness\nScope: a\nScope: b\n')]), {}, /more than once/);
  refuses(fakeHost([story, task(5, `Scope: other\n\n${taskBody('src/a.js')}`)]), {}, /outside the Harness section/);
});

test('refuses an unclosed code fence', () => {
  refuses(fakeHost([story, task(5, `${taskBody('src/a.js')}\`\`\`\n`)]), {}, /code fence/);
});

test('refuses an empty reason and one that hides a comment', () => {
  for (const reason of [undefined, '', '   ']) refuses(fakeHost([story, task(5, taskBody('a'))]), { reason }, /--reason/);
  refuses(fakeHost([story, task(5, taskBody('a'))]), { reason: 'x <!-- haku:accepted-close -->' }, /--reason/);
});

test('refuses file entries that would break the Scope line or be read differently', () => {
  const sep = String.fromCharCode(0x2028);
  const bad = ['', ' , ', 'a\nScope: **', 'a\r', `a${sep}b`, 'a\tb', 'two words', 'a.js (new)', './a.js', '/a.js', 'dir/',
    'a\\b', '"a.js"', 'a/{b', 'a/b}', 'a<!--', 'a-->', 'a`b', 'a~~~b'];
  for (const files of bad) refuses(fakeHost([story, task(5, taskBody('src/a.js'))]), { files }, /--files/);
});

test('refuses when the old line would swallow the new entry', () => {
  refuses(fakeHost([story, task(5, taskBody('src/{a'))]), {}, /read differently/);
});

test('keeps an old remark and accepts parentheses that belong to a path', () => {
  const host = fakeHost([story, task(5, taskBody('src/** (tests excluded)'))]);
  add(host, { files: 'app/(auth)/x.ts' });
  const parts = scopeParts(host.calls.edits[0].body);
  assert.deepStrictEqual(parts.globs, ['src/**', 'app/(auth)/x.ts']);
  assert.deepStrictEqual(parts.ignored, []);
});

test('refuses a closed issue, a story and an unlabelled issue', () => {
  refuses(fakeHost([story, task(5, taskBody('a'), { state: 'closed' })]), {}, /not open/);
  refuses(fakeHost([story, task(5, taskBody('a'), { labels: labels('story') })]), {}, /not a task/);
  refuses(fakeHost([story, task(5, taskBody('a'), { labels: [] })]), {}, /not a haku issue/);
});

test('warns about a running worker and what pr-config-changes will show', () => {
  const host = fakeHost([story, task(5, taskBody('src/a.js'))]);
  const r = add(host, { workers: () => [{ issue: 5, branch: 'task/5-x', scope: ['src/a.js'] }] });
  const w = r.warnings.join('\n');
  assert.match(w, /worker.*must be told/);
  assert.match(w, /pr-config-changes/);
  assert.match(w, /범위 밖/);
});

test('a worker record that cannot be read is said, not passed over', () => {
  const host = fakeHost([story, task(5, taskBody('src/a.js'))]);
  const r = add(host, { workers: () => { throw new Error('not a git repository'); } });
  assert.match(r.warnings.join('\n'), /could not check for a running worker/);
});

test('warns when the new entries overlap another open task of the same story', () => {
  const milestone = { number: 2, title: 'm', body: 'Parent: #1\n', state: 'open', labels: labels('milestone') };
  const issues = [story, milestone,
    task(5, taskBody('src/a.js', { parent: 2 })),
    task(6, taskBody('docs/**')),
    task(7, taskBody('lib/a*', { parent: 2 })),
    task(8, taskBody('docs/a.md'), { state: 'closed' }),
    task(9, taskBody('docs/a.md', { parent: 100 })),
    { ...story, number: 100 },
    task(10, taskBody('other/**'))];
  const r = add(fakeHost(issues), { files: 'docs/a.md,lib/*.js' });
  const w = r.warnings.filter(x => /Depends-On/.test(x));
  assert.deepStrictEqual(w.map(x => Number(x.match(/#(\d+)/)[1])), [6, 7]);
});

test('an overlap through a folder name or a wider new glob is found', () => {
  const issues = [story, task(5, taskBody('a')), task(6, taskBody('docs/guide/x.md'))];
  assert.match(add(fakeHost(issues), { files: 'docs' }).warnings.join('\n'), /#6/);
});

test('no warning without overlap; an unreadable issue list is said', () => {
  const issues = () => [story, task(5, taskBody('a')), task(6, taskBody('src/**'))];
  assert.deepStrictEqual(add(fakeHost(issues())).warnings, []);
  const host = fakeHost(issues());
  host.listIssues = () => { throw new Error('network down'); };
  assert.match(add(host).warnings.join('\n'), /overlap.*could not be checked/);
});

test('a failed body edit says the comment is already there', () => {
  const host = fakeHost([story, task(5, taskBody('a'))]);
  host.updateIssueBody = () => { throw new Error('boom'); };
  assert.throws(() => add(host), /comment.*posted.*body was not changed/);
  assert.strictEqual(host.calls.comments.length, 1);
});

test('a failed comment leaves the scope as it was', () => {
  const host = fakeHost([story, task(5, taskBody('a'))]);
  host.commentIssue = () => { throw new Error('boom'); };
  assert.throws(() => add(host), /boom/);
  assert.strictEqual(host.calls.edits.length, 0);
});

test('the github host hands the body over in a file, byte for byte', () => {
  const body = 'a\r\nScope: x "$(rm)" `y`\r\n';
  let seen = null;
  const host = createGitHubHost({ repo: 'o/r', exec: (bin, args) => {
    assert.deepStrictEqual(args.slice(0, 3), ['issue', 'edit', '5']);
    assert.ok(!args.includes(body));
    seen = fs.readFileSync(args[args.indexOf('--body-file') + 1]);
    return '';
  } });
  host.updateIssueBody(5, body);
  assert.ok(seen.equals(Buffer.from(body)));
});

test('the command needs --issue, --files and --reason before it touches the host', () => {
  const cli = path.join(__dirname, '..', 'scripts', 'issues.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haku-scope-'));
  const run = (...args) => spawnSync(process.execPath, [cli, 'scope-add', ...args], { encoding: 'utf8', cwd: dir });
  for (const [args, pattern] of [
    [[], /--issue/],
    [['--issue', '5', '--reason', 'r'], /--files/],
    [['--issue', '5', '--files', 'a'], /--reason/],
    [['--issue', '5', '--files', 'a', '--reason', '  '], /--reason/]
  ]) {
    const r = run(...args);
    assert.strictEqual(r.status, 1, args.join(' '));
    assert.match(r.stderr, pattern);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('refuses entries that would open the whole repository', () => {
  const bad = ['**', '*', '**/*', '{**,x}', 'x,{**,y}', '**/*.md', '*.js', 'README*', 'src*/a.js', '{src,*}/a.js',
    '{,src}/**', '{a,{**,b}}', '{src/**,*.md}', '.', '..', './**', '../**', '?', 'src/a.js,**'];
  for (const files of bad) refuses(fakeHost([story, task(5, taskBody('a'))]), { files }, /name a folder or file|--files entry/);
  for (const files of ['**', '{**,x}', '**/*.md', '*.js']) refuses(fakeHost([story, task(5, taskBody('a'))]), { files }, /name a folder or file/);
});

test('accepts wildcards below a named folder', () => {
  const host = fakeHost([story, task(5, taskBody('a'))]);
  assert.deepStrictEqual(add(host, { files: 'src/**,src/**/*.md,lib/*.js,{docs,test}/**' }).added.length, 4);
});

const tree = () => [
  { type: 'tree', path: 'docs' }, { type: 'blob', path: 'docs/a.md' }, { type: 'tree', path: 'lib/x' }, { type: 'blob', path: 'README.md' }
];

test('a name that is a folder on HEAD is warned and written as covering the whole folder', () => {
  for (const [files, folder] of [['docs', 'docs'], ['Docs', 'Docs'], ['lib/{x,y.js}', 'lib/x']]) {
    const host = fakeHost([story, task(5, taskBody('a'))]);
    const r = add(host, { files, tree });
    assert.ok(r.warnings.some(w => w.includes(`"${folder}"`) && /whole folder/.test(w)), files);
    assert.ok(host.calls.comments[0].body.includes(`covers the whole folder, 폴더 전체: ${folder}`), files);
  }
});

test('a file on HEAD and a wildcard entry get no folder note', () => {
  const host = fakeHost([story, task(5, taskBody('a'))]);
  const r = add(host, { files: 'README.md,docs/a.md,src/**', tree });
  assert.deepStrictEqual(r.warnings, []);
  assert.doesNotMatch(host.calls.comments[0].body, /whole folder|file or folder/);
});

test('a name that cannot be told is written as file or folder', () => {
  for (const extra of [{ files: 'new/thing', tree }, { files: 'new/thing', tree: () => { throw new Error('no git'); } }]) {
    const host = fakeHost([story, task(5, taskBody('a'))]);
    add(host, extra);
    assert.match(host.calls.comments[0].body, /`new\/thing` \(file or folder/);
  }
});

const tempDir = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haku-scope-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('headTree reads folders and files of HEAD from any folder of the checkout', t => {
  const dir = tempDir(t);
  const git = (...args) => assert.strictEqual(spawnSync('git', args, { cwd: dir }).status, 0, args.join(' '));
  assert.throws(() => headTree(dir), /ls-tree/);
  git('init', '-q');
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'docs', 'a b.md'), 'x');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init');
  assert.deepStrictEqual(headTree(path.join(dir, 'docs')), [{ type: 'tree', path: 'docs' }, { type: 'blob', path: 'docs/a b.md' }]);
});

test('the running-worker warning says what the scope-check hook does with the copy in the worktree', t => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, '.haku'));
  fs.writeFileSync(path.join(dir, '.haku', 'config.json'), '{}');
  const record = { issue: 5, branch: 'task/5-x', path: dir, scope: ['src/a.js'] };
  const warn = () => add(fakeHost([story, task(5, taskBody('src/a.js'))]), { workers: () => [record] }).warnings.join('\n');
  assert.match(warn(), /holds no \.haku-issue\.md.*judges nothing/);
  assert.strictEqual(judge({ cwd: dir, file: 'docs/a.md' }).verdict, 'skip');

  const copy = path.join(dir, '.haku-issue.md');
  fs.writeFileSync(copy, taskBody('src/a.js'));
  const w = warn();
  assert.match(w, /scope-check hook.*copy from the start in \.haku-issue\.md/);
  assert.match(w, /still flagged as outside the Scope.*never blocked/);
  assert.match(w, /Telling the worker does not change that copy/);
  // what the warning claims is what the hook does, and scope-add leaves the copy alone
  assert.strictEqual(judge({ cwd: dir, file: 'docs/a.md' }).verdict, 'outside');
  assert.strictEqual(fs.readFileSync(copy, 'utf8'), taskBody('src/a.js'));
});

test('refuses a reason of more than one line', () => {
  const sep = String.fromCharCode(0x2028);
  for (const reason of ['a\nb', 'a\r\nb', 'a\rb', 'a\n', `a${sep}b`, 'a\tb']) {
    refuses(fakeHost([story, task(5, taskBody('a'))]), { reason }, /--reason must be a single line/);
  }
});
