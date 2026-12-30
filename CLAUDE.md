# gladlog

Rules first, history second: every rule below was paid for by a specific incident. The incidents are recorded in [`docs/rule-history.md`](docs/rule-history.md) — read that when a rule seems too strict, not before following it. The docs map is [`docs/README.md`](docs/README.md).

The maintainer's curated working notes — methodology, domain knowledge, preferences — are indexed in [`.claude/knowledge/README.md`](.claude/knowledge/README.md); read them before deep work.

## Shared tools and handoffs

Choose the smallest applicable procedure in the [Claude and Codex workflow index](docs/commands/agent-workflows.md). For interrupted jobs, parallel lanes or integration handoffs, use [agent-handoff](.claude/skills/agent-handoff/SKILL.md) before resuming work. Check the current checkout and existing results before scheduling anything. Keep one owner for each decision.

## Shared-Predicate Rule

Analysis code (`packages/analysis`) and verification gates (`packages/eval`'s positioningScan / qualityCheck / layerA audit) must share **the same predicate** for **the same fact** (HP, distance, LoS, timestamp): same constant, same sampling function, same tolerance, and **anchored to the rendered value** — the prompt renders `fmtTime` (floor to whole seconds) and the gate re-parses the rendered text, so fractional seconds / raw timestamps inside analysis must be floored to the rendering grid before any gate-recalculated check. Five signed exceptions. (1) The HP printed on a **press line** (`[YOU] [CD]` / `[CC]` / `[PROC]` / `[CAST]`, `[ENEMY DEF]`, `[ENEMY TRINKET]`) is the HP at the press (`hpAtPress`), not the grid reading — user ruling 2026-09-30; the gate exempts those tags through `PRESS_HP_LINE_TAGS`. The 2026-10-01 extension puts the cooldown ledger's `cast.targetHpPct` on the same reading: the `[UNNECESSARY — … at N% HP]` note (on `[YOU]` and `[TEAM]` cooldown lines), the questionable-external fact and the `(self, N% HP)` of a talent-shared wall's `[TEAM]` line (fact8 D23). Refined 2026-10-23 (fact4 D31): with no heal on the unit in `PRESS_EFFECT_LEAD_MS` logged before the cast row (ruling R130, pipeline T495: a heal in the press's millisecond logged after the cast row does not count), a reading of the press's own millisecond logged before its cast row is the press's HP (the parser keeps each advanced sample's `lineIndex`); the cast row and what follows carry the press's own cost and never count. Refined 2026-11-01 (fact8 D14): with the press's own direct heal identified, its row is the cut — a reading of that heal's millisecond logged before it counts, whatever else healed the unit in the lead window (a first periodic tick keeps the last sample before its millisecond). Refined 2026-12-10 (R178, pipeline T626): a castless passive activation (Frenzied Regeneration from its passive) has no cast row; its own aura row is the cut — a reading of that millisecond logged before the APPLIED is the press's HP, under the same heal stand-down (R130), and a pressed refresh beside it keeps its own cast row. Refined 2026-12-09 (pipeline T617, ruling R217): the HP at a press leans to the lower value — where the press has no heal of its own as the cut and the presser healed the unit nowhere in the lead before the cast row, the unit's last reading of the press's own millisecond logged before the cast row counts when it is lower than the reading the rules above give, whatever another unit healed in the lead (1f7baf49 r0 1:11: 58 % after a Garrote tick, not the 62 % of a heal 49 ms earlier); a higher one never counts. (2) A **trough** — a number that claims the lowest HP inside a window (`[DMG SPIKE]` / `[CONSEQ]` / burst-ledger `low`, `[BURST ANSWERED] bottomed at`, kick-eaten `ourLowPct` / `theirLowPct`, STAYED IN `(min over window)` / position-mistake `hpMin`, slow-defensive-response `pressuredHpPct`) — is the window's true minimum (`hpTroughInWindow`), printed at the second it happened — user ruling 2026-10-10 (FT-T03, D7); its gates check that no `[STATE]` tick of that unit inside the window is below it (`isTickBelowTrough`). Refined 2026-11-19 (pipeline T183, ruling R73): a burst window's trough (`[BURST ANSWERED] bottomed at`, slow-defensive-response `pressuredHpPct`) is the true minimum over the span the line states — it reads on past the window's own end (the later of its damage-lapse cut and 8 s after the opener) while one of the window's own buffs runs, at most 10 s past that end, never into the next window (`burstTroughReadEnd`), and the line says `(read to m:ss)` when the low it prints lies past that end. (3) The **start** of a `[CONSEQ]` line (`A% → low B%`) is the unit's HP at the instant the kick, control or silence landed (`gridHpPct` at the event's own ms), not its second's tick — user ruling 2026-10-21 (F16 retest idx 15: a 0.8 s-early tick hid a 26-point drop); `checkConseqHpStateConsistency` checks it against the line's own claim. The decision behind death-setup `healer-locked` (`mateHitDuringCc`) stays on the grid. (4) The backlash-dispel / backlash-dispel-window `targetHpPct` is the target's HP at the decision instant itself (`gridHpPct` at the dispel's ms, or the left-on reading's), not its second's tick — and it carries the HP strata and the reference table's keys with it — user ruling 2026-10-22 (fact3 D45: the tick read 82 % for a dispel at 77 %). (5) The `N purgeable buffs` count on `[ENEMY BUFF]` / `[PURGE]` (`N purgeable buffs on it then`, `k of N purgeable buffs on it`) is read at the line's own application's / removal's ms (`purgeableBuffCountAt` over `purgeableBuffIntervals`), so it includes the buff the line is about — not its second's grid — user ruling 2026-11-20 (R104; 38f35d92 r0 0:32: 4 at Power Infusion's application 32.725 s vs 3 on the grid); the gate (scan5/t219 `purgeableCountPrinted`) imports the same predicate. Point readings, crisis crossings and every other decision (doors, rankings, candidate presence) still read the grid. Do not "fix" either back, and do not move any other reading off the grid.

- The fix is always to make analysis consume the gate's predicate, never to relax the gate.
- "Shared predicate" doesn't always mean "shared constant": `cooldowns.ts`'s `HP_SAMPLE_RADIUS_MS` has no gate-side constant at all — the gate verifies by re-parsing the rendered prompt; `positionSampling.ts`'s `LOS_SWEEP_SLACK_S` / `LOS_SWEEP_GAP_MS` are aliased directly by `positioningScan.ts` (structural coupling, harder than "must be equal").
- When adding any new "analysis asserts X, gate verifies X" pair: export the predicate from one place, import on both sides; if that's impossible, write a unit test asserting equality — never rely on comments.
- **Check [`docs/predicate-index.md`](docs/predicate-index.md) before writing new code.** It indexes analysis↔gate pairs *and* two-consumer facts inside the desktop renderer ("Report UI" section), and `packages/eval/test/predicateIndex.test.ts` pins every symbol (renaming/moving one turns CI red). Register newly found duplicates in its "Not yet unified" section; that section also lists entries that are *deliberately* not shared — read it before concluding a duplicate is new.

## Verification Rule

When claiming a bug is "fixed", include **before/after numbers under the same criterion** (e.g. "type-A same-second HP contradiction 26/50 matches → 0/50"). If you can't provide numbers, say so explicitly — **reading the code + writing a convincing commit message does not count as verification.** Never extrapolate from a single sample to a whole class.

Prefer turning criteria into **deterministic text checks baked into the gates** — the `hardFailures` classes in `packages/eval/src/quality/promptQualityCheck.ts` (one `check*` function per class; the file is the list). Don't leave one-off scripts: they vanish with the session and nothing blocks the next regression.

## Curated-List Completeness Rule

Whenever official data is reached **through a hand-maintained list** — a candidate / allowlist / tracking set that decides *which ids the official lookup even runs on*, or which gates the *verdict* — that list is part of the predicate, and its **completeness** must be verified separately from its correctness. Verifying only "is every entry right" proves no false positives; it can never prove no false negatives. A stale id looks exactly like "the game doesn't have that".

- **Forward check**: take the observable ground truth (corpus events — `SPELL_DISPEL`'s `extraSpellId`, observed casts, …) and ask which ids the official path fails to explain. `packages/analysis/src/data/observedSpellIdsGenerated.json` exists for this.
- **Reverse check**: intersect the list's own keys with `observedSpellIdsGenerated.json`; every entry with **zero** corpus occurrences is a renumbered or deleted spell. Spell ids are not stable across expansions.
- **Every hand-maintained id table must register itself in `packages/analysis/src/data/curatedIdRegistry.ts`**, or the scans (`curatedRotScan` reverse, `drGapScan` / `dispelCompletenessScan` forward) cannot see it. Registering is part of adding the table. Runbook and season cadence: [`docs/commands/update-wow-data.md`](docs/commands/update-wow-data.md) §7b.
- A test that pins a dead id is worse than no test — it manufactures confidence.
- Corollary: **when you change what a predicate keys on, re-verify every property its comments claim** (e.g. "self-gating" that was true keyed on the buff's casts and false keyed on the trigger ability).

## Game-Behaviour Rule (hand tables that assert what the game does)

Claims about what the game does — a duration, a modifier, a proc — rot on a patch cycle and are wrong in ways that look exactly like correct data. They need a stricter evidence bar and a re-runnable check.

1. **Three-way evidence, and the mask is the load-bearing third**: (a) the DB2 row, (b) its `SpellClassOptions` mask *or* SpellLabel actually covering the target spell, (c) a corpus split, with (d) the arithmetic reconciling. Ask for **both encodings** (class mask, aura 107/108; label, aura 218/219) — read legs (a)+(b) from `talentEffectInventoryGenerated.json` via `durationCandidatesFromInventory.ts` + `durationTalentScan --candidates`, never from the mask-only `modsRaw`.
2. **Ask DB2 first, use the corpus to choose — not to nominate.** When DB2 and the tooltips leave a mechanism or a number unexplained, a web search (patch notes, Wowhead, warcraft.wiki.gg, class guides) may nominate candidates — search by spell / talent name or id only, never a player name. A search result is a lead, not evidence: it still needs DB2 or a corpus split to be built; a number only the web and the corpus support goes to the user as a ruling, with the source links (user ruling 2026-11-30).
3. **Never require the control group to lack the talent** (that discards every universally-taken talent).
4. **Read ranks from COMBATANT_INFO; never infer them from the arithmetic** (per-rank vs total-at-max-rank is not uniform across talents).
5. **Run the arithmetic against the DB2 base, not the hand override.**
6. **Before calling a mismatch unexplained, count the casts** (a proc-applied aura carries the trigger's duration; a never-cast aura is applied by a different ability).
7. **Direction is a safety argument**: an aura cannot outlive its duration, so patch *upward* on corpus evidence, never downward without a mechanism. Control keeps its official number regardless (user ruling; see `ccFullDurationSeconds`).
8. **It has to be re-runnable**: `packages/eval/scripts/buffDurationScan.ts` (ROT / GAP), in the season runbook §7b. Known-open deviations stay FLAGged and documented in the entry's note, never suppressed.

## Value-Gate Rule (new coaching signals)

The rules above guard whether a number is *correct*; this one asks whether the thing is *worth existing*, and the higher the engineering quality the more expensive that gap gets.

1. **Value gate before engineering gate**: the first step after a new signal runs is a **complete real-match output example**, shown and approved. No calibration, no A/B, no batched model calls before that.
2. **Attribution-shaped work is written backwards**: hand-write the target conclusion sentence for a real match first, get it approved, then build the smallest engine that produces it.
3. **Feasibility gate — could the player actually have done it at that moment?** Was the resource ready, was the thing reactable, was the target reachable? The dispel family (`missedPurgeEvents`) does all three; copy it.
4. **Discrimination must be opportunity-normalised** before it means anything. Ask what the denominator is before reading the sign.
5. **Win/loss is a circular axis; rating bracket is external truth — and the corpus must be stratified before it is compared.** `aggregateGradient` refuses a pooled call (unit-tested).
6. **Two judge dimensions cannot adjudicate an A/B.** Current judge noise floors are in `docs/rule-history.md`. Fixes to prompt-internal consistency are adopted **on deterministic evidence**, stated as such — never dressed up as a blind-A/B win.

Evidence base: [`docs/coaching-grounding-audit.md`](docs/coaching-grounding-audit.md) and `docs/BACKLOG.md` #34. Retiring a signal is a user call, not an aggregate-number call. New / resurrected / retired signals go through `.claude/skills/signal-value-probe`.

## Bilingual Docs Rule

The following 13 documents have **English as the canonical version with a `.zh-CN` suffix for Chinese**; both versions must be equivalent — update one side, update the other, or don't update at all:

`README.md` · `CHANGELOG.md` · `docs/user-guide.md` · `docs/FAQ.md` ·
`docs/setup-windows-claude-cli.md` · `docs/developer-guide.md` ·
`docs/BUILD-WINDOWS.md` · `docs/verifiability-roadmap.md` ·
`docs/DATA-COMPLIANCE.md` · `docs/pvp-log-archive.md` ·
`docs/architecture.md` · `docs/predicate-index.md` ·
`docs/log-observability-audit.md`

**Package-level READMEs follow the same rule**: wherever `packages/<pkg>/README.zh-CN.md` exists, `README.md` is the canonical version and both must be equivalent.

Each document has a language bar on the line immediately below the H1 heading (current language bolded without a link, the other language as a link); cross-links stay **within the same language**. New user-facing docs follow this pattern as well. Everything else (source comments, CI comments, skills, plans, backlog, rule history) is free-form, mostly Chinese — deliberate, see the language-policy section of `docs/developer-guide.md`. `scripts/check-markdown-links.mjs` checks links and language bars.

## Common Commands

- Type check: `npm run typecheck` (never `tsc -b` — it emits .js files into src).
- Before pushing: `npm run presubmit` (= `eslint .` + `verify:state` + `verify:doc-commands` + typecheck + **all-workspace** tests + `verify:vision` + `electron-vite build`). It is a superset of the CI `test` workflow's `static` and `unit` jobs (`frontend-qa` is separate and never run locally). Do **not** hand-type the old three-piece (`npm test --workspace=packages/desktop && npm run typecheck && npx eslint .`): it skips `verify:vision` and the production build, and the build step is the only local thing that catches a renderer value-importing `src/main/*`. Two scope traps: lint must be `eslint .` from the **repo root** (a `cd` into a package silently narrows it), and tests must be all-workspace.
- Locally, `npm test` in `analysis` / `eval` shares the module cache for files listed in their `vitest.shared.json` (fail-closed: new test files run isolated until listed; CI is always fully isolated; `GLADLOG_TEST_ISOLATE=all` forces full isolation) — see `docs/developer-guide.md`.
- Engineering conventions: `.claude/skills/desktop-dev` (desktop) and `.claude/skills/analysis-dev` (analysis). Autonomous issue work: `.claude/skills/gh-issue-loop`. Sub-agents / worktrees: `.claude/skills/parallel-sessions`.
- Eval workflow: `/eval-baseline` (find issues) → `/eval-ab` (verify fixes) → `/calibrate-judge` (calibrate scoring) → `/pipeline-audit` (full-corpus audit). Artifacts go in `$GLADLOG_EVAL_HOME` (default `~/code/gladlog-eval-private`).
