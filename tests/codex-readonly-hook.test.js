'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const hook = path.join(root, 'hooks', 'codex-readonly.js');
const call = input => spawnSync('node', [hook], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8' });
const pass = r => { assert.strictEqual(r.status, 0); assert.strictEqual(r.stdout, ''); };

test('denies edit and shell tools for the read-only roles', () => {
  for (const role of ['haku-reviewer', 'haku-researcher']) {
    for (const tool of ['apply_patch', 'Write', 'Edit', 'Bash']) {
      if (role === 'haku-reviewer' && tool === 'Bash') continue;
      const r = call({ tool_name: tool, tool_input: { command: 'rm -rf x' }, subagent: { agent_id: 'a', agent_type: role } });
      assert.strictEqual(r.status, 0);
      const o = JSON.parse(r.stdout);
      assert.strictEqual(o.hookSpecificOutput.hookEventName, 'PreToolUse');
      assert.strictEqual(o.hookSpecificOutput.permissionDecision, 'deny');
      assert.ok(o.hookSpecificOutput.permissionDecisionReason.length > 0);
    }
  }
});

test('passes other roles, other tools, missing or odd subagent, broken JSON', () => {
  pass(call({ tool_name: 'apply_patch', subagent: { agent_type: 'haku-worker' } }));
  pass(call({ tool_name: 'Read', subagent: { agent_type: 'haku-reviewer' } }));
  pass(call({ tool_name: 'apply_patch' }));
  pass(call({ tool_name: 'apply_patch', subagent: 'haku-reviewer' }));
  pass(call({ tool_name: 'apply_patch', subagent: null }));
  pass(call('{not json'));
  pass(call(''));
  pass(call('null'));
  pass(call('[]'));
});

test('plugin.json registers the hook as PreToolUse and no hooks/hooks.json exists', () => {
  const j = JSON.parse(fs.readFileSync(path.join(root, '.codex-plugin', 'plugin.json'), 'utf8'));
  const entry = j.hooks.PreToolUse[0];
  assert.ok(new RegExp(entry.matcher).test('apply_patch') && new RegExp(entry.matcher).test('Bash'));
  assert.strictEqual(entry.hooks[0].type, 'command');
  assert.strictEqual(entry.hooks[0].command, 'node "${PLUGIN_ROOT}/hooks/codex-readonly.js"');
  assert.strictEqual(fs.existsSync(path.join(root, 'hooks', 'hooks.json')), false);
});

const bash = (role, command) => call({ tool_name: 'Bash', tool_input: { command }, subagent: { agent_type: role } });

test('reviewer Bash: read commands pass, everything else is denied with the allow-list in the reason', () => {
  for (const c of ['cat a.js', 'git diff main...HEAD', 'grep -n x f | head', 'grep -n "a|b" f 2>&1', 'ls -la && git status', 'find . -name "*.js"', 'sed -n 1,5p f', "sed -n -E '1,$p' f", 'head f 2>/dev/null', "sed -n '1,80p' f", "grep -rn 'x' src", 'git diff origin/main...HEAD -- a.js', 'ls -la', "head -n 50 'a b.js'", 'git grep -n x', "git show 'HEAD~1'", 'git show HEAD^', 'grep -n "*.js" f']) pass(bash('haku-reviewer', c));
  for (const c of ['rm -rf x', 'echo hi > f', 'echo hi >> f', 'sed -i s/a/b/ f', 'git commit -m x', 'cat $(echo f)', 'cat `echo f`', 'find . -delete',
    'find . -exec rm {} ;', 'cat f | tee g', 'cat <(ls)', 'cat a.js; rm b', 'cat a && rm b', 'FOO=1 cat a', 'sort -o f f', 'git diff --output=f', '', 'grep "unterminated',
    'git diff {--output=f,HEAD}', 'sed -n${IFS}-i s/a/b/ f', "git diff $'--output=f'", 'git diff \\\n--output=f', 'cat a &', 'cat a |& cat', 'cat <<EOF', 'cat a >/dev/nullX', 'cat "$HOME"', 'cat "a\\b"', 'cat a\nrm b', 'cat a\rrm b',
    "sed 's/a/b/e' f", "sed -n 'w out' f", "git grep -3O'touch pwn;' x", 'git show HEAD~1', 'rg -n x f', 'uniq a b', 'sort -S 1 --compress-program=sh f', 'rg --hostname-bin=./x p', 'rg p *', 'cat *.js', 'cat a?', 'cat ~/x', 'cat [a]', 'jq . f', 'cut -f1 f', 'git grep -Ox p', 'file -C -m x', 'sort --outp=f x', 'sed --in-pl s/a/b/ f', 'git diff --o=f', 'git diff --output=f']) {
    const r = bash('haku-reviewer', c);
    assert.strictEqual(r.status, 0, c);
    const o = JSON.parse(r.stdout);
    assert.strictEqual(o.hookSpecificOutput.permissionDecision, 'deny', c);
    assert.match(o.hookSpecificOutput.permissionDecisionReason, /read-only/);
    assert.match(o.hookSpecificOutput.permissionDecisionReason, /git diff\|log/);
  }
  const r = call({ tool_name: 'Bash', tool_input: { command: 5 }, subagent: { agent_type: 'haku-reviewer' } });
  assert.strictEqual(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.strictEqual(JSON.parse(call({ tool_name: 'Bash', subagent: { agent_type: 'haku-reviewer' } }).stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('researcher Bash is denied even for a read command; other roles are not judged', () => {
  assert.strictEqual(JSON.parse(bash('haku-researcher', 'cat a.js').stdout).hookSpecificOutput.permissionDecision, 'deny');
  pass(bash('haku-worker', 'rm -rf x'));
  pass(call({ tool_name: 'Bash', tool_input: { command: 'rm -rf x' } }));
});
