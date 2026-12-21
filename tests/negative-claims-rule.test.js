'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('plan treats an unsourced negative claim about an outside service as unchecked', () => {
  const t = read('skills/plan/SKILL.md');
  assert.match(t, /negative claim about an outside service or API is not a fact until it is checked/);
  assert.match(t, /could not check/);
  assert.match(t, /premise of any choice question/);
});

test('build checks the outside-fact premise before a choice question', () => {
  assert.match(read('skills/build/references/research.md'), /Before a choice question rests on an outside fact/);
});

test('researcher reports how much it read and never says "none" after a partial read', () => {
  const t = read('agents/researcher.md');
  assert.match(t, /Say how much you read/);
  assert.match(t, /읽은 범위/);
  assert.match(t, /확인 못 함/);
});

const { negativeClaimWarnings } = require('../scripts/lib/negative-claims');
const { publish, UNRESOLVED_MARKERS } = require('../scripts/lib/publish');

const draft = (task = {}) => ({
  assignee: 'a',
  story: { id: 's', title: 'S', verify: { kind: 'T3' } },
  milestones: [{ id: 'm', title: 'M', verify: { kind: 'T3' }, tasks: [
    { id: 't', title: 'T', acceptance: ['x'], scope: ['src/**'], verify: { kind: 'T3' }, ...task }
  ] }]
});
const warn = body => negativeClaimWarnings(draft({ body }));

const CLAIMS = [
  '이 API에는 삭제 기능이 없다.',
  '해당 서비스는 일괄 조회가 불가능하다',
  '라이브러리가 스트리밍을 미지원',
  'SDK는 재시도를 지원하지 않는다.',
  '공식 문서에 해당 필드가 없음',
  '엔드포인트가 없습니다',
  'API로는 과거 데이터를 조회할 수 없다',
  'There is no endpoint for deleting items.',
  'Bulk export is not supported by the API.',
  'The SDK does not support retries.',
  'The library has no timeout option.',
  'The API cannot filter by date.',
  'GitHub API에서 이 값은 제공하지 않는다',
  'API에 해당 기능이 없어서 직접 만든다',
  '그 서비스에는 웹훅이 없어요',
  'There is no file upload endpoint.'
];

const ORDINARY = [
  '토큰이 없어도 API는 200을 반환한다',
  '토큰이 없으면 API는 401을 반환한다',
  'API 응답에서 이 필드는 없어진다',
  '개편 뒤에는 이 API가 없어질 예정이다',
  '응답에서 이 API 필드는 없어야 한다',
  '값이 없다면 API 기본값을 쓴다',
  'docs/ 폴더에는 아직 설계 문서가 없다',
  'docs/에는 API 문서가 없다',
  '저장소에 서비스 설명 문서 파일이 없음',
  'There is no test for the API client yet.',
  'There are no tests for the SDK wrapper.',
  '변경 없다.',
  '의존성이 없다',
  'API 변경 없음',
  '서비스 동작에는 영향이 없다.',
  '문서 수정은 필요 없다',
  'API를 추가로 호출할 필요가 없고 캐시를 쓴다',
  '외부 라이브러리 의존성은 없다',
  '설정 파일이 없다. API는 그대로 둔다.',
  '인증 토큰 없는 요청에 API는 401을 반환한다',
  'API 응답이 없으면 다시 시도한다',
  '서비스 재시작은 불가피하다',
  '이 라이브러리를 쓰면 문제 없다',
  'No API changes.',
  'This has no effect on the API.',
  'There is no need to update the SDK.',
  'The parser does not support tabs.',
  'The API returns an error for unsupported formats.',
  '`not supported` 문자열을 API 응답에서 보여 준다'
];

test('an unsourced negative claim about an outside service or API warns', () => {
  for (const s of CLAIMS) assert.strictEqual(warn(s).length, 1, s);
});

test('ordinary sentences do not warn', () => {
  for (const s of ORDINARY) assert.deepStrictEqual(warn(s), [], s);
});

test('a link or the unresolved marker on the same or the next line silences the warning', () => {
  const claim = '이 API에는 삭제 기능이 없다';
  assert.deepStrictEqual(warn(`${claim} (https://example.com/spec)`), []);
  assert.deepStrictEqual(warn(`${claim}\n출처: http://example.com/spec 전체`), []);
  for (const m of UNRESOLVED_MARKERS) {
    assert.deepStrictEqual(warn(`${claim} ${m}`), []);
    assert.deepStrictEqual(warn(`${claim}\n${m}`), []);
  }
  assert.strictEqual(warn(`${claim}\n\nhttps://example.com/spec`).length, 1);
  assert.strictEqual(warn(`https://example.com/spec\n${claim}`).length, 1);
});

test('story, milestone, task text and assumptions are all read, and the place is named', () => {
  const claim = 'The API has no search endpoint';
  const places = [
    [d => { d.story.title = claim; }, 'story: title'],
    [d => { d.story.body = `a\n${claim}`; }, 'story: body line 2'],
    [d => { d.milestones[0].body = claim; }, 'milestone m: body'],
    [d => { d.milestones[0].tasks[0].acceptance = ['x', claim]; }, 'task t: acceptance line 2'],
    [d => { d.assumptions = [claim]; }, 'draft: assumptions'],
    [d => { d.milestones[0].tasks[0].assumptions = claim; }, 'task t: assumptions']
  ];
  for (const [put, where] of places) {
    const d = draft();
    put(d);
    const w = negativeClaimWarnings(d);
    assert.strictEqual(w.length, 1, where);
    assert.ok(w[0].startsWith(where), `${w[0]} / ${where}`);
  }
});

test('publish only warns about such a claim, it never refuses the draft', () => {
  const r = publish(null, draft({ body: '이 서비스는 웹훅을 지원하지 않는다' }));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.warnings.length, 1);
});
