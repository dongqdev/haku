'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

for (const [file, title] of [['README.md', 'Codex(GPT)에서 쓰기'], ['README.en.md', 'Using haku in Codex (GPT)']]) {
  test(`${file} has the Codex section with install, flag, hook trust and codex-agents`, () => {
    const t = read(file);
    assert.ok(t.includes(`**${title}**`));
    for (const s of [
      'codex plugin marketplace add dongqdev/haku',
      'codex plugin add haku@haku',
      'codex plugin marketplace upgrade',
      '$haku',
      'haku plan',
      '[features]',
      'default_mode_request_user_input = true',
      '/hooks',
      'node <plugin-root>/scripts/issues.js codex-agents --cwd <repo> --apply',
    ]) assert.ok(t.includes(s), `${file} should mention ${s}`);
  });
}

test('setup has an On Codex step for codex-agents with a dry run, approval and the PR', () => {
  const t = read('skills/setup/SKILL.md');
  assert.match(t, /On Codex, the plan also lists/);
  for (const s of ['codex-agents', 'dry run', '--apply', '.codex/agents/', 'setup PR']) assert.ok(t.includes(s), s);
});

test('build has an On Codex step with spawn_agent, wait_agent and the session-worker question', () => {
  const t = read('skills/build/SKILL.md');
  assert.match(t, /\*\*On Codex,\*\*/);
  for (const s of ['spawn_agent', 'haku-worker', 'haku-reviewer', 'haku-researcher', 'wait_agent', '.codex/agents/haku-*.toml', 'codex-agents', 'session', 'choice question', 'Git issues']) assert.ok(t.includes(s), s);
});
