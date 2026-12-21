<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/haku-lockup-white.svg">
    <img src="assets/haku-lockup.svg" alt="haku, a chihuahua" width="320">
  </picture>
</p>

<p align="center"><a href="README.md">한국어</a> | <b>English</b></p>

<h3 align="center"><b>H</b>arness <b>A</b>ssistant <b>K</b>eeping <b>U</b>sers in the loop</h3>

<p align="center">haku is a development harness for Claude Code and Codex CLI. It plans with GitHub issues, lets workers develop, verifies the work, and leaves the merge to a person.</p>

<p align="center">
  <a href="https://github.com/dongqdev/haku/blob/main/.claude-plugin/plugin.json"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fdongqdev%2Fhaku%2Fmain%2F.claude-plugin%2Fplugin.json&query=%24.version&label=version&color=4A2E20&labelColor=F4ECE1" alt="Version"></a>
  <a href="https://github.com/dongqdev/haku/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/dongqdev/haku/test.yml?branch=main&label=CI&color=4A2E20&labelColor=F4ECE1" alt="CI status"></a>
  <a href="https://github.com/dongqdev/haku/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-4A2E20?labelColor=F4ECE1" alt="License: MIT"></a>
  <a href="https://github.com/dongqdev/haku"><img src="https://img.shields.io/badge/node-18%2B-4A2E20?labelColor=F4ECE1" alt="Node 18 or newer"></a>
  <a href="https://github.com/dongqdev/haku"><img src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-4A2E20?labelColor=F4ECE1" alt="Platforms: Linux, macOS, Windows"></a>
</p>

## Install

