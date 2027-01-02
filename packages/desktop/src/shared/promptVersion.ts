/** Version key of the analysis cache: the main process writing the cache, the
 *  main process reading it, and E2E seeding it all share this one constant.
 *
 *  Single-source predicate — a hardcoded copy fails silently on a version bump:
 *  getCached discards the cache, the panel sits idle, and E2E only reports the
 *  undirected failure "there are no findings".
 *
 *  Bump when prompt text or the candidate menu changes; one bump per batch.
 *  Full history in docs/prompt-version-history.md (append new entries there);
 *  the last few entries stay inline so a reader sees the format:
 *
 *  v396 (2026-10-15, FT, agy 40-FT-96, user 「落地」): a CC an enemy pet
 *  broke is broken by damage, not an uncleansed window (a BROKEN row's
 *  source is the breaker). 605 files: missed-cleanse +1 / −2.
 *  v397 (2026-10-15, FT, work order 6 Part 1 — facts only): a burst's
 *  extra another enemy pressed names that enemy; [BUFF FADED] reads the
 *  copy on the unit the press was on and states a logged break; the
 *  death-setup chain prints each entry's span and [HEALER CC] the free time
 *  between runs; legends: [STATE] `dead` in the death second, [RES] as of
 *  m:ss.0 and `cc:`, msw alsoHeldAt, "defenseless" is the target's own;
 *  [BURST ANSWERED] names a second friendly death; a Stasis release after
 *  a kick is the player's press, not a replay. 605 files: no candidate
 *  added or removed.
 *  v398 (2026-10-15, FT, agy 40-FT-98 — facts only): each press of a
 *  buff reads its own target's copy (a removal one press stepped over
 *  stays for the next); the death-setup chain lists kick lockouts and
 *  [HEALER CC] counts a lockout between two CCs as locked, not free. 605
 *  files: no candidate added or removed.
 *  v399 (2026-10-15, FT, agy 40-FT-99 — facts only): a buff pressed again
 *  on the same unit while up was refreshed — no [BUFF FADED] line of its
 *  own, and the copy that ends is the refreshing press's. 605 files: no
 *  candidate added or removed.
 *  v400 (2026-10-15, FT, work order 6 Part 2 n37, user 「按你的建议走」): a
 *  burst's pressured friendly is the one the burst hit who died inside the
 *  window (the first to die), else the lowest HP. 605 files:
 *  slow-defensive-response −1.
 *  v401 (2026-10-15, FT, agy 40-FT-101 — facts only): a dead pressured
 *  friendly has no self-save after its death and is not read kiting off
 *  its corpse; the [BURST ANSWERED] legend states the pressured pick and
 *  the control rule exactly. 605 files: no candidate added or removed.
 *  v402 (2026-10-16, data refresh 12.1.0.69587 → 12.1.5.70391, user
 *  「可以先把数据刷新做一下」): every DB2 generator re-run at the new build
 *  (hotfixes through 2026-10-15). Printed numbers move where the game moved:
 *  Nature's Swiftness with Call of Ohn'ahra +30 s (DB2 −60; the hand −30
 *  that duplicated DB2 is removed), Ice Block +30 s (Winter's Protection
 *  PvpMultiplier 0.5), Merithra's Blessing is Arcane (castable in a Nature
 *  lockout), PvP taunt / Ox Kick / Dark Simulacrum cooldowns, several
 *  defensive durations; Ice Cold's node spell is 414658 and its presses stay
 *  Ice Block's. Data stands for the current build on logs of any date (user
 *  ruling). 605 files: cd-hoarded −1, kick-priority-team +2,
 *  kick-priority-missed +1 (one new kill window: Ice Block on cooldown).
 *  v403 (2026-10-16, user ruling 「沉默本身其实是一种控制。打断的话，实际上
 *  主要是一个 cooldown trade-off 的问题」 — facts only): one "is this a kick"
 *  predicate (`isKickSpellId`) for every reader that counts or audits kicks;
 *  Garrote - Silence, Strangulate, Spider Venom and Tightening Grasp are
 *  silence auras with no school lockout and leave it. A DK's own Strangulate
 *  presses no longer sit in the kick audit (they stay as [SILENCE] / [CONSEQ]
 *  control lines), and the stats table stops counting them as kicks. 605
 *  files: no candidate added or removed; 93 files change — 249 Strangulate
 *  entries leave the `Kicks:` lists (237 silenced, 12 hit nothing) and the
 *  12 matching `[KICK] your Strangulate … hit nothing` lines go.
 *  v404 (2026-10-16, F15 batch 1 — fact1215 deep dive C6 + C1, user-approved
 *  605 preview 「Defensive,接受候选变动」/「接受」): three major cooldowns had no
 *  friendly ledger row — Time Stop 378441 (Evoker roster, Defensive), Incarnation:
 *  Tree of Life 33891 (Druid roster, Utility: the healer save table strips its
 *  Defensive tag for Restoration Druid) and Havoc Metamorphosis (pressed as the
 *  200166 landing → 191427 via SPELL_CANONICAL_IDS). Flameshaper Obsidian Scales
 *  cast on an ally is read from the ally's own copy (`allyCopyRecipient`): the
 *  `[YOU] [CD]` / `[TEAM] [CD]` line names the ally, `[ENEMY DEF]` prints the ally
 *  copy as an external, cd-hoarded's teamAnswered counts it, and ABILITIES INTO /
 *  KILL ATTEMPTS / `defenseless` spans do not read the 15 % copy as a wall. 605
 *  files: cd-waste +8 and cd-hoarded +8 (Time Stop held / never pressed; 5 more
 *  rows' facts change), missed-sync-window +4 net (+7 / −3, friendly
 *  Metamorphosis now seen); lines: [ENEMY DEF] ally Obsidian Scales 0 → 73, press
 *  lines naming the ally 0 → 102, ABILITIES INTO into Obsidian Scales 145 → 81,
 *  Time Stop press lines 1 → 108, Tree of Life 185 → 652, Metamorphosis 0 → 377.
 *  v405 (2026-10-16, F15 batch 2 — fact1215 R1, user ruling relayed by
 *  round1+2: 「我现在只关心事实层的东西」 — every printed "lowest / low / team
 *  min" is the true minimum; point readings keep the 2026-09-23 last-line rule):
 *  `hpTroughInWindow` reads every line of an instant (a hit and the heal it
 *  provoked share one ms — 332b9b2f printed 43 % over 36.8 %); the `[KILL
 *  WINDOW]` team min reads `hpTroughInEventSpan` instead of whole-second ticks
 *  (8cd58545 `team min HP 33%` over a paladin at 3.8 %); `[CD PRIOR]` "bottomed
 *  at" prints the dip's trough (its ranking and gating stay on the grid).
 *  Deliberately unchanged (predicate-index "Not yet unified"): `[SLACK]` /
 *  `[CONTESTED]` team min (the grid band IS the segment), an event span's
 *  first-second tick (62fdbf2e), `hpAtPress`. 605 files: no candidate added or
 *  removed; 49 rows' HP facts move (kick-eaten 25, missed-sync-window 14,
 *  slow-defensive-response 7, position-mistake 3); troughFactScan: [DMG SPIKE]
 *  lows below the log 310 → 0 of 9,468, [KILL WINDOW] team min 2,224 → 0 of
 *  3,891; two burst target lines gain a `(low …)` the same-ms dip now clears.
 *  v406 (2026-10-16, F15 batch 3 — fact1215 R2 + R3, facts only): a pet's
 *  dispel names the pet (`dispelActorLabel`: `5(AWarlock)'s pet` on [PURGE] /
 *  [ENEMY PURGE] / [ENEMY CLEANSE] / [MINOR DISPELS], as the [KICK] lines
 *  already did); what a PvP trinket press removed — the [ENEMY TRINKET] line
 *  falls back from a CC to a disarm (`findBrokenDisarm`, the friendly line's
 *  fallback) to a silence (`pressEndedSilence`, now the [SILENCE] tail's one
 *  predicate, and enemy silences read the enemy's own presses); a press logged
 *  after a removal the log gives another cause for (a damage break / a dispel,
 *  `ccEndedByLoggedCause`) does not take that CC; KILL ATTEMPTS counts every CC
 *  a press ended (`ccsRemovedByPress`), not only the bound one. Deliberately
 *  unchanged: roots (a judgment), an enemy's reflected Cyclone (NYU). 605 files:
 *  no candidate added or removed; breakFactScan: pet dispels credited to the
 *  owner 1,952 → 0 of 2,438, enemy trinket presses that removed our CC /
 *  disarm / silence with no `out of` 356 → 0 of 7,966, trinket credited after a
 *  logged break / dispel 15 → 0 of 73; KILL ATTEMPTS `target trinketed out`
 *  11 → 206 lines.
 *  v407 (2026-10-17, F15 batch 4 — user rulings 2026-10-17 「只读事件开始之后」 and
 *  「改成真最低」, 605 preview approved 「接受」): an event span's minimum reads
 *  only what happened inside it — `hpTroughInWindow`'s span mode counts a tick
 *  only when the sample it read lies inside the span (kick-eaten ourLow /
 *  theirLow, [CONSEQ], missed-sync-window enemyMinHpPct, [KILL WINDOW] team
 *  min; 62fdbf2e `theirLowPct=37` was the 1:51 tick read 0.5 s before the kick,
 *  the in-lockout low 43 %). STAYED IN (a burst span whose line pairs its
 *  minimum with the start second's tick) is left as it was (predicate-index
 *  NYU). [SLACK] / [CONTESTED] `team min HP` is the true minimum inside the
 *  span (`teamMinHpPctOver` → `hpTroughInWindow`), with a legend line saying
 *  the span is judged on the whole-second readings. `checkCrisisHpStateConsistency`
 *  does not adjudicate a kick-eaten trough on the lockout's edge seconds. 605
 *  files: kick-eaten −9 (12 rows leave — their only ≤ 40 % low was read before
 *  the kick — 3 kicks of the same rounds take the capped slots), 66 kick-eaten
 *  and 68 msw rows' HP facts move, [CONSEQ] 250 / [KILL WINDOW] 232 lines;
 *  troughFactScan: [SLACK] / [CONTESTED] team min above the log 502 → 0 of 919,
 *  kick-eaten lows below every in-lockout reading 70 → 12 of 790 (the 12 are
 *  the printed t / lockout rounding at the lock's last instant).
 *  v408 (2026-10-17, F15 batch 5 — fact1215 R8, 605 preview approved 「接受」):
 *  aura re-broadcasts and refreshes read as one aura. ABILITIES INTO's walls are
 *  the shared `buildAuraIntervals` (09195b87: one Time Dilation split at a same-ms
 *  REMOVED + APPLIED printed a second wall); a missed-purge window is not opened
 *  again by a re-log inside a window already emitted for the same buff (62fdbf2e
 *  Alter Time, 105-1 Power Infusion 0:18 + 0:21); an enemy cooldown pressed while
 *  its aura was already up reads that aura's end (519781fd Malevolence 1:21–1:47,
 *  not the official 20 s), and an end the builder clamped to the combat's end is
 *  no observed end (26bfd4f3 Kingsbane / 101-5 Army of the Dead `6s left`). 605
 *  files: position-mistake −4, missed-sync-window −2, kick-eaten +1 net,
 *  slow-defensive-response +1; 87 duplicate [MISSED PURGE OPPORTUNITY] lines go;
 *  ABILITIES INTO 156 lines, [RES] `s left` 2,881, burst / kill windows 132.
 *  v409 (2026-10-17, F15 batch 6 — fact1215 C2, facts only): a school-limited
 *  immunity's [ENEMY DEF] label names the schools it stops — `immune to magic`
 *  (Cloak of Shadows, Blessing of Spellwarding) / `immune to physical` (Blessing
 *  of Protection) — read off `limitedImmunitySchoolMask`, the mask KILL ATTEMPTS
 *  gates the same aura on; the legend says so (0f894aee 5:00: Cloak `immune`
 *  while 9 physical hits landed). 605 files: no candidate added or removed;
 *  4,426 [ENEMY DEF] lines change label (4,341 magic, 85 physical); new gate
 *  checkSchoolLimitedImmuneLabel 906 → 0.
 *  v410 (2026-10-17, F15 batch 7 — fact1215 C9, facts only): "is this a stun"
 *  reads the aura's official mechanic as well as its DR category
 *  (`isStunDrAura` / `isStunCcInstance`): Infernal Awakening 22703 is a stun
 *  (mechanic 12) with no DR family, and KILL ATTEMPTS said "(no stun)" over it
 *  and the [RES] `cc:` slot gave it no [stun] (0b86016f, 15b4d4ec). The two
 *  readers that hand-tested `"Stun"` (resourceSnapshot, killAttempts) read the
 *  predicate. 605 files: no candidate added or removed; 232 contexts change —
 *  KILL ATTEMPTS gains Infernal Awakening stun openers, [RES] `cc:` tags them.
 *  v411 (2026-10-17, F15 batch 8 — fact1215 C10 item 91, facts only): the burst
 *  ledger's "target had a major defensive up" matches a wall that logs under an
 *  aura id other than its cast's (`SELF_WALL_AURA_TO_CAST_ID`: Greater
 *  Invisibility 110960, Blur 212800, Fortifying Brew 120954) — 62fdbf2e Burst #2
 *  missed Vizine's Greater Invisibility that KILL ATTEMPTS named. 605 files: no
 *  candidate added or removed (burst-into-mitigation prices those aura ids at no
 *  wall, as before); 504 ledger lines added (320 Greater Invisibility, 184 Blur /
 *  Fortifying Brew).
 *  v412 (2026-10-18, F15 — codex post-hoc 60-POSTHOC-02 U2, facts only): a
 *  dispel backlash is a control for the castability questions (UA's silence
 *  196364 a silence, VT's horror 87204 hard CC); a friendly breaker's BROKEN
 *  row ends a CC; a set of spells is stopped while every member is, per time
 *  (`blockedForEverySpell`). 605 files: no candidate added or removed; one
 *  kick-eaten `ccInWindowS` 2.8 → 0.9.
 *  v413 (2026-10-18, F15 batch 9 — fact1215 R4 + C4, user 「接受」 the 605
 *  preview): who broke an aura reads the hit behind a BROKEN_SPELL row that
 *  names the holder, and a Blessing of Sacrifice split onto the paladin as the
 *  paladin's spell (`breakerOfBrokenRow`); the paladin's own 6940 link is no
 *  protection (`isCasterSideLinkAura`). 605 files: cd-hoarded +14,
 *  crisis-no-response +1; 744 `broken by` lines; +30 [CC BROKEN].
 *  v414 (2026-10-18, F15 batch 10 — codex post-hoc 60-POSTHOC-03 U3, facts
 *  only): a burst window's outcome readings share the end of its last
 *  rendered second; the burst ledger drops post-round presses before
 *  grouping; a HoT tick is a fresh self-heal only when the HoT went on the
 *  owner inside the window. 605 files: no candidate added or removed;
 *  [BURST ANSWERED] −14 / +20; gate checkBurstLedgerSpellSpans 4 → 0.
 *  v415 (2026-10-18, F15 batch 11 — fact1215 R5 + R6, facts only): the
 *  avoidance aura up when a control hit is read in log order, capped at its
 *  length when never closed, forms exclusive (`ccAvoidanceBuffsUpAt`); a
 *  delayed control is read at the instant it hit. 605 files: no candidate
 *  added or removed; immuneCauseConsumed 100 → 0, delayedAvoidAtHit 28 → 0.
 *  v416 (2026-10-18, F15 batch 12 — fact1215 R9 + R10, facts only): a refused
 *  press goes to the control of the mechanic its reason names; a channelled
 *  control ended by a kick on its caster says so; a channel with no caster
 *  aura counts as busy to its kick or last tick. 605 files: no candidate
 *  added or removed; +310 `on its caster` ends.
 *  v417 (2026-10-18, F15 batch 13 — fact1215 C5, facts only): a wall copy
 *  no press put up reads `[no press logged]` and is never early on length;
 *  a friendly [PROC] says `(with X)`; Radiant Glory's cast-less Avenging
 *  Wrath gets its `(no press)` [ENEMY CD] line. 605 files: no candidate added
 *  or removed.
 *  v418 (2026-10-18, F15 batch 14 — fact1215 C10 rest, facts only): a
 *  damage miss of Wake of Ashes is no `[CC NOT LANDED]` (`missReportsControl`);
 *  a warlock's purge follows the pet the log shows (`warlockRanPurgePet`);
 *  Ice Nova 157997 is a root (user approved −4 slow-defensive-response).
 *  v419 (2026-10-18, F15 batch 15 — fact1215 C7 fact half): an enemy's press
 *  of a roster Utility row no other enemy family prints (Champion's Spear,
 *  Smoke Bomb, Tremor Totem) gets an `[ENEMY UTILITY]` line (user ruling: a
 *  new tag). 605 files: no candidate added or removed.
 *  v420 (2026-10-18, F15 batch 16 — fact1215 R7): `defenseless a–b` is cut
 *  by the target's own immunity and absorb shield and by an area save whose
 *  aura it carried; a legend line says what the span reads (user approved:
 *  kick-priority-missed 45 → 38, kick-priority-team 67 → 58).
 *  v421 (2026-10-18, F15 batch 17 — fact1215 R11 fact half): a spam fold
 *  counts its death-window per-cast lines; [RES] cc: names the longest
 *  control; an empowered cast's dispel comes with its release; Dampening is
 *  read on the line's own team; the cc-avoidable legend states its
 *  predicate. 605 files: no candidate added or removed.
 *  v422 (2026-10-19, F15 batch 18 — fact1215 R11 rest): a redirect save the
 *  owner pressed for the crisis unit answers cd-hoarded (user approved:
 *  cd-hoarded −24); a missed purge whose window saw our purge take another
 *  buff says so.
 *  v423 (2026-10-19, F15 batch 19 — fact1215 112-1): a control's expiry and
 *  its source's recast inside the re-send gap are two controls for the CC
 *  windows, the DR histories and the break analysis (`ccRecastSplitsResend`).
 *  605 files: no candidate added or removed.
 *  v424 (2026-10-19, F15 batch 20 — fact1215 R11 Solar Beam): a silence
 *  the log writes no aura for, proven by the owner's press refused as
 *  silenced, gets a `[SILENCE] … | no aura logged — silenced at m:ss (X
 *  refused); length not logged` line (user approved). 605 files: no
 *  candidate added or removed.
 *  v425 (2026-10-20, GH #115 batched regen #5): the reference tables, the
 *  reference vectors and CD_HOARDED_OUTCOME_REF regenerated on the fact1215
 *  code (cc8b22e8c) — printed reference rates and n move; slow-defensive-
 *  response +1 / −1 (two burst-window cells crossed the 3-point contrast
 *  door); Restoration Druid's Tree of Life and Nature's Swiftness `[RES]`
 *  cooldowns read a range (new / lower recast floor).
 *  v426 (2026-10-20, GH #154): Druid cooldown talents the ledger missed —
 *  Control of the Dream (the time a spell sat ready comes off its next
 *  cooldown, ≤ 15 s), Cenarius' Guidance (Tree of Life −5 s per Grove
 *  Guardian fade; Restoration Convoke −60 s), Call of Ohn'ahra dated by the
 *  log (+30 s before the 2026-09-22 hotfix). 605 files: missed-sync-window
 *  +7 (Balance Force of Nature back inside the window; user approved).
 *  v427 (2026-10-20, F16 — fact2 round-2 audit + v0.1.36 retest): every
 *  cast-keyed reader resolves an aura to its cast; the [STATE] sampler,
 *  trough and press-HP readings; kill-attempt target / anchor; hard-cast
 *  outcomes; user rulings 2026-10-20 (absorbed hits count in burst
 *  detection; a trough reads its death second; Time Dilation's held-back
 *  damage is mitigation; a ready Alter Time is a defensive in hand; racial
 *  damage buffs and Ultimate Penitence are offensive cooldowns). 605 files:
 *  cd-hoarded −43 / −25, missed-cleanse +29 / +21, other types ±1–4 (user
 *  approved the preview).
 *  v428 (2026-10-20, cooldown mastery batch 1): talent rows the tooltip
 *  gives to one spec only (`$?c3[…$s3…]`) now apply to that spec only —
 *  Elemental Affinity's Fire-spell row is the Frost mage's, its Frost-spell
 *  rows the Fire mage's (Fire Dragon's Breath 28 → 40 s, Frost Ring of Frost
 *  / Frost Nova back to unreduced; 45 rows of 17 talents gated);
 *  Improved Feign Death per rank (25 → 20 s); Feral Convoke 120 → 60 s
 *  (Ashamane's Guidance). 605 files (measured on the pre-F16 base): no
 *  candidate added or removed.
 *  v429 (2026-10-20, cooldown mastery batch 1b): talent points as DB2 really
 *  has them — per purchased rank (TraitDefinitionEffectPoints + CurvePoint)
 *  and per spec where a spec passive rewrites them by label: Holy Paladin's
 *  Blessing of Sacrifice with Sacrifice of the Just is 105 s, not 60
 *  (corpus floor 104–105 s over 581 recasts); Avenging Crusader with Call
 *  of the Righteous 52.5 / 45 s by rank, not 30. 605 files: cd-hoarded
 *  −14 +1, external-unused −7, slow-defensive-response −2 (user approved).
 *  v430 (2026-10-20, cooldown mastery batch 2): one cooldown model for the
 *  readers outside the ledger (`unitCooldownEntry`): kit readiness, the
 *  enemy cooldown timeline, kill-window defensives, defenseless windows,
 *  the death recap fallback and contested-trade CC now read the ledger's
 *  press identification and per-press effects. 605 files:
 *  kick-priority-missed / -team −1 each, kick-eaten −2 (user approved).
 *  v431 (2026-10-21, F16 follow-up — user rulings 2026-10-20 「都要」):
 *  Counterspell locks 5 s for a kicker without Improved Counterspell; the
 *  kill-window roster gains Survival of the Fittest, Retribution's Divine
 *  Protection and Dark Pact; a roster defensive the kit tags [UNUSED] (not
 *  a heal, not ally-only) keeps its owner out of every `defenseless` span;
 *  Shield of Vengeance gets its own [ENEMY DEF] line. 605 files:
 *  kick-priority-missed −3, kick-priority-team +1 / −1 (user approved).
 *  v432 (2026-10-21, cooldown mastery batch 3 — GH #124): event-based
 *  cooldown reductions are modelled (user ruling 2026-10-20) — power spent,
 *  interrupts, hits, consumed buffs, attacks taken, own aura ends, resets —
 *  on single and charge spells; rate windows from carriers outside the
 *  talent inventory; Ret / Prot Sacrifice of the Just and Ret Unbreakable
 *  Spirit dated to their hotfixes (user ruling); the 12.1.0 talent map for
 *  12.1.0 logs. 605 files: missed-sync-window +88, kick-eaten +7,
 *  external-unused −9 +5, cd-hoarded −4 +1 (user approved).
 *  v433 (2026-10-21, GH #155): talent duration extensions read off the talent
 *  tooltips and confirmed on the corpus (`TOOLTIP_DURATION_ROWS` — Apotheosis
 *  +12 s, Cloak of Shadows +2, Zenith +5, Desperate Prayer +10, Power Word:
 *  Shield +5 …; Spiritwalker's Momentum per press, loadout `lasts 15–19s`).
 *  605 files: no candidate added or removed; 1,875 contexts change in the
 *  loadout's `lasts` and in 25 kill-window lines.
 *  v434 (2026-10-21, codex 20-F16-01..04): a deferral shield's absorb is
 *  out of every burst / kill reader, a Spell Reflection return goes to the
 *  nearest damaging reflected spell, a disarm or silence that ran its
 *  official length is not "broken" by a later Medallion, opener [RES] rows
 *  honour Forbearance, suppressed [RES] rows keep the delta state. 605
 *  files: no candidate added or removed; 220 contexts change.
 *  v435 (2026-10-21, F16 same-round retest + codex 20-F16-07/08 + user
 *  rulings): no kick of a cast inside Spirit of Redemption; the burst
 *  window's answers include the crisis side's (Bear Form, Frenzied
 *  Regeneration, Roar of Sacrifice …); [CONSEQ] starts at the landing
 *  instant and a quiet line prints its readings; Frost Nova 8 s with
 *  Improved Frost Nova; one avoidance per ground-control hit; Nether Ward
 *  returns; a warlock purges only while the Felhunter is out. 605 files:
 *  kick-priority-missed −6, kick-priority-team −9, slow-defensive-response
 *  −19, death-setup +3, burst-into-mitigation −1 (user approved).
 *  v436 (2026-10-21, user rulings on the retest's open questions): the
 *  target's own Power Word: Shield / Void Shield and an Intervene on it end
 *  `defenseless` while up; a mage in Ice Block is no ready kicker. 605
 *  files: kick-priority-missed +1, kick-priority-team +2 (one event), user
 *  approved; [KILL WINDOW] 8,443 → 8,338, [VULNERABLE] 411 → 435.
 *  v437 (2026-10-21, codex 20-F16-09): a mechanic-limited avoidance names
 *  only a control it stops; Karma's window ends at its own monk's redirect
 *  removal; a reflected control broken by damage is no trinket's; controls
 *  into Aspect of the Turtle count. 605 files: no candidate added or
 *  removed; 14 contexts change.
 *  v438 (2026-10-21, round-3 fact audit fix batch + corpusFactScan batch 1
 *  + user rulings): IMMUNE causes (no magic-only / reflect-only avoidance
 *  for a control it cannot stop, no mobility credit once a miss row proves
 *  the hit, Command Squadron off the avoidance list); presses made while
 *  unseen are presses (`[pressed while unseen]`); DR'd no-REMOVED ends;
 *  reflect returns (own DoT out, damage-id / pre-REFLECT rows in); Turtle,
 *  Mass Invisibility, Phase Shift, Intervene, Vanish in the kill windows
 *  (user rulings); kick-priority judges every overlapping window; dispel
 *  backlash silences as [SILENCE]; Medallion / break presses at their own
 *  aura; Intervene 3 s, Berserk / Celestial Alignment 15 s, AMS 444741
 *  6 s. 605 files vs v437: kick-priority-missed +17, kick-priority-team
 *  +22, kick-eaten +1, position-mistake +1, questionable-external −6,
 *  cd-waste −6, cd-hoarded +1, external-unused −9, backlash-dispel −1.
 *
 * v439 (2026-10-22, fix-F16 regression net + corpusFactScan residue):
 *  reflect returns (backlash excluded, one chain per spell by id or name,
 *  the reflected copy logged reflector → caster, a reflector's own hits
 *  after the projectile's flight, own-id rows by the nearest REFLECT row,
 *  Fel Lance's return); hidden presses vetoed only by a same-id
 *  re-statement, found by the press's own effect aura (Alter Time);
 *  castless Blessing of Sacrifice; an enemy break racial out of a
 *  reflected control; offensive aura runs paired per source; a trinket
 *  after a logged cause in the removal's ms. 605 files vs v438: cd-waste
 *  −1, cd-hoarded −1 (one castless Blessing of Sacrifice, 103-2 0:58).
 *
 * v440 (2026-10-22, GH #153 leftovers + corpusFactScan2 batch-2 inputs):
 *  press HP reads a HoT's first tick up to the aura-before-cast lag; the
 *  kit's rate-warped range; Divine Toll reaches allies; Blessing of the
 *  Bronze speeds Leap of Faith (aura-454 category carriers, ally-applied,
 *  from COMBATANT_INFO); defenseless ends under an own PRESSED absorb shield
 *  within a minute of its press; an IMMUNE control / silence row on our
 *  player is stated with its log cause; DB2-explained avoidance auras
 *  (facts only); Herald's proc bundle is no hidden press; a ground
 *  control's go-off bounds the move credited with dodging it. 605 files vs
 *  v439 (b39 → b45): healer cd-hoarded +8 (14 new, all Holy Paladin
 *  Divine Toll ready while a teammate was in crisis; 9 removed where the
 *  pressed Divine Toll now answers it).
 *
 * v441 (2026-10-22, user rulings 「可以」): the DB2-explained avoidance
 *  buttons (Blink, Icebound Fortitude, Lichborne, Demolish, Aura Mastery,
 *  Unending Resolve, Obsidian Scales, Zen Focus Tea) are cc-avoidable tools;
 *  backlash-dispel's target HP is read at the decision instant (fact3 D45,
 *  the fourth signed exception). 605 files vs v440 (b45 → b46):
 *  backlash-dispel −1 (two crossed out of the HP band, one in), 39 HP facts
 *  re-read; cc-avoidable unchanged.
 *
 * v442 (2026-10-22, fact4 F17 batch 1 — the round-4 regressions and D28,
 *  user approved 「A」/「批准」): Aspect of the Turtle is an own defensive
 *  again (a deflection: `[ENEMY DEF]`, KILL ATTEMPTS `popped`); a channel
 *  tick (Divine Hymn 64844) is no burst answer; hard-cast results pair in
 *  throw order; crisis-no-response's "could act" is the cd-hoarded owner
 *  gate's (≥ 1 s free of the cannot-cast intervals in [t, t + 3 s], legend
 *  reworded) and its `burst` is an enemy burst running at t. 605 files vs
 *  v441 (b46 → f1): healer crisis-no-response +2 (silenced / stunned at the
 *  crossing, 1.5–2 s free after it); cd-hoarded 28 points swapped under the
 *  cap by the enemy-burst ordering, net −1 (the new pick failed the intent
 *  guard after the cap).
 *
 * v443 (2026-10-22/23, fact4 F17 batch 2 — controls removed and delayed,
 *  user approved 「批准」): an ally's Blessing of Sanctuary removes Fear /
 *  Silence / Stun / Horror (DB2 aura-232 mechanics) — `[CC REMOVED]` names
 *  silences, KILL ATTEMPTS reads `broke out (Blessing of Sanctuary)`;
 *  Freezing Trap / Binding Shot / Snowdrift land over their area's life;
 *  Snowdrift's pulse rows are no presses; one failed-control row is one
 *  line; a pet's or guardian's control names the pet; a Command Demon press
 *  and its pet's cast are one control / one kick. 605 files vs v442 (f1 →
 *  f2c): healer slow-defensive-response −1 (a Snowdrift stun that landed on
 *  the burst caster now answers it).
 *
 * v444 (2026-10-23, fact4 F17 batch 3, user approved 「批准」): an advanced
 *  sample's max HP that lags a max-HP change reads the new max (bear exit,
 *  Ursine Vigor falling off — a full-HP druid read 75 / 87 / 76 %; parser-
 *  compat, every HP reader); Hypothermia put on later in the [RES] row's
 *  second counts, and a `≤Ns` cooldown under the debuff prints
 *  `(≤Ns; Hypothermia Ms)`; the [RES] legend states the half-second slack;
 *  Dampening on a unit's own line is its own; Cauterize's heal 1286444 is
 *  its proc when the burn aura is not logged; Burrow is on the friendly
 *  ledger; a snare copy's miss is no control failing; Mutilate's off-hand
 *  and Germination's 774 companion are no presses. 605 files vs v443 (f2c →
 *  f3b): dps cd-hoarded −1 (the crisis unit's own Cauterize saved it).
 *
 * v445 (2026-10-23, fact4 F17 batch 4, user approved 「批准」): the healer
 *  save roster's heal amplifiers (Nature's Swiftness, Evangelism, Stasis,
 *  Tip the Scales, Convoke, Holy Avenging Wrath) help an ally — no longer
 *  "self-only defensives correctly HELD", and a press of one answers a
 *  teammate's crisis; the NOTE's hold test counts refused presses; a
 *  multi-charge cooldown is available while one charge is (STAYED IN reads
 *  the [RES] ledger); codex 21-R12-a: a death window ends at the round's
 *  end, an un-removed hidden buff expires after its duration, `used up`
 *  needs the spender cast, inferred control ends settle in apply order
 *  with DR; an inferred-end own shield runs to its last absorb. 605 files
 *  vs v444 (f3b → f4): healer cd-hoarded 574 → 571 (35 answered by such a
 *  press, 32 new — 25 with only such a cooldown ready).
 *
 * v446 (2026-10-23, fact4 F17 batch 5 — review follow-ups, user approved
 *  「批准」): a heal or hit that moves current HP by a max-HP change's ratio
 *  is no max-HP lag, and the report's HP timeline and replay read the same
 *  corrected max HP; a line's own Dampening only from its unit's first dose;
 *  crisis feasibility ends at the last playable instant; a control with its
 *  own logged miss row is answered only by its caster's landing of that
 *  trigger (a later trap, another caster's Capacitor Totem no longer hide
 *  it); a pet-executed kick's miss row is paired at the pet's instant; a
 *  control the charmed holder's own team put on it locks its casting; a
 *  warlock's purge is locked while no Felhunter is out, per pet unit; an
 *  unclosed casting lock runs its official length. 605 files vs v445 (f4 →
 *  f5b): healer crisis-no-response 8 → 7 (a crossing in a Solo Shuffle
 *  round's last second); `[CC AVOIDED?] … logged` lines 6,354 → 6,416.
 *
 * v447 (2026-10-23, fact4 F17 batch 6a — the cooldown model on one
 *  reading): a press's realised return counts the rate windows after it,
 *  and its event reductions and resets act on the warped clock (Emerald
 *  Communion / Rewind print `(a–Ns)` with their real return as a); a charge
 *  entry's own reductions reach every reader; event triggers in the press's
 *  own instant count (Rumbling Earth); a trinket locks Will to Survive 60 s;
 *  the healer-offense facts read the shared cooldown model (Holy Word:
 *  Chastise brought back early); a buff whose REMOVED was lost ends at its
 *  official length, a logged one is its end; Dampening probes read the
 *  unit's own doses. 605 files vs v446 (f5b → f6b): no candidate added or
 *  removed; `[OPPORTUNITY] … Holy Word: Chastise ready` 17 → 37.
 *
 * v448 (2026-10-23, fact4 F17 batch 6b+6c — round-end clips, lost
 *  REMOVEDs, affordability): facts about a window stop at the round's end
 *  (sync window, kick priority, Innervate, silence, [CD PRIOR] trough,
 *  kick pressure, Psyfiend, stacked defensives, roots, disarm); a buff whose
 *  REMOVED was lost ends at its official length (Spirit of Redemption,
 *  Obsidian Mettle, Death Pact, Power Infusion, dispel windows, friendly
 *  Cyclone) and an inferred end prints no [ENEMY BUFF END]; Innervate's
 *  free casts count as affordable only while it is up, and "could not pay"
 *  is its own fact apart from control; an external is unused only when it
 *  was back AND the caster free at the same time; a kicked enemy bar is no
 *  hard cast, and its target falls back to the completion (a summon by its
 *  English name). 605 files vs v447 (f6b → f7): external-unused 144 → 137
 *  (each back and its caster free together < 1.5 s of the last 5 s).
 *
 * v449 (2026-10-23, fact4 F17 batches 7+8 — fades, control state, counts):
 *  a press that missed and put no aura up has no [BUFF FADED]; Alter Time
 *  ended by its return says so, a channel stopped under half its DB2
 *  length says "ended early" (Divine Hymn / Tranquility back to DB2 5 s /
 *  6 s); a target is not CC-able under an immunity the press line names
 *  for that control (Anti-Magic Shell vs a trap) nor under Mass
 *  Invisibility; an enemy's own reflected control is DR history; a
 *  [CONTESTED] span needs the enemy healer free; an aura applied after the
 *  kick's IMMUNE row is no reason; GCD refusals do not split a [REJECTED]
 *  run; minor dispels are counted by press; a heal the press itself
 *  triggers is not in its HP; an ally-copied Obsidian Scales answers a
 *  burst; a cast bar stopped as an enemy Shadowmelded says so; a sacrificed
 *  demon lends no purge; a castless Blind is a press. 605 files vs v448
 *  (f7 → f8): no candidate added or removed; [CONTESTED] 435 → 312.
 *
 * v450 (2026-10-24, fact4 F17 final batch — user rulings of 2026-10-23):
 *  Obsidian Scales of a Lifecinders evoker can reach an ally
 *  (`ALLY_REACH_GRANTED_BY_TALENT`): it is a ready save for a teammate's
 *  crisis, and pressed on an ally it still answers the caster's own; a
 *  root the owner landed is offensive output on [SLACK]; a channel taken
 *  over by its own re-cast was not cut by CC. 605 files vs v449 (f8 →
 *  f9b): cd-hoarded +2, slow-defensive-response +1 (each an evoker's
 *  Obsidian Scales in hand for a teammate), 10 rows list it ready.
 *
 * v451 (2026-10-24, fact4 F17 D31 — user ruling 2026-10-23): a press line's
 *  HP may be a reading of the press's own millisecond logged before its cast
 *  row, when nobody healed the unit in the lead (the parser now keeps each
 *  advanced sample's line). 605 files vs v450 (f9b → f10): no candidate
 *  added or removed; 226 press HPs lower (median −1), 58 [YOU] [CD] lines
 *  gain one.
 *
 * v452 (2026-10-24, fact4 F17 review follow-ups — missed readers of the
 *  unified facts): charges read on the recovery-rate clock; a same-ms event
 *  reduction is in the countdown; reflected DR reaches the expected-length
 *  walk; Spirit of Redemption's cap is the priest's own (Afterlife); the
 *  enemy-defensive press HP finds its press by the aura; a re-cast channel
 *  restarts at its REFRESH; "could not pay" reaches the deep dive and the
 *  desktop card; a talent-shared wall given to an ally stays its caster's
 *  wall; ready ∩ free reads every not-ready span; a max-HP lag is not ruled
 *  out by a logged hit of the same ratio.
 *
 * v453 (2026-10-24, weekly review of the 10-17…10-24 commits): an unseen-end
 *  invisibility / stealth (Greater / Mass Invisibility, Vanish, Burrow)
 *  ends at its holder's own press or direct hit — not its pet's hit or a
 *  DoT tick — and in the burst ledger only when the log showed no end
 *  (`holderFirstOwnActionAfterMs`); the uncredited `[CC AVOIDED?] …
 *  logged IMMUNE (a Cyclone was on them)` reads the [CC NOT LANDED] note's
 *  capped walk (`damageImmuneControlUpAt`). No corpus in the session that
 *  made it: no 605-file numbers, unit tests only.
 *
 * v454 (2026-10-24, real-log pass over the public wowarenalogs testlogs):
 *  a COMBATANT_INFO whose interesting-auras list is three pairs decodes
 *  (the player no longer falls out of the round's roster); a client-locale
 *  (CJK) log name is never a spell name's fallback — the id is; a rider
 *  shield's `[no press logged]` only when the log has no press of it; an
 *  unseen-end invisibility no longer ends at its own press's cast row.
 *  13 public arena logs, healer / dps / recorder views: hardFailures
 *  16 / 16 / 16 → 0 / 0 / 0, prompts built 35 / 39 / 37 → 39 / 40 / 40,
 *  bare unmapped names 21 → 0, corpusFactScan auraCastGap 27 → 0. No
 *  605-file numbers (no corpus in the session).
 *
 * v455 (2026-10-24, predicate-index "Not yet unified" pass): an absorbed
 *  hit's `Top sources` / `killed by` entry carries its school
 *  (`absorbedHitSchoolMask`, the school split's reading); a channel is one
 *  span per cast with the aura allowed the measured lead
 *  (`channelSpans`, read by `[channel cut by CC]` too); the Oppressing
 *  Roar and roster-label entries closed without output change. 13 public
 *  logs: Top sources entries without a school 13 → 2, candidates
 *  unchanged.
 *
 * v456 (2026-10-24, the user's rulings on the predicate-index entries,
 *  「全按建议」): no timeline event after a Solo Shuffle round's deciding
 *  death (A1); roots, the slack sweep and Stasis end at the round (A2–A4);
 *  the KILL ATTEMPTS Cyclone clause and its legend read the bracket and
 *  the 5 s after it (B4); damage rows and cast targets carry the roster
 *  label (`6(MHunter) — Bleak Arrows`, `→ 5(RPaladin)`, D3); a full-charge
 *  release is tagged by its own level (D2). 13 public logs: 63 of 119
 *  prompts change, 460 lines by the label and 9 lines gone after the
 *  round's end; every gate passes. No 605-file numbers.
 *
 * v457 (2026-10-25, fact5 round-5 fixes F18 batch 1 — the recurring fact
 *  classes, each with a corpusFactScan4 check): a spell is matched to its
 *  damage by the spell, not the row id (Execute 281000 → 260798; an
 *  empower counts at its release); Fel Armor is a deferral shield; Tempered
 *  in Battle is redistribution; a GCD-refused press of a ready cooldown is
 *  `attempted` on cd-waste / missed-cleanse / slow-defensive-response too
 *  (ruling C1, extended 2026-10-25); a healing gap names its refused
 *  presses; an enemy offensive cooldown's aura with no press is a `(no
 *  press)` occurrence; an unseen press is read through its same-named
 *  variants; an aura-only external of any kind is an [ENEMY DEF] line; "X
 *  ready on enemy healer" needs the CC to reach the healer; an external
 *  pressed on an ally is no protection on its caster; the pressed Spirit
 *  of Redemption is a major defensive in hand; STAYED IN names a defensive
 *  back inside the span. 605 capture (PV455 base → this batch): candidate
 *  deltas kick-eaten +6, kick-priority +3, burst-into-mitigation +1,
 *  position-mistake −3 (user-approved preview); gates unchanged.
 */
