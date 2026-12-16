'use strict';

// Guard: a test that needs the fake gh must carry `{ skip: GH_SKIP }`, because the fake gh is an sh wrapper that
// Windows cannot start (see GH_SKIP in scenario-helpers.js). Without it the test fails only on Windows, and nobody
// sees that on Linux.
//
// Rule. In a tests/*.test.js file that uses createSandbox (directly or through a helper in that file), every
// top-level `test(` block (from a line starting with `test(` to the next one) is a violation when it
//   - calls `.setGh(` (it feeds the fake gh), or
//   - reads `.ghCalls()` for more than counting (for example `const calls = sb.ghCalls()` and a look at the calls),
// and it does not contain `GH_SKIP`.
// A bare `.ghCalls().length` is only a count. The offline tests assert that the count stays unchanged (no gh call
// happened) and run on every OS on purpose, so a count alone is not flagged. A test that expects calls to grow has
// to feed gh with setGh anyway. Escape: a comment `// gh-skip-guard: offline` inside the block exempts it.
// The parsing is textual on purpose (no dependencies); tests are written with `test(` at the start of a line.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ESCAPE = 'gh-skip-guard: offline';

function ghSkipViolations(source) {
  if (!/\bcreateSandbox\b/.test(source)) return [];
  const lines = source.split('\n');
  const starts = [];
  lines.forEach((line, i) => { if (/^test\(/.test(line)) starts.push(i); });
  const found = [];
  starts.forEach((start, k) => {
    const block = lines.slice(start, k + 1 < starts.length ? starts[k + 1] : lines.length).join('\n');
    const name = (/^test\(\s*(['"`])((?:\\.|(?!\1).)*)\1/.exec(block) || [])[2] || '(unnamed)';
    const feeds = /\.setGh\(/.test(block);
    const expects = /\.ghCalls\(\)(?!\.length\b)/.test(block);
    if ((feeds || expects) && !/\bGH_SKIP\b/.test(block) && !block.includes(ESCAPE)) found.push({ name, line: start + 1 });
  });
  return found;
}

test('no test that needs the fake gh lacks { skip: GH_SKIP }', () => {
  const dir = __dirname;
  const problems = [];
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.test.js')).sort()) {
    for (const v of ghSkipViolations(fs.readFileSync(path.join(dir, file), 'utf8'))) {
      problems.push(`tests/${file}:${v.line} "${v.name}" uses the fake gh without { skip: GH_SKIP }`);
    }
  }
  assert.deepStrictEqual(problems, []);
});

test('the check catches a gh test without GH_SKIP and accepts one with it', () => {
  const body = "  const sb = createSandbox();\n  sb.setGh({ prs: [] });\n});\n";
  const without = `test('needs gh', () => {\n${body}`;
  const withSkip = `test('needs gh', { skip: GH_SKIP }, () => {\n${body}`;
  assert.deepStrictEqual(ghSkipViolations(without), [{ name: 'needs gh', line: 1 }]);
  assert.deepStrictEqual(ghSkipViolations(withSkip), []);
  const calls = "test('reads calls', () => {\n  const sb = createSandbox();\n  const c = sb.ghCalls();\n});\n";
  assert.strictEqual(ghSkipViolations(calls).length, 1);
  const count = "test('offline', () => {\n  const sb = createSandbox();\n  assert.strictEqual(sb.ghCalls().length, 0);\n});\n";
  assert.deepStrictEqual(ghSkipViolations(count), []);
  assert.deepStrictEqual(ghSkipViolations(without.replace('createSandbox', 'other')), []);
});