For Claude Code, use the commands below. For Codex CLI, see [Codex installation and setup](#codex-installation-and-setup).

```
/plugin marketplace add https://github.com/dongqdev/haku.git
/plugin install haku@haku
```

Use the HTTPS URL: the `owner/repo` shorthand resolves to SSH, which fails without an SSH key.

## Usage

Then in the repository you want to work on:

```
/haku:setup         # once per repository: checks, plan, approval, setup PR
                    # outside any repository it starts a new project: names, folder, repo
/haku:plan          # goal -> draft -> approval -> issues -> build
```

You normally type only these two. `plan` hands a vague goal to `sniff` first and continues into `build` after you approve the plan; type `build` yourself only to resume a story after losing the session. `/haku:sniff` is more than an intake: call it yourself to have an idea or a plan questioned thoroughly. It asks in rounds over a tree of decisions (up to four questions at a time, every one a choice), looks facts up itself, and never lets a branch that touches real money, real data, security or other people's systems pass as an assumption. Anytime: `status` (read-only view of the work), `triage` (sort open issues that belong to no story), `retro` (turn what went wrong into fixes for haku). A story's retro is started when the story ends, and `issues.js retro-due` lists the finished stories still waiting for one.

<a id="codex-installation-and-setup"></a>

**Using haku in Codex (GPT)**

Register the haku marketplace and install the plugin from your terminal.

```
codex plugin marketplace add dongqdev/haku
codex plugin add haku@haku
```

Then **start a new session**, or the skills do not show up. Type `$haku` to find the seven skills (display names such as `haku plan` and `haku build`). To update, run `codex plugin marketplace upgrade` and start a new session.

Open Codex in the repository you want to work on and select **haku setup** from the skill picker. When you approve the setup plan, setup includes the subagent role files in its configuration PR. Once the configuration is in place, start a new session and select **haku plan**.

- Choice questions: put `default_mode_request_user_input = true` under `[features]` in `~/.codex/config.toml`. Without it haku asks numbered choices in plain text.
- Hook trust: Codex runs plugin hooks only after you trust them once (`/hooks`).
- Subagent roles: setup prepares the role files. To prepare them manually, run the following in your target repository (leave out `--apply` for a dry run).

```
node <plugin-root>/scripts/issues.js codex-agents --cwd <repo> --apply
```

`<plugin-root>` is the plugin folder that contains `skills/`. The command creates `.codex/agents/haku-worker.toml`, `haku-reviewer.toml` and `haku-researcher.toml` from `agents/*.md`; files you edited by hand are never overwritten (`setup` walks you through this step). Codex role settings cannot turn file editing off, so the plugin's `PreToolUse` hook (`hooks/codex-readonly.js`) denies file edits for the reviewer and researcher roles and every shell command for the researcher; the reviewer's shell passes only for an allow-list of read commands (cat, grep, ls, `git diff` and the like, no redirection or substitution). On Codex, build uses subagents. See the [Codex tool mapping](docs/codex.md) for session worker limitations and tool differences.

If a usage limit interrupts a run, continue the conversation once you can send requests again. In the CLI, use `codex resume` to select the conversation. In a new conversation, give **haku build** the existing story issue number. haku checks progress in GitHub issues, PRs, and worktrees. It does not schedule a restart when the limit resets.

For automatic resumption in a local Codex CLI, see the third-party tool [unsnooze](https://github.com/saaranshM/unsnooze). Its documentation describes how it detects the reset time and reopens the same session.

## Flow

For a mockup, approve the deliverables, browser checks, delivery destinations, and merge mode together during planning. When the story qualifies for verified auto-merge, haku implements and verifies the work within the approved scope, merges eligible PRs, and delivers the artifacts and verification results. [Mockup token benchmark](docs/mockup-token-benchmark.md)

1. `plan` drafts story / milestones / tasks locally, shows them, and registers issues only after approval.
2. `build` starts one worker per ready task (own worktree + `task/<N>-slug` branch, or `task/<N>` when the title has no ASCII word; max 2 by default).
3. Each task is verified by tier: **T1** Linux automatic, **T2** Windows/macOS automatic, **T3** measurement document done by the user.
4. Merging needs the user's approval per PR (the screen lists the issues that will close). Automatic merging exists only as an explicit per-story opt-in for verified T1/T2 work.
5. After the merge: verification on the default branch, `reconcile` closes merged-but-open tasks and rolls up milestones and stories, then the worker is deleted - only if its summary and passing verification are recorded. `reconcile` does not roll a story or milestone up over a task that was closed without a merged pull request (closed by hand, only an open or an unmerged pull request, or not checkable): it reports the task and why, and the user decides with a choice question; `issues.js accept-close --issue N --reason <why>` records a task closed on purpose and lets its parent roll up.

## More

A personal cross-platform harness for Claude Code and Codex CLI. The ideas of per-task worktree workers, issue-based coordination and a merge gate come from [ECC](https://github.com/affaan-m/ECC) (MIT); the code is written from scratch and contains none of ECC's.
Work is tracked as Git issues; a planning session becomes the orchestrator and runs one worker per task.
Status: GitHub first. GitLab is not supported yet. The tests run in CI on Linux, macOS and Windows, but real use has only been checked on Linux. See the badge above for the current version.

<details>
<summary>Line endings</summary>

`.gitattributes` (`* text=auto eol=lf`, binary exceptions) and `.editorconfig` keep text files LF on every system, so a Windows checkout does not turn them into CRLF. `node scripts/check-eol.js [--worktree]` fails when a committed text file holds CRLF or a mix, and with `--worktree` also when the checked-out file does; the workflow runs it on Linux, Windows and macOS. `setup` proposes the two files in the setup pull request when the target repository has no `.gitattributes`.

</details>

<details>
<summary>Personal paths</summary>

`node scripts/check-personal-paths.js` fails when a tracked file names a person's machine: the root user's home or a home, `Users` or WSL folder followed by a user name (with or without a trailing slash, JSON-escaped or URL-encoded); a symbolic link is checked by its target, UTF-16 files are decoded, binary files are skipped and counted, and a text file too large to read is reported as not checked. Placeholders (`<name>`, `$USER`, `%USERNAME%`) and ordinary account names (`runner`, `Public`, `your_name`, ...) are not personal. Allow an exception on purpose, and only so: put `haku:allow-personal-path` on the line (the whole line is exempt, and the number of such lines is printed), or list the file in `.haku/personal-paths-allow.txt` (one path or glob per line from the root, `#` comments; `*.md` means root-level files only, `**/*.md` every folder, a plain folder name covers the folder). The allow file lives under `.haku/`, so a pull request that edits it shows up in the check-weakening warning of the merge-approval screen. The workflow runs the check on Linux.

</details>

<details>
<summary>Branch protection and merge modes</summary>

`issues.js branch-protection` reads, without changing anything, whether the default branch is protected: `protected`, `unprotected` (it can be switched on in the repository settings), `unavailable` (the plan does not allow it, for example a private repository on a free plan) or `unknown` (not checkable). `auto-when-verified` is allowed only for `protected`; in every other state the merge mode is `approve-each` and the command prints the safeguards to rely on instead (required check CI, workers never push to the default branch, `pr-state` and `pr-check --pr` before each merge). `setup` reports the state, `plan` offers the mode only when it is allowed, and `build` checks it again right before an automatic merge.

</details>

<details>
<summary>Check-weakening warning</summary>

`issues.js pr-config-changes --pr <number> --issue <N>` lists the files of a pull request that could make its own checks easier to pass: lint, format and type settings, test runner settings, CI workflows, git hooks and `.haku/`. `build` shows the list in the merge-approval question as "검사 설정 변경", with files outside the task's `Scope` first and marked. It is a warning, never a block, but a pull request with any listed file is never merged by `auto-when-verified`: the user is asked. The Scope used is the one recorded when the worker started, so a worker cannot widen it afterwards by editing the issue. Deleted files are named as such. `package.json` is listed only when a changed line touches a test, lint or format setting. Indirect changes (a script a workflow calls, a file an ESLint config extends) are not seen: add them to `watchFiles`. A repository can add patterns in `.haku/config.json` (`"watchFiles": ["build/**"]`); the built-in patterns cannot be switched off from there.

</details>

<details>
<summary>Releases</summary>

Claude Code keeps an installed plugin in a cache keyed by its **version**, so a merged change that keeps the version never reaches an installed copy (`plugin update` answers "already at the latest version"). Every PR that changes `skills/`, `agents/`, `scripts/` or `.claude-plugin/` must therefore raise the version in `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` and `.codex-plugin/plugin.json`; CI (`scripts/check-version.js`) enforces this. Use a patch bump for fixes, a minor bump for new behavior, and a minor bump with a note for renames while the version is below 1.0.

To pick up a release in a running session, run `/plugin marketplace update haku` and then `/reload-plugins`. If the session still shows the old skills, run `claude plugin update haku@haku` in a terminal and restart the session (there is no `/plugin update` command inside a session).

Coming from the earlier name? See [docs/upgrading.md](docs/upgrading.md).

</details>

<details>
<summary>Pull request bodies</summary>

Every task PR is written in Korean with the same sections: 요약 (what), 이유 (why), 변경 내용 (changes), 테스트 (commands run, results, what was confirmed in a real environment and what was not, and a run-confirmation item), 위험과 영향 (compatibility, rollback, follow-ups), and the `Closes #N` line. `issues.js pr-body --issue N` prints the skeleton and `issues.js pr-check` rejects missing or empty sections, sections without Korean prose (code and quotes do not count), and closing lines that do not match the task, including `owner/repo#N` and URL forms. Each section needs at least 5 Korean characters of prose, so a section that only lists file names in code must add a sentence. A behaviour change must put the command it actually ran in a code span on the `실행 확인:` line and an output excerpt in a code block, or the check rejects it; only a change of documentation or tests that alters no behaviour (the version line of the two manifests aside) may use one line `실행 확인 해당 없음: <reason>` instead (refactors and workflow changes may not); a change of skill or agent wording runs the command the wording calls or writes the one fixed exempt reason for rule wording with nothing to run; a run that could not be made adds a separate line `실행 확인 못 함: <reason>`. Before merge approval and after the merge the orchestrator re-runs the run command that plan wrote in the acceptance criteria; on `실행 확인 못 함` it records no pass, never auto-merges and asks the user. The check only looks at the shape; whether the command fits the change is for the orchestrator and the reviewer. `build` runs the check before asking for merge approval. A defect fix must show its new tests failing on the pre-fix source (a `고치기 전 실패:` line); `pr-check` only warns, never blocks, when a kind bug task's PR body lacks it. A check that watches other code or tests (a guard test, a rule-phrase pin test) keeps violation and valid samples in pairs and must fail on a temporary copy with the real watched target deliberately broken, shown on a failing-copy line in the PR body's test section. An acceptance criterion to be checked only once against the current state ends with `(한 번 확인)`; the worker reports its value and command in the PR body and never turns it into a permanent test assertion. With `--pr <number>` the check also asks GitHub which issue the pull request really closes and fails unless it is exactly this repository's task and the pull request is still open (the text alone cannot show that a closing line was linked).

</details>

<details>
<summary>Workers</summary>

`build` runs one worker per ready task in its own git worktree. By default a worker is a **subagent** of the orchestrator. With `"workerMode": "session"` in `.haku/config.json` each worker is its own background Claude Code session instead (`issues.js worker-launch`): visible in the Claude app, with its own context, and it keeps going when the orchestrator session ends or is compacted. A session worker never talks to the user; it reports to the orchestrator with SendMessage and the orchestrator asks the user through choice questions. Reviews and analysis stay subagents.

| `.haku/config.json` | Meaning |
|---|---|
| `workerMode` | `"subagent"` (default) or `"session"` |
| `workerPermissionMode` | one of `manual`, `acceptEdits`, `plan`, `dontAsk` for session workers; unset means the user's own setting. Modes that skip approvals (`auto`, `bypassPermissions`) cannot be set here, because a pull request could change this file; use your own Claude settings if you really want them |
| `workerRemoteControl` | `false` keeps session workers out of the Claude app sidebar (default `true`) |

Session workers need the `claude` command on `PATH` (set `HAKU_CLAUDE_BIN` to use another; on Windows `claude.exe`, not a `.cmd` shim), a repository that has been trusted once in an interactive `claude`, and the same Claude account as the orchestrator so that messages can be delivered. `issues.js config` prints the settings in effect and `issues.js worker-list` shows each session worker's live state: a worker whose state is `blocked` is waiting for a permission approval and cannot report.

A task can choose its own worker mode. `plan` writes `Worker-Mode: session` and a `Worker-Reason:` into a task that needs a tool a subagent does not have (a browser, an MCP server, a real device test); every other task stays a subagent. `issues.js worker-mode --issue N` prints the mode a task runs in: the task's line wins over `workerMode` in `.haku/config.json`. A subagent worker has no web tools (`WebSearch`, `WebFetch`, MCP) on purpose, because text from the web is untrusted and the worker can also write files and run commands; it still has `Bash`, which can reach the network, so this lowers the exposure and does not remove it. Facts from the web come from the `researcher` agent, which has only `WebSearch` and `WebFetch` and cannot read the repository. `issues.js research-post` posts its sourced report on the task issue as data (marker first, refused if it looks like it holds a token, key, password or personal path), `issues.js research-show` reads back only reports from the owner, a member or a collaborator, and a session worker is never opened just for web search. A task that chose a session needs the user's yes at launch (`--user-approved`), because a session worker has every tool.

Before a merge approval, a read-only `reviewer` agent (it can only read) checks a pull request that changes code in two stages, spec compliance first and then code quality and safety; a verified critical finding blocks the approval.

</details>

<details>
<summary>Labels and titles</summary>

haku creates its labels with fixed colours: hues from the Okabe-Ito palette (distinguishable with colour-vision differences), darkened so GitHub shows white label text, and the mascot's brown for the base label. `haku` brown, `type:story` blue, `type:milestone` green, `type:task` orange, `sprint:*` purple, `owner:*` slate, `kind:*` (design, dev, bug, docs, research, chore: what kind of work it is) and the state labels `deferred`, `blocked`, `needs-user` (why an issue is not moving), managed with `issues.js labels` and `issues.js label`, each with a short description. (GitHub picks the text colour itself from the background's lightness, so white text is reached by darker backgrounds.) Issue titles get a kind prefix, `[Story]`, `[Milestone]` or `[Task]`, so the kind reads without colour; set `"titlePrefix": false` in `.haku/config.json` to switch the prefix off. Existing labels get their colour updated the next time haku ensures them (`gh label create --force`).

A worker worktree lacks git-ignored folders such as `node_modules`, so its first test run fails. Put `"linkFromMain": ["node_modules"]` in `.haku/config.json` and `worker-start` symlinks those folders from the main checkout into the worktree (listed in the repository's local `info/exclude`, so commits and the cleanup check ignore them); `worker-rm` removes only the link and never touches the main folder. The list accepts plain folder names inside the repository, and no command from an issue body is ever run. When `package.json` declares dependencies and the main checkout has `node_modules` but the new worktree does not, the `worker-start` result carries the remedy in `warnings`; when a failed command cannot find a package that the folder's `package.json` declares and no reachable `node_modules` holds, `verify` adds to its `reasons` that this may be an environment problem (the status stays fail).

</details>

<details>
<summary>Ownership</summary>

The owner of a story, milestone or task is the host's **assignee** (`assignee` in `.haku/config.json`). If the host refuses the assignment, for example because the person is not a collaborator, the issue is still created and gets an `owner:<name>` label instead.

</details>

<details>
<summary>Safety properties (each covered by a test)</summary>

- Verify commands are read from `.haku/verify.json` on the **default branch**, never from the worker branch or issue text.
- Exit code 0 is necessary, not sufficient: enough tests must have run, and test files must not be deleted or shrunk.
- A PR never closes a story or milestone directly; roll-up does, after children close.
- Closing keywords inside code fences / quotes and references to other repositories are ignored.
- `publish` and `reconcile` are dry-run unless `--apply` is given.
- `publish` warns about task pairs whose scopes overlap with no `dependsOn` order between them (never blocks).

</details>

<details>
<summary>Layout</summary>

```
.claude-plugin/   plugin + marketplace manifests
skills/           setup, sniff, plan, build, status, triage, retro
agents/           worker
scripts/          issues.js (CLI) and lib/ (model, publish, reconcile, verify, done-gate, worker, github-host)
tests/            node --test tests/*.test.js
```

</details>

<details>
<summary>Verify profiles</summary>

`.haku/verify.json` (commit it to the default branch):

```json
{
  "profiles": {
    "unit": {
      "cmd": ["npm", "test"],
      "countPattern": "tests (\\d+)",
      "minTests": 1
    }
  }
}
```

`cmd` is an argument array (no shell). `countPattern` has one capture group that reads the number of tests that ran.

Optional `timeoutMs` (1 to 21600000, default 600000) limits the command in milliseconds, or pass `--timeout-ms`; on timeout the whole process tree is killed (Windows uses `taskkill /T`, untested).

</details>