/*
 * v458 (2026-10-26, fact5 round-5 fixes F18 batch 2): a player's side is
 *  its COMBATANT_INFO team (a Solo Shuffle round no longer reads 4 against
 *  2); an enemy healer's Evangelism / Tip the Scales / Nature's Swiftness /
 *  Divine Toll / Celestial Conduit / Frenzied Regeneration / Convoke print
 *  [ENEMY HEAL CD] for their spec (the save-cooldown roster's forward
 *  check); Roar of Sacrifice ends `defenseless` like Intervene (user ruling
 *  2026-10-25); a burst is answered by a control only on a caster of the
 *  CDs inside its 8 s; a cleanse "on cooldown" only for a dispel that
 *  removes the debuff's type; a teammate's aimed CC with no control aura
 *  says so; a ground control is dodged before its own pulse row. 605 / wide
 *  (main 5032b4e4f → batch): slow-defensive-response +15 / +34,
 *  missed-cleanse +3 / +13, kick-priority −3 / −3, cd-waste 0 / −1 (preview
 *  approved by the user 2026-10-26); gates and scan1–3 unchanged.
 */
/*
 * v459 (2026-10-26, fact5 round-5 fixes F18 batches 3+4): an aimed control
 *  with no control aura names the avoidance aura up on its target at the
 *  cast; a triggered ≤ 100 ms aura is no standing immunity of its parent
 *  (Spirit Walk, Vengeful Retreat, Wraith Walk read their movement); a DoT
 *  tick a shield ate no longer ends an unseen save; Spell Reflection is a
 *  Warrior Utility press (user 2026-10-26); a channel's cast row naming the
 *  caster's teammate is said; a trinket press names the root it removed
 *  (user 2026-10-26); a wall pressed after an attempt opened was in hand at
 *  it; a pet dispel its owner commanded is deliberate; the external
 *  window's absorbed part counts the ally's summons; an enemy CD's span runs
 *  on the aura its effect lives on (The Hunt's DoT); an unseen press's own
 *  aura is no second `(no press)` line; a recast channel is its own span; a
 *  save pressed at or after the round's end is no kill attempt's cause.
 *  605 / wide (PV458 → batch): kick-eaten +1 / 0, burst-into-mitigation
 *  0 / +1 (accepted by the user 2026-10-26); checkEnemyDefRefConsistency
 *  3 → 0 / 24 → 0, other gates unchanged.
 */
