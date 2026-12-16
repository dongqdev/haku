'use strict';

// Guard: a test that needs the fake gh must carry `{ skip: GH_SKIP }`, because the fake gh is an sh wrapper that
// Windows cannot start (see GH_SKIP in scenario-helpers.js). Without it the test fails only on Windows, and nobody
// sees that on Linux.
//
// Rule. In a tests/*.test.js file that uses createSandbox (or imports startWorker from ./scenario-helpers), every
// top-level `test(` block (from a line starting with `test(` to the next top-level line) is a violation when it
//   - calls `.setGh(` (it feeds the fake gh), or
//   - calls startWorker (from ./scenario-helpers; it calls setGh) or a helper defined in the same file whose body
//     calls setGh or one of these (found by name, repeated until nothing new is found), or
//   - reads `.ghCalls()` for more than counting (for example `const calls = sb.ghCalls()` and a look at the calls),
// and it does not contain `GH_SKIP`.
// A bare `.ghCalls().length` is only a count. The offline tests assert that the count stays unchanged (no gh call
// happened) and run on every OS on purpose, so a count alone is not flagged. A test that expects calls to grow has
// to feed gh anyway. A `startWorker` in a file that does not import it from ./scenario-helpers is another function
// and is ignored. A test that reaches setGh only through a local helper and asserts `strictEqual(sb.ghCalls().length,
// ...)` (the count is unchanged) is an offline test (the helper's stub is never read) and is not flagged. Escape: a comment `// gh-skip-guard: offline` inside the block exempts it.
// The parsing is textual on purpose (no dependencies); top-level code starts at column 0.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ESCAPE = 'gh-skip-guard: offline';

// Splits a file into top-level chunks: a chunk starts at a line that begins at column 0 with test( / function /
// const / let / a comment, and runs to the next such line (indented lines and closing brackets belong to it).
function chunks(source) {
  const out = [];
  source.split('\n').forEach((line, i) => {
    if (/^(test\(|(async )?function |const |let |\/\/)/.test(line) || !out.length) out.push({ line: i + 1, text: line });
    else out[out.length - 1].text += '\n' + line;
  });
  return out;
}

function ghSkipViolations(source) {
  const importsStartWorker = /\bstartWorker\b[^;]*require\(['"]\.\/scenario-helpers['"]\)/.test(source);
  if (!/\bcreateSandbox\b/.test(source) && !importsStartWorker) return [];
  const all = chunks(source);
  const feeders = new Set(importsStartWorker ? ['startWorker'] : []);
  const calls = (text, names) => [...names].some(n => new RegExp('\\b' + n + '\\(').test(text));
  const feedsGh = text => /\.setGh\(/.test(text) || calls(text, feeders);
  for (let changed = true; changed;) {
    changed = false;
    for (const c of all) {
      const m = /^(?:async\s+)?function\s+(\w+)|^(?:const|let)\s+(\w+)\s*=/.exec(c.text);
      const name = m && (m[1] || m[2]);
      // The definition's own name is not a call; look at the text after the matched head only.
      if (name && !feeders.has(name) && feedsGh(c.text.slice(m[0].length))) {
        feeders.add(name);
        changed = true;
      }
    }
  }
  const found = [];
  for (const c of all.filter(x => /^test\(/.test(x.text))) {
    const block = c.text;
    const name = (/^test\(\s*(['"`])((?:\\.|(?!\1).)*)\1/.exec(block) || [])[2] || '(unnamed)';
    const expects = /\.ghCalls\(\)(?!\.length\b)/.test(block);
    // A local helper (not startWorker) may stub gh for a test that asserts the call count did not change: offline.
    const unchanged = /strictEqual\(\s*\w+\.ghCalls\(\)\.length/.test(block);
    const feeds = /\.setGh\(/.test(block) || calls(block, [...feeders].filter(n => !unchanged || n === 'startWorker'));
    if ((feeds || expects) && !/\bGH_SKIP\b/.test(block) && !block.includes(ESCAPE)) found.push({ name, line: c.line });
  }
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

test('the check sees gh fed through startWorker and through local helpers', () => {
  const imp = "const { createSandbox, startWorker, GH_SKIP } = require('./scenario-helpers');\n";
  const sw = "test('worker', () => {\n  const sb = createSandbox();\n  const w = startWorker(sb, 1);\n});\n";
  assert.deepStrictEqual(ghSkipViolations(imp + sw), [{ name: 'worker', line: 2 }]);
  assert.deepStrictEqual(ghSkipViolations(imp + sw.replace('() =>', '{ skip: GH_SKIP }, () =>')), []);
  // a startWorker that is not the scenario-helpers one is ignored
  assert.deepStrictEqual(ghSkipViolations('const { createSandbox } = require("./scenario-helpers");\nfunction startWorker() {}\n' + sw), []);
  const helper = "function prep(sb) {\n  sb.setGh({});\n}\nconst more = sb => prep(sb);\n";
  const useHelper = "test('uses helper', () => {\n  const sb = createSandbox();\n  more(sb);\n});\n";
  assert.deepStrictEqual(ghSkipViolations(helper + useHelper), [{ name: 'uses helper', line: 5 }]);
  assert.deepStrictEqual(ghSkipViolations(helper + useHelper.replace('() =>', '{ skip: GH_SKIP }, () =>')), []);
  // a local helper's stub with an unchanged call count is an offline test
  const offline = "test('offline', () => {\n  const sb = createSandbox();\n  more(sb);\n  assert.strictEqual(sb.ghCalls().length, 0);\n});\n";
  assert.deepStrictEqual(ghSkipViolations(helper + offline), []);
});
