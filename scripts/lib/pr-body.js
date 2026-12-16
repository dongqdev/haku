'use strict';

const { closingRefsFromText } = require('./model');

// Every PR body answers the same questions, in Korean, so the merge-approval screen can be read at a glance.
const MIN_HANGUL = 5;
const SECTIONS = ['요약', '이유', '변경 내용', '테스트', '위험과 영향'];

const GUIDE = {
  '요약': '무엇을 바꿨는지 한두 문장으로.',
  '이유': '왜 필요한지: 배경, 문제, 관련 이슈.',
  '변경 내용': '주요 파일과 동작의 변화. 변경하지 않은 것 중 오해하기 쉬운 것도 적는다.',
  '테스트': '실행한 명령과 결과(통과/실패 개수), 실제 환경에서 확인한 것, 확인하지 못한 것을 구분해서 적는다. 동작이 바뀌는 작업은 "실행 확인:" 줄에 직접 실행해 본 명령(`코드`)을 적고 그 출력 발췌를 코드 블록으로 붙인다. "동작이 바뀌지 않는 문서·테스트만 바뀜(두 manifest의 버전 줄은 제외)"일 때만 "실행 확인 해당 없음: <이유>"로 대신한다(동작을 바꾸지 않는 리팩터링과 .github 워크플로 변경은 면제가 아니다). 스킬·에이전트 문구만 바뀌면 문구가 부르는 실행 가능한 부분을 돌린 명령을 적고, 없으면 "실행 확인 해당 없음: 실행할 동작 없는 규칙 문구, 검증은 문구 시험"을 쓴다(적합성은 reviewer가 판단). 실행하지 못했으면 별도 줄 "실행 확인 못 함: <이유>"를 더한다. 그 적합성은 검사가 아니라 orchestrator와 reviewer가 판단한다.',
  '위험과 영향': '호환성, 되돌리는 방법, 남은 위험, 후속으로 다룰 일. 없으면 "없음"과 그 근거.'
};

const RUN_CHECK_LINE = '- 실행 확인:';

function skeleton(issue) {
  const parts = SECTIONS.map(name => `## ${name}\n<!-- ${GUIDE[name]} -->\n${name === '테스트' ? `${RUN_CHECK_LINE}\n` : ''}`);
  parts.push(`## 닫히는 이슈\nCloses #${issue}\n`);
  return parts.join('\n');
}

function withoutComments(text) {
  return String(text || '').replace(/<!--[\s\S]*?-->/g, '');
}

// Lines inside a fenced code block (``` or ~~~) get a zero-width mark so a "## ..." line in an
// example is not read as a section heading. The text itself stays, so it still counts as content.
// One fence rule for the whole file (CommonMark): an opening line is 3+ backticks or tildes, and a backtick
// fence's info string may not contain a backtick (so a one-line ```x``` is inline code, not a fence). A
// closing line is the same character, at least as long, with nothing after it.
function fenceOpen(line) {
  const m = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
  if (!m || (m[1][0] === '`' && m[2].includes('`'))) return null;
  return { ch: m[1][0], len: m[1].length };
}