/*
 * v460 (2026-10-27, fact5 round-5 fixes F18 batch 5, user rulings
 *  2026-10-26): Rake's stun is a CC threat only with stealth up or a means
 *  to it in hand (Incarnation, Shadowmeld); KILL ATTEMPTS names a
 *  teammate's area save on the target as an external; Die by the Sword is a
 *  parry against melee, only its 30 % wall against spells; Transcendence:
 *  Transfer is an [ENEMY UTILITY] press. 605 / wide (PV459 → batch):
 *  candidates unchanged, gates unchanged; [HEALER EXPOSURE] Rake mentions
 *  1,836 → 822 on wide.
 */
/*
 * v461 (2026-10-27, F19 — the codex reader inventory, user approval
 *  2026-10-27): every reader of "this round" stops at the Solo Shuffle
 *  round's ending death (cooldown ledger, cast bars, CC breaks, outgoing CC
 *  chains, HEALER TRAINED, aura uptime, the post-kick window, CC USE);
 *  death options drop a save the victim was locked out of (Forbearance,
 *  Hypothermia) or that does not cover what killed them, and take an owned
 *  Blessing of Spellwarding; pets and totems are enemy sources for CC USE,
 *  PEEL OPTIONS and summon reach; a friendly's Spirit Link Totem is a
 *  stacked wall named for its shaman; Grounding is credited by the totem
 *  hit; cast/aura aliases (Blur's second press, Lasso's channel phase, a
 *  re-announced Guardian Spirit, Greater Invisibility's two rows); a lockout
 *  does not stop an unsilenceable cast; a control that ran its length was
 *  not ended by a trinket pressed in its last ms; troughs on the deep dive
 *  and the desktop; an unclosed enemy offensive aura lasts its official
 *  length; charge flips keyed on whole ms; [CONTESTED] needs the CC ready
 *  and in reach in one second; a folded lock the owner set up is the
 *  missed-sync row's owner part (`alsoHeldSetupBy`); the kick-eaten
 *  cast-time median reads the recorder's failure rows; checkEnemyDefRef
 *  reads an area save until press + the caster kit's `lasts` (user ruling
 *  A). 605 / wide (PV460 → batch): cd-hoarded +7 / +5, cd-waste +9 / +45,
 *  external-unused −23 / −32, missed-cleanse +3 / +9, missed-sync-window
 *  +11 / +27, crisis-no-response 0 / −1; gates unchanged on 605, wide
 *  checkSelfOnlyDefensiveClaims 28 → 25 and checkEnemyDefRefConsistency
 *  3 → 0.
 */
/*
 * v462 (2026-10-27, GH #163 item 1): a Restoration druid's Barkskin is a
 *  40 % wall, not 30 % — the Restoration PvP aura 1256995 adds 10 points
 *  (aura 646) on top of Barkskin 20 + Oakskin 10 (corpus split by spec:
 *  Restoration 0.600 taken, Balance / Feral 0.70). 605 (PV460 base →
 *  batch): candidates and findings unchanged, gates unchanged; 268
 *  [ENEMY DEF] Barkskin lines 30 % → 40 %, 8 mitigation-audit and 2
 *  [STACKED DEFENSIVES] blocked amounts ×1.56. Wide (728 files, PV461
 *  base): candidate counts and 100 gates unchanged; 906 Restoration
 *  [ENEMY DEF] Barkskin lines 30 % → 40 % (Balance 1,254 / Feral 585
 *  stay), 36 mitigation-audit, 12 [STACKED DEFENSIVES], 2
 *  burst-into-mitigation facts mitPct 30 → 40.
 */
/*
 * v463 (2026-10-28, the second-corpus gate residue and the round-5 items
 *  F18 / F19 left, user rulings 2026-10-27): a talent-granted Obsidian
 *  Scales says `(on an ally — Lifecinders)` on [DEFENSIVE AVAILABLE]; a
 *  logged control failure whose caster's recast landed within 1.5 s says
 *  `— recast landed +N.Ns`; one control's same-second twin miss is stated
 *  once; [DMG SPIKE] cover cites no zero-length control; a Tree of Life
 *  re-shift while its buff is up is no hidden press; the peel gate reads a
 *  second's line order; Master's Call is labelled `(removes roots /
 *  snares)`; a self-save aura with no press of its own (Guardian Spirit
 *  with Divine Hymn, Ice Barrier with Blazing Barrier, Frenzied
 *  Regeneration from Well-Honed Instincts) prints its [ENEMY DEF] line
 *  `[no press logged]` and counts in KILL ATTEMPTS; Stasis lists one
 *  Verdant Embrace once; `[REFLECTED] … ×N`, `[CC AVOIDED?] … pressed
 *  +N.Ns`, a `[no CC aura logged]` legend. 605 / wide (PV461 → batch):
 *  candidates unchanged / the two DR-window rows reverted with it; gates
 *  unchanged on 605, wide 7 classes (49 lines) → 0; corpusFactScan4
 *  mechanicImmunityLanded 13 → 0 / 61 → 0.
 */
/*
 * v464 (2026-10-29, fact6 F20 — the round-6 double audit's 30 fact items,
 *  fixed by fact class, user rulings 2026-10-28): an own talent shield that
 *  came with a press ends `defenseless` (passive absorbs do not); an area
 *  control that reached enemy players and put no control on them says
 *  `[no CC aura logged — hit X; DR: <family> Immune]`; Havoc's landing stun
 *  200166 is no control on a player; Peaceweaver is an `[ENEMY DEF]` line on
 *  each carrier and ends `defenseless`; Will to Survive locks the PvP
 *  trinket for 90 s (60 s for a healer), a racial locks no Adaptation; kicks
 *  on summons land; a pet's control times by the pet; a kill credits the
 *  side that dealt the blow (Roar of Sacrifice's share is a transfer, an
 *  overkill row the player lived through is no killing blow, a summon's
 *  side is its owner's roster side); one pet command prints once; one DR
 *  chain walk, same-ms landings in log order; Spirit of Redemption and
 *  refused presses (a press's follow-up impact row too) read as immunity;
 *  ally-only saves are not self-saves; reflected DoTs count their whole run
 *  (a self-reflect row is no reflect); one press can end several disarms
 *  (logged removals within 10 ms of the press); a death-cut breakable control says
 *  when it landed; override variants count with their base spell; one
 *  [RES] window per enemy press; Grounding's eaten redirects; a purge
 *  press's `k of N` counts the distinct buffs it removed; Reversion riding
 *  Merithra's Blessing is an own shield. 605 / wide (PV463 base → batch):
 *  failing gate lines 228 → 0 / 528 → 15; corpusFactScan5 8,697 → 16 /
 *  30,661 → 24. See docs/prompt-version-history.md.
 */
/*
 * v465 (2026-10-30, GH #167 — F20 leftovers): a Capacitor Totem hit prints one
 *  `[CC AVOIDED?]` line (the totem's pulse row is the owner's press going
 *  off); `[RES]` enemy time left is the official one when the holder's death
 *  later cut the effect short; a kill window's kit check counts a press only
 *  inside the round (a kit `[UNUSED]` unit gets no `defenseless` span); a
 *  shared-cooldown variant press (Predator's Wake) reads its own aura on
 *  `[BUFF FADED]`; Intervene and Leap of Faith are ally-only on the ledger.
 *  605 / wide (PV464 → batch): kitInHand 17 → 0 / 32 → 0; duplicate
 *  Capacitor pairs 9 → 0 / 30 → 0; false `The Hunt (expired, estimated)`
 *  55 → 0 / 163 → 0; gates unchanged. See docs/prompt-version-history.md.
 */
/*
 * v466 (2026-10-30): Time Dilation is priced by what it actually held back,
 *  not the table's 50 % (user 2026-10-30) — the `[ENEMY DEF]` line prints
 *  `defers Nk` from the unit's SPELL_ABSORBED rows; a missed one's
 *  counterfactual is what would still be held back at the death under the
 *  measured take-back rule (`deferralShield.ts`), pressed when the window
 *  opens or the spell comes off cooldown; burst-into-mitigation carries
 *  `facts.mitDefers` in place of `mitPct` for it. 605 (PV464 base): 27 lines
 *  relabelled, 9 counterfactual lines (3 deaths) gone;
 *  checkEnemyDefSaveEffect 27 → 0. See docs/prompt-version-history.md.
 */
/*
 * v467 (2026-11-01): the round-7 fact fixes — effect ends, press filing,
 *  absorbed hits, kill windows, the 2026-10-30 / 31 user rulings. Candidates
 *  605 7639 → 7630 (D37), wide 23474 → 23440; gates unchanged against the
 *  PV465 base. See docs/prompt-version-history.md.
 */
