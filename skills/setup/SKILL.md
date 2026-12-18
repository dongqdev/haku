---
name: setup
description: One-time setup of haku in the current Git repository (or a brand-new project when there is none yet) - checks the toolchain, GitHub auth, default-branch protection and the verify profile file, then shows a plan and applies it only after approval. Use on "/haku:setup", "하네스 설치", or before the first plan in a repository.
---

# setup

Prepare the current repository for haku. Everything is **shown first and applied only after the user approves**. Answer the user in Korean.

Helper: `node "${CLAUDE_PLUGIN_ROOT}/scripts/issues.js"` (called `issues.js` below).

If `${CLAUDE_PLUGIN_ROOT}` is shown literally instead of as a path (Codex), the plugin root is the folder that contains `skills/` (this file is `<root>/skills/<name>/SKILL.md`, so the root is the path of this file with the last three segments `skills/<name>/SKILL.md` removed), and you read every `${CLAUDE_PLUGIN_ROOT}` in this file as that path. On Codex, also replace Claude tool names with the ones in the table in `docs/codex.md` (under the plugin root).

## Decisions

Every choice you put to the user goes through a choice question (AskUserQuestion), never free text, and a risky branch is never settled by assuming. Recommended option first, literal UTF-8, no prose questions at reply end, never postpone. Read the full rule in the `## Decisions` section of `${CLAUDE_PLUGIN_ROOT}/skills/sniff/SKILL.md` before the first question; it applies here unchanged.

## Banner

At the start, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/banner.js" "SETUP"` once and print its output exactly as it is, inside a ```text code block, keeping the leading spaces (outside a code block the app collapses spaces and drops backslashes, so never print it as plain text). If the command fails, print the one line `haku setup` instead and carry on.

In setup, always print the plain line `haku - Harness Assistant Keeping Users in the loop` after the art, or after the fallback line when banner.js failed.

## 0. No repository yet? Start a new project

If the current folder is not inside a Git repository with an `origin`, or the user says they want to make a new project, run this flow, then continue with step 1 inside the new folder (every later command runs with that folder as the working directory).

1. **Align the goal.** If the goal is vague, run `/haku:sniff` first and keep its summary file; the repository is named from that summary.
2. **Propose names.** Think of three short English kebab-case names and run `node "${CLAUDE_PLUGIN_ROOT}/scripts/issues.js" project-names --names a,b,c [--owner <account>]` (read-only: it applies the user's `repoPrefix` and checks each name against the account's repositories). Offer only candidates with `ok: true`, as a choice question, recommended first, and **use the `name` field exactly as printed (prefix included)**. If the check fails, say so and do not claim the names are free.
3. **Decide the rest with choice questions.** Parent folder (`projectsDir` comes from the defaults that `project-names` prints; if it is empty, ask; never create a project in a place the user did not pick; it must be an absolute path outside any Git repository), owner (the personal account first; organizations only from `gh api user/orgs --jq '.[].login'`, never guessed), visibility (private is recommended and the default).
4. **Show the plan and ask for approval.** `project-new --name <repo> --dir <absolute parent> [--owner <account>] --visibility <private|public>` is a dry run. Show the user the exact folder, the owner/name, the visibility, that **a remote repository will be created**, and the notice that the first commit goes straight to `main` (the one exception to "never push to the default branch"). Nothing is created before the approval choice.
5. **Apply once.** Run the same command with `--apply`. If a step fails it says what was done and deletes nothing (the repository may exist on the host: check with `gh repo view`). Report that and ask how to go on with a choice question.
6. **Continue with step 1 below** in the new folder; later `plan`/`build` commands must run there.

## 1. Preflight (read-only, run all, report as a table)

| Check | How | If it fails |
|---|---|---|
| Node >= 18 | `node --version` | stop, ask the user to install |
| Git repo with `origin` | `git remote get-url origin` | stop |
| GitHub CLI logged in | `gh auth status` | tell the user to run `gh auth login` themselves; do not handle credentials |
| Default branch | `gh repo view --json defaultBranchRef` | stop |
| Default-branch protection | `issues.js branch-protection` (read-only) | report its state in plain words (`protected`, `weak`, `ruleset`, `unprotected`, `unavailable`, `unknown`). Never change the setting silently |
| `.haku/verify.json` on the default branch | `git show <base>:.haku/verify.json` | propose a starter file (step 3) |
| Config scope | is `CLAUDE_CONFIG_DIR` set, and where does it point? | state which settings folder this install affects |

