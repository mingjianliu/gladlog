export const enRoundPanels = {
  "report.state.TimingPanel.heading": "Defensive timing",
  "report.state.TimingPanel.jumpCast": "Inspect state at the observed cast",
  "report.state.TimingPanel.jumpAlternative":
    "Inspect state at the alternative time",
  "report.state.PeerPanel.jumpWindow": "Inspect state at the control window",
  "report.state.PeerPanel.jumpPress":
    "Inspect state at the observed trinket press",
  "report.state.TimingPanel.loading": "Reading casts and incoming damage…",
  "report.state.TimingPanel.error":
    "Defensive timing data is unavailable for this round.",
  "report.state.TimingPanel.empty":
    "No defensive cast in this round met the evidence and timing checks.",
  "report.state.TimingPanel.retry": "Retry",
  "report.state.TimingPanel.player": "Player",
  "report.state.TimingPanel.cast": "Observed cast",
  "report.state.TimingPanel.time": "Alternative time",
  "report.state.TimingPanel.earlier": "earlier",
  "report.state.TimingPanel.later": "later",
  "report.state.TimingPanel.impact": "Local damage change",
  "report.state.TimingPanel.lost": "Coverage lost",
  "report.state.TimingPanel.gained": "Coverage gained",
  "report.state.TimingPanel.hits": "Included hits",
  "report.state.TimingPanel.excluded": "Excluded records",
  "report.state.TimingPanel.verified":
    "Backtested against recorded pre-reduction damage per hit",
  "report.state.TimingPanel.errorRate": "Weighted absolute error",
  "report.state.TimingPanel.noWallError": "Error without the defensive",
  "report.state.TimingPanel.estimate":
    "Conditional estimate. There is too little recorded pre-reduction damage to backtest this cast.",
  "report.state.TimingPanel.modeled": "No conflict found by the cooldown model",
  "report.state.TimingPanel.uncertain":
    "Readiness at the alternative time is unknown",
  "report.state.TimingPanel.evidence": "Log evidence",
  "report.state.TimingPanel.castLine": "Cast row",
  "report.state.TimingPanel.auraLine": "Application row",
  "report.state.TimingPanel.endLine": "End row",
  "report.state.TimingPanel.firstHit": "First included hit",
  "report.state.TimingPanel.sample":
    "Observed health near the alternative time",
  "report.state.TimingPanel.press": "Next recorded use",
  "report.state.TimingPanel.maxHp": " of maximum health",
  "report.state.TimingPanel.scope":
    "This retrospective calculation holds the recorded hits, healing and other actions fixed. It compares local damage pressure. Actual availability, health, death and the match result remain undetermined.",
  "report.state.TimingPanel.legacy":
    "Older reports use recorded damage taken for estimates. Per-hit resistance and blocking may be missing.",
  "report.state.TimingPanel.append": "Add to draft",
  "report.state.TimingPanel.prompt":
    "Help me review the evidence and limits of this retrospective defensive timing estimate.",
  "report.state.TimingPanel.missing": "Unknown",
  "report.state.TimingPanel.seconds": " s",
  "report.state.RescuePanel.append": "Add rescue evidence to question",
  "report.state.RescuePanel.live": "Live",
  "report.state.RescuePanel.review": "Review",
  "report.state.RescuePanel.title": "Position and rescue",
  "report.state.RescuePanel.skill": "Rescue ability",
  "report.state.RescuePanel.target": "Rescue target",
  "report.state.RescuePanel.unknown": "Unknown",
  "report.state.RescuePanel.sample": "Position samples",
  "report.state.RescuePanel.recentCast":
    "Previous recorded success with this spell and target",
  "report.state.RescuePanel.pending": "Loading rescue evidence…",
  "report.state.RescuePanel.failed": "Rescue evidence is unavailable.",
  "report.state.RescuePanel.noSpell":
    "There are no rescue abilities to query for this player yet.",
  "report.state.RescuePanel.distance": "Horizontal distance",
  "report.state.RescuePanel.reference": "Spell range reference",
  "report.state.RescuePanel.referenceOnly": "Does not establish castability",
  "report.state.RescuePanel.unverifiedTarget": "Range may not apply to the logged target",
  "report.state.RescuePanel.referenceMismatch": "Sampled distance exceeds reference range",
  "report.state.RescuePanel.range": "Modeled range",
  "report.state.RescuePanel.rangeObserved": "Observed reach",
  "report.state.RescuePanel.sight": "Sight line",
  "report.state.RescuePanel.action": "Cast feasibility",
  "report.state.RescuePanel.cooldown": "Cooldown evidence",
  "report.state.RescuePanel.gap.clock": "Log clock moved backwards. Return time uncertain.",
  "report.state.RescuePanel.gap.noSpend": "No earlier use observed",
  "report.state.RescuePanel.gap.variable": "Recovery time may vary",
  "report.state.RescuePanel.gap.noTable": "Cooldown data missing",
  "report.state.RescuePanel.gap.zeroBase": "Base cooldown listed as zero",
  "report.state.RescuePanel.gap.short": "Short cooldown not tracked",
  "report.state.RescuePanel.gap.notTracked": "Not currently tracked",
  "report.state.RescuePanel.reason.inapplicable": "Not applicable to this target",
  "report.state.RescuePanel.reason.observed-only": "Recorded cast only, range not inferred",
  "report.state.RescuePanel.reason.self-observed": "Self-cast confirmed (0 yd)",
  "report.state.RescuePanel.reason.unsupported-reach": "No reliable range data",
  "report.state.RescuePanel.reason.unknown-range-modifier": "Range modifier unknown",
  "report.state.RescuePanel.reason.missing-position": "Missing coordinates",
  "report.state.RescuePanel.reason.stale-position": "Stale coordinates",
  "report.state.RescuePanel.reason.position-conflict": "Position readings disagree",
  "report.state.RescuePanel.reason.unmapped-arena": "Map data missing",
  "report.state.RescuePanel.reason.height-ambiguous": "Missing elevation prevents a sight check",
  "report.state.RescuePanel.cooldownBefore": "Cooldown before cast",
  "report.state.RescuePanel.cooldownAfter": "Cooldown after cast",
  "report.state.RescuePanel.observed":
    "A successful cast on this target was logged at this time.",
  "report.state.RescuePanel.inapplicable":
    "The caster or target cannot be evaluated for this query.",
  "report.state.RescuePanel.modeled":
    "The model indicates an action restriction.",
  "report.state.RescuePanel.out": "Beyond the modeled range limit",
  "report.state.RescuePanel.blocked": "Control restriction",
  "report.state.RescuePanel.locked": "Spell school locked",
  "report.state.RescuePanel.first": "First death review",
  "report.state.RescuePanel.checkpoint": "Pre-death observation",
  "report.state.RescuePanel.effective":
    "Effective healing in the final 3 seconds",
  "report.state.RescuePanel.noHealer":
    "No other healer on this side could be matched.",
  "report.state.RescuePanel.ready": "Modeled ready",
  "report.state.RescuePanel.cooling": "Modeled cooldown",
  "report.state.RescuePanel.passive": "Passive",
  "report.state.RescuePanel.unavailable": "Availability unconfirmed this round",
  "report.state.RescuePanel.limits":
    "Resources, global cooldown, target requirements and actual line of sight can affect casting. These are opportunities to review.",
  "report.state.RescuePanel.sightCopy.self": "Self",
  "report.state.RescuePanel.sightCopy.sample-open":
    "The map line between the current samples is clear",
  "report.state.RescuePanel.sightCopy.sample-obstacle":
    "The map line crosses an obstacle. Actual line of sight is unknown",
  "report.state.RescuePanel.sightCopy.double-open":
    "Both position readings give clear map lines",
  "report.state.RescuePanel.sightCopy.double-obstacle":
    "Both map lines cross an obstacle. Actual line of sight needs review",
  "report.state.RescuePanel.sightCopy.unknown": "Actual line of sight unknown",
  "report.state.RescuePanel.line": "round line",
  "report.state.RescuePanel.yards": "yd",
  "report.state.PeerPanel.title": "High-rated Solo Shuffle trinket reference",
  "report.state.PeerPanel.select": "Choose a control window",
  "report.state.PeerPanel.heal": "Healer",
  "report.state.PeerPanel.other": "Non-healer",
  "report.state.PeerPanel.lower": "Team low HP at or below 60%",
  "report.state.PeerPanel.upper": "Team low HP above 60%",
  "report.state.PeerPanel.allHealth": "All HP bands",
  "report.state.PeerPanel.append": "Add to question draft",
  "report.state.PeerPanel.draft": "Post-round trinket reference",
  "report.state.PeerPanel.ask":
    "Review this choice alongside the control, teammate pressure, and available abilities in this round.",
  "report.state.PeerPanel.loading": "Checking this round’s trinket windows…",
  "report.state.PeerPanel.error":
    "This round’s trinket reference is unavailable.",
  "report.state.PeerPanel.empty":
    "This replay has no qualifying Solo Shuffle trinket windows.",
  "report.state.PeerPanel.insufficient":
    "There are too few past observations for this role.",
  "report.state.PeerPanel.hp": "Your HP {own}% · team low {team}%",
  "report.state.PeerPanel.cast": "Trinket observed at {time}s",
  "report.state.PeerPanel.unobserved": "No trinket observed in the next 3s",
  "report.state.PeerPanel.rate":
    "About {rate}% used their trinket within 3s among players in your role with personal rating ≥{rating} ({band} characters).",
  "report.state.PeerPanel.limits":
    "Historical observations are grouped by role and HP band. Fast breaks or missing HP may leave a window out of the sample. The rate describes observed choices and cannot tell you whether you should have used your trinket.",
  "report.state.RescuePanel.observedOnly": "Recorded cast",
  "report.state.RescuePanel.observedOnlyDetail":
    "This ability is listed from a recorded cast on a teammate. Its availability at other times or on other targets is unknown.",
  "report.state.RescuePanel.chooseTarget": "Choose a target",
  "report.state.RescuePanel.chooseSkill": "Choose an ability",
  "report.state.RescuePanel.ambiguousTarget":
    "The log names more than one target at this instant. Choose a target to see its evidence.",
  "report.state.RescuePanel.castLines": "round lines {lines} (no unique line)",
} as const;
