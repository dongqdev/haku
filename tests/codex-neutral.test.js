'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const SKILLS = ['build', 'plan', 'retro', 'setup', 'sniff', 'status', 'triage'];
const SENTENCE = 'If `${CLAUDE_PLUGIN_ROOT}` is shown literally instead of as a path (Codex), the plugin root is the folder that contains `skills/` (this file is `<root>/skills/<name>/SKILL.md`, so the root is the path of this file with the last three segments `skills/<name>/SKILL.md` removed), and you read every `${CLAUDE_PLUGIN_ROOT}` in this file as that path. On Codex, also replace Claude tool names with the ones in the table in `docs/codex.md` (under the plugin root).';

test('every skill states the Codex plugin-root rule before the Banner section, word for word', () => {
  for (const name of SKILLS) {
    const text = read('skills/' + name + '/SKILL.md');
    const at = text.indexOf(SENTENCE);
    assert.ok(at >= 0, name + ': Codex sentence missing');
    assert.ok(at < text.indexOf('\n## Banner'), name + ': sentence must come before the Banner section');
    assert.ok(at < text.indexOf('\n## Decisions'), name + ': sentence must come before Decisions');
  }
});

test('docs/codex.md maps each Claude tool to its Codex tool on the same table row', () => {
  const rows = read('docs/codex.md').split('\n').filter(l => l.startsWith('|'));
  const rowOf = left => rows.find(l => l.split('|')[1].trim() === left) || '';
  const want = [
    ['AskUserQuestion', ['`request_user_input`', '3개 이하', '2~3개', '12자 이하', '(Recommended)', 'Other', '번호 붙인 선택지']],
    ['`haku:worker` 에이전트', ['`spawn_agent`', '`haku-worker`']],
    ['`haku:reviewer` 에이전트', ['`spawn_agent`', '`haku-reviewer`']],
    ['`haku:researcher` 에이전트', ['`spawn_agent`', '`haku-researcher`']],
    ['SendMessage', ['`send_input`']],
    ['결과 대기', ['`wait_agent`']],
    ['ScheduleWakeup, Monitor, `/loop`, `/goal`', ['없음', 'Git 이슈']],
    ['ListAgents, 세션 워커(worker-launch)', ['없음']],
  ];
  for (const [left, needles] of want) {
    const row = rowOf(left);
    assert.ok(row, 'no table row for ' + left);
    const right = row.split('|').slice(2).join('|');
    for (const n of needles) assert.ok(right.includes(n), left + ': Codex column lacks ' + n);
  }
});

test('sniff Decisions section fits the Codex option limit', () => {
  const sec = read('skills/sniff/SKILL.md').match(/^## Decisions\n([\s\S]*?)(?=^## )/m);
  assert.ok(sec && sec[1].includes('`request_user_input` allows only 2-3 options'));
});
