'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const reviewer = fs.readFileSync(path.join(__dirname, '..', 'agents', 'reviewer.md'), 'utf8');
const line = reviewer.split('\n').find(l => /measures or backtests on past data/.test(l)) || '';

test('reviewer has one line for backtest and measurement code', () => {
  assert.ok(line, 'backtest line missing');
});

test('the line names future-information leakage including a later-chosen set', () => {
  assert.match(line, /future-information leakage/);
  assert.match(line, /after the decision time/);
  assert.match(line, /chosen later/);
});

test('the line names the silent substitute for an empty value', () => {
  assert.match(line, /silent substitute for an empty value/);
  assert.match(line, /an earlier date/);
  assert.match(line, /next row in the data instead of the next calendar day/);
});

test('an undefined substitute is 심각, inside the stage 2 severity scheme', () => {
  assert.match(line, /task did not define is a 심각 finding/);
  assert.match(reviewer, /심각 = must be fixed before merge/);
  assert.ok(reviewer.indexOf(line) < reviewer.indexOf('Report in Korean'));
});
