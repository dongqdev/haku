'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { sec, pin } = require('./scenario-helpers');

const BUILD = sec('skills/build/SKILL.md', /^ *- A pull request that changes only documentation and tests may skip the reviewer/, /^ *- (?!A pull request that changes only)/);

test('build rule: a skipped measurement-report PR gets its numbers checked against the original output', () => {
  pin(BUILD, /a document that reports numbers from an execution result \(a measurement report\)/);
  pin(BUILD, /the orchestrator compares those numbers with the original execution output before asking about the merge/);
  pin(BUILD, /the merge question states the result in one line \(`숫자 대조:`/);
});