function fenceCloses(open, line) {
  const m = line.match(/^\s*(`{3,}|~{3,})\s*$/);
  return Boolean(m) && m[1][0] === open.ch && m[1].length >= open.len;
}

function maskFences(text) {
  let open = null;
  return text.split(/\r?\n/).map(line => {
    if (open === null) {
      open = fenceOpen(line);
      return open ? `\u200b${line}` : line;
    }
    if (fenceCloses(open, line)) open = null;
    return `\u200b${line}`;
  }).join('\n');
}

// What a reader would take as the author's own words: no fenced or inline code, no quotes. Indented
// code is deliberately not stripped: inside a list a 4-space line is a sub-item, not code, so dropping
// it would hide a real closing line and reject honest sub-lists.
function proseOf(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\n]*`/g, '')
    .replace(/^\s*>.*$/gm, '');
}

// GitHub also closes issues through "owner/repo#N" and issue URLs, which the bare "#N" parser ignores.
const QUALIFIED_CLOSE = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:[\w.-]+\/[\w.-]+#\d+|https?:\/\/\S+\/issues\/\d+)/gi;

function sectionBody(text, name) {
  const lines = maskFences(text).split(/\r?\n/);
  const start = lines.findIndex(l => new RegExp(`^##\\s+${name}\\s*$`).test(l));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(l => /^##\s/.test(l));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
}

// A pull request that changes behaviour must show a command actually run and an excerpt of its output.
// The check only looks for the shape (a code-span command on the line, a non-empty code block); whether the
// command really exercises the change is for the orchestrator and the reviewer to judge.
function runCheckProblems(content) {
  // Walk line by line, pairing fences (a closing fence is the same character and at least as long), so only
  // lines outside any fence count as items and only a non-empty fenced block counts as an output excerpt.
  const outside = [];
  const blocks = [];
  let open = null;
  for (const line of content.replace(/\u200b/g, '').split(/\r?\n/)) {
    if (open === null) {
      const o = fenceOpen(line);
      if (o) open = { ...o, text: '' };
      else outside.push(line);
    } else if (fenceCloses(open, line)) {
      blocks.push(open.text);
      open = null;
    } else open.text += `${line}\n`;
  }
  if (open !== null) blocks.push(open.text);

  const optOuts = outside.map(l => l.match(/^\s*(?:[-*]\s+)?실행 확인 해당 없음\s*:(.*)$/)).filter(Boolean);
  const runs = outside.map(l => l.match(/^\s*(?:[-*]\s+)?실행 확인\s*:(.*)$/)).filter(Boolean);
  if (optOuts.length && runs.length) return ['"실행 확인 해당 없음:"과 "실행 확인:"이 함께 있어 서로 모순입니다'];
  if (optOuts.length) {
    // A placeholder copied from the guide ("<이유>"), dots and punctuation are not a reason.
    const reason = optOuts[0][1].replace(/<(?:이유|사유)>/g, '').replace(/[\s\p{P}\p{S}]/gu, '');
    return reason.length < 3 ? ['"실행 확인 해당 없음:" 줄에는 이유를 적어야 합니다 (<이유> 같은 자리표시자나 문장부호만으로는 안 됩니다)'] : [];
  }
  if (!runs.length) return ['"## 테스트"에 "실행 확인:" 항목이 없습니다 (동작이 바뀌지 않는 문서·테스트만 바뀜(두 manifest의 버전 줄은 제외)일 때만 "실행 확인 해당 없음: <이유>", 스킬·에이전트 문구만 바뀌고 부를 명령이 없으면 "실행 확인 해당 없음: 실행할 동작 없는 규칙 문구, 검증은 문구 시험")'];
  const problems = [];
  if (!/`[^`\n]+`/.test(runs[0][1])) problems.push('"실행 확인:" 줄에 직접 실행한 명령이 코드(`...`)로 없습니다');
  if (!blocks.some(t => t.trim() !== '')) problems.push('"실행 확인:"에 붙인 출력 발췌(코드 블록)가 없습니다');
  return problems;
}

// ok only when every section exists, has content and Korean prose, and the body closes exactly
// the task it belongs to (no other issue, no qualified reference form).
function checkBody(body, issue) {
  const text = withoutComments(body);
  const problems = [];

  for (const name of SECTIONS) {
    const content = sectionBody(text, name);
    if (content === null) problems.push(`"## ${name}" 항목이 없습니다`);
    else if (content.replace(/\s/g, '').length < 5) problems.push(`"## ${name}" 항목이 비어 있습니다`);
    // Headings are Korean by construction, so Korean is required in each section's own prose.
    else if ((proseOf(content).match(/[가-힣]/g) || []).length < MIN_HANGUL) {
      problems.push(`"## ${name}" 항목은 한글로 ${MIN_HANGUL}자 이상 써야 합니다 (코드와 인용문은 세지 않습니다)`);
    }
    if (name === '테스트' && content !== null) problems.push(...runCheckProblems(content));
  }

  const claims = proseOf(text);
  const qualified = [...claims.matchAll(QUALIFIED_CLOSE)].map(m => m[0].trim());
  if (qualified.length) problems.push(`저장소 이름이나 URL을 붙인 닫는 참조는 쓸 수 없습니다: ${qualified.join(', ')}`);

  const refs = [...closingRefsFromText(claims)];
  if (!refs.includes(issue)) problems.push(`닫는 줄 "Closes #${issue}"이 없습니다`);
  const others = refs.filter(n => n !== issue);
  if (others.length) problems.push(`이 작업 외의 이슈를 닫으려 합니다: ${others.map(n => `#${n}`).join(', ')}`);

  return { ok: problems.length === 0, problems };
}

function defaultSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Does GitHub itself link this pull request to exactly the expected issue? The body text alone cannot say: a
// closing line that names another repository's issue, a typo, "Closed #N" or a line in a code block links nothing. GitHub updates
// the link a moment after the body changes, so an empty answer is read once more after a pause.
function checkClosingLink(host, pr, issue, { sleep = defaultSleep, waitMs = 5000 } = {}) {
  let linked = host.prClosingIssues(pr);
  if (linked.issues.length === 0) {
    sleep(waitMs);
    linked = host.prClosingIssues(pr);
  }
  const problems = [];
  // Only an open pull request can still close anything: a closed one keeps its links but never closes the issue.
  if (linked.state !== 'open') problems.push(`PR #${pr}는 열려 있지 않습니다(${linked.state}): 병합 전에만 점검할 수 있습니다`);
  const name = i => (i.repo && i.repo.toLowerCase() !== String(linked.repo).toLowerCase() ? `${i.repo}#${i.number}` : `#${i.number}`);
  const same = i => i.number === issue && i.repo && String(linked.repo).toLowerCase() === i.repo.toLowerCase();
  if (linked.issues.length === 0) problems.push(`GitHub는 PR #${pr}에 연결된 이슈가 없다고 답합니다: 병합해도 #${issue}가 닫히지 않습니다 (닫는 줄을 확인하세요)`);
  else if (linked.issues.length !== 1 || !same(linked.issues[0])) {
    problems.push(`GitHub가 PR #${pr}에 연결한 이슈는 ${linked.issues.map(name).join(', ')}이며, 이 저장소의 기대한 #${issue} 하나와 같지 않습니다`);
  }
  return { ok: problems.length === 0, problems, linked: linked.issues.map(name) };
}

// A defect fix must show that its tests fail on the code before the fix (FAIL_TO_PASS). The PR body of a kind bug
// task carries a "- 고치기 전 실패: <command and failing test names>" line in "## 테스트". Only a warning, never a block:
// whether a fix is a defect fix is the worker's and the orchestrator's call; the label is just the hint the code has.
function failBeforeFixWarnings(body) {
  const content = sectionBody(withoutComments(body), '테스트') || '';
  let open = null;
  const found = content.replace(/\u200b/g, '').split(/\r?\n/).some(line => {
    if (open === null) {
      open = fenceOpen(line);
      return !open && /^\s*(?:[-*]\s+)?고치기 전 실패\s*:\s*\S/.test(line);
    }
    if (fenceCloses(open, line)) open = null;
    return false;
  });
  return found ? [] : ['kind:bug 작업인데 "## 테스트"에 "- 고치기 전 실패:" 줄이 없습니다 (고치기 전 코드에서 새 시험이 실패한 명령과 실패한 시험 이름을 적으세요. 결함 수정이 아니면 무시해도 됩니다)'];
}

module.exports = { SECTIONS, skeleton, checkBody, checkClosingLink, failBeforeFixWarnings };