/*
 * v468 (2026-11-01, F22): a spell a talent replaced is not in the kit. Holy
 *  Armaments takes Divine Toll's / Holy Prism's button on a Lightsmith Holy
 *  Paladin, an edge DB2 keeps on aura-332 carriers the talent has no link to
 *  (`genTalentReplaces`'s carrier join). Candidates 605 7630 → 7564, wide
 *  23440 → 23300; gates unchanged. See docs/prompt-version-history.md.
 */
/*
 * v469 (2026-11-01, F23): round-8 fact fixes, 41 of 51 audit items across 11
 *  classes. Strafing Run's free Deep Breath and Wingleader reach every reader;
 *  a major aura with no press gets a `(no press)` line; `[RES]` writes
 *  `~X[k/N]`; externals are filed by source GUID; six self-saves end
 *  defenseless (user ruling after the preview); every ready control that
 *  reaches is listed. See docs/prompt-version-history.md.
 */
/*
 * v470 (2026-11-02, G1: GH #168 / #126 row 243 / #166 / #162): a channel's
 *  interrupt-immune note reads one window builder (`interruptImmuneWindows`):
 *  DB2's interrupt immunities on the shared aura lifecycle, Obsidian Scales
 *  only on its holder's own press with Obsidian Mettle, Zen Focus Tea's 5 s
 *  buff instead of Thunder Focus Tea; Divine Favor and Spiritwalker's Aegis
 *  rows retired. 605: kickImmuneNote 358 → 0, 360 channel lines change,
 *  candidates unchanged. See docs/prompt-version-history.md.
 */
/*
 * v471 (2026-11-02, G2: GH #173 / #125 / #174): Ultimate Penitence prints one
 *  `[ENEMY CD]` line carrying its shield (369 `[ENEMY DEF]` lines fold in);
 *  Fortifying Brew reads 30 % for Ironshell Brew holders; Kleptomania's
 *  cooldown governs a holder's purge readiness. See
 *  docs/prompt-version-history.md.
 */
/*
 * v472 (2026-11-02, GH #176 follow-up, user ruling): a channel's
 *  `interrupt-immune (X, N.Ns left)` says how long the immunity has left;
 *  under 0.5 s left the line gives the enemy kicks instead. See
 *  docs/prompt-version-history.md.
 */
/*
 * v473 (2026-11-02, GH #176, user ruling): a `[PRESS]` line for every press
 *  of an official >= 45 s cooldown no other line names, with the unit's
 *  talented cooldown, charges, when it was back and the aura's talented
 *  length. The cooldown model gains Time Spiral free presses, Death's
 *  Arrival, Stasis replays, two Gladiator's Badges and Restless Blades'
 *  Triple Threat / Jackpot boost. Findings unchanged. See
 *  docs/prompt-version-history.md.
 */
/*
 * v474 (2026-11-02, F24 batch 1: fact9 D30 / D32 / D21 / D6): a ready enemy
 *  pet kicker (Spell Lock) counts on kick-eaten rows by its own position;
 *  the burst ledger's "major defensive up" drops heals and control-only
 *  immunity (user ruling); a Nether Ward return goes to the reflect its own
 *  millisecond names. See docs/prompt-version-history.md.
 */
/*
 * v475 (2026-11-03, F24 batch 2: fact9 D8 / D9 / D12 / D10 / D11 / D5):
 *  kick-eaten's postKick states a bar another enemy kick ended ("kicked
 *  again"), presses inside another kick's school lock (later, or an earlier
 *  one still running) and presses of the locked school no silence stops,
 *  each in its own clause (user rulings); Shambling Rush's root is no cast
 *  block; a landed Death Grip stops a cast bar; the legend's full-immunity
 *  list drops Aspect of the Turtle. See docs/prompt-version-history.md.
 */
/*
 * v476 (2026-11-03, GH #179): the `[PRESS]` line's cooldown model gains
 *  Ancient of Lore under Tree of Life's Cenarius' Guidance and Control of
 *  the Dream, and Restless Blades at 1.0 s per combo point; its `lasts`
 *  reads the cast's target's copy first (`pressDuration`, shared with the
 *  gate), none on a same-millisecond second copy. See
 *  docs/prompt-version-history.md.
 */
/*
 * v477 (2026-11-03, round-9 fact audit classes 2–7): Aspect of the Turtle a
 *  deflection; five heals out of the major-defensive ready sets (kept as
 *  responses); Serenity off [ENEMY HEAL CD]; triggered heals, re-stated
 *  auras, summons' misses, immune swings; Snowdrift / Void Nova rosters,
 *  Frozen Orb 198149, Absolute Zero readiness, Dark Harvest a major
 *  offensive cooldown (user ruling); during-it windows end at the REMOVED
 *  row; kill credit stops at the round's end. See
 *  docs/prompt-version-history.md.
 */
/*
 * v478 (2026-11-03, GH #187): Evangelism's own Power Word: Radiance row (194509
 *  at the Evangelism's target, up to 100 ms before it) is no press — the
 *  `[YOU] [CAST] Power Word: Radiance` line in the Evangelism second goes
 *  (`COMPANION_CAST_ROWS`, `COMPANION_LEAD_MS`). See
 *  docs/prompt-version-history.md.
 */
/*
 * v479 (2026-11-04, GH #183): `[PRESS]` lines for 33 buttons under 45 s the
 *  user picked (`PRESS_LINE_WHITELIST_IDS`), and the duration / cooldown
 *  model they need: empowered presses priced at their release, Tip the
 *  Scales, cut holds spending nothing, Causality, Instability Matrix,
 *  Temporal Burst per stack, Cycle of Hatred, Chaotic Transformation, Time
 *  Walk, Barrier Diffusion on every barrier, Impish Instincts, Burn to Ash
 *  crit ticks. See docs/prompt-version-history.md.
 */
/*
 * v480 (2026-11-04, fact10 batch 1): Breath of Eons and Frostwyrm's Fury are
 *  major offensive cooldowns (user ruling; 442204 a press of 403631, the free
 *  recast 1265384 an effect activation); Burrow a Shaman defensive and Spirit
 *  Walk off the ready set; an ally's control immunity ends a control before a
 *  later trinket; a triggered root is no effect-span chain head; a bar its
 *  caster left, or whose target died, is no juke; the displayed-seconds
 *  troughs stop at the round's end; an activation is its cooldown's [RES]
 *  window. See docs/prompt-version-history.md.
 */
/*
 * v481 (2026-11-04, fact10 batches 2/3): Wingleader's Breath of Eons half,
 *  Blessing of the Bronze's movement prices, Sacred Weapon no hidden Holy
 *  Armaments, a charge press's impact in ABILITIES INTO, Freezing Rain's
 *  unseen Frozen Orb, Pack's Endurance / Tomorrow, Today lengths, a periodic
 *  trigger's last tick ends its effect, the DR reset band reads a length the
 *  game ended, a killed totem never pulsed, [CONSEQ] on a reflected control,
 *  every silence / disarm / root a trinket took is the attempt's, stale-max
 *  HP rows, an unseen press in its aura on others, Time Dilation a deferral
 *  on ABILITIES INTO, Angelic Bulwark an [ENEMY DEF] fact line. See
 *  docs/prompt-version-history.md.
 */
/*
 * v482 (2026-11-04, GH #146 item 2, GH #148 item 4): an external already up
 *  when a kill attempt began is named only when the damage account says the
 *  target would have died without it (alone, or `+ … together`); kick-eaten
 *  ids that collide get `#2`. See docs/prompt-version-history.md.
 */
/*
 * v483 (2026-11-05, GH #164, GH #126 row 203): Havoc's Blur is 35 %
 *  (Desperate Instincts); Fade reduces nothing without Translucent Image.
 *  See docs/prompt-version-history.md.
 */
/*
 * v484 (2026-11-05, GH #128 item 1): a hunter's Master's Call / Roar of
 *  Sacrifice / Intimidation leave the [RES] line while the hunter's pet is
 *  dead or dismissed, and come back with a summon / revive cast.
 *  See docs/prompt-version-history.md.
 */
/*
 * v489 (2026-11-05, GH #191, GH #190): the DR reset band reads a control's
 *  length only when the game alone ended it, on every walk (outgoing, the
 *  holder's history, incoming) — not a Blessing of Sanctuary, nor the
 *  holder's death; troughs and kill-live walls stop at the round's end;
 *  an enemy healer's own control reflected back is a healer lock; a control
 *  immunity at a lock's removal is its `endedBy`; Shield Charge is no
 *  defensive; Stampeding Roar's 10 s. See docs/prompt-version-history.md.
 */
/*
 * v490 (2026-11-05, GH #157, GH #184 part A, GH #126 Elusiveness):
 *  Retribution's Divine Protection with Shield of Vengeance is 25 % before
 *  the 2026-08-25 PvP hotfix and 30 % after; Ravager and Execution Sentence
 *  are offensive cooldowns; Feint / Evasion carry Elusiveness's 20 %.
 *  See docs/prompt-version-history.md.
 */
/*
 * v491 (2026-11-05, GH #184 part B): Divine Toll is a major offensive
 *  cooldown for Retribution only (its window is Divine Resonance as
 *  logged), Convoke the Spirits for Balance and Feral only.
 *  See docs/prompt-version-history.md.
 */
/*
 * v492 (2026-11-06, GH #179 batch 3d): a [PRESS] line whose press has no
 *  aura row at or after its cast row reads the one the log wrote up to
 *  150 ms ahead of it, priced at the press. See
 *  docs/prompt-version-history.md.
 */
/*
 * v493 (2026-11-06, fact11 D2 D7 D10 D20 D21 D22 D25 D26 D27 D29 D32 D39
 *  D44): a press row ends a channel, a channel refused at its press never
 *  ran; Doom Winds is a press before 12.1.5 and a proc from it, and
 *  Predator's Wake its own 90 s cooldown before 12.1.5 (both priced by the
 *  log's date, the Wake's The Hunt effect its own); Devourer's The Hunt is
 *  on the roster; a press that landed is no IMMUNE miss, a hit through a
 *  pct-100 wall is no press into it, a school the immunity does not stop is
 *  no waste and no IMMUNE cause; a healer in an immunity form is not
 *  exposed.
 *  See docs/prompt-version-history.md.
 */
/*
 * v494 (2026-11-06, fact11 D1 D3 D4 D5 D6 D8 D9 D13 D14 D15 D16 D17 D19
 *  D24 D28 D30 D33 D40 D41 D46): a Holy Paladin's Avenging Wrath is a
 *  healing cooldown, never an enemy burst; heals (Apotheosis) are no major
 *  defensive; Mage barriers are ledger saves; the kit carries the silences
 *  that landed; an aura-less silence stops a cast bar; a Spell Reflection
 *  return with no REFLECT row is a reflect; area saves reach units through
 *  a nil-source aura and Aura Mastery through Devotion Aura; a re-stated
 *  shield's run starts at its first absorb; summon pulses, toys and passive
 *  rows are no answers or presses; troughs and top damagers stop at the
 *  round's end and the lower unrounded reading.
 *  See docs/prompt-version-history.md.
 */
/*
 * v495 (2026-11-06, GH #123): a Blind cast by a Rogue holding Airborne
 *  Irritant is priced at 3.25 s (−35 %, DB2 + tooltip; no holder in the
 *  corpus yet). See docs/prompt-version-history.md.
 */
/*
 * v496 (2026-11-06, codex 20-F26-03 #1, fact11 D34 D45 D42 D38 D47 D11): a
 *  healer's own offensive CD (Power Infusion aside) is off the kill windows'
 *  team-ready lists but still a press; an immunity pressed with no aura and
 *  the allies one immunity press covered are stated; Rain from Above's aura
 *  is its press; Essence Break's debuff runs 5 s; an invisibility its holder
 *  broke itself forced nothing; a ready break racial is named beside PRIME.
 *  See docs/prompt-version-history.md.
 */
/*
 * v497 (2026-11-07, GH #188 #179 #173 #167): companion cast rows are no
 *  presses in the healer readers; Violent Transformation resets Voidblade on
 *  entering Void Metamorphosis; a cause-less early end reads "ended after N
 *  of M s"; a heal into an enemy's Cyclone names it; a burst whose anchor's
 *  every press was refused IMMUNE says so, and a later press's hit no longer
 *  lands a refused one. See docs/prompt-version-history.md.
 */
/*
 * v498 (2026-11-07, GH #115 regen #6, data only): the reference tables and
 *  CD_HOARDED_OUTCOME_REF (5.3 / 13.8 / 16,061) are regenerated at
 *  e950156df; cooldown floors the model now explains drop, Fade leaves the
 *  priest save rosters, new burst-window cells move the slow-defensive-
 *  response contrast door. See docs/prompt-version-history.md.
 */
/*
 * v499 (2026-11-07, GH #192–#198, fact11 leftovers): a stealth immunity an
 *  aimed hit ended past its first second prints its cut length with
 *  "— ended by a hit" and is no forced full immunity; Ultimate Penitence's
 *  line adds "; its aura until M:SS"; 12.1.0 Violent Transformation resets
 *  The Hunt and Predator's Wake (dated), Soul Immolation only from 12.1.5;
 *  the 12.1.0 Doom Winds unlogged press gets its line; Havoc 4pc; a Fang
 *  Strike Dispatch spends the maximum combo points. See
 *  docs/prompt-version-history.md.
 */
/*
 * v500 (2026-11-07, GH #138 #126 #128 #157 #173): window lows read the
 *  shared trough (9 cd-waste rows at a rendered 60 % drop, user ruling);
 *  Darkness lasts 11 s with Long Night / Cover; a Magic CC under Prismatic
 *  Barrier or Merely a Setback runs 0.85 of its length; npc 58965 is a
 *  Felguard; two cooldown changes are dated at the 10-06 hotfix.
 *  See docs/prompt-version-history.md.
 */
/*
 * v501 (2026-11-08, fact12 D34 D14; pipeline batch B3): Ray of Frost's
 *  channel buff proves a press made unseen; the aura-less immunity line
 *  carries [friendly offensive CD active]. See
 *  docs/prompt-version-history.md.
 */
/*
 * v502 (2026-11-08, fact12 D30 D28; pipeline batch B4): the enemy CC kit
 *  counts presses, not miss rows (one shared isTwinMissRow); backlash-dispel
 *  reads only a deliberate dispel. See docs/prompt-version-history.md.
 */
/*
 * v503 (2026-11-08, fact12 D16, GH #141 item 5; pipeline batch B5): a
 *  Nether Ward return logged in its press's ms pairs with the REFLECT row
 *  after it; Touch of Karma counts as ready only with an in-reach enemy in
 *  line of sight. See docs/prompt-version-history.md.
 */
/*
 * v504 (2026-11-08, fact12 D18 A15/B19 D8 D22, GH #173.3; pipeline batch B6):
 *  [RES] death cut ends an enemy effect only when no copy outlives it; HP
 *  read across a max-HP step up reads over the new max; a silenced target is
 *  no "not CC'd" second; an interrupted channel's [BUFF FADED] is no expiry;
 *  a Solo burst notes a healer's Avenging Wrath. See
 *  docs/prompt-version-history.md.
 */
/*
 * v505 (2026-11-08, fact12 D29, GH #123.2 #136.3; pipeline batch B7): a
 *  root's own summon GUID names its owner; Anti-Magic Zone under Assimilation
 *  lasts 8 s; a re-announced aura is one interval for every reader. See
 *  docs/prompt-version-history.md.
 */
/*
 * v506 (2026-11-08, fact12 D19 D31, GH #139 item 2; pipeline batch B8):
 *  Ultimate Penitence's damage-taken basis reads the shared damage-taken
 *  predicate; a death-teardown aura close row includes the lethal hit;
 *  Feign Death without Survival Tactics is a ledger press but no unused
 *  death save. See docs/prompt-version-history.md.
 */
/*
 * v507 (2026-11-08, fact12 D3 D7; pipeline batch B12): a kick's SPELL_MISSED
 *  row pairs through castMissRows.missBelongsToCast (an IMMUNE kick is no
 *  longer 'hit nothing' without its tag); a no-aura control reads the logged
 *  row of its ledger id or English name (Imprison 217832 / 221527). See
 *  docs/prompt-version-history.md.
 */
/*
 * v508 (2026-11-08, GH #126 rows 170/171/234; pipeline batch B13, T27):
 *  Echoing Blessings prices Blessing of Sacrifice on the ally (15 %) and its
 *  Echoing Protection linger; Bait and Switch gives Evasion a magic slot. A
 *  split mitigation row prices each hit once, and the burst door reads the
 *  component the burst met while the wall was up. See
 *  docs/prompt-version-history.md.
 */
/*
 * v509 (2026-11-08, fact12 D5 D6 D9; pipeline batch B14, T12): one predicate
 *  for "a button the player pressed" (pressRow.isNoPlayerPressRow): auto-attack
 *  replacement swings, passive procs and copy / companion / impact rows are no
 *  presses for kick-eaten postKick, missed-cleanse dispellerPressed and
 *  ABILITIES INTO. See docs/prompt-version-history.md.
 */
/*
 * v510 (2026-11-08, fact12 D15 D24 D25; pipeline batch B15, T02): the
 *  [ENEMY DEF] "its bolts hit X" clause only follows a channelled save
 *  (timelineHelpers.isChannelledPress); a mage barrier's reactive damage is no
 *  channel bolt. See docs/prompt-version-history.md.
 */
/*
 * v511 (2026-11-08, fact12 A12 B14 C13 C14; pipeline batch B16, T07): a
 *  Spirit of Redemption (ghost) second prints no HP number: a window ending on
 *  one prints "A% → ghost" and keeps its trough off the ghost seconds; ghost
 *  wins over death in the endpoint; [ROT PRESSURE] needs positive damage. See
 *  docs/prompt-version-history.md.
 */
