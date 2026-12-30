# gladlog in Codex

Read [CLAUDE.md](CLAUDE.md) before doing project work. It holds the shared engineering rules, including the verification criterion, bilingual docs, presubmit, and user approval for coaching judgments. Before deep work, use the [maintainer's knowledge index](.claude/knowledge/README.md). This file supplies the Codex tool and model mappings for those workflows.

If the repo root has a `.codegraph/` directory and you need to locate or understand code, use `codegraph_explore` first with the repo path (or `codegraph explore` in the shell). Skip CodeGraph when there is no index. Indexing is the user's decision.

## Model selection

When adapting an agent role from Claude to Codex, map **Opus → `gpt-6.2-sol`** and **Fable → `gpt-6.2-astra`**. Apply this when selecting the model of a Codex session or worker. Preserve explicitly specified Codex models, including the review tiers in the project runbook.

If a run defines a specific provider/model as part of its experimental design, retain that setup for a reproduction. For a Codex variant, record the actual model for each role and the harness in the run record, calibrate the judge on that setup, and use the same model and harness on both sides of an A/B. Historical judge scores and noise floors stay tied to their original setup.

## Project memory

For prior rulings, decisions, failed experiments, and preferences that are relevant to the task, search the local Claude project index at `~/.claude/projects/<project-key>/memory/MEMORY.md`, using the directory for this repository on the current host. Open the relevant linked notes in that directory. When working in a linked worktree, use the index for the primary checkout.

Treat personal notes as background and verify current code, data, or issue state before relying on dated claims. Use the tracked working notes when the private index is unavailable. Keep private memory and local paths from its contents out of commits and external reports unless the user requests the specific disclosure.

## Session handoff

Use [$agent-handoff](.agents/skills/agent-handoff/SKILL.md) when resuming or coordinating work. Start with `node scripts/agent-workflows.mjs status` in the target worktree. Check the [shared index](docs/commands/agent-workflows.md) for evidence checks and `node scripts/agent-workflows.mjs check` for skill routing. Keep approvals, runtime status and review verdicts separate.

## Workflow adapters

The repository skills in `.agents/skills/` route to the existing workflows. [Codex workflow notes](docs/commands/codex-workflows.md) cover browser tools, eval roles, local MCP, and hook setup.
