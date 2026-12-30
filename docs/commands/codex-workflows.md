# Running gladlog workflows in Codex

Start with the repository's [Codex guidance](../../AGENTS.md). The existing [Claude project rules](../../CLAUDE.md), [knowledge index](../../.claude/knowledge/README.md), and command runbooks are shared. Use the [shared workflow index](agent-workflows.md) for task selection and read-only checks. Claude skills and command runbooks own the procedures. Codex discovers matching adapters under `.agents/skills/`. Use `$skill-name` or request the task in plain language. The available set depends on the checkout.

## Checking the local setup

1. Check the target branch and HEAD with `node scripts/agent-workflows.mjs status`. Compare `node scripts/agent-workflows.mjs check` with the project's entries in the client's skills list. On Claude check slash commands too. A different worktree may lack uncommitted adapters.
2. Check the actual client for the tools, hooks and permissions needed by this task. A local binary or manifest alone cannot prove an active connection. Do not copy credentials, change the user's trust settings, or restart live sessions as part of discovery.
3. Respect the model specified for the task. The default role mapping in `AGENTS.md` is separate from [independent review tiers](../../.claude/knowledge/review-tiering.md) and from experimental controls. Record the actual returned identity where available. Report mismatches or missing evidence instead of silently substituting models.

## Tool substitutions

| Workflow calls for | In Codex |
| --- | --- |
| Claude `Agent`, `EnterWorktree`, background Bash | Use the available Codex worker, worktree, and terminal tools. Pass the intended checkout explicitly and follow [parallel session rules](../../.claude/skills/parallel-sessions/SKILL.md). Run tasks serially when delegation is unavailable and the procedure permits it. |
| `claude-in-chrome` | Use Codex Browser or Computer Use for `$run-ui` and the deep-dive review fixture. For an existing login, use the browser profile with the authorized session or have the user sign in through the normal browser flow. |
| GitHub and Drive | Use the available connectors for supported reads. Existing `gh`, downloader, and `rclone` procedures remain the entry points for the workflows that need them. Confirm authentication, repository/remote, and requested scope before a mutation. |
| `cross-ai` review runner | The shared review skill uses `~/.claude/skills/cross-ai/scripts/cross-run.mjs`, which can be invoked from Codex. Keep the actual reviewer model, input diff and complete output. If the helper is missing, use an authorized independent reviewer with the required model and evidence, or mark review pending. |
| Claude auto memory | Read the maintainer's local project index and the relevant notes as described in `AGENTS.md`. Cloud or other machines can use the checked-in working notes. The local index remains a shared source for agents running on the Mac. |

## Evaluation roles

- Apply the model mapping in `AGENTS.md` to Codex responder and judge roles. Record the provider, actual model ID and harness used by each role. For workflows with a fixed product model or explicit model comparison, preserve the original condition and label any Codex run as a separate condition.
- For blind workflows, start scorers in fresh context without the orchestrator's conversation history. Give each scorer only the rubric and its own case, with the same input shape and visibility as the runbook. Keep the answer key, manifest, A/B labels, and other cases outside that context. If the available harness can't preserve the required blindness, stop before scoring and report the limitation.
- Calibrate a new judge model and harness using [calibrate-judge](calibrate-judge.md), then use [eval-ab](eval-ab.md) for matched comparisons. Keep deterministic gates and eval artifacts where the runbooks specify.

## Host-dependent integrations

These are setup examples from a development Mac. Recheck availability on the current host.

| Claude component | Codex disposition |
| --- | --- |
| Superpowers, Gemini, Claude HUD | Their installed Codex bundles already expose skills. Claude-specific hook, agent, command and status-line behavior depends on the host. Gemini CLI procedures still need a working authenticated CLI. |
| Claudex Loop | When the native Codex manifest is enabled, use the installed plugin. The four skills can be selected directly. An explicitly requested cross-provider review still uses the independent provider defined by that workflow. |
| Plan Progress | Use Codex's built-in plan UI or plan tool. The Claude plugin registers Claude-specific panel and slash-command APIs. |
| Agent HUD and Peon | Keep the existing Codex Agent HUD MCP and local notification hooks. They already cover the corresponding roles. |
| Frontend Design, Swift LSP, TypeScript LSP | Disabled in the audited Claude setup. The installed Codex Impeccable skill and repo typecheck cover the active UI review and typechecking workflows. |
| Claude built-in plugin suggestions | Use Codex's plugin catalog and tool discovery. |
| CodeGraph | Keep the existing Codex MCP. Use it only when the checkout has an index. |
| QuotaCheck | Reuse the installed local Node MCP server. Its reads use local persisted quota observations. Collection through its refresh tool is a separate action. |
| Claude global lifecycle hooks | Keep the existing Codex notification, format, state, and lifecycle hooks. Memory is available via its local index. Claude-only UI registration, permission forwarding, orchestration and session-state hooks require their original host. |

QuotaCheck uses a machine-specific server path. To reproduce that setup from an existing local build, run `codex mcp add quotacheck -- "$(command -v node)" "$HOME/code/quotacheck-mcp/dist/server.js"`.

Where present and trusted, the optional Impeccable hooks in `.codex/hooks.json` call the installed skill's Codex-aware handler. `PostToolUse` handles patches and `Stop` runs the deep pass for files recorded by the handler. Shell writes do not populate that patch-based tracking. For those changes, use the skill's manual review workflow. Codex requires the user to trust the hook definitions in `/hooks` before they run automatically. On a host without the installed script, the hook command exits without running a check.

References: [Codex skills](https://learn.chatgpt.com/docs/build-skills), [MCP setup](https://learn.chatgpt.com/docs/extend/mcp?surface=cli), [hook trust and tool coverage](https://learn.chatgpt.com/docs/hooks).