/*
 * v512 (2026-11-08; pipeline batch B17, T32): [DEFENSIVE AVAILABLE]'s "free to
 *  press it for the last Ns before the death" is clipped to how long the
 *  defensive had been off cooldown (deathOutcomeAnalysis.freeToPressMsBefore).
 *  See docs/prompt-version-history.md.
 */
/*
 * v513 (2026-11-09; pipeline batch B22, T08, fact12 D32 D33): an aura stripped
 *  in a dying unit's lethal-hit millisecond ends with the death; burst spans
 *  printed at or past the round's end are dropped (ruling R11). See
 *  docs/prompt-version-history.md.
 */
/*
 * v514 (2026-11-09; pipeline batch B23, T05, fact12 A6 B7 C19): a Havoc
 *  Metamorphosis press is dated at its own activation on both sides
 *  (metamorphosisPressActivationMs / castRowActivationMs), so one up before
 *  the round's deciding death is no [UNUSED]. See
 *  docs/prompt-version-history.md.
 */
/*
 * v515 (2026-11-09; pipeline batch B24, T26, GH #134): a friendly pet's kick
 *  is judged on the pet out at the cast start (its own control and casting
 *  locks, presence and raw LoS) and named as the pet's. See
 *  docs/prompt-version-history.md.
 */
/*
 * v516 (2026-11-09; pipeline batch B27, T31, ruling R13): ccReachAt (peel
 *  options, CC bookmarks, healer-offense reach) reads line of sight on the
 *  nearest raw position samples, as every other unit-to-unit LoS reader does.
 *  See docs/prompt-version-history.md.
 */
/*
 * v517 (2026-11-09; pipeline batch B28, T33, ruling R07 item 5): a split
 *  defensive's death-audit component rows name their school ("Cloak of
 *  Shadows (physical damage)"). See docs/prompt-version-history.md.
 */
/*
 * v518 (2026-11-09; pipeline batch B30: T28, T30 ruling R12): an enemy effect
 *  running past a Solo Shuffle round's end is cut there for every reader
 *  ([RES], burst spans) when no aura of its name outlives the end; the
 *  friendly-offensive tag stays for spent cooldowns only (scan unified). See
 *  docs/prompt-version-history.md.
 */
/*
 * v519 (2026-11-09; pipeline batch B31c, T16, fact12 D4 D17): Essence Break
 *  counts its own Cycle of Hatred dose; White Out reduces Frozen Orb per landed
 *  Ice Lance hit and per own Freezing stack shattered. See
 *  docs/prompt-version-history.md.
 */
/*
 * v520 (2026-11-09; pipeline batch B32, T17, GH #129.1): a DB2 percentage mana
 *  cost is a share of base mana (250,000), not of the reading's max, in the
 *  game's own float32 half-even arithmetic. See
 *  docs/prompt-version-history.md.
 */
/*
 * v521 (2026-11-09; pipeline batch B34b, T29, rulings R14 + R15): a press the
 *  game refused runs for no time (effect layer) but stays a press (intent
 *  layer): kill attempts keep it, missed-sync facts mark it "(refused: <MISS
 *  TYPE>; cooldown spent | not spent)" and gain priorPress. See
 *  docs/prompt-version-history.md.
 */
/*
 * v522 (2026-11-09; pipeline batch B33b, T18 + T35, GH #175): the 12.1
 *  class-set bonuses that move a duration or a cooldown are priced behind one
 *  gate (spec + pieces from COMBATANT_INFO) — Fury 2pc Recklessness,
 *  Marksmanship 2pc Explosive Shot, Feral 4pc Berserk, Protection 4pc Ravager,
 *  Augmentation 2pc Upheaval, Shadow 2pc Tentacle Slam, Devastation 4pc
 *  Causality. See docs/prompt-version-history.md.
 */
/*
 * v523 (2026-11-10; pipeline batch B35, T46 + T49 + T59): an interrupt's
 *  school lockout stops a pacify-only spell of its school (kick-eaten no
 *  longer lists Judgment / Blade of Justice under "a spell the lock does not
 *  stop"); the burst ledger no longer says "pressed" for a wall no press put
 *  up; the death audit prints one row for one press's two off-table auras.
 *  See docs/prompt-version-history.md.
 */
/*
 * v524 (2026-11-10; pipeline batch B36, T49 follow-up): no rendered change.
 *  v523's no-press reading re-read every enemy's defensive events once per
 *  burst; it now reads them once per ledger. See
 *  docs/prompt-version-history.md.
 */
/*
 * v525 (2026-11-10; pipeline batch B37, T39): no rendered change. The report
 *  render's per-row repeats are read once (offensive windows, aura-interval
 *  press seconds, pressure threshold). See docs/prompt-version-history.md.
 */
/*
 * v526 (2026-11-11; pipeline batch B38, GH #115 regen #7): the reference
 *  tables regenerated at 4882aca85 (v522's code) on the same corpora as regen
 *  #6. Reference numbers only; no candidate row added or removed on 605. See
 *  docs/prompt-version-history.md.
 */
