---
name: cross-ai-review
description: Review a nontrivial gladlog diff using the repository's independent review workflow and evidence tiers.
---

Read [the shared workflow](../../../.claude/skills/cross-ai-review/SKILL.md) from the repository root and apply it to the current request.

Use the existing reviewer in a separate read-only run when requested by the workflow. In Codex, keep the read-only review, selected model, full result and exact diff identity. A fresh Codex run is a separate review, and the report should name its actual provider and model.