## 2. Assignee

Default the assignee to the `gh api user --jq .login` value; ask the user to confirm or change it with a choice question. Store it as `assignee` in `.haku/config.json` together with `maxWorkers` (default 2) and `mergeMode` (`approve-each`).

`mergeMode` is `approve-each` unless the preflight says the default branch is `protected`. When the state is `unprotected`, `unavailable` or `unknown`, do not offer `auto-when-verified` at all, say in one sentence why (the `reason` that `issues.js branch-protection` prints), and show the substitute safeguards it lists (required check CI, workers never push to the default branch, the checks before every merge). Tell the user that if protection becomes possible later (a public repository, a paid plan, or turning it on in the settings), `auto-when-verified` can be enabled then.

## 3. Plan, then apply

Print the exact list of files and remote objects that would be created:

- `.haku/config.json` (assignee, maxWorkers, mergeMode, titlePrefix; optional `linkFromMain`, e.g. `["node_modules"]`, links those git-ignored folders into worker worktrees so tests run there)
- a starter `.haku/verify.json` with profiles detected from the repository (e.g. `package.json` test script -> profile `unit` with `countPattern` and `minTests: 1`)
- `.github/pull_request_template.md` with the Korean PR sections (요약, 이유, 변경 내용, 테스트, 위험과 영향); copy it from `${CLAUDE_PLUGIN_ROOT}/.github/pull_request_template.md` unless the repository already has one
- `.gitattributes` and `.editorconfig`, **only when the repository has no `.gitattributes`** (never overwrite an existing one; if it exists without `eol=lf`, mention that line endings may differ between systems and leave the choice to the user). Without them a Windows checkout turns files into CRLF and checks that compare bytes can fail there. Use `* text=auto eol=lf` plus `binary` lines for images and archives in `.gitattributes`, and `root = true`, `charset = utf-8`, `end_of_line = lf`, `insert_final_newline = true` in `.editorconfig`; copy `${CLAUDE_PLUGIN_ROOT}/.gitattributes` and `${CLAUDE_PLUGIN_ROOT}/.editorconfig` as the starting point. If the repository already has CRLF files, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/check-eol.js"` before proposing it: adding `* text=auto eol=lf` makes git rewrite those files at the next commit, so ask the user with a choice question whether to include a separate commit with `git add --renormalize .` or to leave it out and keep the existing line endings. Tell the user that `node "${CLAUDE_PLUGIN_ROOT}/scripts/check-eol.js" --worktree` checks committed files and the checkout for CRLF (it needs no dependencies) and can be added to the repository's CI.
- the base labels: `haku`, `type:story|milestone|task`, `kind:design|dev|bug|docs|research|chore` and the state labels `deferred`, `blocked`, `needs-user` (`issues.js labels` lists them with their colours; `owner:<name>` is created only when someone cannot be assigned)

Rules for the apply step:

- Ask for approval with a choice question. Nothing is written before the answer.
- **Never push to the default branch** (the first commit of a brand-new empty repository in step 0 is the only exception). `verify.json` must reach the default branch through a normal PR, because verification reads it from there. Create it on a branch `chore/haku-setup`, open the PR, and tell the user it needs their merge.
- Labels are created with `issues.js labels --apply`.
- On Codex, the plan also lists the subagent roles: run `node "${CLAUDE_PLUGIN_ROOT}/scripts/issues.js" codex-agents --cwd <repo>` (a dry run, it writes nothing) and show its output. A Codex plugin cannot bundle roles, so they live in the repository. After the approval of the plan (the same choice question), run it again with `--apply` and include the generated `.codex/agents/` files in the setup PR (`chore/haku-setup`). Files edited by hand are never overwritten.
- Do not edit global Claude settings, rules or hooks here. If the user wants hooks, show the plan and ask separately.

## 4. Finish

When the setup pull request waits for the user's merge, give its full address (`gh pr view <n> --json url --jq .url`) in the body, never inside a code block or only as `#<n>`, and say next to it whether the checks passed and whether it can be merged now.

If the repository may become public, mention that `check-personal-paths.js` (in `${CLAUDE_PLUGIN_ROOT}/scripts/`) finds personal paths in tracked files and can be added to its CI.

Report what was set up and what is still pending, and point to `/haku:plan` as the next step.
