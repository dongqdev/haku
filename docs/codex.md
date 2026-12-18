# Codex에서 haku 쓰기

Codex(GPT)는 스킬 본문의 `${CLAUDE_PLUGIN_ROOT}`를 경로로 채우지 않아 글자 그대로 남고, Claude 전용 도구도 없다. 그래서 각 스킬(`skills/*/SKILL.md`) 맨 앞에 "플러그인 루트는 `skills/`를 담은 폴더이고, 도구 이름은 이 문서의 표대로 바꿔 쓴다"는 문장이 있다. Claude Code는 `${CLAUDE_PLUGIN_ROOT}`를 실제 경로로 치환하므로 그 문장은 Claude Code에서는 조건이 거짓이라 아무 일도 하지 않는다.

## 플러그인 루트 찾기

Codex는 스킬을 `<skill><name>haku:plan</name><path>…/plugins/cache/haku/haku/<버전>/skills/plan/SKILL.md</path>본문</skill>` 꼴로 모델에 넣는다. 그 `path`에서 폴더 두 개를 거슬러 올라간 곳, 곧 `skills/`를 담은 폴더(`…/haku/<버전>`)가 플러그인 루트이다(`…/<버전>/skills/plan/SKILL.md`에서 `plan`과 `skills`를 뺀다. 한 단계만 올라가 `skills` 폴더를 루트로 읽지 말 것). 스킬 안의 `${CLAUDE_PLUGIN_ROOT}`는 모두 그 경로로 바꿔 읽는다.

## 도구 대응표

| Claude Code | Codex | 쓰는 법 |
| --- | --- | --- |
| AskUserQuestion | `request_user_input` | 질문은 3개 이하, 질문마다 옵션 2~3개, header는 12자 이하. 추천 옵션을 첫째에 두고 "(Recommended)"를 붙인다. "Other"는 넣지 않는다(자동으로 붙는다). 도구가 없으면(기본 모드는 `default_mode_request_user_input` 기능 플래그가 필요하고 기본은 꺼짐, 서브에이전트에서는 못 씀) 번호 붙인 선택지를 한 문단으로 묻고 답을 기다린다. |
| `haku:worker` 에이전트 | `spawn_agent` (agent_type `haku-worker`) | 지시문은 `message`에 넣는다. |
| `haku:reviewer` 에이전트 | `spawn_agent` (agent_type `haku-reviewer`) | 같다. |
| `haku:researcher` 에이전트 | `spawn_agent` (agent_type `haku-researcher`) | 같다. |
| SendMessage | `send_input` | `target`에 에이전트, `message`에 내용. |
| 결과 대기 | `wait_agent` | 끝난 에이전트는 `close_agent`로 닫는다. |
| ScheduleWakeup, Monitor, `/loop`, `/goal` | 없음 | 기다리지 말고 지금 할 수 있는 것을 끝낸 뒤, 나머지는 Git 이슈에서 다시 이어 간다. |
| ListAgents, 세션 워커(worker-launch) | 없음 | 서브에이전트(`spawn_agent`)만 쓴다. |

## 알아 둘 점

- 스킬 본문은 영어, 사용자 답변은 한국어라는 규칙은 Codex에서도 같다.
- 모든 상태는 Git 이슈에 있으므로, 기다림 도구가 없어도 세션을 새로 열어 이슈를 읽으면 이어 갈 수 있다.
- `skills/sniff`의 결정 질문은 Codex에서 옵션을 2~3개로 맞춘다.
- 설치부터 첫 스토리까지(설치 명령, 기능 플래그, 훅 신뢰, `codex-agents`)는 README의 'Codex(GPT)에서 쓰기'에 있다. `setup`은 `codex-agents`를 드라이런으로 보여 주고 승인 뒤 `--apply`로 `.codex/agents/`를 설정 PR에 넣으며, `build`는 `spawn_agent`/`wait_agent`로 에이전트를 띄운다.
