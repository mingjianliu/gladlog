---
name: agent-handoff
description: Resume interrupted Gladlog work, check handoffs between sessions, or reconcile review evidence before integration. 支持跨机会话接班和防重复派单。
---

Read [the shared workflow](../../../.claude/skills/agent-handoff/SKILL.md) from the repository root and apply it to the current request.

Read the latest authorized task and local status first. A status request is read-only. Separate queue delivery, worker activity, collected evidence and the actual acceptance decision.

## Resume a split run

Identify the host that owns computation, the process waiting for it and the collector. Reattach only the missing step. Check queued work before admitting the next job. See the [field examples](../../../docs/commands/agent-workflows.md) for evidence and review scope.

Run the same input check on the target host that the consuming command uses. A checksum can match through a symbolic link even when the production reader rejects the link. Record the script version, run instructions and result location separately.
