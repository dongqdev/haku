#!/usr/bin/env node
'use strict';

// Codex PreToolUse hook: haku-reviewer and haku-researcher must not change anything, but Codex role settings cannot
// switch file editing off. This denies edit tools for both. The researcher also gets no shell. The reviewer reads
// files through the shell (Codex has no read-only file tool), so its Bash passes only for an allow-list of read
// commands and everything the hook cannot judge is denied (fails closed for that role). For any other input
// (no subagent, another role, broken JSON, an error) nothing is printed and the exit code is 0. Input never reaches a shell.

const path = require('path');

const EDIT_TOOLS = new Set(['apply_patch', 'Write', 'Edit']);
const READ_COMMANDS = new Set(['cat', 'head', 'tail', 'sed', 'grep', 'rg', 'ls', 'find', 'wc', 'sort', 'uniq', 'cut',
  'diff', 'file', 'stat', 'nl', 'tr', 'jq', 'pwd', 'echo', 'git']);
const GIT_READ = new Set(['diff', 'log', 'show', 'status', 'blame', 'ls-files', 'grep', 'rev-parse']);
const FIND_BAD = /^(-delete|-exec|-execdir|-ok|-okdir|-fprint.*|-fls)$/;
const ALLOWED = 'cat head tail sed(no -i) grep rg ls find(no -delete/-exec/-ok/-fprint) wc sort uniq cut diff file stat nl tr jq pwd echo, git diff|log|show|status|blame|ls-files|grep|rev-parse; joined only by | && || ;';

// Splits a command into pieces at unquoted | & ; newline, each piece a list of words (quotes removed). Returns null
// when it finds an unquoted output redirection, a substitution or a process substitution.
function pieces(cmd) {
  const s = cmd.replace(/2>&1|2>\/dev\/null|>\/dev\/null/g, ' ');
  if (/\$\(|`|<\(/.test(s)) return null;
  const out = [];
  let words = [];
  let word = null;
  let quote = null;
  const endWord = () => { if (word !== null) { words.push(word); word = null; } };
  const endPiece = () => { endWord(); if (words.length) out.push(words); words = []; };
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < s.length) { word += s[i + 1]; i += 1; }
      else word += c;
    } else if (c === "'" || c === '"') { quote = c; if (word === null) word = ''; }
    else if (c === '\\' && i + 1 < s.length) { word = (word || '') + s[i + 1]; i += 1; }
    else if (c === '>') return null;
    else if (c === '|' || c === '&' || c === ';' || c === '\n') endPiece();
    else if (/\s/.test(c)) endWord();
    else word = (word || '') + c;
  }
  if (quote) return null;
  endPiece();
  return out;
}

function readOnlyShell(cmd) {
  if (typeof cmd !== 'string') return false;
  const ps = pieces(cmd);
  if (!ps || ps.length === 0) return false;
  return ps.every(w => {
    const name = w[0];
    if (!READ_COMMANDS.has(name)) return false;
    const rest = w.slice(1);
    if (name === 'git') return GIT_READ.has(rest[0]) && !rest.some(a => a.startsWith('--output'));
    if (name === 'sed') return !rest.some(a => /^-[a-hj-zA-Z]*i/.test(a) || a.startsWith('--in-place'));
    if (name === 'find') return !rest.some(a => FIND_BAD.test(a));
    if (name === 'sort') return !rest.some(a => /^-[a-np-zA-Z]*o/.test(a) || a.startsWith('--output'));
    return true;
  });
}

function decide(input) {
  if (!input || typeof input !== 'object') return null;
  const role = input.subagent && typeof input.subagent === 'object' ? input.subagent.agent_type : null;
  if (role !== 'haku-reviewer' && role !== 'haku-researcher') return null;
  const tool = input.tool_name;
  if (EDIT_TOOLS.has(tool)) return `haku: ${role} is read-only; ${tool} is not allowed. Report what you found instead of changing files.`;
  if (tool !== 'Bash') return null;
  if (role === 'haku-researcher') return 'haku: haku-researcher is read-only and does not read the repository; Bash is not allowed.';
  const cmd = input.tool_input && input.tool_input.command;
  if (readOnlyShell(cmd)) return null;
  return `haku: read-only: use only allowed read commands (${ALLOWED}). No output redirection, $( ), backticks or tee.`;
}

async function main() {
  const hookCommon = require(path.join(__dirname, '..', 'scripts', 'lib', 'hook-common.js'));
  const { text, tooBig } = await hookCommon.readLimited(process.stdin);
  if (tooBig) return;
  const reason = decide(JSON.parse(text));
  if (!reason) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason }
  }) + '\n');
}

if (require.main === module) main().then(() => process.exit(0), () => process.exit(0));
module.exports = { decide, readOnlyShell };
