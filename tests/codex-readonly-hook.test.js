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
      const r = call({ tool_name: tool, subagent: { agent_id: 'a', agent_type: role } });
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
