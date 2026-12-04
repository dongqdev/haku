#!/usr/bin/env node
'use strict';

// Prints the three-line picture of Haku the chihuahua for one stage.
// Usage: node scripts/banner.js "<STAGE>"

const STAGES = {
  SETUP: { eyes: 'o.o', message: '준비할게요' },
  SNIFF: { eyes: 'o.O', message: '킁킁, 알아볼게요' },
  PLAN: { eyes: 'o.o', message: '계획 세울게요!' },
  BUILD: { eyes: '>.<', message: '만들어 볼게요!' },
  RETRO: { eyes: '-.-', message: '돌아볼까요' },
  STATUS: { eyes: 'o.o', message: '지금 상태예요' },
  TRIAGE: { eyes: '@.@', message: '정리해 볼게요' },
  LGTM: { eyes: '^.^', message: '통과예요!' },
  NACK: { eyes: 'T.T', message: '고쳐야 해요' },
  MERGED: { eyes: '^o^', message: '합쳤어요!' },
};

const isStage = stage => Object.prototype.hasOwnProperty.call(STAGES, stage);

function render(stage) {
  if (!isStage(stage)) throw new Error('Unknown stage: ' + stage);
  const { eyes, message } = STAGES[stage];
  // The label and the message start in the same column.
  return [
    ' /\\_/\\',
    '( ' + eyes + ' )   [' + stage + ']',
    ' > ^ <    ' + message,
  ].join('\n') + '\n';
}

function main(args) {
  if (args.length !== 1 || !isStage(args[0])) {
    process.stderr.write('Error: expected exactly one stage: ' + Object.keys(STAGES).join(', ') + '\n');
    return 1;
  }
  process.stdout.write(render(args[0]));
  return 0;
}

module.exports = { render, STAGES };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
