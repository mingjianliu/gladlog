---
name: parallel-sessions
description: Work safely in a shared gladlog checkout, isolate a worktree or take before/after captures across checkouts.
---

Read [the shared workflow](../../../.claude/skills/parallel-sessions/SKILL.md) from the repository root and apply it to the current request.

Use Codex worktree support or `git worktree` in place of `EnterWorktree`. Pin child commands to the intended checkout with an explicit working directory or `git -C`. Check each task's branch and SHA before edits or measurement.