/*
 * v527 (2026-11-11; pipeline batch B39, T72 + T47, ruling R19): a cast bar
 *  the next bar replaced with no row is a cancel (kick-eaten yourCancels /
 *  baitedKicks); five 45 s damage
 *  buttons with no use condition are major offensive cooldowns — Reaper's
 *  Mark, Odyn's Fury, Meteor, Goremaw's Bite, Mindgames. See
 *  docs/prompt-version-history.md.
 *
 * v528 (2026-11-12; pipeline batch B40, T38 + T52): the whole-second reach
 *  and healer-exposure sweeps read line of sight on raw samples (GH #206);
 *  a kick refused (IMMUNE / REFLECTED) while the target's cast bar was
 *  running no longer reads "hit nothing". See docs/prompt-version-history.md.
 *
 * v529 (2026-11-13; pipeline batch B41, T64 + T69 + T68): an immunity
 *  pressed in the miss row's own millisecond is named as the miss's cause;
 *  an aura on the kick victim changes the lockout length (Concentration
 *  Aura x0.799, Oppressing Roar x1.3), with one lock end for the kick-eaten
 *  text and the pressure window; the disarm DR family comes from DB2
 *  (Faerie Swarm, Sticky Tar Bomb join it). See
 *  docs/prompt-version-history.md.
 *
 * v530 (2026-11-13; pipeline batch B42, T48 + T36 + T79): talents that
 *  shorten an effect reach the duration model (Gift of the Celestials,
 *  Frost Conditioning, Circle of Life and Death, Veinripper, Chi Wave,
 *  Hatefury Rituals / Absolute Corruption). T36 (scan checks) and T79
 *  (dead-code removal) change no prompt text. See
 *  docs/prompt-version-history.md.
 *
 * v531 (2026-11-13; pipeline batch B43, T87 + T80 + T81): Song of Chi-Ji
 *  "can reach" is 15 yd, not the cast's 40 (ruling R26) — its entries leave
 *  exposure / kit / contested lines when the healer was beyond 16 yd. T80
 *  (desktop page switching) and T81 (shared whole-round readings, the
 *  first-paint gate locked at 3.9) change no prompt text. See
 *  docs/prompt-version-history.md.
 *
 * v532 (2026-11-13; pipeline batch B44, T43 + T44 + T37 + T42 + T60 + T78 +
 *  T58): [BURST WINDOW] answers are timed from the cast that produced the
 *  control; STAYED IN reads every movement root; one press logged under two
 *  miss types counts once in ENEMY CC KIT; a KILL ATTEMPTS line is named
 *  for a teammate-targeted opener (Power Infusion, Bloodlust / Heroism);
 *  the death mitigation audit knows the whole Power Word: Shield family; a
 *  player logged under two name forms carries the realm form. T58 is scan
 *  only. See docs/prompt-version-history.md.
 *
 * v533 (2026-11-13; pipeline batch B45, T85 + T86 + T90): four wide-only
 *  product defects (lines merged after the round end, a lost [IMMUNE] tag
 *  on an override-variant press, a cut Evoker hold charged a cooldown, a
 *  resync re-listing printed as a second `(no press)` use); the purge table
 *  registers the other Void Shield / Chi Cocoon forms; dated game rules are
 *  asked with the instant the log states. See
 *  docs/prompt-version-history.md.
 *
 * v534 (2026-11-13; pipeline batch B46, T65 + T89 + T51): the sync-window
 *  reader takes a press's observed end on the cooldown's key (Radiant Glory
 *  Avenging Wrath: 9 missed-sync-window windows gained on 605); Dragonrage's
 *  simultaneous Pyres are separate uses for Causality; Call of the
 *  Righteous shortens Avenging Wrath / Avenging Crusader; `N hits immune`
 *  counts the ally's pets and guardians. See
 *  docs/prompt-version-history.md.
 *
 * v535 (2026-11-13; pipeline batch B47, T72 attempt 2): a press-only
 *  offensive button (Meteor, Soul Fire — no effect aura, no official
 *  length) gets a span that reaches its own delivery
 *  (pressDeliveryEndSeconds, PRESS_DELIVERY_REACH_S = 5 s), so its burst
 *  window, totals and the kill-window facts include the hit. See
 *  docs/prompt-version-history.md.
 *
 * v536 (2026-11-13; pipeline batch B48, T69 attempt 2 + T96 + T74 + T92):
 *  a fractional kick lockout prints with one decimal on the [CONSEQ] line;
 *  a silence that ran its length no longer reads `ended at their death`;
 *  [ROT PRESSURE] counts DoTs whose ticks missed; a channel pressed under
 *  one id and carried by another (Lightning Lasso) occupies the caster.
 *  T96 is scan only. See docs/prompt-version-history.md.
 *
 * v537 (2026-11-13; pipeline batch B49, T93): no prompt text change — the
 *  pipeline numbers every batch. Desktop only: opening a match commits a
 *  frame first and fills the report in stages. See
 *  docs/prompt-version-history.md.
 *
 * v538 (2026-11-13; pipeline batch B52, T61): Ice Cold (the talent that
 *  replaces Ice Block) is a 70 % wall with its own verdict, named Ice Cold
 *  wherever its holder's row is named or classified (ruling R25). An
 *  unpressed Ice Cold makes no counterfactual claim and is not offered as
 *  a missed-cleanse self-removal. See docs/prompt-version-history.md.
 *
 * v539 (2026-11-13; pipeline batch B54, T77): a proc-length Ascendance
 *  aura (Deeply Rooted Elements, 6 s) is a [PROC] line, not a press — its
 *  cooldown is no longer spent and the kit line reads [UNUSED]; a press
 *  allowed while stealthed does not end a Prowl with no REMOVED row. See
 *  docs/prompt-version-history.md.
 *
 * v540 (2026-11-13; pipeline batch B55, T84): an Enveloping Mist applied
 *  inside the monk's Invoke Chi-Ji / Yu'lon window and left without a
 *  REMOVED row is cut at its length plus the window's 4 s, not the plain
 *  official length. See docs/prompt-version-history.md.
 *
 * v541 (2026-11-13; pipeline batch B56, T40): a [PRESS] line's `lasts Ns`
 *  covers the press's chained auras, not only the first (Chimaeral Sting
 *  3s -> 9s; Aspect of the Cheetah 12s). See
 *  docs/prompt-version-history.md.
 *
 * v542 (2026-11-13; pipeline batch B58, T41 + T91): an enemy effect still
 *  up when the analysed slice ends runs to its own end in [RES] (`Ns left`
 *  no longer counts down to the slice's end: Metamorphosis `3s left` ->
 *  `24s left`); a burst window's damage rate is taken over the seconds the
 *  log shows, so a window cut by the slice's end no longer reads a low
 *  burst label. See docs/prompt-version-history.md.
 *
 * v543 (2026-11-13; pipeline batch B59, T55): a kit line's cooldown range
 *  `[lo-hi s]` takes its low end from the return the cooldown model gives
 *  the press (talent and event reductions), so it no longer sits above a
 *  logged re-press. See docs/prompt-version-history.md.
 *
 * v544 (2026-11-13; pipeline batch B60, T75): no prompt text change — the
 *  pipeline numbers every batch. Check tooling only (gate and scan
 *  residues of GH #167 / #177 / #141 / #160). See
 *  docs/prompt-version-history.md.
 *
 * v545 (2026-11-13; pipeline batch B61, T94): no prompt text change — the
 *  pipeline numbers every batch. Three scan checks read the producer's
 *  own span; the burst ledger entry carries its overlap span as data. See
 *  docs/prompt-version-history.md.
 *
 * v546 (2026-11-13; pipeline batch B63, T88): a new fact line for the
 *  recording healer, `[YOU] [NO HEAL CAST]` — a stretch of 3 s or more
 *  before a teammate's first death with no heal pressed although nothing
 *  the log shows stopped them, printed only when that teammate lost HP
 *  across it; never a candidate. See docs/prompt-version-history.md.
 *
 * v547 (2026-11-13; pipeline batch B64, T76): talent-changed buff
 *  lengths — Avatar under Capacitance grows 2 s per Thunder Blast, Void
 *  Shield runs 20 s under Eternal Barrier, Stormstream Totem is split by
 *  its two totem talents — and every reader that knows an effect's
 *  application instant prices it from that application
 *  (buffDurationOfApplication), the enemy timeline and [RES] included.
 *  See docs/prompt-version-history.md.
 *
 * v548 (2026-11-14; pipeline batch B65, T100): the owner's "could
 *  press" in HEALER OFFENSE ([SLACK] / [CONTESTED]) and in the
 *  `cheaper available:` note reads the shared cannot-cast predicate
 *  (silences and kick lockouts per school, not hard CC alone).
 *  See docs/prompt-version-history.md.
 *
 * v549 (2026-11-15; pipeline batch B66, T101): a control or silence
 *  whose REMOVED is part of the unit's death strip runs to the death
 *  in the cannot-cast / press-blocked intervals, so KILL SEQUENCE no
 *  longer prints `free to press it for the last 0.1s before the death`
 *  for a stun held to the death. See docs/prompt-version-history.md.
 *
 * v550 (2026-11-15; pipeline batch B67, T122): an effect a press puts
 *  on another player while the press's own aura is still up on the
 *  caster belongs to that press's span (Breath of Eons' Temporal Wound
 *  lands 2.0 s after the cast), so the burst ledger no longer ends
 *  that burst at the flight's start. See docs/prompt-version-history.md.
 *
 * v551 (2026-11-15; pipeline batch B68, T109): cd-hoarded
 *  crisisUnitSaved no longer lists a self-cast Master's Call (root /
 *  snare removal, no damage reduction) as a self-save (user ruling
 *  2026-11-14). See docs/prompt-version-history.md.
 *
 * v552 (2026-11-15; pipeline batch B69, T123): [BURST ANSWERED]
 *  credits an answer for a unit only when its effect is on that unit
 *  — a Rallying Cry whose aura missed the pressured unit and another
 *  unit's self-only heal (Frenzied Regeneration) no longer count.
 *  See docs/prompt-version-history.md.
 *
 * v553 (2026-11-15; pipeline batch B71, T102): [RES] cc: lists every
 *  active kick lockout on a unit (each locks its own school), and a
 *  root / disarm names the longest holder, as hard CC already did.
 *  See docs/prompt-version-history.md.
 *
 * v554 (2026-11-15; pipeline batch B72, T108): a `vision obscured`
 *  refusal names its cause from the fight (an enemy's Burrow, or a
 *  Smoke Bomb actually cast), not a fixed Smoke Bomb; with no cause
 *  found it prints the client reason alone.
 *  See docs/prompt-version-history.md.
 *
 * v555 (2026-11-15; pipeline batch B73, T126): a unit whose PvP
 *  trinket slot holds Adaptation has nothing to press, so KILL
 *  ATTEMPTS and [CONTESTED] no longer say `trinket up` / `trinket
 *  available` for it; they use the `no pressable PvP trinket` wording.
 *  See docs/prompt-version-history.md.
 *
 * v556 (2026-11-15; pipeline batch B74, T105): KILL ATTEMPTS no
 *  longer names as `softer target then` an enemy that is inside a full
 *  immunity to every school (Divine Shield, Ice Block) at the attempt's
 *  start. See docs/prompt-version-history.md.
 *
 * v557 (2026-11-15; pipeline batch B75, T110): a hard control on the
 *  enemy healer with no DR family (Sin and Punishment, the horror on
 *  whoever dispels Vampiric Touch) is a lock for the facts that state
 *  which lock a cooldown entered and for the kill window's healer-lock
 *  clause; it opens no missed-sync-window (user ruling 2026-11-14).
 *  See docs/prompt-version-history.md.
 *
 * v558 (2026-11-16; pipeline batch B70, T98 + T103): a talent
 *  copy of a wall and the press that refreshes it are told apart in
 *  the burst ledger and the cooldown ledger (a copy on the caster's own
 *  pet is no press); [BUFF FADED] early-end slack 0.2 s, every channel
 *  with haste, a spent one-stack buff reads `used up`.
 *  See docs/prompt-version-history.md.
 *
 * v559 (2026-11-16; pipeline batch B77, T104 + T129): a KILL ATTEMPTS
 *  line named for a self-buff no longer reads `(cast into U)`, and its
 *  bracket opens at the press it is named for; a death-setup chain
 *  entry and a cd-hoarded ownerCc block end at the round end.
 *  See docs/prompt-version-history.md.
 *
 * v560 (2026-11-16; pipeline batch B78, T99): `pressed during it`
 *  reads the cooldown ledger's press identity, so a triggered
 *  sub-spell's refused row is no press; a refused second stage of the
 *  same button (Stasis release, Alter Time return) is one and carries a
 *  /cancelaura note (user ruling R45).
 *  See docs/prompt-version-history.md.
 *
 * v561 (2026-11-16; pipeline batch B79, T112): a [CC AVOIDED?] line
 *  resting on the log's failed-control row is stamped at that row, and
 *  `recast landed +N.Ns` is measured from the line's own stamp.
 *  See docs/prompt-version-history.md.
 *
 * v562 (2026-11-16; pipeline batch B80, T118): a root a teammate's
 *  Blessing of Freedom / Tiger's Lust removed is not a missed cleanse.
 *  See docs/prompt-version-history.md.
 *
 * v563 (2026-11-16; pipeline batch B83, T121): only a healer spec's
 *  press of a healing amplifier gets the [HEALING] block (user ruling
 *  R46); a Shadow Priest's Power Infusion keeps its [YOU] [CD] line.
 *  See docs/prompt-version-history.md.
 *
 * v564 (2026-11-16; pipeline batch B85, T127): a kill window's
 *  `defenseless` span stops at a pressed absorb shield whose caster is
 *  on the other side; a shield the target stole still does not count.
 *  See docs/prompt-version-history.md.
 *
 * v565 (2026-11-16; pipeline batch B86, T125): Cascading Horrors is a
 *  control with no DR family (user ruling R48): it gets [CC ON TEAM] /
 *  [CC ON ENEMY] lines and never a DR tier.
 *  See docs/prompt-version-history.md.
 *
 * v566 (2026-11-16; pipeline batch B87, T106 + T114 + T124): Feign
 *  Death is a defensive (user ruling R40); the burst ledger's `pressed
 *  Zs after the burst opened` reads the wall's press, and a press before
 *  the burst reads `pressed Zs before the burst opened`; Anti-Magic
 *  Zone's source-less aura is keyed to its cast; a physical cast into a
 *  magic-only wall is not listed.
 *  See docs/prompt-version-history.md.
 *
 * v567 (2026-11-16; pipeline batch B88, T117): a [REJECTED] run is
 *  no longer cut by one refusal of the same spell for another reason,
 *  so its `xN` counts every press of the run; a run takes only the
 *  round's own presses.
 *  See docs/prompt-version-history.md.
 *
 * v568 (2026-11-16; pipeline batch B89, T107): a spell a friendly
 *  Death Knight casts through Dark Simulacrum gets a press line (user
 *  ruling R41).
 *  See docs/prompt-version-history.md.
 *
 * v569 (2026-11-16; pipeline batch B90, T111): a cooldown a spec
 *  passive scales by haste prints no exact return (user ruling R47):
 *  [PRESS] says the cooldown shortens with haste, [RES] and a kill
 *  window's `back inside` print an upper bound.
 *  See docs/prompt-version-history.md.
 *
 * v570 (2026-11-16; pipeline batch B92, T119): a passive or
 *  side-effect part of a [MINOR DISPELS] line gets its own line at its
 *  own first removal (user ruling R49); only a deliberate part counts as
 *  stating a press.
 *  See docs/prompt-version-history.md.
 *
 * v571 (2026-11-17; pipeline batch B93, T120): an enemy control that
 *  failed on a friendly with any miss type (not only IMMUNE) gets its
 *  [CC AVOIDED?] line; a reflected spell is left to its [REFLECTED] line.
 *  See docs/prompt-version-history.md.
 *
 * v572 (2026-11-17; pipeline batch B95, T128 + T116): [HEALER EXPOSURE]
 *  drops a control the healer's up CC-avoidance aura stops; a kick-eaten
 *  menu row names a pet kicker through its owner.
 *  See docs/prompt-version-history.md.
 *
 * v573 (2026-11-17; pipeline batch B96, T130): [MINOR DISPELS] files a
 *  dispel row with an unresolved source as a press when that source casts
 *  the spell in the round; a removal's press is a cast inside the match
 *  window, not any older cast.
 *  See docs/prompt-version-history.md.
 *
 * v574 (2026-11-17; pipeline batch B101, T113): an unseen-end stealth-kind
 *  immunity (Mass Invisibility, Vanish, Burrow) is over at its holder's own
 *  action for every reader; an [ENEMY DEF] line whose holder acted before
 *  the cutting hit prints `end not logged`.
 *  See docs/prompt-version-history.md.
 *
 * v575 (2026-11-18; pipeline batch B102, T131): no prompt change. The
 *  retired-signal code (attempt-into-trinket, teammate-crisis, unsynced-
 *  burst, cd-spent-idle) is deleted; missed-purge stays.
 *  See docs/prompt-version-history.md.
 *
 * v576 (2026-11-18; pipeline batch B103, T132): no prompt change on the
 *  605. Divine Hammer carries a hand exception: it cannot be parried,
 *  whatever DB2's parryable flag says.
 *  See docs/prompt-version-history.md.
 *
 * v577 (2026-11-18; pipeline batch B104, T202): no prompt change. The
 *  kill-attempt self-buff predicate is shared with the fact2Scan anchor
 *  check.
 *  See docs/prompt-version-history.md.
 *
 * v578 (2026-11-18; pipeline batch B105, T203): no prompt change.
 *  capture.sha256 hashes each context by its path relative to the archive
 *  root, so two machines agree.
 *  See docs/prompt-version-history.md.
 *
 * v579 (2026-11-18; pipeline batch B106, T168): a control broken by a hit
 *  that was fully absorbed names the unit that hit, not the control's
 *  holder.
 *  See docs/prompt-version-history.md.
 *
 * v580 (2026-11-18; pipeline batch B107, T197): no prompt change. The
 *  desktop death card's cheaper-defensive hint names only an alternative
 *  the victim could press in the lethal window.
 *  See docs/prompt-version-history.md.
 *
 * v581 (2026-11-18; pipeline batch B108, T198): no prompt change. An E2E
 *  run writes main.log inside its temporary userData.
 *  See docs/prompt-version-history.md.
 *
 * v582 (2026-11-18; pipeline batch B109, T220): no prompt change. The
 *  built app's two background workers start again (their entry paths
 *  resolve from out/main/chunks/).
 *  See docs/prompt-version-history.md.
 *
 * v583 (2026-11-18; pipeline batch B110, T199): no prompt change. The
 *  staged report marks a source complete only when every whole-match derive
 *  is in.
 *  See docs/prompt-version-history.md.
 *
 * v584 (2026-11-18; pipeline batch B111, T133): [KILL WINDOW] /
 *  [VULNERABLE] lines name a cooldown that came back and was pressed inside
 *  one rendered second as `back inside`.
 *  See docs/prompt-version-history.md.
 *
 * v585 (2026-11-18; pipeline batch B112, T134): an aura a talent triggers
 *  without a cast row (Frenzied Regeneration through Well-Honed Instincts)
 *  is no longer read as a press; [ENEMY DEF] says `[no press logged]` and
 *  [PROC] lines say `(no press)`.
 *  See docs/prompt-version-history.md.
 *
 * v586 (2026-11-18; pipeline batch B113, T170): [ROOT] reads the rooted
 *  unit's own landed casts as proof of reach, and a rooted healer's reach
 *  is the spec's own healing range, not a fixed 40 yd.
 *  See docs/prompt-version-history.md.
 *
 * v587 (2026-11-18; pipeline batch B114, T136): an Outlaw Rogue's Restless
 *  Blades cooldown recovery reads the talents that change a finisher's
 *  spent points (Supercharger, Forced Induction, Coup de Grace, Dragon-Bone
 *  Dice).
 *  See docs/prompt-version-history.md.
 *
 * v588 (2026-11-18; pipeline batch B116, T138): 12.0 tier-set bonuses
 *  still worn in 12.1 logs are read for three sets (Evoker 1981, Rogue
 *  1987, Warrior 1990): Preservation 2-piece Verdant Embrace -2 s, Fury
 *  4-piece Odyn's Fury -1.25 s per Rampage.
 *  See docs/prompt-version-history.md.
 *
 * v589 (2026-11-18; pipeline batch B117, T173): [HEALER EXPOSURE] no
 *  longer lists a window that starts after the healer is already dead.
 *  See docs/prompt-version-history.md.
 *
 * v590 (2026-11-18; pipeline batch B118, T137): Devastation's Slipstream
 *  (Deep Breath / Breath of Eons resets a Hover charge) is modelled in
 *  Hover's cooldown.
 *  See docs/prompt-version-history.md.
 *
 * v591 (2026-11-18; pipeline batch B119, T150): an own offensive
 *  cooldown's span follows a re-application past half its official duration
 *  when the log never ended the earlier one.
 *  See docs/prompt-version-history.md.
 *
 * v592 (2026-11-18; pipeline batch B120, T171): external-unused needs 1.5
 *  s of continuous free, ready and in-reach time; out-of-reach spans mask
 *  the gap like control and unready time.
 *  See docs/prompt-version-history.md.
 *
 * v593 (2026-11-18; pipeline batch B121, T146): a silence that logs no
 *  aura but is proven by the owner's refused presses counts as cannot-cast
 *  time in [INACTIVITY] (recorder's own rounds).
 *  See docs/prompt-version-history.md.
 *
 * v594 (2026-11-18; pipeline batch B122, T139): one whole-second floor for
 *  a cooldown's return second across [RES], [PRESS], POSITIONING, kick,
 *  purge, healer-exposure and kill-attempt lines (no output change on the
 *  605).
 *  See docs/prompt-version-history.md.
 *
 * v595 (2026-11-18; pipeline batch B123, T152): Shadowy Apparition
 *  (341263, the talent's trigger row) is a passive proc, not a press.
 *  See docs/prompt-version-history.md.
 *
 * v596 (2026-11-18; pipeline batch B125, T156): a Spellwarden DK's Anti-
 *  Magic Shell (410358) joins the kill-window major defensives: named in
 *  the burst ledger when up, and in hand it is not defenseless.
 *  See docs/prompt-version-history.md.
 *
 * v597 (2026-11-18; pipeline batch B126, T196): a kick refused at a
 *  running cast reads 目标免疫打断 / 被目标反射 in the desktop report, not 落空 (desktop
 *  wording; prompt text unchanged).
 *  See docs/prompt-version-history.md.
 *
 * v598 (2026-11-18; pipeline batch B127, T153): a healer's racial
 *  offensive (Blood Fury / Berserking / Ancestral Call) is not an offensive
 *  cooldown on either side (A16, R55); a Holy Paladin's Avenging Wrath
 *  alone no longer sets [friendly offensive CD active] (round 13 P7).
 *  See docs/prompt-version-history.md.
 *
 * v599 (2026-11-18; pipeline batch B124, T140): an enemy `(no press)`
 *  effect whose end the log does not show prints `(≤Ns left)` from its
 *  official end, an upper bound, not an exact time left.
 *  See docs/prompt-version-history.md.
 *
 * v600 (2026-11-18; pipeline batch B128, T155): Divine Resonance, the aura
 *  a Retribution paladin's Divine Toll runs on, counts as that offensive
 *  cooldown running, on both sides.
 *  See docs/prompt-version-history.md.
 *
 * v601 (2026-11-18; pipeline batch B129, T147): a cooldown the game lets
 *  you press while stunned is no longer called unpressable during a stun.
 *  See docs/prompt-version-history.md.
 *
 * v602 (2026-11-18; pipeline batch B130, T175): no prompt change; the
 *  healer-exposure cover scan reads the window's exact instant (GH #221).
 *  See docs/prompt-version-history.md.
 *
 * v603 (2026-11-18; pipeline batch B131, T148): a recorder's cast bar with
 *  no end row ends when an on-GCD press goes out, and counts as a cancel.
 *  See docs/prompt-version-history.md.
 *
 * v604 (2026-11-18; pipeline batch B132, T216): a press whose own aura
 *  already landed on the target is no longer tagged as pressed into an
 *  immunity that came up after it.
 *  See docs/prompt-version-history.md.
 *
 * v605 (2026-11-18; pipeline batch B133, T143): a press with a cooldown of
 *  30 s or more keeps its own [PRESS] line when a [MINOR DISPELS] part also
 *  names it.
 *  See docs/prompt-version-history.md.
 *
 * v606 (2026-11-18; pipeline batch B134, T135): three DB2-named cooldown
 *  reductions join the cooldown model: Ranger's Finesse (Aspect of the
 *  Turtle), Healing Hands (Lay on Hands, an up-to range), Glaciate (Ray of
 *  Frost).
 *  See docs/prompt-version-history.md.
 *
 * v607 (2026-11-18; pipeline batch B135, T200): documents stored before
 *  the parser kept statedStartTime get it from raw.txt's opening lines when
 *  opened (desktop; no prompt change).
 *  See docs/prompt-version-history.md.
 *
 * v608 (2026-11-18; pipeline batch B136, T142): an aura the log never
 *  removes before the round ends no longer gets an estimated expiry line.
 *  See docs/prompt-version-history.md.
 *
 * v609 (2026-11-18; pipeline batch B137, T201): performance only
 *  (candidates and context build about half the time); output byte-
 *  identical.
 *  See docs/prompt-version-history.md.
 *
 * v610 (2026-11-18; pipeline batch B138, T154): Champion's Spear (376079)
 *  is an offensive cooldown on both sides (ruling A8).
 *  See docs/prompt-version-history.md.
 *
 * v611 (2026-11-18; pipeline batch B139, T205): check-only (listGap and
 *  troughFactScan residues re-read); prompts unchanged.
 *  See docs/prompt-version-history.md.
 *
 * v612 (2026-11-18; pipeline batch B140, T174): [HEALER EXPOSURE] `already
 *  in <control> until m:ss` names the latest-ending of overlapping
 *  controls.
 *  See docs/prompt-version-history.md.
 *
 * v613 (2026-11-18; pipeline batch B141, T204): check-only (offListPress /
 *  t40 / t41 / buffDurationScan read one round end; a pet's press is read
 *  on the pet); prompts unchanged.
 *  See docs/prompt-version-history.md.
 *
 * v614 (2026-11-18; pipeline batch B142, T141): a [PRESS] line's `lasts
 *  Ns` says what the log shows ended the effect early on its one holder
 *  (dispelled / broken / stolen at m:ss).
 *  See docs/prompt-version-history.md.
 *
 * v615 (2026-11-18; pipeline batch B143, T206): check-only
 *  (castDamageIdSplit / hotPressHp read the producer's selection through an
 *  output-neutral trace callback); prompts unchanged.
 *  See docs/prompt-version-history.md.
 *
 * v616 (2026-11-18; pipeline batch B144, T221): check-only
 *  (checkFindingsCountFollowsMenu rebuilds the findings prompt instead of
 *  reading a line by position); prompts unchanged.
 *  See docs/prompt-version-history.md.
 *
 * v617 (2026-11-18; pipeline batch B145, T207): check-only (KITED lines
 *  held to their measured enemy through the producer's burst windows);
 *  prompts unchanged.
 *  See docs/prompt-version-history.md.
 *
 * v618 (2026-11-18; pipeline batch B146, T157): Greater Invisibility is no
 *  wall: [ENEMY DEF] reads `(invisible, …)`, no 60 %, kill windows / burst
 *  ledger / death audit / stacked defensives do not count it; our-side
 *  readiness and press readers keep it.
 *  See docs/prompt-version-history.md.
 *
 * v619 (2026-11-18; pipeline batch B147, T208): check / tooling only
 *  (talent detail, family diff across shard layouts, run.ts --only,
 *  mitigation-status keys asserted); prompts unchanged.
 *  See docs/prompt-version-history.md.
 *
 * v620 (2026-11-18; pipeline batch B148, T169): a control ended by a named
 *  kick on its caster ~65 ms before the REMOVED says so; a trinket used
 *  after the control had already expired is not a break.
 *  See docs/prompt-version-history.md.
 *
 * v621 (2026-11-18; pipeline batch B149, T212): a pressed Metamorphosis
 *  whose end the log does not record lasts through the form-only spells
 *  cast after it (Annihilation / Death Sweep, in-form Eye Beam), bounded by
 *  the next application or the round end.
 *  See docs/prompt-version-history.md.
 *
 * v622 (2026-11-18; pipeline batch B150, T176): a silence that failed to
 *  land with a logged MISS (or any failed type other than IMMUNE / REFLECT
 *  / RESIST) gets its [CC NOT LANDED] line instead of a plain [PRESS].
 *  See docs/prompt-version-history.md.
 *
 * v623 (2026-11-19; pipeline batch B151, T210): records from GH #218
 *  (predicate-index rows, a Holy Priest reach id that is never cast,
 *  evidence notes); prompts unchanged.
 *  See docs/prompt-version-history.md.
 *
 * v624 (2026-11-19; pipeline batch B152, T211): the DR map's dead Sin and
 *  Punishment id is removed (87204 does not diminish) and its hand layer is
 *  registered; prompts unchanged.
 *  See docs/prompt-version-history.md.
 *
 * v625 (2026-11-19; pipeline batch B153, T209): the mitigation scan reads
 *  each hit against its own spell's baseline; no product change.
 *  See docs/prompt-version-history.md.
 *
 * v626 (2026-11-19; pipeline batch B154, T183): a burst window's trough
 *  reads on past the window's own end while one of its cooldowns runs (at
 *  most 10 s, never into the next window) and says `(read to m:ss)` when
 *  the low it prints lies past that end.
 *  See docs/prompt-version-history.md.
 *
 * v627 (2026-11-19; pipeline batch B155, T180): a slow-defensive-response
 *  window is no longer answered by a press that cannot answer the pressured
 *  teammate - an external aimed at another teammate, a healing CD that
 *  healed others, a control that did not land, another teammate's self-only
 *  healing CD, an interrupt that interrupted nothing - and the legend says
 *  so.
 *  See docs/prompt-version-history.md.
 *
 * v628 (2026-11-19; pipeline batch B156, T213): Aura Mastery pressed under
 *  Concentration Aura reads as the 8 s silence / interrupt immunity and is
 *  no wall for any reader (the [ENEMY DEF] line, our press lines and kit
 *  entry, the defenseless cut, the kill-window tier, the death audit, cd-
 *  hoarded's ready tools, the `cheaper available:` / `(Unused: ...)` /
 *  [DEFENSIVE AVAILABLE] names); an immunity press carries no `cheaper
 *  available:` note; a press later switched to Devotion Aura keeps its
 *  immunity reading and its wall counts from the switch.
 *  See docs/prompt-version-history.md.
 *
 * v629 (2026-11-19; pipeline batch B157, T158): at a death the [RES] enemy
 *  list reads a cooldown's effect auras by id as well as its own aura - a
 *  differently named effect aura keeps the entry only when it is already on
 *  a player at the death (Predator's Wake, whose DoT the log names The
 *  Hunt, no longer vanishes while it ticks).
 *  See docs/prompt-version-history.md.
 *
 * v630 (2026-11-19; pipeline batch B158, T172): a control's `, LoS
 *  blocked` label is printed only where both line-of-sight readings are
 *  blocked, the death trace's `had <external> available` leaves a teammate
 *  out where either reading is blocked, and a control whose own directed
 *  cast landed on its holder carries no label.
 *  See docs/prompt-version-history.md.
 *
 * v631 (2026-11-19; pipeline batch B159, T178): a reflected control that
 *  its [REFLECTED] line states prints no second `[CC AVOIDED?] ... logged
 *  REFLECT` line.
 *  See docs/prompt-version-history.md.
 *
 * v632 (2026-11-19; pipeline batch B160, T179): the ENEMY CC KIT line
 *  prints whenever its unit has a threat, a landed or an aimed control, not
 *  only in a round with a burst-window threat.
 *  See docs/prompt-version-history.md.
 *
 * v633 (2026-11-19; pipeline batch B161, T177): no line changes - the
 *  control-aura scan now asks DB2 what a spell's aura itself does (a new
 *  generated column, ctrlAura), not its mechanic label.
 *  See docs/prompt-version-history.md.
 *
 * v634 (2026-11-19; pipeline batch B162, T214): an Elusiveness rogue's
 *  Feint now prints a fact line in [ENEMY DEF], `Feint (20%, 6.0s)`, which
 *  is not a wall; Evasion reads `Evasion (dodge, 20% all damage)` instead
 *  of `(dodge)`.
 *  See docs/prompt-version-history.md.
 *
 * v635 (2026-11-19; pipeline batch B163, T181): the unit's own Alter Time
 *  (press or return) or Mass Invisibility now answers its burst window and
 *  its own crisis, so slow-defensive-response and cd-hoarded no longer
 *  stand over it; a teammate's does not; the [BURST ANSWERED] line never
 *  names such a self-save.
 *  See docs/prompt-version-history.md.
 *
 * v636 (2026-11-19; pipeline batch B164, T165): An Icebound Fortitude or
 *  Lichborne that breaks the attempt's stun files the kill attempt as
 *  `FAILED: broke out (<spell>)`, as the legend orders, not as `popped
 *  <spell>`; like every break, it names an immunity beside it but not an
 *  external (naming externals beside a break is T235).
 *  See docs/prompt-version-history.md.
 *
 * v637 (2026-11-19; pipeline batch B166, T226): No line changes: Frenzied
 *  Regeneration, a druid's self-only heal, no longer answers a teammate's
 *  burst window; on the 605 one window turns unanswered and no row prints
 *  for it.
 *  See docs/prompt-version-history.md.
 *
 * v638 (2026-11-20; pipeline batch B167, T160): An absorb whose aura sits
 *  on the ATTACKER (Mindgames, Sanctuary, Blessed Hammer) is no longer
 *  counted in what the unit it hit took: kill-window and kill-attempt
 *  damage figures, [DMG SPIKE] amounts and `(N absorbed)`, `Top sources`
 *  absorbed, `during it` absorbed and `your damage ... absorbed` drop by
 *  those rows; where a line says where damage was SENT (team focus %,
 *  target ranking, Off-target share) the eaten hit still counts.
 *  See docs/prompt-version-history.md.
 *
 * v639 (2026-11-20; pipeline batch B168, T232): No change to the page: the
 *  gates read a [BURST ANSWERED] line whose answer is a multi-word spell
 *  name (Lay on Hands) correctly.
 *  See docs/prompt-version-history.md.
 *
 * v640 (2026-11-20; pipeline batch B169, T222): A hunter's Feign Death
 *  (and a Renewing Blaze that logs no cast) now counts as the hunter's
 *  answer to a burst on them: a 'slow defensive response' row no longer
 *  appears for a window they answered that way. The `[BURST ANSWERED]`
 *  lines do not change -- a self-only save is never named there.
 *  See docs/prompt-version-history.md.
 *
 * v641 (2026-11-20; pipeline batch B170, T163): When a teammate's external
 *  defensive on a target ends, that target's 'defenseless' span now starts
 *  when the log shows the aura ending, not up to a second earlier at its
 *  summed duration. [KILL WINDOW] / [VULNERABLE] spans after an external
 *  start up to 1 s later; a 5-second span can fall under the minimum and
 *  disappear. The enemy healer's DR word and the owner's ready-CC list on
 *  those lines are read at the printed first second, not at the span's raw
 *  start.
 *  See docs/prompt-version-history.md.
 *
 * v642 (2026-11-20; pipeline batch B171, T224): Another unit's self-only
 *  save (a Divine Protection, a Feign Death, a Bear Form) no longer counts
 *  as the answer to a burst on a teammate: a 'slow defensive response' row
 *  now appears for a window that only such a save 'answered' (user ruling
 *  R81; a team healing wall and a Mass Invisibility that reached the
 *  pressured unit still do, R93 / R97).
 *  See docs/prompt-version-history.md.
 *
 * v643 (2026-11-20; pipeline batch B172, T223): A teammate's redistributed
 *  damage (moved health) no longer counts as damage a unit took: a burst
 *  window's damage, its slice average and its pressured-unit pick, the
 *  bounded segments' per-second damage, the 'under fire' reading and the
 *  healing-gap pressure check all leave it out through one shared predicate
 *  (user ruling R91).
 *  See docs/prompt-version-history.md.
 *
 * v644 (2026-11-20; pipeline batch B173, T228): A burst window's
 *  pressured-unit pick stops at the round's end, like the window's damage
 *  total and average (a Solo Shuffle round keeps the rows after its
 *  deciding death).
 *  See docs/prompt-version-history.md.
 *
 * v645 (2026-11-20; pipeline batch B174, T231): Four more readers of what
 *  a unit took leave a teammate's moved health out: the cleanse penalty
 *  sums behind a backlash dispel's damage trend, the already-up external
 *  account, the Time Dilation counterfactual and an offline probe.
 *  See docs/prompt-version-history.md.
 *
 * v646 (2026-11-20; pipeline batch B175, T234): Burst segments stop
 *  reading damage at the round's end; a burst window cut short because the
 *  pressured teammate died in it is now judged when the death came at least
 *  3 s after the opener (user ruling R103), so a 'slow defensive response'
 *  row can appear for it.
 *  See docs/prompt-version-history.md.
 *
 * v647 (2026-11-21; pipeline batch B176, T187): The `cheaper available`
 *  note on a [YOU] [CD] press no longer offers an alternative the owner
 *  could not press under the control they were in: under a fear or a
 *  disorient each alternative is judged by the game's own 'usable while
 *  feared / confused' flag, and an incapacitate (polymorph, sap, sleep,
 *  paralysis and the like) lets none through.
 *  See docs/prompt-version-history.md.
 *
 * v648 (2026-11-21; pipeline batch B177, T185): An enemy cooldown the
 *  timeline already marks `(no press)` (seen only as an aura, never pressed
 *  in the log) now carries that mark on the burst-answer lines and the
 *  slow-defensive-response facts too, so the coach is not told the enemy
 *  pressed it.
 *  See docs/prompt-version-history.md.
 *
 * v649 (2026-11-21; pipeline batch B178, T186): No change to the page on
 *  the 605: a `(no press)` mark is no longer printed for a cooldown whose
 *  press row sits right beside it in the log (seen only in an audited log
 *  outside the corpus).
 *  See docs/prompt-version-history.md.
 *
 * v650 (2026-11-21; pipeline batch B179, T233): No change to the page on
 *  the 605: three more readers (an unused-external note, the double-wall
 *  overlap, the desktop's cheaper-defensive list at a death) now share the
 *  'Aura Mastery switched to its no-wall form' predicate.
 *  See docs/prompt-version-history.md.
 *
 * v651 (2026-11-21; pipeline batch B180, T184): A standing totem's control
 *  (Earthgrab) now counts as an answer to a burst it rooted an attacker in,
 *  credited at the time it was dropped or last moved; an earlier-landing
 *  answer keeps the credit.
 *  See docs/prompt-version-history.md.
 *
 * v652 (2026-11-21; pipeline batch B181, T182): A hunter's Master's Call
 *  cast on themselves no longer counts as a save or a burst answer (it
 *  removes roots and slows, it reduces no damage): kill-attempt failure
 *  reasons and burst credit lines stop naming it, and a crisis where it was
 *  the only 'answer' can now show held defensives (user ruling,
 *  2026-11-14).
 *  See docs/prompt-version-history.md.
 *
 * v653 (2026-11-21; pipeline batch B182, T164): A teammate's pressed
 *  absorb shield that soaked a hit for a single millisecond now splits the
 *  'defenseless' span it interrupted, as a longer shield does (user ruling
 *  R99).
 *  See docs/prompt-version-history.md.
 *
 * v654 (2026-11-21; pipeline batch B183, T238): A held-defensive (cd-
 *  hoarded) fact no longer names a destination for a defensive that cannot
 *  be given to anyone else: `Survival of the Fittest -> <enemy>` read as if
 *  given to the enemy (the cast row's destination is the caster's current
 *  target).
 *  See docs/prompt-version-history.md.
 *
 * v655 (2026-11-21; pipeline batch B184, T167): When your crowd control is
 *  on cooldown at the start of a kill window but comes back inside it, the
 *  kill-window line now says when: `your CC on cooldown (back inside:
 *  Hammer of Justice 2:02)` (user ruling R21, the teammate half's form).
 *  See docs/prompt-version-history.md.
 *
 * v656 (2026-11-21; pipeline batch B185, T217): When two players put the
 *  same buff on an enemy in the same second, the missed-purge note
 *  `unpurged for Ns` now attaches to the application that started the
 *  window, not the other one.
 *  See docs/prompt-version-history.md.
 *
 * v657 (2026-11-21; pipeline batch B186, T218): A Counterstrike Totem's
 *  hits are now named as a totem's (`'s totem — Counterstrike`), not a
 *  guardian's.
 *  See docs/prompt-version-history.md.
 *
 * v658 (2026-11-21; pipeline batch B187, T191): A Spellsteal's delayed
 *  second theft (the debuff it leaves ending and stealing again four
 *  seconds later) is no longer read as a press of its own: it counts as
 *  passive, and a missed-purge line no longer names the buff that delayed
 *  theft took as the press's choice.
 *  See docs/prompt-version-history.md.
 *
 * v659 (2026-11-21; pipeline batch B188, T215): A Spellsteal that keeps
 *  stealing while channelled (Kleptomania) is now credited to the press
 *  that started the channel: the minor-dispels line lists each press and
 *  what it took, instead of 'side effect' and 'passive' counts.
 *  See docs/prompt-version-history.md.
 *
 * v660 (2026-11-21; pipeline batch B189, T219): An aura broken by damage
 *  is now classified by the aura type the log records; a debuff no longer
 *  counts among an enemy's purgeable buffs, so some `N purgeable buffs`
 *  counts drop by one.
 *  See docs/prompt-version-history.md.
 *
 * v661 (2026-11-21; pipeline batch B190, T195): No change to the page
 *  (scan-only batch): the cooldown-recast scan splits flags by source and
 *  labels free-recast anchors by role.
 *  See docs/prompt-version-history.md.
 *
 * v662 (2026-11-21; pipeline batch B191, T162): No change to the page on
 *  the 605: an own absorb shield pressed before the log starts and re-
 *  stated by a resync batch now counts as pressed when its holder presses
 *  it again later in the round.
 *  See docs/prompt-version-history.md.
 *
 * v663 (2026-11-24; GH #115 regen #8): The reference tables are
 *  regenerated at code 42e5c4d6, after the third and fourth pipeline waves.
 *  Printed reference rates move (burst-window, sync-window, backlash, kick
 *  and recast tables, the reference vectors), and the slow-defensive-
 *  response contrast door now reads the new burst-window cells: on the 605,
 *  11 such rows appear and 22 go (view files), among them 7 of the 8 rows
 *  led by Champion's Spear that had passed only on the bracket-wide
 *  fallback. The cd-hoarded reference count reads 16,063.
 *  See docs/prompt-version-history.md.
 *
 * v664 (2026-11-24; pipeline batch B193, T261): A control debuff that a
 *  Greater Invisibility holder's own press put on its target, logged in the
 *  same millisecond just below the invisibility's APPLIED, is no longer
 *  read as the mage's next action ending the invisibility: the kill
 *  window's stealth split applies again (wide: one round, 0c2f3878 r2,
 *  among the 391 of 727 wide archives screened; the 605: no change).
 *  See docs/prompt-version-history.md.
 *
 * v665 (2026-11-24; pipeline batch B199, T263): No prompt change: the
 *  verify runner streams the corpus scans' JSON reports and can cut a wide
 *  walk into chunks and rerun only its join (eval tooling, T263). The
 *  number moves because every batch carries one.
 *  See docs/prompt-version-history.md.
 *
 * v666 (2026-11-24; pipeline batch B250, T161): The burst ledger reads a
 *  press's end on its caster: a press that put copies of its aura on its
 *  caster and a teammate (or an opponent that stole it) is cut where the
 *  caster's own copy ended, while the threat readers keep the copy that
 *  ended last; an effect on the enemy target (a DoT, a root) keeps the
 *  span. A burst with no ally offensive cooldown on the player says so: `No
 *  ally offensive CD on you during this burst.` (was `Solo burst`).
 *  See docs/prompt-version-history.md.
 *
 * v667 (2026-11-25; pipeline batch B251, T256): Whether a landed control
 *  answers an enemy burst is decided by the control LANDING inside the
 *  response span, while the printed time stays its press (ruling R109,
 *  extending R90): a press a moment before the span whose control landed
 *  inside it now answers (`2.2s before it opened`), and a press at the
 *  span's end whose control landed past it no longer does.
 *  See docs/prompt-version-history.md.
 *
 * v668 (2026-11-25; pipeline batch B252, T189): An enemy defensive put up
 *  by another cast than its aura (Peaceweaver by Restoral; a proc a
 *  teammate's press set off) prints the HP at that press: the press's own
 *  heal logged a millisecond before its cast row is the cut (signed
 *  exception 1), so the line no longer reads the healed HP.
 *  See docs/prompt-version-history.md.
 *
 * v669 (2026-11-25; pipeline batch B253, T253): A teammate's or their
 *  pet's kick that the log refused IMMUNE on an enemy player prints the
 *  existing [KICK] missed line (`X's <kick> on <unit> missed — IMMUNE
 *  (<aura>)`), the shape enemy kicks refused on our team already print
 *  (ruling R106); roots and Ice Nova unchanged.
 *  See docs/prompt-version-history.md.
 *
 * v670 (2026-11-25; pipeline batch B254, T245): Spectral Illusion 1250385,
 *  the second cast row a Fade logs with the Spectral Illusion talent, is a
 *  talent's proc, not a press: it no longer prints a [YOU] [CAST] line
 *  beside the Fade.
 *  See docs/prompt-version-history.md.
 *
 * v671 (2026-11-25; pipeline batch B211, T259; was B202 / PV 667): A Frenzied Regeneration
 *  that Well-Honed Instincts put up (its fresh 382912 marker, no press) now
 *  gets its own [ENEMY DEF] line tagged [no press logged], and KILL
 *  ATTEMPTS says the druid self-saved with it instead of popping it, unless
 *  the druid's own press of it follows in the span (then popped, stamped at
 *  the press). A re-listed proc aura is up only within its life.
 *  See docs/prompt-version-history.md.
 *
 * v672 (2026-11-26; pipeline batch B218, T194): A kick is no longer
 *  called "JUKED by fake X" when the bar has no end row and a player on the
 *  kicker's side dropped as a target inside it (Shadowmeld / Feign Death /
 *  Transfer), nor when the stop is logged more than 300 ms after the
 *  interrupt; Touch of Karma stacks print once, freeing the cap's slots the
 *  duplicates held; a Cheetah press reads the hunter's own 16 s (Aspect of
 *  the Fox) where it printed 12 s. See docs/prompt-version-history.md.
 *
 * v673 (2026-11-26; pipeline batch B222, T192): The prompt owner's own
 *  Vanish that read as ended early names the own press that ended it
 *  ("ended by your own Cheap Shot") instead of "no dispel logged" when the
 *  log shows a qualifying opener at the removal. See
 *  docs/prompt-version-history.md.
 *
 * v674 (2026-11-26; pipeline batch B255, WSL bundle W1: T225 T244 T235 T251
 *  T258 T257 T190 T242): deferral shields named from one table (Refractive
 *  Images); a teammate Mistweaver's Transcendence: Transfer gets its [PRESS]
 *  line; a FAILED kill attempt that met a break names the external after it;
 *  Anti-Magic Shell answers a burst as a wall and the response span opens at
 *  the opener's own millisecond; team heal walls are named in [BURST
 *  ANSWERED]; Defy Fate prints its cheat-death proc; [NO HEAL CAST] ignores
 *  placeholder reach rows; more DB2 control auras are recognised. See
 *  docs/prompt-version-history.md.
 *
 * v675 (2026-11-26; pipeline batch B256, Mac bundle M1: T278 T281, with the
 *  eval-only T243 T249 T250 T262 T267): an Adaptation lockout wiped by its
 *  holder's death keeps its DB2 60 s, so the trinket countdown and the
 *  [DEATH] trinket note no longer read the wipe as the trinket's return; a
 *  cast that landed before an immunity or wall opened is no longer listed as
 *  cast into it, and one leaves a wall's count only on evidence that another
 *  aura refused it. See docs/prompt-version-history.md.
 *
 * v676 (2026-11-26; pipeline batch B257, WSL bundle W2: T241 T166 T246):
 *  Dash, Survival Instincts and the Devourer Demon Hunter's Voidblade /
 *  Pierce the Veil (Voidrush: Collapsing Star takes 10 s off) follow their
 *  talent-scripted reductions; the burst ledger names an opener pressed in
 *  the burst's first second and states a wall's school only when the ledger
 *  holds it; Spiritwalker's Aegis / Grace last their talented length. See
 *  docs/prompt-version-history.md.
 *
 * v677 (2026-11-27; pipeline batch B258, Mac bundle M2: T237 T248 T260 T239
 *  T266 T285 T269): burst readers stop at the round's end and count a
 *  channel's trailing or absorbed last tick; [RES] enemy gives no 8 s window
 *  to a press whose triggered effect aura never logged; Demonic Circle:
 *  Teleport's cooldown takes Impish Instincts' time off from a melee or
 *  ranged hit (DB2 damage class) or a Physical one; a Spell Reflection return
 *  goes to the reflect its own millisecond names when that reflect is inside
 *  the direct-return window; a cut empower hold's cast row is matched
 *  exactly, in log order. See docs/prompt-version-history.md.
 *
 * v678 (2026-11-27; pipeline batch B259, Mac eval-only bundle E1: T277
 *  T304): no prompt line changes (captures on 605 and 1215 identical to
 *  v677's); scan readers that flagged right product lines are corrected,
 *  and the periodic-aura table counts an aura-226 trigger. See
 *  docs/prompt-version-history.md.
 *
 * v679 (2026-11-27; pipeline batch B261, WSL bundle W3: T240): the
 *  Mistweaver kick's cooldown reads Thunder Focus Tea and Rushing Wind Kick
 *  (a tea-empowered kick's 9 s is that press's own cooldown). The set-bonus
 *  kick charge is not modelled yet (recorded, deferred: a bonus-charge kick
 *  still counts as a normal spend). The 605 and 12.1.5 captures are
 *  byte-identical, but the model does feed printed lines (the
 *  `locked N of the last 12s` lockout tally), so a round outside both corpora
 *  can print a different number. See docs/prompt-version-history.md.
 *
 * v680 (2026-11-27; pipeline batch B262, WSL bundle W4: T273 T230): three
 *  lengths the [PRESS] line printed short (Roll the Bones lasts its
 *  enhancement's length, Between the Eyes counts supercharged points,
 *  Everlasting Elements' Earth Elemental), with the Restless Blades ledger's
 *  Adrenaline Rush readiness in [RES]; the Aura Mastery [CD PRIOR] cohort is
 *  the wall's (no line changes on the 605 or 12.1.5 corpus, but a round
 *  outside them can lose a [CD PRIOR] line, and the shipped reference table
 *  keeps the pooled cohort until it is regenerated). See
 *  docs/prompt-version-history.md.
 *
 * v682 (2026-11-27; pipeline batch B264, Mac bundle M3: T284 (b, c) T287
 *  T270 T292): a trigger window's press reads its length from the effect
 *  that took it over (Tricks of the Trade); a bolt-measured channel ends at its bolts
 *  (Ultimate Penitence); our side's aura-only lines stop at the round's end;
 *  Brewmaster brews read their Keg Smash / Tiger Palm / Black Ox Brew
 *  reductions; a charge-cap buff keeps a second Frenzied Regeneration
 *  press. See docs/prompt-version-history.md.
 *
 * v683 (2026-11-28; pipeline batch B265, Mac bundle M4: T268 T270b T291 T307
 *  T308): 12.1.5's EU go-live a day after NA (Holy Priest cooldowns on EU logs
 *  of that day); a one-charge give-back is a reset for the 2 s fold
 *  (Apotheosis -> Chastise); Void Metamorphosis prints as a press the log
 *  writes only as its form; a surely-up burst span ends at its last evidence
 *  row. See docs/prompt-version-history.md.
 *
 * v684 (2026-11-28; Mac bundle M5: T314 T324 T321 T329 T330 T319 T274 T323
 *  T309 T289 T316): an enemy Feign Death without Survival Tactics prints its
 *  [ENEMY DEF] line; a save pressed unseen says `removed early` only when even
 *  its unseen life falls short; Dark Transformation, Pillar of Frost and
 *  Combustion read their talent extensions; Tear reads Circle of Life and
 *  Death; a Windwalker's Rising Sun Kick / Fists of Fury read Sharp Reflexes
 *  and Zenith, and Rushing Wind Kick leaves the kick's charge alone; a
 *  ranged kit entry's soonest return is never above the unit's own shortest
 *  recast, and the kit legend no longer says it is the [RES] range. See
 *  docs/prompt-version-history.md.
 *
 * v685 (2026-11-28; Mac bundle M6: T334 T339 T318 T293 T322): a teammate's
 *  Lead the Charge gives a nearby unit's movement cooldown 3 s back; the
 *  rescued unit's Rescue row is not its press; a kick-eaten lock no longer
 *  ends on an action-bar override gained after the kicked cast began; a
 *  proc's healing after a break press is no self-heal answer. See
 *  docs/prompt-version-history.md.
 * v686 (2026-11-28; pipeline batch B269, WSL bundles W5 + W6 + W7: T193,
 *  T264 T255, T272 T283): Ebon Fever cuts Virulent / Dread Plague to 18 s and
 *  a re-stated dot is the run it re-states ([ROT PRESSURE]); Eye Beam's
 *  Cycle of Hatred back times; Kingsbane's stacking buff is its press's own
 *  effect, not a second `(no press)` cooldown; the Outlaw cooldown ledger
 *  credits Restless Blades per press (user rulings R119 / R120); a deferral
 *  shield's absorb rows count as the attacker's damage (user ruling
 *  2026-11-26). See docs/prompt-version-history.md.
 * v687 (2026-11-29; Mac bundle M7: T254 T337 T350 T336 T317 T359 T347 and
 *  seven eval / desktop / docs tickets): silences with a cooldown of their own
 *  are controls in the kit ([YOU] / [TEAM] [CC], user ruling R107); a Havoc
 *  demon form runs its presses, Eye Beams and Shattered Destiny's Fury; a
 *  kill-window hold of an Anti-Magic Shell ends at its REMOVED (R50); a
 *  Hymn's Guardian Spirit is no press; a Stasis replay reads the storing
 *  aura's doses; gap-closer readiness reads the shared cooldown model; a
 *  kick's lock does not stop a late override. See
 *  docs/prompt-version-history.md.
 * v688 (2026-11-29; pipeline WSL bundle A = W8 + W9 + E1 + W10a: T252 T286
 *  T296 T247 T297 T282 T288 T303 and four eval tickets): our disarm on an
 *  enemy prints the [DISARM] line and a refused disarm press its miss (user
 *  ruling R105); a disarm or root the round ended on takes no trinket tail
 *  on either side; a press's own trigger heal logged just before its row is
 *  the press's; Survival Instincts is priced by log date and Survival of the
 *  Fittest with Shell Cover at 33 %; Guardian Spirit's clock starts at the
 *  pressed buff's end; one Felblade press is one press; a Mistweaver's
 *  Fortifying Brew holds damage back like Stagger. See
 *  docs/prompt-version-history.md.

 * v689 (2026-11-30; pipeline WSL bundle B: T301 T279 T310 T320 T340 T341
 *  T302 T326 T373 T325 T372 T290 T344 T345 T265 T313 T306 T280 T305 T311
 *  T356 T312 T331): a reflected copy of an offensive debuff on its original
 *  caster is no evidence that cooldown is active; a Command Demon press is no
 *  pet Spell Lock; Purgatory and Kill or Be Killed print as enemy cheat-death
 *  procs; offensive-aura lives come from the one interval builder; a later,
 *  separate refusal is no cast bar's end; an offensive re-stealth Vanish its
 *  holder ends with its own action is no forced immunity; a pet's baited kick
 *  is its owner's; DoTs and Melt Armor carry their extensions, Dawnlight +8 s
 *  per spent charge on a target already carrying the caster's copy, and a
 *  DoT re-pressed as REMOVED + APPLIED re-anchors like a refresh; a guarded
 *  position read never interpolates across a long gap; [HEALER EXPOSURE]
 *  drops a control the healer cannot be targeted by, whose stun cannot land
 *  on the healer's creature type, or that is out of its own cast's reach.
 *  See docs/prompt-version-history.md.
 * v690 (2026-12-01; pipeline Mac bundle M8: T352 T363 T369 T364 T227 T360
 *  T361 T365 T366 T367 T368 T370 T371 T392 T391 T378 T399 T377 T382 T383
 *  T385 T390 T419): a released Stasis is read off its doses; a haste-scaled
 *  cooldown is priced with the unit's logged haste rating, and class
 *  passives and charge categories count as haste-scaled; a silence press
 *  carries its landing's DR; health a unit's own side moved onto it is out
 *  of the crisis's damage; a root answers a burst only on a melee spec, a
 *  disarm on a weapon-dependent spec (never over a hard CC); a dispel
 *  backlash never counts toward the burst danger level; a racial ends a
 *  silence only at its own REMOVED; interrupt and md-cyclone readiness ask
 *  the shared cooldown model, and a free purge's talents apply (Improved
 *  Spellsteal's 4 s); an unseen Medallion press spends the PvP trinket and
 *  prints its countdown as `(≤Ns left)`; Cenarius' Guidance, Soul
 *  Immolation, Windwalker's 12.0 4pc, Vicious Agility and the Mistweaver
 *  12.1 4pc kick are modelled; the behaviorPrior / burstWindowPrior tables
 *  are regenerated. See docs/prompt-version-history.md.
 *
 * v691 (2026-12-01; pipeline Mac bundle M9, batch B282: T404 T421 T418): No
 *  change to the page (eval-only batch): scan5 shares round-level producer
 *  work, gates import the producer's predicates instead of restating them,
 *  and verify splits its walk into chunks.
 *  See docs/prompt-version-history.md.
 *
 * v692 (2026-12-02; pipeline WSL bundle C: T380 T381 T411 T406 T397 T415
 *  T276 T417 T375 T407 T338): a press's own reflected chains below the 5 %
 *  floor combine with its companion damage into one [REFLECTED] line when
 *  their sum reaches it; [ENEMY HARD CAST] reads the bolt's outcome from its
 *  own cast id; Between the Eyes and Holy Bulwark print `lasts` from their
 *  own buff; a shapeshift form re-sent within 5 ms is one aura; Breath of
 *  Sindragosa grows with the stacks it consumes and Arcane Surge carries
 *  Savor the Moment; two released Stasis doses of one millisecond are both
 *  kept, each claiming its own press unless two different spells were cast
 *  within 5 ms; a no-press kit ability, a summon's caster label, a
 *  refusal-proven silence and a control the round's end censored follow GH
 *  #225 section B; a Marksmanship shot's range is a floor, so the kick-eaten
 *  count abstains past it; the kill-attempt, Sacrifice and duration gates
 *  read the producer's own predicates. See docs/prompt-version-history.md.
 *
 * v693 (2026-12-03; patch v0.2.1 on release/0.2: T460 T463): an empowered
 *  press's `lasts` no longer hands off to the next press's own aura (Dream
 *  Breath read 2.5 s for a 22 s run). T460 changes the report only, not the
 *  prompt. See docs/prompt-version-history.md.
 *
 * v694 (2026-12-05; bundle 1 of the 12-02 round on dev/v0.3.0, pipeline
 *  B284): 73 tickets' fact-layer fixes -- the round's playable end (T490),
 *  a [RES] row's `enemy:` field before the end reads the full log (T507,
 *  R148/R157), unseen
 *  presses get their [PRESS] line (T483), racial controls file as controls
 *  (T492), area-control landings fold across the second (T519), the
 *  [HEALER EXPOSURE] burst label's legend (T445), UA's dispel backlash as
 *  its own ability (T491) and the rest. See
 *  docs/prompt-version-history.md.
 *
 * v695 (2026-12-05; T516 / R155): [HEALING] and [MANA] read the buff
 * closure from the full log while summing only the analysed round.
 *
 * v696 (2026-12-06; bundle 2 of the 12-02 round, pipeline B285: T487 T505
 *  T516 T520 T521): when the round ends before a [HEALING] window would, the
 *  window ends there and its cut bucket is marked `(round over)` (T516,
 *  R163/R164, replacing v695's R155 window); a KILL ATTEMPTS `forced a full
 *  immunity` reads a school-limited immunity's share over its own up-time in
 *  the attempt's credit window and names it (T505, R133/R162/R165); a press
 *  under a talent's variant id is the ability's press, so Scouring Flame no
 *  longer reads [UNUSED] where Fire Breath purged, except when an
 *  interrupted press and its retry share a millisecond (T487). See
 *  docs/prompt-version-history.md.
 *  v747 (2026-12-24): exclude automatic cast rows from press evidence
 *  and retain the original activation and damage receipts.
 *  v748 (2026-12-26): a spell's MISS is no evidence that a school immunity
 *  refused an attack; Cloak of Shadows and Aspect of the Turtle keep it. A
 *  kill attempt's Divine Shield or Ice Block does not rest on that evidence.
 *  v749 (2026-12-26): the DR cause of a `[CC AVOIDED?] … logged IMMUNE` line
 *  is the failed effect's own family (read from its miss row), not the cast's.
 *  v750 (2026-12-27): with an immunity aura that stops that control on the
 *  player at the miss, the line lists both (`Possible explanations include X and
 *  DR: …`); a legend says the DR reading is computed from the control history.
 *  v751 (2026-12-27): the v749 reading for our controls refused on an enemy —
 *  a cast line's `[IMMUNE — DR: …]`, `[CC NOT LANDED]` and `[DR CLASH]`.
 *  v752 (2026-12-28): `[ENEMY DEF]` calls Cloak of Shadows `brief magic
 *  immunity, then resists most harmful spells`, not `immune to magic`, with
 *  its own legends. Wording only: KILL ATTEMPTS counts it as before.
 *  v753 (2026-12-29) clarifies the evidence for coaching advice, separates
 *  repeat control casts and excludes attacker-side absorption from pressure.
 *  v754 (2026-12-29): a control logged IMMUNE on a Demon Hunter less than a
 *  second after their Metamorphosis / Void Metamorphosis began says that brief
 *  immunity may explain it: a note on an enemy's line, the last item of
 *  `Possible explanations include …` on our own `[CC AVOIDED?]`. Never a cause.
 *  v755 (2026-12-29): a friendly death recap separates Cloak of Shadows'
 *  brief magic immunity from the spell resistance after it, over the aura's
 *  overlap with the last ten seconds. With Cloak unpressed, the estimate that
 *  it would have stopped all magic damage of those seconds is withheld.
 *  v756 (2026-12-30): the coaching-advice batch -- burst answers counted from
 *  the opener's own millisecond, five direct self-heals as crisis evidence,
 *  targeted Fear as an avoidable-control candidate, teammates' save casts
 *  credited, full effective healing by
 *  source on friendly deaths, notes on save allocation, the owner's own
 *  reflect, burst protection and press opportunities, snare time worded as an
 *  estimate, and the two reference tables regenerated for it. See
 *  docs/prompt-version-history.md.
 *  v757 (2026-12-30): when a cast's first immune effect is not a control,
 *  the demon-form note checks the first control covered by the same tag
 *  on the same target. The time window uses that control's timestamp.
 *  v758 (2026-12-31): first batch of the next-round fixes. Ranged attacks
 *  into Evasion read shot by shot, one Grounding Totem credit per control,
 *  Cloak coverage over the magic it can stop, `refused_presses` on roster
 *  lines whose refusals the log lacks, the round-end legend when only a
 *  [CONSEQ] line needs it, cohort numbers rounded as their prose. See
 *  docs/prompt-version-history.md.
 *  v759 (2026-12-31): shields on mind-controlled enemies, recorder-aware
 *  press evidence and Karma wording, the eight-yard Darkness radius,
 *  mana shortfall labels, and conditional cast and team cleanse facts.
 *  See docs/prompt-version-history.md.
 *  v760 (2027-01-01): missed-cleanse eligibility and late dispel timing
 *  use the first continuous three-second opportunity for the same removal.
 *  See docs/prompt-version-history.md.
 *  v761 (2027-01-01): ordinary cleanse opportunities exclude Mass Dispel.
 *  A refused Mass Dispel is reported separately from ordinary attempts.
 *  See docs/prompt-version-history.md.
 *  v762 (2027-01-01): revise cooldown return times and control-window
 *  evidence, and exclude Mass Dispel from backlash cleanse readiness.
 *  See docs/prompt-version-history.md.
 */
export const PROMPT_VERSION = 762;
