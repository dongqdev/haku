'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const SKILLS = ['build', 'plan', 'retro', 'setup', 'sniff', 'status', 'triage'];

test('every skill has a Codex openai.yaml with "haku <name>" and a one-line Korean description', () => {
  assert.deepStrictEqual(fs.readdirSync(path.join(root, 'skills')).sort(), SKILLS);
  for (const name of SKILLS) {
    const yaml = fs.readFileSync(path.join(root, 'skills', name, 'agents', 'openai.yaml'), 'utf8');
    assert.match(yaml, /^interface:\n/, name);
    assert.match(yaml, new RegExp(`^  display_name: "haku ${name}"$`, 'm'), name);
    const desc = yaml.match(/^  short_description: "([^"\n]+)"$/m);
    assert.ok(desc, `${name}: short_description`);
    assert.match(desc[1], /[가-힣]/, name);
    const skill = fs.readFileSync(path.join(root, 'skills', name, 'SKILL.md'), 'utf8');
    assert.match(skill, new RegExp(`^name: ${name}$`, 'm'), `${name}: SKILL.md name unchanged`);
  }
});

test('.codex-plugin/plugin.json names haku, matches the Claude version and points at ./skills/', () => {
  const read = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
  const codex = read('.codex-plugin/plugin.json');
  assert.strictEqual(codex.name, 'haku');
  assert.strictEqual(codex.version, read('.claude-plugin/plugin.json').version);
  assert.strictEqual(typeof codex.description, 'string');
  assert.ok(codex.description.length > 0);
  assert.strictEqual(codex.skills, './skills/');
  assert.deepStrictEqual(fs.readdirSync(path.join(root, '.codex-plugin')), ['plugin.json']);
});
