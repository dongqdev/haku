# Mockup token benchmark

The benchmark uses the same Korean studio appointment dashboard request with the original and revised haku instructions. Counts use the `o200k_base` tokenizer from `js-tiktoken@1.0.21`.

| Text supplied to the model | Before | After |
| --- | ---: | ---: |
| Main build skill | 9,871 | 6,285 |
| Plan, build and mockup prompt | 13,448 | 10,113 |
| Same prompt when the revised flow also reads the watcher instructions | 13,448 | 10,979 |
| Same prompt when the revised flow reads all four new references | 13,448 | 14,620 |

These are input text counts. They exclude conversation history, agent instructions, tool output, reasoning and generated output. The Codex CLI attempt received HTTP 403 from the environment proxy before inference, so there is no live usage record or generated mockup from that attempt.

## Reproduction

Use the skill files from `358d2e7` for the baseline. For each revision concatenate `skills/plan/SKILL.md`, `skills/build/SKILL.md` and the prompt below with LF endings, with one final LF per file. Encode the resulting string with `o200k_base`. For the watcher measurement append `skills/build/references/waiting.md`. For the all-reference measurement append the four files in that directory in alphabetical order.

For a live comparison, use the same Codex model, tool permissions and starting files in two empty scratch directories. Save the `codex exec --json` output and compare the `usage` fields from the completed turn, including cached input separately. Check the existence of both files and rerun `node verify.mjs` before comparing runs as successful. This fixture simulates GitHub state. A separate test repository is needed to measure the full PR and merge workflow.

## Mockup prompt

```text
Controlled local benchmark for a single-task haku story. The user already approved automatic merge under the usual checks. Treat issue/PR/merge lifecycle as simulated; do not invoke Git, network, agents, or external services. Apply the supplied haku workflow as far as this local fixture supports. Work only in the current directory.
Produce index.html, a self-contained Korean design mockup for a studio appointment dashboard. Include a header, three appointment cards in a responsive grid, and a button on each card that toggles its confirmed state. Use no external dependencies or images. Produce verify.mjs using Node built-ins to assert that index.html has the viewport meta, three cards, and confirmation wiring. Run node verify.mjs and report both paths and the observed verification status in Korean. Do not claim that GitHub was exercised.
```
