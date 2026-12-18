#!/usr/bin/env node
'use strict';

// Codex PreToolUse hook: haku-reviewer and haku-researcher must not change anything, but Codex role settings cannot
// switch file editing off. This denies edit and shell tools for those two roles. Every other input, broken JSON
// and every error passes (no output, exit 0). Input is never passed to a shell.

const path = require('path');
const hookCommon = require(path.join(__dirname, '..', 'scripts', 'lib', 'hook-common.js'));

const READONLY = new Set(['haku-reviewer', 'haku-researcher']);
const BLOCKED = new Set(['apply_patch', 'Write', 'Edit', 'Bash']);

async function main() {
  const { text, tooBig } = await hookCommon.readLimited(process.stdin);
  if (tooBig) return;
  const input = JSON.parse(text);
  if (!input || typeof input !== 'object') return;
  const role = input.subagent && typeof input.subagent === 'object' ? input.subagent.agent_type : null;
  if (typeof role !== 'string' || !READONLY.has(role) || !BLOCKED.has(input.tool_name)) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `haku: ${role} is read-only; ${input.tool_name} is not allowed. Report what you found instead of changing files.`
    }
  }) + '\n');
}

main().then(() => process.exit(0), () => process.exit(0));
