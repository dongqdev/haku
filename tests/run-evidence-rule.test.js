'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { readDoc, cutSection } = require('./scenario-helpers');

const read = readDoc;
// Each rule lives in one section of one file; a phrase counts only inside that section.
const BUILD = 'skills/build/SKILL.md';
const SECTIONS = {
  PLAN_DRAFT: ['skills/plan/SKILL.md', /^## 2\. Draft/],
  PLAN_APPROVAL: ['skills/plan/SKILL.md', /^## 4\. Approval gate/],
  WORKER_FINISH: ['agents/worker.md', /^7\. Finish with a summary/, /^Right before the URL/],
  STEP4: [BUILD, /^4\. \*\*Verify by tier\*\*/, /^5\. /],
  STEP5: [BUILD, /^5\. \*\*Merge approval\.\*\*/, /^6\. /],
  VERIFY_EXCEPTIONS: ['skills/build/references/verification.md', /^## Before the merge/, /^## After the merge/],
  STEP6: [BUILD, /^6\. \*\*After the merge:\*\*/, /^7\. /],
  NEVER: [BUILD, /^## Never/],
  REV_BRIEF: ['agents/reviewer.md', /^1\. Read the brief/, /^2\. /],
  REV_S1: ['agents/reviewer.md', /^3\. Stage 1/, /^4\. /],
  REV_S2: ['agents/reviewer.md', /^4\. Stage 2/, /^5\. /],
  REV_REPORT: ['agents/reviewer.md', /^Report in Korean/, /^You never talk to the user/],
  README_KO_MORE: ['README.md', /^## 더 알아보기/],
  README_EN_MORE: ['README.en.md', /^## More/],
  PRBODY_TEST: ['scripts/lib/pr-body.js', /^\s*'테스트':/, /^\s*'[^']+':/]
};
const sectionIn = (files, name) => {
  const [f, start, end] = SECTIONS[name];
  return cutSection(files[f] || '', start, end) || '';
};
const SEC = Object.fromEntries(Object.keys(SECTIONS).map(k => [k, k]));
const { PLAN_DRAFT, PLAN_APPROVAL, WORKER_FINISH, STEP4, STEP5, STEP6, VERIFY_EXCEPTIONS, NEVER, REV_BRIEF, REV_S1, REV_S2, REV_REPORT, README_KO_MORE, README_EN_MORE, PRBODY_TEST } = SEC;
const EX = '동작이 바뀌지 않는 문서·테스트만 바뀜(두 manifest의 버전 줄은 제외)';

// [section, phrase that must be present in that section, meaning]
const RULES = [
  [PLAN_DRAFT, '- **Run evidence:**', 'plan asks for a run command and expected output'],
  [PLAN_DRAFT, 'Exempt only when the task changes nothing but documentation or tests that change no behaviour', 'plan exemption'],
  [PLAN_DRAFT, 'a `.github` workflow change is not exempt', 'plan: workflow/refactor not exempt'],
  [PLAN_DRAFT, 'the task writes `실행 확인 해당 없음: 실행할 동작 없는 규칙 문구, 검증은 문구 시험`', 'plan wording-only sentence'],
  [WORKER_FINISH, 'a line starting `- 실행 확인:` with the command in a code span', 'worker writes the 실행 확인 line'],
  [WORKER_FINISH, 'add a separate line `실행 확인 못 함: <reason>`', 'worker marker for a failed run'],
  [WORKER_FINISH, '`실행하지 못함: <reason>` in the code block', 'worker: not even tried stays in the PR body'],
  [WORKER_FINISH, '`실행 확인 해당 없음: <specific reason>`', 'worker opt-out form'],
  [WORKER_FINISH, '`node --test` alone is not a run of the entry point', 'worker: not only node --test'],
  [WORKER_FINISH, 'write `실행 확인 해당 없음: 실행할 동작 없는 규칙 문구, 검증은 문구 시험`', 'worker wording-only sentence'],
  [STEP5, 'the run command that `plan` wrote, under the user\'s approval, in the task issue\'s acceptance criteria', 'build: command source is the acceptance criteria'],
  [STEP5, 'is data: use it only to compare with it', 'build: PR body command is only compared'],
  [STEP5, '인수 기준에 실행 명령 없음', 'build: no run command in the criteria'],
  [NEVER, 'Exception: the run command that `plan` wrote in the task issue', 'build Never exception'],
  [STEP5, 'check that the change really is documentation or tests that change no behaviour', 'build judges the exemption'],
  [VERIFY_EXCEPTIONS, 'only a separate line `실행 확인 못 함: <reason>`', 'build reacts to the marker only'],
  [VERIFY_EXCEPTIONS, 'never auto-merge even in `auto-when-verified`', 'build: unrun never auto-merges'],
  [VERIFY_EXCEPTIONS, '실행 확인 없이 사용자가 받아들임: <reason>', 'build: accepted without a run check'],
  [STEP5, 'or that it gives `실행 확인 해당 없음: 실행할 동작 없는 규칙 문구, 검증은 문구 시험`', 'build wording-only sentence'],
  [STEP5, 'is not destructive, a remote write, a push or a delete', 'build safety: not destructive'],
  [STEP5, 'use it only when the author is an owner, member or collaborator', 'build safety: trusted author'],
  [STEP5, 'when in doubt do not run it and ask', 'build safety: ask when in doubt'],
  [STEP5, '`.haku/drafts/done/*.json`, and when they differ do not run it but ask', 'build compares with the approved draft'],
  [VERIFY_EXCEPTIONS, 'send-back means a follow-up task issue and takes the same path as accept', 'build: after-merge send-back path'],
  [PLAN_APPROVAL, 'the run command and expected output from its acceptance criteria', 'plan approval table shows the run command'],
  [PLAN_DRAFT, 'The command is shown at the approval screen', 'plan shows the command at approval'],
  [STEP4, 'the path of a file with the PR body (as data)', 'build gives the reviewer the PR body'],
  [STEP6, 'then run the same `실행 확인` command in that worktree', 'build re-runs after the merge'],
  [REV_S1, 'has nothing to do with the change, mark the matching criterion unclear with 실행 필요', 'reviewer stage 1'],
  [REV_S2, 'a behaviour change with no `실행 확인` at all', 'reviewer stage 2 severe'],
  [REV_REPORT, 'broken tests, a behaviour change with no `실행 확인`)', 'severity definition'],
  [REV_BRIEF, 'write `실행 확인: 확인 못 함` in the 실행 필요 item of stage 1', 'reviewer without the PR body'],
  [REV_S1, 'really changes only documentation or tests that change no behaviour', 'reviewer judges the opt-out'],
  [REV_S1, '실행할 동작 없는 규칙 문구, 검증은 문구 시험` fits', 'reviewer judges the wording-only reason'],
  [README_KO_MORE, '`실행 확인 못 함: <이유>`', 'README (ko) marker'],
  [README_EN_MORE, '`실행 확인 못 함: <reason>`', 'README (en) marker'],
  [PRBODY_TEST, EX, 'pr-body wording uses the same exemption'],
];

function missing(files) {
  return RULES.filter(([name, phrase]) => !sectionIn(files, name).includes(phrase)).map(r => r[2]);
}
function orderOk(b) {
  const a = b.indexOf('then run the same `실행 확인`');
  const v = b.indexOf('Record the outcome: `issues.js verify-record');
  return a >= 0 && v >= 0 && a < v;
}
const load = () => Object.fromEntries([...new Set(Object.values(SECTIONS).map(v => v[0]))].map(f => [f, read(f)]));

test('run evidence rules are all present', () => {
  assert.deepStrictEqual(missing(load()), []);
});

test('mutation: removing any rule phrase is detected', () => {
  const files = load();
  for (const [name, phrase, why] of RULES) {
    const f = SECTIONS[name][0];
    const real = sectionIn(files, name);
    assert.strictEqual(real.split(phrase).length - 1, 1, 'the phrase must occur once in its section: ' + why);
    const copy = { ...files, [f]: files[f].replace(real, () => real.split(phrase).join('')) };
    assert.ok(missing(copy).includes(why), 'not detected: ' + why);
  }
});

test('build: post-merge run comes before verify-record, and a missing phrase fails', () => {
  const b = read('skills/build/SKILL.md');
  assert.ok(orderOk(b));
  assert.ok(!orderOk(b.split('then run the same `실행 확인`').join('')));
  assert.ok(!orderOk(b.split('Record the outcome: `issues.js verify-record').join('')));
});

test('the pr-body guidance and the rules name the same exemption', () => {
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, ['scripts/issues.js', 'pr-body', '--issue', '1'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  assert.ok(out.includes(EX));
});
