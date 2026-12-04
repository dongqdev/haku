'use strict';

const { findMarker } = require('./markers');

// A draft sentence that says an outside service or API lacks something, with no source next to it, tends to reach the
// issues as a fact (see the plan skill). This is a heuristic that only warns; it prefers missing a claim over
// flagging ordinary sentences.

const OUTSIDE = /(?<![a-z])(?:apis?|sdks?|endpoints?|library|libraries|services?|documentation)(?![a-z])|서비스|라이브러리|엔드포인트|문서/i;

// Phrases that use a negative word without claiming anything about someone else's product. They are cut out of a
// sentence before it is searched.
const HARMLESS = [
  /(?:변경|수정|변화|영향|문제|필요|의존성?|회귀|오류|에러|차이|추가|삭제|이상|상관|관계|호출|누락|부작용|중복|작업)(?:\s*사항)?(?:은|는|이|가|도|할)?\s*(?:(?:전혀|따로|더|별도로)\s*)?없[가-힣]*/g,
  // The repository's own folders, files and tests, not an outside product.
  /(?:폴더|디렉터리|디렉토리|저장소|리포지토리|레포|\/|\.md)\s*(?:안|아래|내)?에(?:는|도|서는)?[^.,;]{0,30}?(?:문서|파일)(?:은|는|이|가|도)?\s*(?:아직\s*)?없[가-힣]*/g,
  /\b(?:there\s+(?:is|are)|has|have)\s+no\s+(?:[\w-]+\s+)?(?:tests?|files?|folders?|director(?:y|ies))(?=\s+(?:for|in|of|under|yet)\b|\s*(?:[.,;]|$))/gi,
  /\b(?:no|without)\s+(?:(?:new|further|other|additional|breaking|public)\s+)*(?:(?:api|sdk|library|service|endpoint|documentation)\s+)?(?:changes?|effects?|impact|need|longer|dependenc(?:y|ies)|regressions?|calls?|keys?|differences?|errors?)\b/gi
];

const NEGATIVE = [
  // "없는", "없으면", "없어도" describe a case to handle ("a request without a token"), "없어진다" a change and
  // "없어야" a requirement, so only statements count.
  /없(?:다(?!면)|음|습니다|고|으며|어(?![도야지진질져졌짐])|었(?!다면|으면|더라))/,
  /불가(?!피|분)/,
  /미지원/,
  /(?:지원|제공)(?:하지|되지|을 하지)\s*않/,
  /지원\s*안\s*(?:함|한|됨|된|돼|해)/,
  /\bnot\s+(?:(?:yet|currently|officially)\s+)?(?:supported|available|provided|offered|exposed)\b/i,
  /\b(?:is|are)\s+unsupported\b/i,
  /\bno\s+(?:[\w-]+\s+){0,2}(?:endpoints?|apis?|sdks?)\b/i,
  /\b(?:api|sdk|library|service|endpoint|documentation)s?\b[^,;]{0,30}?\b(?:(?:does\s+not|doesn['’]t|do\s+not|don['’]t)\s+(?:support|provide|offer|expose|have|include|return|allow)|has\s+no|have\s+no|cannot|can['’]t|lacks?)\b/i,
  /\b(?:there\s+(?:is|are)\s+no)\b/i
];

const LINK = /https?:\/\//i;

function claims(sentence) {
  if (!OUTSIDE.test(sentence)) return false;
  // Quoted code (a message the software shows, say) is not the writer's own statement.
  const said = HARMLESS.reduce((s, re) => s.replace(re, ' '), sentence.replace(/`[^`]*`/g, ' '));
  return NEGATIVE.some(re => re.test(said));
}

function negativeClaimWarnings(draft) {
  const warnings = [];
  const scan = (where, label, value) => {
    const text = Array.isArray(value) ? value.filter(v => typeof v === 'string').join('\n') : value;
    if (typeof text !== 'string') return;
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      const near = lines.slice(i, i + 2).join('\n');
      if (LINK.test(near) || findMarker(near)) return;
      const hit = line.split(/(?<=[.!?。])\s+/).find(claims);
      if (!hit) return;
      const at = lines.length > 1 ? `${label} line ${i + 1}` : label;
      const short = hit.trim().length > 80 ? `${hit.trim().slice(0, 80)}...` : hit.trim();
      warnings.push(`${where}: ${at} says an outside service or API lacks something but gives no source link (on that line or the next): "${short}"; add the address and what was read, or mark it as unresolved`);
    });
  };
  const node = (where, n) => {
    if (!n) return;
    for (const label of ['title', 'body', 'acceptance', 'assumptions']) scan(where, label, n[label]);
  };
  if (!draft) return warnings;
  scan('draft', 'assumptions', draft.assumptions);
  node('story', draft.story);
  for (const m of draft.milestones || []) {
    node(`milestone ${m.id}`, m);
    for (const t of m.tasks || []) node(`task ${t.id}`, t);
  }
  return warnings;
}

module.exports = { negativeClaimWarnings };
