import type { MessageParams } from "../index";

const plural = (n: string | number, one: string, many: string): string =>
  Number(n) === 1 ? one : many;

// English dictionary for the match report's components (`report.<card>.*`).
// Terms follow src/shared/i18n/glossary.ts.
export const enReportAi = {
  "report.round.workbench": "Round review",
  "report.round.overview": "Overview",
  "report.round.checks": "Event checks",
  "report.round.before": "{seconds}s before first death",
  "report.round.after": "{seconds}s after first death",
  "report.round.alone": "Round time",
  "report.round.deathAt": "First death",
  "report.round.team": "Allies",
  "report.round.enemy": "Opponents",
  "report.round.reviewHp": "Health",
  "report.round.trend": "Last three seconds",
  "report.round.received": "Damage taken",
  "report.round.restored": "Effective healing",
  "report.round.blocked": "Absorbed",
  "report.round.details": "State and cooldowns",
  "report.round.rescueJump": "Check teammate rescue",
  "report.round.eventJump": "Nearby events",
  "report.round.snapshot": "Round review · {name} · {time}s",
  "report.round.checksHelp": "Review healer success records on teammates after the round. The effect recipient appears when confirmed by the log. Recorded events take precedence over sampled geometry.",
  "report.round.checksEmpty": "No eligible event records in this round.",
  "report.round.listed": "Records checked",
  "report.round.disagree": "Geometry conflicts",
  "report.round.logOnly": "Log only, no rescue estimate",
  "report.round.missingAction": "Missing from menu",
  "report.round.confirm": "Recorded active cast",
  "report.round.indeterminate": "Check attribution",
  "report.round.eventKind.companion": "Companion effect",
  "report.round.eventKind.replay": "Replayed effect",
  "report.round.eventKind.uncertain": "Active cast unconfirmed",
  "report.round.checkAll": "All records",
  "report.round.checkFlag": "Review only",
  "report.round.checkAttribution": "Companion, replay and unconfirmed",
  "report.round.noAttribution": "No companion, replayed or unconfirmed records in this round.",
  "report.round.noConflict": "No differences in the checked records.",
  "report.round.location": "Map obstacle",
  "report.round.far": "Outside modeled range",
  "report.round.link": "Event row",
  "report.round.loggedTarget": "Logged target",
  "report.round.effectRecipient": "Actual effect recipient",
  "report.round.triggerLine": "Trigger row",
  "report.round.effectLine": "Effect row",
  "report.round.sameHeal": "Same-spell heal",
  "report.round.more": "Show more",
  "report.round.draftLabel": "Review draft",
  "report.round.copyHelp": "Copy the text below. Nothing has been sent.",
  "report.round.draftOpen": "Add to coach draft",
  "report.round.clear": "Clear draft",
  "report.round.statusNote": "Select a player to change perspective. Health uses the latest available sample.",
  // ── FindingsList.tsx / KeyMomentAxis.tsx (glossary report.followup.*) ──
  "report.finding.habitTitle":
    "A stable pattern across matches (deterministic stats, not an AI judgement)",
  "report.finding.deepTag": "Deep dive",
  "report.finding.collapse": "Collapse ▴",
  "report.finding.expand": "Show full text ▾",
  "report.finding.jumpTo": "Jump to {t} in the replay",
  "report.finding.replayHere": "▶ Replay this moment",
  "report.finding.inspectTitle":
    "Show this moment's raw events in the events view",
  "report.finding.inspect": "⛏ Raw events",
  "report.finding.markDone": "Mark as fixed",
  "report.finding.done": "✓ Fixed",
  "report.finding.markRecurring": "Mark as still doing it",
  "report.finding.recurring": "↻ Still doing it",

  // ── KeyMomentAxis.tsx ──
  "report.axis.kind.death": "Death",
  "report.axis.kind.burst-band": "Burst",
  "report.axis.kind.defensive": "Defensive",
  "report.axis.kind.dispel": "Dispel",
  "report.axis.kind.cc": "CC",
  "report.axis.kind.heal-gap": "Healing gap",
  "report.axis.kind.position": "Positioning",
  "report.axis.gap": "⏱ {s}s without key events — folded",
  "report.axis.collapseMinor": "− Collapse minor moments",
  "report.axis.moreMinor": (p: MessageParams) =>
    `+${p.n} minor ${plural(p.n, "moment", "moments")}`,

  // ── CoachChatCard.tsx ──
  "report.chat.needsCli": "Chatting with the coach needs a local CLI backend",
  "report.chat.notReady": "Run an AI analysis first to chat",
  "report.state.status": "Snapshot",
  "report.state.risk": "Risk",
  "report.state.rescue": "Actions & rescue",
  "report.state.timing": "Mitigation timing",
  "report.state.peers": "Medallion peers",
  "report.state.riskLabel": "First-death risk score · next 5s · 0–100",
  "report.state.riskLimit": "Each score uses the state at that time. The chart scales to the selected player's peak. Scores are uncalibrated and cannot establish death probability or player error. Scoring ends at the first death.",
  "report.state.peak": "Jump to peak",
  "report.state.seekGraph": "Click to seek or press Enter for the peak",
  "report.state.noRisk": "No eligible 2v2 or 3v3 interval.",
  "report.state.loading": "Loading round…",
  "report.state.resource": "Power type / current / max",
  "report.state.pressure": "Additional pressure without the last 3s of absorption, as % of max HP",
  "report.state.coverage": "Shield coverage supported by a cast",
  "report.state.trace": "Cooldown details & evidence",
  "report.state.search": "Search by spell name or ID",
  "report.state.seek": "Seek in replay",
  "report.state.jumpDeath": "1s before first death",
  "report.state.noRaw": "Raw cast failures unavailable. Cast bars may be incomplete.",
  "report.state.reviewOnly": "This view uses evidence from the entire round.",
  "report.state.precise": "Exact second",
  "report.state.location": "Coordinates",
  "report.state.elapsed": "Cast time",
  "report.state.readyAt": "Modeled return",
  "report.state.shieldLife": "Shield coverage history",
  "report.state.cooling": "Modeled on cooldown",
  "report.state.ready": "Modeled ready",
  "report.state.lockout": "Passive lockout observed",
  "report.state.passive": "Passive",
  "report.state.unavailable": "Unavailable",
  "report.state.title": "Inspect state",
  "report.state.unknown": "Unknown or unobserved",
  "report.state.hp": "HP",
  "report.state.flows": "Damage / healing / absorbed in 3s",
  "report.state.controls": "Control",
  "report.state.dr": "Diminishing returns",
  "report.state.locks": "Locked schools",
  "report.state.cast": "Casting",
  "report.state.effects": "Effect indicators",
  "report.state.cd": "Defensives and trinket estimates",
  "report.state.sample": "Sample and line",
  "report.state.review": "Review with later evidence",
  "report.state.live": "As observed",
  "report.state.close": "Close",
  "report.state.error": "Round state unavailable",
  "report.state.limit": "Cooldowns are estimates. Line of sight is unknown. Missing evidence does not rule out an effect.",
  "report.state.time": "Round seconds",
  "report.state.player": "Player",
  "report.state.ask": "Which actions were plausible here? Separate evidence from uncertainty.",
  "report.state.append": "Add to draft",
  "report.chat.thinking": "Coach is thinking…",
  "report.chat.sendFailed": "Send failed · ",
  "report.chat.placeholder": "Ask the coach…",
  "report.chat.inputAria": "Ask the coach a question",
  "report.chat.stop": "Stop",
  "report.chat.send": "Send",
  "report.chat.disclaimer":
    "Answers are reasoned from the log and may be wrong",

  // ── WindowAnalysisCard.tsx ──
  "report.windowAi.title": "Span analysis {from}–{to}",
  "report.windowAi.cachedTitle": "This window's analysis came from the cache",
  "report.windowAi.cached": "(cached)",
  "report.windowAi.loading": "Analyzing… (about 10–30s)",
  "report.windowAi.none":
    "Nothing to coach in this span (no CC taken, defensive casts, enemy bursts, sharp HP drops, etc.).",
  "report.windowAi.auditEmpty": "The model's output did not pass the audit.",
  "report.windowAi.error": "Analysis failed (network or service error).",
  "report.windowAi.noClient":
    "AI is not set up (add an API key in Settings to use it).",
  "report.windowAi.busy":
    "This window's analysis is still running — press Retry in a moment to see the result.",

  // ── ProComparisonVerified.tsx (en values are the panel's previous inline English) ──
  "report.pro.noInput":
    "Cannot derive comparison metrics from this match (no owner found or metrics failed).",
  "report.pro.running": "Comparing…",
  "report.pro.again": "Compare again",
  "report.pro.run": "vs top players",
  "report.pro.heading": "vs your cohort",
  "report.pro.sameComp": "vs same comp ({comp}) · ",
  "report.pro.sampleN": "N={n}",
  "report.pro.durationMedian": " · median duration ",
  "report.pro.firstKill": " · {pct}% kill {spec} first",
  "report.pro.measuredOnly": "Showing measured numbers only",
  "report.pro.reason": "Reason: ",
  "report.pro.notEnough": "Not enough cohort data for this build and comp yet.",
  "report.pro.comparing": "Comparing against your cohort…",
  "report.pro.elapsed": "{t} elapsed",
  "report.pro.autoRan":
    "auto-run: this match had an analysis but no comparison",
  "report.pro.empty":
    "No cohort comparison for this match yet — run the AI analysis above, or compare on its own below.",
  "report.pro.healingGaps": "Healing gaps this match: {s}s over {n} gap(s)",

  // ── StructuredAnalysisPanel.tsx ──
  "report.ai.reanalyze": "Re-analyze",
  "report.ai.preparing": "Preparing analysis data…",
  "report.ai.pickModel": "Analyze with another model",
  "report.ai.codexSetup": "Codex · Set up in Settings → AI analysis",
  "report.ai.default": " (default)",
  "report.ai.demoTitle":
    "See what an analysis looks like, using demo data (unrelated to this match)",
  "report.ai.demoBtn": "See a demo analysis",
  "report.ai.noAiTitle":
    "No AI set up — the rest of this report works without it",
  "report.ai.noAiBody":
    "The timeline, death recaps, stats table, burst ledger and replay all come from the combat log. To add coaching text, set up an API key or a local CLI in Settings → AI analysis.",
  "report.ai.staleSlot": "Old-version slot · no usable result",
  "report.ai.cached": (p: MessageParams) =>
    `Cached · ${p.n} ${plural(p.n, "finding", "findings")}`,
  "report.ai.maxSeverity": " · highest severity {sev}",
  "report.ai.goals":
    "Goals for this match — issues you marked “still doing it”:",
  "report.ai.goalLast": " (last time: {title})",
  "report.ai.demoBanner":
    "Demo data · unrelated to this match · set up an API key or a local CLI in Settings → AI analysis to analyze this match",
  "report.ai.staleTag": "Old",
  "report.ai.staleNote":
    "This slot holds an old-version analysis (the prompt was upgraded, or the AI self-review setting changed); re-analyze to see it",
  "report.ai.wholeRound": "Whole-match observations",
  "report.ai.runningWith": "Analyzing with {model}",
  "report.ai.retrying":
    "The first reply could not be parsed, so it was retried once automatically (the total time doubles)",
  "report.ai.reviewing":
    "First results are in; running the AI self-review (one more AI call)",

  // ── StructuredAnalysisPanel.tsx (running status) ──
  "report.ai.stepFirst": "First pass",
  "report.ai.stepReview": "AI self-review",
  "report.ai.waitElsewhere":
    "This runs in the background — read the report or the replay meanwhile; coming back does not interrupt it.",
  "report.ai.running": "Analyzing",
  // ── fix round 1: English left in migrated files ──
  "report.finding.evidence": "Evidence",
  "report.finding.none": "No findings for this match.",
  "report.ai.heroFindings": (p: MessageParams) =>
    `${p.n} ${plural(p.n, "finding", "findings")}`,

  // ── ContentLangBadge.tsx / StructuredAnalysisPanel.tsx (spec §6.13) ──
  "report.contentLang.otherZh": "Analyzed in Chinese",
  "report.contentLang.otherEn": "Analyzed in English",
  "report.contentLang.title":
    "This analysis was generated in another language. Re-analyze it in the current language to unlock deep dive, analyzing with another model and switching slots on this card.",
  "report.contentLang.reanalyze": "Re-analyze in English",
};
