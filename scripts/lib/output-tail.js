'use strict';

const { maskSecrets } = require('./corrections');

// The end of a failed command's output, for the verify report: enough to see why, never more than a screen.
const MAX_LINES = 30;
const MAX_CHARS = 4000;
// Masking looks at far more than is shown, so a secret cut at the edge of the shown part was still seen whole.
const SCAN_CHARS = 20000;

const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;

function tailOutput(text) {
  const recent = String(text || '').slice(-SCAN_CHARS).replace(ANSI, '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  return maskSecrets(recent).split('\n').slice(-MAX_LINES).join('\n').slice(-MAX_CHARS);
}

module.exports = { tailOutput, MAX_LINES, MAX_CHARS };
