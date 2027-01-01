# update-wow-data — Game Data Update Workflow

Refresh generated data in `packages/analysis/src/data/` when a new WoW retail build is released or during season updates.

## Steps

### 1. Check the Current Data Build

Read the `build` field in `packages/analysis/src/data/datagen-manifest.json` and record it as `CURRENT_BUILD` (if the file does not exist, consider a full update required).

### 2. Check the Latest Retail Build

GET `https://wago.tools/api/builds` and take the highest `version` **under the `wow` key only** (the live retail client), and record it as `LATEST_BUILD`. The answer lists every product wago tracks — `wowt` (the public test realm), `wowxptr` (the PTR), beta, Classic — and ignores `branch` / `product` query parameters, so the highest version of the whole answer is a test-realm build whenever one is up (2026-11-22: `wowt` 12.1.7.71087 while live was 12.1.5.70961). A build that is not live is not used (maintainer ruling 2026-11-22); `lib/wagoCsv.ts`'s `latestLiveBuild()` applies the same rule when a run opts in with `DATAGEN_BUILD=latest-live`. If fetching fails, ask the user for the current latest build number.

### 3. Compare

`CURRENT_BUILD == LATEST_BUILD` → Report "Data is already up to date" and stop. Otherwise proceed.

### 4. Run Batch Datagen Generator by Generator (Sequential Execution, Stop on Failure)

Run from repo root. **`DATAGEN_BUILD` must first be pinned to `LATEST_BUILD` discovered in step 2**—
all generators resolve builds through a single source in `lib/wagoCsv.ts`'s `resolveBuild()` (a CLI build argument, for the generators that take one, >
`DATAGEN_BUILD`; with neither, the generator fails and names `DATAGEN_BUILD` — pipeline T453. `DATAGEN_BUILD=latest-live` is the explicit opt-in to wago's latest live retail build, printed when resolved. Three scripts read a checked-in build below the pin instead of failing — `genSpellIcons` / `genSpecIcons` the manifest's, `genConditionalCooldowns` the talent-effect inventory's, and that one refuses a pin that names another build). Unpinned runs used to take wago's newest build per script: if wago released a new build mid-batch, mixed-build
artifacts were produced; before 2026-08-11, `genSpellIcons` would also read an old build from the previous
round's manifest (the actual record of an entire batch of icons extracted from the wrong build can be seen in
09ae85b on that day). In addition, set `DATAGEN_CACHE` to reuse large table downloads:

```bash
export DATAGEN_BUILD=<LATEST_BUILD>
export DATAGEN_CACHE=$(mktemp -d)
# 1. Talent trees (raidbots; must run first — spellEffects candidate set reads talentIdMap)
npx tsx packages/analysis/scripts/datagen/fetchTalents.ts
# 2. Spell names (enUS compressed)
npx tsx packages/analysis/scripts/datagen/genSpellNames.ts
# 2b. Spell names zhCN (inline icon display name; depends on 6b icon table existing — move this step after 6b during full refresh)
npx tsx packages/analysis/scripts/datagen/genSpellNamesZh.ts
# 3. Spell effects base layer (PvP duration prioritized; candidate set = curated catalogs ∪ talents ∪ PvpTalent)
npx tsx packages/analysis/scripts/datagen/genSpellEffects.ts
# 3b. Live hotfix overlay from SimulationCraft (BACKLOG #41 (3), 2026-09-04). wago cannot carry hotfixes;
#     SimC's generated data lists them with old/new values. Writes hotfixOverlayGenerated.json, which every
#     SpellEffect-reading generator below (6g / 6g2 / 6i abilityEffects / 5 talentModifiers) applies before
#     deriving numbers. Self-verifies the SimC field→column mapping against DATAGEN_BUILD's CSV and fails
#     below 50 % on PvpMultiplier / EffectBasePointsF. **Cadence: PvP tuning hotfixes ship weekly** — re-run
#     this step plus 5 / 6g / 6g2 / 6i / 7 whenever the manifest's hotfixDate is older than the last PvP
#     tuning post, not only at a client build; the season refresh alone leaves weeks of tuning invisible.
#     SIMC_BRANCH overrides the GitHub default branch (the expansion branch, e.g. midnight).
npx tsx packages/analysis/scripts/datagen/fetchSimcHotfixes.ts
# 4. PvP trinket item ids
npx tsx packages/analysis/scripts/datagen/genTrinketItemIds.ts
# 5. Talent CD modifier extraction
npx tsx packages/analysis/scripts/datagen/genTalentModifiers.ts
# 6. Spell -> class mapping
npx tsx packages/analysis/scripts/datagen/genSpellClassMap.ts
# 6b-pre. Observed spell ID universe (input for icons/offGcd; new season IDs come in via this)
#   Manifest contains absolute paths to logs; logs now reside in ~/gladlog-sync/logs (since
#   2026-08-11, old wowarenalogs/scratch path is dead and fully remapped eval-private ac3a6a2f).
#   Note the `>` redirection in this step: script failure will still truncate the output file first; recover with git checkout if it fails.
npx tsx packages/eval/scripts/observedSpellIds.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-fullscale.txt \
  --store ~/Library/Application\ Support/gladlog/matches \
  > packages/analysis/src/data/observedSpellIdsGenerated.json
# 6b-pre-0. Observed CAST id universe (pipeline T483): the ids some unit logged a SPELL_CAST_SUCCESS of. `canBeHiddenPress`
#   (utils/hiddenPress.ts) refuses an aura with a cooldown and no cast row anywhere as a press made while unseen. Give it every
#   manifest the corpus checks read (605 + 1215 at least; wider is safer: a button missing here loses its unseen presses). Same `>` caveat.
#   Then run the forward check and read its `refused` list: every id there should be an aura nothing presses.
npx tsx packages/eval/scripts/observedCastSpellIds.ts \
  --manifest <605 manifest> --manifest <1215 manifest> \
  > packages/analysis/src/data/observedCastSpellIdsGenerated.json
npx tsx packages/eval/scripts/hiddenPressRefusedScan.ts --manifest <605 manifest>
# SHARDED SCANS (every 6b-pre table below): wait on EACH shard's pid and stop on a non-zero exit — a bare
#   `wait` returns 0 even when a shard died. 2026-09-26: the disk filled during the sync-window regen, two of
#   three shards died with ENOSPC at ~6,600 / ~7,000 files, and the emit step still wrote a well-formed
#   table (65,008 windows instead of 107k, 0 malformed rows, 0 duplicates). Before emitting, also check each
#   shard log's `done: scanned=` equals its --limit. A shard that died can resume from its last written
#   record (drop that record's rows first — the scans append once per file). codex astra review of 8a9cfd85.
# 6b-pre-2. Behavior-prior reference table (all ranked healers' crisis-decision-point responses, split responded/not, with death-within-10s rates; corpus-driven, NOT DB2).
#   Regenerate at season start and whenever packages/analysis/src/analysis/crisisDecisionPoints.ts changes.
#   ~1 h over the archive; run ≤3 shards with nice. Health test: packages/analysis/src/data/behaviorPrior.test.ts
#   ("every bracket star cell n ≥ 50") goes red when the season is too young — wait for more archive, do not lower the floor.
#   Rated Solo Shuffle cells count ANY friendly death (owner included) within 15 s instead of the owner's own death
#   within 10 s (spec §1c) — a healer diving to 40% in Solo Shuffle usually isn't the kill target.
E=$GLADLOG_EVAL_HOME; R=$E/reports/behavior-prior-$(date +%F); mkdir -p $R
find $E/corpus/archive-gz -name '*.txt.gz' | sort > $R/manifest.txt
pids=(); for i in 0 1 2; do nice -n 10 npx tsx packages/eval/scripts/behaviorPriorScan.ts scan \
  --manifest $R/manifest.txt --ledger $E/archive/ledger --out $R/shard$i.jsonl \
  --offset $((i*7000)) --limit 7000 > $R/shard$i.log 2>&1 & pids+=($!); done
for p in "${pids[@]}"; do wait "$p" || { echo "a shard failed — read its log (ENOSPC?), do not emit"; exit 1; }; done
cat $R/shard*.jsonl > $R/opportunities.jsonl
#   Write temp-then-cp — never `>` directly into the imported json (a script failure truncates it first).
npx tsx packages/eval/scripts/behaviorPriorScan.ts emit-table --in $R/opportunities.jsonl \
  --corpus "wowarenalogs archive $(date +%F)" > $R/behaviorPriorGenerated.json \
  && cp $R/behaviorPriorGenerated.json packages/analysis/src/data/behaviorPriorGenerated.json
#   (the scan itself already filters to startTime >= PATCH_121_GOLIVE_EPOCH_MS; when the next
#   season ships, update that epoch first — it is the season gate.)
# 6b-pre-3b. Kill-window defensive-roster audit (GH #31 ②, 2026-09-02): the runtime predicate is the
#   curated KW_MAJOR_DEFENSIVE_IDS roster (abilityProfile.ts) — the official DB2 face was tried as the
#   runtime predicate and REVERTED (boolean absorbs admits 30s spam barriers; immuneSchools is
#   target-side; measured spans +12% / span-kill −5pp). The face's job is this AUDIT: each season run
#   packages/eval/scripts/kwDefAdmitScan.ts (face admissions beyond the roster, intersect with live
#   enemy casts via kwDefDiagScan.ts) and judge each hit by hand — 2026-09-02 run found Ancient of
#   Lore 473909 genuinely missing (added) while correctly rejecting Ice Barrier-class minors.
# 6b-pre-6. Kick-priority reference (GH #78, 2026-09-12): kill target ≤ 50 % inside a kill window, enemy
#   healer hardcast that healed them, ≥ 1 friendly feasible (cooldown / lockout / range) — target dead
#   within 10 s when the heal was kicked vs completed. Corpus-driven, NOT DB2. Regenerate at season start,
#   after genInterruptKit.ts, and whenever candidates/kickPriority.ts changes; the same run re-measures the
#   melee reach calibration (landed melee kicks, distance at cast start) — read the report before trusting
#   KICK_MELEE_REACH_YD. ~1 h over a 1/3 archive subset with 6 shards.
# R=$GLADLOG_EVAL_HOME/reports/kick-priority-$(date +%F); mkdir -p $R
# pids=(); for i in 0 1 2 3 4 5; do nice -n 10 npx tsx packages/eval/scripts/kickPriorityOutcomeProbe.ts scan \
#   --manifest <newseason manifest> --out $R/shard$i.jsonl --every 3 --offset $((i*N)) --limit N > $R/shard$i.log 2>&1 & pids+=($!); done
# for p in "${pids[@]}"; do wait "$p" || { echo "a shard failed — read its log (ENOSPC?), do not emit"; exit 1; }; done
# cat $R/shard*.jsonl > $R/all.jsonl
# npx tsx packages/eval/scripts/kickPriorityOutcomeProbe.ts emit-heal-spells --in $R/all.jsonl \
#   --corpus "wowarenalogs archive $(date +%F)" > $R/heal.json \
#   && cp $R/heal.json packages/analysis/src/data/kickPriorityHealSpellsGenerated.json
#   (the hardcast-heal spell table: which spells qualify + nominal cast length. The scan runs with
#    eligibility=bootstrap — it must NOT read this table — the product does; codex round-2 2026-09-12:
#    the per-round rule was outcome-dependent. Install heal.json BEFORE emit-table if you re-derive both.)
# npx tsx packages/eval/scripts/kickPriorityOutcomeProbe.ts emit-table --in $R/all.jsonl \
#   --corpus "wowarenalogs archive $(date +%F)" > $R/table.json \
#   && cp $R/table.json packages/analysis/src/data/kickPriorityPriorGenerated.json
# npx tsx packages/eval/scripts/kickPriorityOutcomeProbe.ts report --in $R/all.jsonl
# 6b-pre-5. Backlash-dispel reference table + immunity sets (GH #80, 2026-09-12): per backlash
#   debuff (Unstable Affliction / Vampiric Touch), what dispelling it in the accused stratum cost
#   and saved over the archive, plus the corpus-MINED buff sets under which the backlash does not
#   land on the dispeller. Corpus-driven, NOT DB2. Regenerate at season start and whenever
#   packages/analysis/src/analysis/candidates/backlashDispel.ts (backlashDispelDecisionPoints or the
#   three strata predicates) changes — backlash-dispel / backlash-dispel-window quote these numbers
#   and checkBacklashRefConsistency re-checks them, so a stale table is a red CI. ~1 h over a 1/3
#   archive subset with 6 shards (the decision point runs reconstructDispelSummary per team);
#   the scan is resumable per --out file. Write temp-then-cp — never `>` into the imported json.
# R=$GLADLOG_EVAL_HOME/reports/backlash-dispel-$(date +%F); mkdir -p $R
# pids=(); for i in 0 1 2 3 4 5; do nice -n 10 npx tsx packages/eval/scripts/backlashDispelOutcomeProbe.ts scan \
#   --manifest <newseason manifest> --out $R/shard$i.jsonl --every 3 --offset $((i*N)) --limit N > $R/shard$i.log 2>&1 & pids+=($!); done
# for p in "${pids[@]}"; do wait "$p" || { echo "a shard failed — read its log (ENOSPC?), do not emit"; exit 1; }; done
# cat $R/shard*.jsonl > $R/all.jsonl
# npx tsx packages/eval/scripts/backlashDispelOutcomeProbe.ts emit-table --in $R/all.jsonl \
#   --corpus "wowarenalogs archive $(date +%F)" > $R/table.json \
#   && cp $R/table.json packages/analysis/src/data/backlashDispelPriorGenerated.json
# npx tsx packages/eval/scripts/backlashDispelOutcomeProbe.ts report --in $R/all.jsonl   # sanity: strata + mined immunity
# 6b-pre-4. Sync-window reference table (GH #13 resurrection, 2026-09-02): per bracket, the share of
#   eligible enemy-healer hard-CC windows in which an enemy died within 15 s, split by whether a
#   friendly canonical offensive CD entered the window. Corpus-driven, NOT DB2.
#   Regenerate at season start and whenever the eligibility predicate in
#   packages/analysis/src/analysis/candidates/cooldownTiming.ts (missedSyncWindowEvents) changes —
#   missed-sync-window quotes these numbers and checkSyncWindowRefConsistency re-checks them plus the
#   >=3pp min-contrast door, so a stale table is a red CI. ~7 h over the FULL 63,303-file archive
#   (manifest-archive-2026-09-14-newseason.txt, 3 × 21,101); <=3 nice shards. Use the same manifest as the
#   table it replaces — a regen over the 18,134-file 08-28 manifest shrinks every n to about a third and
#   cannot be compared with it (2026-09-25: pushed twice that way, 1fcec5e9 / 41ef7d55, corrected here).
#   Write temp-then-cp — never `>` directly into the imported json.
# R=$GLADLOG_EVAL_HOME/reports/sync-window-$(date +%F); mkdir -p $R
# pids=(); for i in 0 1 2; do nice -n 10 npx tsx packages/eval/scripts/syncWindowScan.ts scan \
#   --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-2026-09-14-newseason.txt --ledger $GLADLOG_EVAL_HOME/archive/ledger \
#   --out $R/shard$i.jsonl --offset $((i*21101)) --limit 21101 > $R/shard$i.log 2>&1 & pids+=($!); done
# for p in "${pids[@]}"; do wait "$p" || { echo "a shard failed — read its log (ENOSPC?), do not emit"; exit 1; }; done
# cat $R/shard*.jsonl > $R/windows.jsonl
# npx tsx packages/eval/scripts/syncWindowScan.ts emit-table --in $R/windows.jsonl \
#   --corpus "wowarenalogs archive $(date +%F)" > $R/table.json \
#   && cp $R/table.json packages/analysis/src/data/syncWindowPriorGenerated.json
# 6b-pre-3. Enemy-burst-window reference table (GH #60, wired to the product 2026-09-01): per (bracket, lead CD), the
#   share of feasible burst windows in which a friendly died, split by whether the team answered
#   within 8 s, plus the responders' most common answers. Corpus-driven, NOT DB2.
#   Regenerate at season start and whenever packages/analysis/src/analysis/burstWindowDecisionPoints.ts
#   changes (that file's own header states the same red line) — the `slow-defensive-response`
#   candidate quotes these numbers and the checkBurstWindowRefConsistency gate re-checks them, so a
#   stale table is a red CI, not a silent drift. ~1 h over the archive; ≤3 nice shards.
#   NOTE the --out flag: emit-table writes a temp file and copies it in, so a crash cannot truncate
#   the json the product imports — do NOT replace it with a `>` redirection.
#   Corpus = the FULL new-season archive (manifest-archive-2026-09-14-newseason.txt, 63,303 files) —
#   the table in the repo since 2026-09-16 was built over it. This block used to name the 18,134-file
#   2026-08-28 manifest: a regen from it silently shrinks every cell's n to about a third and cannot be
#   compared with the table it replaces (caught 2026-09-23, GH #103 follow-up).
E=$GLADLOG_EVAL_HOME; R=$E/reports/burst-window-$(date +%F); mkdir -p $R
pids=(); for i in 0 1 2; do nice -n 10 npx tsx packages/eval/scripts/burstWindowScan.ts scan \
  --manifest $E/corpus/manifest-archive-2026-09-14-newseason.txt --ledger $E/archive/ledger \
  --out $R/shard$i.jsonl --offset $((i*21101)) --limit 21101 > $R/shard$i.log 2>&1 & pids+=($!); done
for p in "${pids[@]}"; do wait "$p" || { echo "a shard failed — read its log (ENOSPC?), do not emit"; exit 1; }; done
cat $R/shard*.jsonl > $R/windows.jsonl
npx tsx packages/eval/scripts/burstWindowScan.ts report --in $R/windows.jsonl > $R/report.md
npx tsx packages/eval/scripts/burstWindowScan.ts emit-table --in $R/windows.jsonl \
  --out packages/analysis/src/data/burstWindowPriorGenerated.json \
  --corpus "wowarenalogs archive $(date +%F)"
# 6b-pre-4. Corpus-attested dispellable id set (dispelObservedGenerated.ts; gates the dispellability claim
#   behind missed-cleanse / missed-purge — "someone actually dispelled it in a real match", GH #32 kind
#   predicate). Corpus-driven, NOT DB2; additive across seasons ("hasn't happened ≠ can't happen"), so
#   feed it the union of the local 12.0 library manifest and the current-season archive manifest.
#   Single process, no shards: ~0.75 s per archive file (18k files ≈ 4 h, run it nice'd in the background);
#   the 70 local 12.0 logs at the top of the union (single files up to 375 MB) spike RSS to ~6 GB —
#   a transient peak, not a leak. Same `>` caveat as 6b-pre: write to a scratch file first, then copy in.
#   Afterwards re-run the batch's step 7 (writeManifest) — it counts this table's ids. (BACKLOG #24-5, 2026-09-01)
cat $GLADLOG_EVAL_HOME/corpus/manifest-fullscale.txt \
    $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt > /tmp/manifest-dispel-union.txt
nice -n 10 npx tsx packages/eval/scripts/confidenceAudit.ts --manifest /tmp/manifest-dispel-union.txt \
  --emit-table --date $(date +%F) > /tmp/dispelObservedGenerated.ts \
  && cp /tmp/dispelObservedGenerated.ts packages/analysis/src/data/dispelObservedGenerated.ts
# 6b-pre-7. Healer save-cooldown ROSTER (healerSaveCdGenerated.json; GH #63, 2026-09-04). The authority for which
#   cooldowns a healer spec's ledger tracks as save tools (cd-hoarded / cd-waste / [RES] / [CD PRIOR]); replaces the
#   hand catalog + name-regex discovery for healer specs. Inputs: (1) corpus press counts per spec (scan), (2) the
#   impact rows from saveCdImpactScan.ts (the user-ruled door: n >= 100 and Δ protection >= 10 pp or death-contrast
#   >= 5 pp), (3) the user signature register curatedAbilityFacts.ts kinds save_role / not_save_role. Regenerate at
#   season start (new ids — Lay on Hands 633 → 471195 was one) and after any change to abilityProfile / the door.
#   Then regenerate 6b-pre-6 (the roster is its input). Health test: test/cooldowns.healerSaveCdRoster.test.ts.
E=$GLADLOG_EVAL_HOME; R=$E/reports/healer-save-cd-$(date +%F); mkdir -p $R
npx tsx packages/eval/scripts/healerSaveCdScan.ts scan --manifest $E/corpus/manifest-archive-2026-08-28-newseason.txt \
  --every 10 --out $R/counts.json                                            # ~15 min, single process
nice -n 10 npx tsx packages/eval/scripts/saveCdImpactScan.ts scan --manifest $E/corpus/manifest-archive-2026-08-28-newseason.txt \
  --every 10 --out $R/impact.jsonl                                           # ~40 min, single process
npx tsx packages/eval/scripts/saveCdImpactScan.ts report --in $R/impact.jsonl > $R/impact-report.md
npx tsx packages/eval/scripts/saveCdImpactScan.ts talents --in $R/impact.jsonl > $R/talents-report.md
npx tsx packages/eval/scripts/healerSaveCdScan.ts emit-table --in $R/counts.json --impact $R/impact.jsonl \
  --out packages/analysis/src/data/healerSaveCdGenerated.json
#   Read rejectedForReview in the json: "below the door" rows are measured negatives; a spell the user wants
#   in anyway is signed as save_role (a ruling beats the door), one they want out as not_save_role.

# 6b-pre-9. Cooldown recast-floor table (data/cdRecastFloorGenerated.json; GH #106 step 3, 2026-09-24): per
#   (spell, spec), the fastest a major cooldown comes back as a fraction of the unit's modelled cooldown — the
#   "earliest ready" bound behind the [RES] `(a–Ns)` / `(≤Ns)` forms. Corpus-driven, NOT DB2. Regenerate at season
#   start and after any change to extractMajorCooldowns' press matching or the talent cooldown modifiers (it divides
#   by the modelled cooldown). Floor = the highest of p2 / p1 / p0.5 / p0.25 / minimum on even-indexed files that
#   is < 0.99 and that the odd-indexed half breaks ≤ 3 %; a cell is emitted only when on EACH half ≥ 1 % and
#   ≥ 3 recasts beat the modelled cooldown and some odd-file recast lands within 0.1 of the floor (the script
#   prints the rejected cells too — read them). Add --dump <json> to keep the corpus pass; a rule-only change
#   then re-runs in minutes with --from-dump <json> --out …. ~1.5 h single process over every 3rd
#   file (every 10th left thinner cells — Pain Suppression, Ancient of Lore — under the 50-per-half bar; keep
#   --offset away from any file set you evaluate on); the script writes temp-then-rename itself. Health test: packages/analysis/test/gh106Tristate.test.ts.
# npx tsx packages/eval/scripts/cdRecastFloorScan.ts \
#   --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<season>.txt --every 3 --offset 1 \
#   --out packages/analysis/src/data/cdRecastFloorGenerated.json
# 6b-pre-8. CC close-in table (data/ccCloseInGenerated.json; GH #83, 2026-09-23): per CC aura id, how far
#   its casters close in during the 2 s before it lands (p85 of caster→target distance minus the spell's
#   reach, n ≥ 100). Read by utils/spellRange.ts ccThreatRadiusYards → [HEALER EXPOSURE]'s threat list.
#   Corpus-driven, NOT DB2. Regenerate at season start and after genSpellReach (the reach it subtracts).
#   ~30 min single process over every 20th file. Write to a temp file, then copy it in.
# E=$GLADLOG_EVAL_HOME; nice -n 10 npx tsx packages/eval/scripts/ccCloseInScan.ts \
#   --manifest $E/corpus/manifest-archive-<season>.txt --every 20 --limit 3200 --lead 2 --emit /tmp/ccCloseIn.json \
#   && cp /tmp/ccCloseIn.json packages/analysis/src/data/ccCloseInGenerated.json
# 6b-pre-6. Save-cooldown cohort trigger-HP table ([CD PRIOR] context fact; GH #54 (f) / BACKLOG #38 (a)(h),
#   user ruling 2026-09-04 option 1). Per (spec | hero tree | spellId): the median lowest-alive-friendly gridHpPct
#   at which healers of that cohort press that save cooldown, plus a spec-wide `|*|` roll-up. Corpus-driven, NOT DB2.
#   Regenerate at season start and whenever packages/analysis/src/analysis/cdTriggerPrior.ts (the observation
#   predicate) or cooldownTiming.ts' isSpendableDefensiveCd (the roster) changes. ~50 min over the archive as
#   3 nice shards. `report` prints the tree-vs-spec-wide and hi-vs-all deltas the cohort choice is made on;
#   `--cohort hi` (percentile >= 60 within bracket x ISO week) is the alternative to the default `all`.
#   Health test: packages/analysis/src/data/cdTriggerPrior.test.ts.
E=$GLADLOG_EVAL_HOME; R=$E/reports/cd-trigger-prior-$(date +%F); mkdir -p $R
pids=(); for i in 0 1 2; do nice -n 10 npx tsx packages/eval/scripts/cdTriggerPriorScan.ts scan \
  --manifest $E/corpus/manifest-archive-2026-08-28-newseason.txt --ledger $E/archive/ledger \
  --out $R/shard$i.jsonl --offset $((i*6045)) --limit 6045 2> $R/shard$i.err & pids+=($!); done
for p in "${pids[@]}"; do wait "$p" || { echo "a shard failed — read its log (ENOSPC?), do not emit"; exit 1; }; done
cat $R/shard*.jsonl > $R/rows.jsonl
npx tsx packages/eval/scripts/cdTriggerPriorScan.ts report --in $R/rows.jsonl > $R/report.md
#   emit-table writes temp-then-cp itself; --out may point straight at the imported json.
npx tsx packages/eval/scripts/cdTriggerPriorScan.ts emit-table --in $R/rows.jsonl \
  --out packages/analysis/src/data/cdTriggerPriorGenerated.json --corpus "wowarenalogs archive $(date +%F)"

# 6b-pre-5. Kick school-lockout VERIFICATION table (kickLockoutObservedGenerated.json). Since 2026-09-04
#   kickLockoutSeconds (spellEffectData.ts → the [RES] `-Ns[kick]` field, the kick-eaten lockout fact and the
#   "dispeller was locked out" cleanse exemption) answers from the OFFICIAL duration first — the kick spell's
#   own SpellMisc.PvPDurationIndex, which step 3 already emits (Kick 3 s, Counterspell 5 s) — and this corpus
#   table is the gate: packages/analysis/test/kickLockout.test.ts pins |official − p25| ≤ 0.5 s for every id
#   with n ≥ 100. Observation = first same-school cast after SPELL_INTERRUPT, 0.5 s-bin mode; every 30th
#   archive file is enough (≈600 files, ~1 min, 5k+ pairs). Re-run per season, then step 7 (writeManifest);
#   a red gate means DB2 and the log disagree — investigate, do not hand-patch the number. (GH #62)
npx tsx packages/eval/scripts/kickLockoutScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt --every 30
# 6b. Spell icon names (desktop swimlane/replay icons; SpellMisc -> ManifestInterfaceData;
#     universe = observed ∪ SpellCooldowns ∪ candidates; do not revert to full table — 13.8MB busts initial render budget)
npx tsx packages/analysis/scripts/datagen/genSpellIcons.ts
# 6c. PvP talent replacement table (PvpTalent.OverridesSpellID; consumed by cd-waste ledger)
npx tsx packages/analysis/scripts/datagen/genPvpTalentReplaces.ts
npx tsx packages/analysis/scripts/datagen/genTalentReplaces.ts   # TraitDefinition.OverridesSpellID → talentReplacesGenerated.ts (2026-09-26)
# 6d. PvP talent pool (PvpTalent SpecID/SpellID/ActionBarSpellID; consumed by talentOwnershipOf)
npx tsx packages/analysis/scripts/datagen/genPvpTalentPool.ts
# 6e. DR category table (SpellCategories.DiminishType; consumed by drAnalysis, aura ID key)
npx tsx packages/analysis/scripts/datagen/genDrCategories.ts
# 6e2. Cooldown modifiers that hold only while a buff is up (conditionalCooldownsGenerated.json; read off
#   talentEffectInventoryGenerated.json plus SpellCategories / SpellEffect / SpellLabel, carriers kept by
#   observedSpellIdsGenerated.json — so AFTER genTalentModifiers.ts and observedSpellIds). It refuses a
#   DATAGEN_BUILD that is not the inventory's build: a refusal here means step 5 did not run at this build.
npx tsx packages/analysis/scripts/datagen/genConditionalCooldowns.ts
# Per-spell reach (cast range / area radius) — GH #34 ② for the ally-castable
# defensives, GH #83 (2026-09-23) for every corpus-observed spell PLUS the
# passive range / radius talents that change it (SpellModOp 5 / 6, read off
# talentEffectInventoryGenerated.json — so this step must run AFTER
# genTalentModifiers.ts above, and after observedSpellIds). Read at runtime by
# utils/spellRange.ts (spellRangeForCaster / healerReachYards): kicks,
# externals, cleanse / purge reach, healer reach. Sanity: Flash Heal 2061 must
# carry Phantom Reach 459559 +15 %; the eval check is
# packages/eval/scripts/healReachGroundTruth.ts (successful casts vs the model).
# Spec passives (SpecializationSpells, e.g. the Preservation aura 356810 +5 yd)
# come out with `specIds` — the runtime owns them by spec, not by loadout (GH
# #120); Living Flame 361469 must carry 356810 with specIds ["1468"].
# Darkness 196718 has no radius in DB2 (stays on the hand fallback in code).
npx tsx packages/analysis/scripts/datagen/genSpellReach.ts
# Interrupt kit per spec (GH #78, 2026-09-12): SkillLineAbility class baseline + SpecializationSpells +
# the talent trees (talentIdMap.json) → interruptKitGenerated.json. Rerun after fetchTalents.ts as well —
# a moved talent node changes who can kick. Corpus cross-check: every spec with no entry casts none.
npx tsx packages/analysis/scripts/datagen/genInterruptKit.ts
# Haste rating → haste (pipeline T369, GH #219 step 3): GameTable CombatRatings (FileDataID 1391669, via wago's
# CASC endpoint at the pinned build) level 90 haste columns, and DB2 CurvePoint 21024, the secondary-stat DR curve.
# The curve id is checked by shape (the only curve on the identity to 30 and below it after); a failure means the
# client renumbered it — find the new id by that shape, do not hand-copy points. A changed rating per percent or
# curve moves every haste-priced cooldown in the ledger: read the diff, do not just commit it.
npx tsx packages/analysis/scripts/datagen/genHasteRating.ts
# Baseline defensives per spec (triage cd-hoarded F-W6, 2026-10-01): catalog Defensive ids (classSpells.ts) in no
# talent tree of the spec that DB2 says the spec owns (SpecializationSpells, or SkillLineAbility on the class line
# with AcquireMethod != 3) → baselineDefensivesGenerated.json. Rerun after fetchTalents.ts and after any Defensive
# row is added to classSpells.ts — a spell that moves INTO a talent tree must leave this table.
npx tsx packages/analysis/scripts/datagen/genBaselineDefensives.ts
# Silences with a cooldown of their own (pipeline T254, R107): which spec owns one as a baseline button
# (SpecializationSpells over OWN_COOLDOWN_SILENCE_IDS) → ownCooldownSilencesGenerated.json. Shadow owns Silence.
npx tsx packages/analysis/scripts/datagen/genOwnCooldownSilences.ts
# 6f. off-GCD active abilities table (SpellCooldowns StartRecoveryTime==0; consumed by swimlane folding)
npx tsx packages/analysis/scripts/datagen/genOffGcd.ts
# 6f1. channelled spells (SpellMisc Attributes_1 bit 2 "Is Channelled"; kick-eaten's phase=channel,
#      reliability round 3 W1k). Restricted to the observed universe like 6f.
npx tsx packages/analysis/scripts/datagen/genChanneled.ts
# 6f1-. caster-state attributes (SpellMisc Attributes_9 bit 20 "Allow Cast While Channeling": a press that
#      leaves a running channel alone; Attributes_1 bit 5 "Allow While Stealthed": a press that leaves stealth
#      alone). Observed universe. fact7 channelOutlived / unseenEndOpener.
npx tsx packages/analysis/scripts/datagen/genSpellStateAttrs.ts
# 6f1-1. what a parry can stop (SpellCategories.DefenseType 2, SpellMisc Attributes_0 bit 21 "No Active Defense" clear,
#      SpellMisc.Speed 0). Observed universe; an id in neither set falls to reach. fact7 r5, `parryStopsAttack`.
npx tsx packages/analysis/scripts/datagen/genSpellParry.ts
# 6f1-2. a spell's damage class (SpellCategories.DefenseType 2 Melee / 3 Ranged) and the spells that fire no
#      target procs (SpellMisc Attributes_3 bit 17). Observed universe. What a "taken melee / ranged attack" proc
#      reads, whatever the school (`isWeaponClassAttackRow`, `hostileTakenTriggers`; Impish Instincts, T266), and what
#      lands through Cloak of Shadows (`cloakLandedThroughRows`). Its universe is the shared list plus the ids direct
#      hits were logged under inside an arena round; refresh those first, on logs of the build being refreshed to
#      (all three standing corpora: 605, 1215, wide). `--from` keeps the ids already there. The `--check` run is a
#      gate (§7b 3a'): read it on logs the ids did NOT come from.
npx tsx packages/eval/scripts/observedDamageSpellIds.ts --check --manifest <fresh manifest>
npx tsx packages/eval/scripts/observedDamageSpellIds.ts --manifest <manifest> \
  --from packages/analysis/src/data/observedDamageSpellIdsGenerated.json > /tmp/observedDamage.json \
  && cp /tmp/observedDamage.json packages/analysis/src/data/observedDamageSpellIdsGenerated.json
npx tsx packages/analysis/scripts/datagen/genSpellDamageClass.ts
#      The table against DB2 itself, at the build the table names (exit 1 on any difference). Its readers and scan5
#      t380 share the table, so a row lost from it shows nowhere else. The snapshot holds ids only: which manifests
#      went in is printed, keep that in the private run record.
npx tsx packages/analysis/scripts/datagen/verifySpellDamageClass.ts
# 6f1a. spells that cannot target their caster (SpellMisc Attributes_1 bit 19 "Exclude Caster", observed
#      universe) — the forward check of SELF_CAST_NOOP_EXTERNAL_IDS (test/selfCastNoopForward.test.ts, GH #167).
npx tsx packages/analysis/scripts/datagen/genExcludeCaster.ts
# 6f1a1. shapeshift aura → the creature type of its form (SpellEffect aura 36 → SpellShapeshiftForm.CreatureType,
#      observed universe) — `playerCreatureTypeAt` (utils/creatureType.ts, pipeline T312): which players a
#      creature-type-restricted control (`CONTROL_TARGET_CREATURE_TYPES`) lands on. After a refresh re-read the
#      descriptions behind that hand table and run scan5/t312 `controlLandedCreatureType` (the forward check).
npx tsx packages/analysis/scripts/datagen/genShapeshiftCreatureTypes.ts
# 6f1a2. press → the id its effect triggers as a second SPELL_CAST_SUCCESS at the target (SpellEffect Effect 96
#      CHARGE / 149 CHARGE_DEST with an EffectTriggerSpell, both ends observed) — `PRESS_TRIGGERED_CAST_IDS`
#      (castMissRows.ts / castPress.ts; GH #167.21). A new edge changes which follow-up row is read as the
#      press's impact: read the diff, do not just commit it.
npx tsx packages/analysis/scripts/datagen/genPressTriggeredCasts.ts
# 6f1a3. pressed aura → the dispel / steal spell its periodic trigger casts (SpellEffect aura 23
#      PERIODIC_TRIGGER_SPELL whose EffectTriggerSpell has Effect 38 / 126, both ends observed) —
#      `CHANNEL_TICK_DISPEL_IDS` (dispelKind.ts `channelPressOfTickDispel`; pipeline T215). A new edge makes
#      that spell's removals inside the press's duration deliberate: read the diff, do not just commit it.
npx tsx packages/analysis/scripts/datagen/genChannelTickDispels.ts
# 6f1b. shared charge pools (SpellCategories.ChargeCategory shared by ≥ 2 observed spells with charges;
#      Blessing of Protection ↔ Spellwarding, Holy Bulwark ↔ Sacred Weapon …). A press of one spends the
#      other's charge in the ledger (spendsSharedChargeOf, reliability round 2 W1e).
npx tsx packages/analysis/scripts/datagen/genSharedCharges.ts
# 6f1b2. override variants (SpellEffect aura 332 OVERRIDE_ACTIONBAR_SPELLS: variant → overridden spell that
#      draws on the same cooldown — same Category with a category cooldown, or the same charged ChargeCategory;
#      both observed; not a stage / cancel of the spell's own aura). Merged into SPELL_CANONICAL_IDS and
#      offensiveEffectCdId (F20 D23: Predator's Wake 1259431 → The Hunt 1246167). A form / hidden-aura
#      override is in no talent-replace table — this is the completeness check for that shape.
npx tsx packages/analysis/scripts/datagen/genOverrideVariants.ts
# 6f1b2a. shapeshift-form auras (SpellEffect aura 36 MOD_SHAPESHIFT on the spell's own aura; observed only).
#      A form's REMOVED → APPLIED up to FORM_AURA_REBROADCAST_GAP_MS apart is one aura (pipeline T417:
#      Ancient of Lore re-sent 2–3 ms apart around the form's own presses).
npx tsx packages/analysis/scripts/datagen/genShapeshiftForms.ts
# 6f1b3. buffs one dispel press removes per target (SpellEffect Effect 38, Magic: base points — Greater Purge
#      378773 and Fire Breath 357209 = 2). Read by the purge legend and the missed-purge menu definition (F20 D31).
npx tsx packages/analysis/scripts/datagen/genPurgeRemovals.ts
# 6f1b4. dispel types a press removes from its own caster (SpellEffect Effect 38, ImplicitTarget 1: Stoneform /
#      Fireblood = Magic, Curse, Disease, Poison, Bleed). breakRemovesCc's second encoding: a self-cleansing break
#      names the Magic / Poison silence it ended (T370, GH #143 item 2).
npx tsx packages/analysis/scripts/datagen/genSelfDispelTypes.ts
# 6f1c. summon spells (SpellEffect 28 SUMMON on the spell or one EffectTriggerSpell hop). CD_OUT_OF_RANGE
#      abstains on them — the payoff is a pet, not the owner's position (reliability round 2 W1f).
npx tsx packages/analysis/scripts/datagen/genSummonSpells.ts
# 6f1d. root auras (SpellEffect aura 26 / 455 on the spell itself). ROOT_SPELL_IDS = the root DR class ∪
#      these — the DR class misses roots with no DR (Ice Nova); read by [ROOT] and the kick run budget.
npx tsx packages/analysis/scripts/datagen/genRootAuras.ts
# 6f1d1. vision-obscuring auras (SpellEffect aura 322 MOD_INTERFERE_TARGETTING on the spell, observed) and the
#      area casts that drop one (Effect 179 CREATE_AREATRIGGER, observed, same SpellName as an aura-322 spell:
#      Smoke Bomb 212182 / 359053 — its aura 212183 is never logged). What a "vision obscured" refusal names as
#      its cause (`visionObscuredCause`); none up → the client reason alone (pipeline T108).
#      Also writes refusedSpellAimGenerated.ts: whether a refused spell can aim at an enemy (ImplicitTarget on
#      every effect row, dummy rows included, one trigger hop) — at an enemy / friend only / not known; the
#      controls (Strike of the Windlord via its dummy row, Flash Heal, Holy Shock = not known) are asserted first.
npx tsx packages/analysis/scripts/datagen/genVisionObscuringAuras.ts
# 6f1d2. periodic damage auras (SpellEffect aura 3 / 53 / 89 on the spell itself, every id). What [ROT PRESSURE]
#      calls a DoT; `corpusFactScan5` `dotTableForward` checks both directions against the log's ticks.
npx tsx packages/analysis/scripts/datagen/genPeriodicAuras.ts
# 6f1e. cast → effect-aura table (triage G3, ruling A10 = both: DB2 nominates, the corpus verifies). Two
#      stages; the second is a corpus scan (raw lines, one process, a few minutes per ~1,800 files):
#      (1) nominations: same SpellName or an EffectTriggerSpell chain (≤ 3 hops) to an aura-bearing spell,
#          the cast end in the observed universe — plus every observed cast of a class one of whose talents
#          triggers a control (SpellCategories DiminishType; Deep Breath → Terror of the Skies 372245, F20)
#          → castEffectNominationsGenerated.json;
#      (2) verification: a pair is kept when the cast's caster (summons resolved) applies the aura after
#          the cast ≥ 10 times, ≥ 50 % of the aura's applications follow a nominating cast, and ≥ 50 % of
#          the hits come within 3 s — or ≥ 90 % of (≥ 10) aura applications with that cast in the 60 s before
#          them come within 3 s of its nearest one (a cast that applies it only sometimes: a stealth Rake's
#          stun 163505); a talent-only nomination needs the latter. A pair nominated by name alone is refused
#          when ≥ 50 % of its casts went out with the aura up and saw it REMOVED within 300 ms (not re-applied:
#          the cast eats it — Sheilun's Gift's clouds), or ≥ 50 % of its applications came from a summon
#          other than the one that cast (GH #169 item 2) → castEffectAuraGenerated.json (read by
#          data/castEffectAuras.ts). `--keep <old table>` makes an emit additive (the old pairs stay as they
#          were): for a rule change measured on a corpus that has lost files since — not for a season refresh.
#      test/castEffectAuras.test.ts pins the former hand rows (CC_CAST_EFFECT_AURA) — a row that fails the
#      new season's verification is a renumbered spell: find its live id, do not loosen the rule.
npx tsx packages/analysis/scripts/datagen/genCastEffectNominations.ts
npx tsx packages/eval/scripts/castEffectAuraScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-2026-08-28-newseason.txt --every 10 --emit
# 6f1f. Own absorb shields a press put up (fact6 F20, user ruling 1 2026-10-28) → ownShieldLinksGenerated.json
#      (read by data/ownShieldLinks.ts → the kill windows' `defenseless`): the Power Word: Shield family by
#      SpellClassOptions mask (DB2 only), and the riders — class-owned DB2 absorbs (a talent aura with no
#      SpellClassOptions row takes its carrying press's class) that ≥ 90 % of the time go up within ±150 ms of
#      their holder's press of another spell (Chi Cocoon with Invoke Chi-Ji; the rate counts only holders whose
#      carrying press is logged that round — the Devourer's Shift writes no cast row) and absorb; passive procs,
#      deferrals and never-absorbing auras stay out. Emitted 2026-10-28 on the 605 files (90 % kept); cross-check
#      the threshold with corpusFactScan5's `absorb` report() inventory.
npx tsx packages/eval/scripts/ownShieldLinkScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-2026-08-28-newseason.txt --every 10 --emit
# 6f2. Spell mechanic facts (GH #77, 2026-09-24): CC mechanic (SpellCategories / SpellEffect, one
#      EffectTriggerSpell hop, else the unique loss-of-control mechanic among same-named observed spells),
#      base cast time (SpellMisc → SpellCastTimes; 0 = instant), mechanic immunity (aura 77), all-school
#      immunity (aura 39 misc 127), casting lockout (aura 60 / 263). Aura 147 masks are kept raw and read as
#      UNKNOWN (bit order contradicted by the corpus). `silenceable` = SpellCategories.PreventionType silence
#      bit (2026-10-01, kick-eaten first-success cut). Controls are asserted before writing.
npx tsx packages/analysis/scripts/datagen/genSpellMechanics.ts
# 6g. Damage mitigation table (#17 foundation; whitelist = big ∪ external 35 items, curated overrides in mitigationData.ts).
#     Percentages are PvP-scaled: aura87 EffectBasePointsF × SpellEffect.PvpMultiplier via lib/pvpMultiplier.ts
#     (user ruling 2026-09-04 "PvP 值为官方值", BACKLOG #41 — Divine Protection 20 → 35, Ardent Defender 30 → 45,
#     Survival of the Fittest 30 → 25). A changed pct turns mitigationVerdicts.test.ts red (officialPct drift):
#     re-sign the verdict row, do not edit the generated number.
npx tsx packages/analysis/scripts/datagen/genMitigation.ts
# 6g2. Talent-granted damage reduction (2026-08-18; zhCN tooltip predicate over the talent universe
#      incl. the PvP pool; two positive controls throw on failure — 473909 知识古树 / 431873 瞬息之隔.
#      Registered in the manifest but MISSED by the 69382 season refresh because this runbook lacked
#      the line — the manifest records artifacts, only this file drives regeneration.)
#      Percentages PvP-scaled through lib/pvpMultiplier.ts too (Roar of Sacrifice 15 → 25, 百战之创 5 → 3).
npx tsx packages/analysis/scripts/datagen/genTalentMitigation.ts
# GH #155: talent duration extensions read off the tooltips; verify them on
# the corpus before trusting a changed entry (talentDurationVerify, §7b)
npx tsx packages/analysis/scripts/datagen/genTalentDurations.ts
# 6h. Usable while CC'd table (SpellMisc NAMED attribute bits since 2026-09-04, BACKLOG #41 (8): stunned = 163 ∪ 378,
#     feared = 177, confused = 178 — names from SimulationCraft's sc_spell_info.cpp attribute table / TrinityCore
#     SharedDefines.h; the 2026-08-14 bit SEARCH had picked 10#13 "Reset Cooldown on Encounter End" as the second stun
#     bit and admitted 213 observed long cooldowns). usableWhileCcAnchors.ts is the verification gate: a non-null anchor
#     that disagrees with the bits aborts the run — re-rule the anchor or the bit table, never relax the gate. Emits all
#     three dimensions over the observed corpus; cooldowns.ts consumes stunned (USABLE_WHILE_CC_SPELL_IDS) and exposes
#     feared / confused (no pipeline consumer yet — wiring them into an accusation is a value-gate question). Non-stun
#     hard CC is still forgiven unconditionally by every consumer (wasLockedOutByStunOnly etc.).
npx tsx packages/analysis/scripts/datagen/genUsableWhileCc.ts
# 6i. Official targeting flags (GH #28; SpellEffect.ImplicitTarget over the mined universe —
#      "does pressing this reach a friendly unit other than the caster". Consumed by
#      cooldowns.ts's canHelpAnotherUnit, which gates every "you had X and your teammate
#      died" surface. The script asserts BOTH directions of ground truth before it writes:
#      every externalDefensiveSpellIds entry must come out ally-reaching, and a control set
#      of personal defensives must come out self-only. Non-zero exit = a patch introduced a
#      SpellImplicitTarget value the decode table does not know; add it there with evidence,
#      do NOT relax the assertion. The same walk also writes spellAllyTargetKindGenerated.json
#      (T302): "unit" when a press's own rows name one ally (ImplicitTarget 21 / 57), "area"
#      for any other ally target — read by spellRangeGroundTruth's readsNoDestRow. It asserts
#      a one-ally list (Pain Suppression, Prescience, Spatial Paradox, …) and an area list
#      (Power Word: Barrier, Angelic Feather, …) the same way.)
npx tsx packages/analysis/scripts/datagen/genSpellTargeting.ts
# 6j. Official school / immunity facts (GH #29 阶段 1; SpellMisc.SchoolMask +
#      SpellEffect aura 39/77 —— 「这法术是什么学派」与「这个免疫挡哪些学派/机制」。
#      消费方 data/spellSchools.ts 的 immunityCoversSpell,给 cc-avoidable 判定
#      「你本可以用 X 躲这个控」。非零退出 = 学派/免疫真值对照组不匹配(如
#      保护祝福不再是纯物理免疫),按实测改对照组,不要放宽断言。)
npx tsx packages/analysis/scripts/datagen/genSpellSchools.ts
# 6k. Ability effect facts (GH #29 阶段 2 地基;SpellEffect aura69 吸收 /
#      Effect 10,136 + aura 8,20 治疗(按 ImplicitTarget 分自愈与他愈)/ aura118,259
#      受治疗增益 / aura31 加速。消费方 data/abilityProfile.ts。非零退出 = 正反
#      对照组不匹配(如自由祝福的 0 点 aura31 死槽又被当成加速),按实测改规则,
#      不要放宽断言。)
#      healingReceivedPct / moveSpeedPct PvP-scaled through lib/pvpMultiplier.ts (2026-09-04). moveSpeedPct was
#      called hastePct until 2026-09-04: aura 31 is A_MOD_INCREASE_SPEED (SimC data_enums.hh), movement, never haste.
npx tsx packages/analysis/scripts/datagen/genAbilityEffects.ts
# 6l–6n. Three manifest-tracked artifacts this runbook had never listed (found by the 2026-09-04 69587 refresh —
#      the manifest records artifacts, only this file drives regeneration, same trap as 6g2 in 69382):
#      spell mana cost ([MANA] context), the parser-compat spec/class enums, and the spec icon table.
npx tsx packages/analysis/scripts/datagen/genSpellManaCost.ts
# Regenerate the conservative spend set from both inventories before the manifest (§7b).
npx tsx packages/analysis/scripts/datagen/auditManaSources.ts --write
npx tsx packages/analysis/scripts/datagen/genCombatUnitEnums.ts
npx tsx packages/analysis/scripts/datagen/genSpecIcons.ts

# Action windows and replay recharge. Prepare ACTION_INPUTS first (section 7b.1).
python3 packages/analysis/scripts/datagen/actionWindows/refresh.py "$ACTION_INPUTS"
# 7. Manifest summary
npx tsx packages/analysis/scripts/datagen/writeManifest.ts
```

If any script exits non-zero: display error, stop, and report to the user; do not proceed with subsequent scripts.

### 4b. Empirical Verification of Official Tables (2026-07-25 Lesson: Official ≠ Exemption from Verification)

Official DB2 tables themselves may be incomplete or link fields to incorrect IDs: SkillLineAbility lacks 12.x modern
trait abilities (a pure spellbook gate will falsely eliminate 20+ real keybinds like Cleanse/Penance); DR/dispel
fields link to **aura IDs**, whereas manual tables often write cast IDs (Shockwave 46968 dead entry). After introducing or
refreshing any official criteria, measure error rates in both directions on real corpus (manual review of false-positive list +
spot checks of false-negatives) before applying, with accompanying re-scans: parserInvariants / confidenceAudit / evidenceDist.

### 5. Curated Catalog Validation (Manual Adjudication Gate)

```bash
DATAGEN_CACHE=$DATAGEN_CACHE npx tsx packages/analysis/scripts/datagen/validateCatalogs.ts
```

Non-zero exit = curated IDs invalidated in the new build. Adjudicate manually item by item:

- Spell removed but still needed for historical logs → Add to `KNOWN_REMOVED_SPELLS` in `validateCatalogs.ts` (note spell name and adjudication date)
- Spell renamed / ID changed → Fix corresponding curated catalog
- Catalog typo → Fix catalog

### 6. Regression Gate

```bash
npm test --workspaces && npm run typecheck --workspaces --if-present
```

### 7. Whitelist Rot Check (Corpus Coverage Regression)

New builds often accompany ability reworks / ID changes, causing curated whitelists to rot silently (2026-07 spec-level audit:
Frost Mage / Windwalker / Survival Hunter none-tracked rate was 100%, root cause was entirely reworks). After data refresh, rebuild sample prompts on recent
corpus and check two rates:

```bash
# Enemy CD tracking gap: calculate none-tracked rate by spec (check denominator! Absolute numbers can be deceptive)
grep -rB6 "<cooldowns>none tracked" <runDir>/prompts | grep -o 'spec="[^"]*"' | sort | uniq -c | sort -rn
# DR category gap: any [DR: spell:<id> fallback rendering indicates missing mapping
grep -rho "\[DR: spell:[0-9]*" <runDir>/prompts | sort | uniq -c
```

If any spec rate spikes → Supplement via "corpus empirical evidence" workflow: mine SPELL_CAST_SUCCESS for that spec to find new
burst IDs (filtering with CD data will **happen to miss new IDs**; inspect unfiltered top first, then add overrides;
CD/duration measured empirically from corpus: min inter-cast gap / median buff applied→removed).
Known expected gaps (do not falsely report): Retribution Radiant Glory passive AW, Enhancement Doom Winds per-strike
proc — cast-type trackers cannot resolve these; commented in spellCategories.ts.

Must be all green. If step 4a data calibration assertions fail due to new data: prioritize manually calibrated values → add correct values into `SPELL_EFFECT_OVERRIDES` (override layer always wins), do not modify tests.

### 7b. Reverse Pass — Curated Lists vs. the Current Season's Corpus (2026-08-21)

The §7b mana scan only covers sources in talentEffectInventoryGenerated. Effects outside that inventory, including 53390 and 54149, require a separate spend check. The generated uncertainty set combines priced targets of missing reductions with UNEXPLAINED_MANA_DEBITS. A cost between possible balances yields unknown. Run `node --import tsx packages/analysis/scripts/datagen/auditManaSources.ts --write` after review to rebuild uncertainManaDebitsGenerated.json. Run the command again without `--write` to check for drift.

§7b 法力扫描仅覆盖 talentEffectInventoryGenerated 中的来源。53390、54149 等清单外效果须另查实扣。缺失减耗行的定价目标与 UNEXPLAINED_MANA_DEBITS 合并为生成的不确定清单。可能余额跨过下一笔价格时返回未知。 核完来源后加 `--write` 重建生成表，再去掉参数复跑校验。

Run `node --import tsx packages/analysis/scripts/datagen/auditManaSources.ts` offline after regenerating both inventories. Compare negative SpellPower effects with MANA_COST_SOURCES and generated effect IDs. Review each missing source by spec, slot, tooltip, activation and observed debit. The last column lists priced mask or label matches before slot filtering, a school marker or a dash for no priced target. Nonnegative rows are explicitly unmodeled, including Divine Overload 1271077 (+20% Holy Light). Track unexplained Rejuvenation 774 and Holy Light 82326 net costs separately. Do not infer a discount from the mask alone.

离线重跑上面的命令，按专精、费用槽、说明、激活条件与实扣复核负值缺项。正值与零值另列为未建模，含 1271077 的圣光术加价。774 与 82326 的净消耗仍待解释。

Step 7 and the completeness check in the Notes are the **forward** direction (the corpus uses an id no list
knows). The reverse direction — a list asserts an id the corpus **never shows** — is the GH #23 shape (a patch
renumbered Unstable Affliction; `DISPEL_PENALTY_SPELLS` kept the dead ids looking authoritative for a whole
expansion). It is one set intersection per table, and it is now a standing tool:

```bash
# 1. Observed ids of the CURRENT season only (not the cumulative universe — that still carries every id ever
#    seen and hides staleness). The PvP archive manifest lists .gz files; the script gunzips in memory.
npx tsx packages/eval/scripts/observedSpellIds.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt \
  > $GLADLOG_EVAL_HOME/corpus/observedSpellIds-S<n>-archive-<date>.json
# 2. Every hand-maintained spell-id table (data/curatedIdRegistry.ts) against that set
npx tsx packages/eval/scripts/curatedRotScan.ts \
  --observed $GLADLOG_EVAL_HOME/corpus/observedSpellIds-S<n>-archive-<date>.json \
  --baseline packages/analysis/src/data/observedSpellIdsGenerated.json \
  --observed-damage /tmp/season-damage.json \
  --md $GLADLOG_EVAL_HOME/reports/curated-rot-<date>.md
#    The damage snapshot (`OBSERVED_SNAPSHOTS`) only grows; it is judged by the season's own damage ids, not by the
#    shared observed set: `observedDamageSpellIds.ts --manifest <season> > /tmp/season-damage.json` first (no --from).
#    What the report lists there is retired spells. They stay in the snapshot: older logs still hold them.
# 3. Forward checks with the same observed set: CC ids the official DR table has and the corpus shows, but
#    SPELL_CATEGORIES doesn't classify (→ [CC] labels / cc-cooldown candidates blind); and the dispel
#    ground truth vs getDispelType (the awk extraction from the Notes below, over .gz via gzip -dc).
npx tsx packages/eval/scripts/drGapScan.ts $GLADLOG_EVAL_HOME/corpus/observedSpellIds-S<n>-archive-<date>.json
npx tsx packages/eval/scripts/dispelCompletenessScan.ts <dispel-counts.txt>
# 3a. Signed dispel-verdict completeness (2026-09-30, triage missed-cleanse F-C6 / ruling A41): observed-dispelled
#    debuff ids with no signed row in data/dispelVerdicts.ts render the legacy tier as `verdict=unsigned` and skip
#    the 08-19 skip / timing gates. Corpus leg always; the archive leg (--manifest) counts their windows and menu
#    items. After A41-签: 22 unsigned ids (Earthgrab ×11,359 first) — the next drafting batch.
npx tsx packages/eval/scripts/dispelVerdictForwardScan.ts --manifest <newseason manifest> --every 30
# 3a'. Damage ids the class table was never asked about (2026-12-31): a direct hit inside an arena round whose id is
#    in neither observed list reads as "no weapon class" (Divine Arbiter 1306923 through Cloak of Shadows). GATE: the
#    number of such ids must be 0, exit 1 otherwise; so must a log that cannot be read, holds no round that ends in it,
#    or has a match the parser cannot build or an arena boundary it cannot read. The rounds and hits are the parser's
#    own (`GladLogParser`); what is outside them (dungeons, the open world) is not counted. Run it on every standing
#    corpus and on the season's fresh logs (2 min for 126 logs, 20 for the wide corpus: a tenth of its capture);
#    `verify/cycle.ts --manifest` runs it before each capture. Not 0: add the ids and regenerate the table (6f1-2).
npx tsx packages/eval/scripts/observedDamageSpellIds.ts --check --manifest <605> --manifest <1215> --manifest <wide>
#    Purger roster (2026-09-30, triage missed-cleanse F-P5): specs that removed an enemy buff in the corpus but
#    canOffensivePurge rejects (the Devourer DH and all Hunters were missing). Since 2026-10-01 (ruling P-P5b = C)
#    it is per removal: explained by the Magic-purge roster, by a scoped tool covering the removed aura
#    (Shattering Throw → immunity shields, Shiv → enrage, an observed Arcane Torrent → Magic buffs), or as a
#    cleanse of the player's own dispel types. Expect 0 in the "unexplained" column; a non-zero row is a new
#    tool or an id missing from SHATTERING_THROW_REMOVES / SHIV_REMOVES (data/scopedPurges.ts).
npx tsx packages/eval/scripts/purgerRosterScan.ts --manifest <newseason manifest> --every 30
# 3b. DR sharing (2026-09-25, reliability audit C5): does each DR override in DR_CATEGORY_MAP — and
#    any CC DB2 files under no category — really share (or not share) DR the way the table says?
#    Per spell under test: its full-duration rate right after each DB2 category vs with no
#    predecessor (a shared DR makes "full" impossible). Cyclone / Incapacitating Roar overrides were
#    removed on its first run (DB2 was right); Infernal Awakening 22703 shares none. ~35 s at
#    --every 30. drGapScan cannot see a CC DB2 leaves uncategorised — this can.
npx tsx packages/eval/scripts/drShareScan.ts --manifest <newseason manifest> --every 30 --spells 33786,99,22703
# 3b'. What a silence stops (2026-10-14, FT-R1011c follow-up): casts that went out inside a silence aura,
#    split by DB2 SpellCategories.PreventionType's silence bit (`isSilenceableCast` / `isUnsilenceableCast`,
#    the reading `intervalBlocksSpell` takes). Expect silenceable ≈ 0 per 10k; FLAG at ≥ 1. First run
#    (605 files, DB2 69587): silenceable 0.05 / 10k, unsilenceable 70 / 10k, no row 28 / 10k. ~1 min.
npx tsx packages/eval/scripts/silenceCastScan.ts --manifest <newseason manifest> --every 30
# 3b''. What a school LOCKOUT stops (2026-11-10, pipeline T46): presses of a spell of the locked school
#    inside an interrupt's lock, split by PreventionType (`isSchoolLockableCast` / `isSchoolLockExemptCast`,
#    the reading `intervalBlocksSpell` takes for a lockout). Runs on a 605 capture, through the slot. Expect
#    `notStoppedNeverOut` 0 and no pacify-only or exempt row whose out / refused contradicts its class in the
#    `t46 per spell` table (first half of the lock, then the whole lock). First run (605 files, DB2 70391):
#    silence bit out 7 / refused 1,371, pacify-only 0 / 33, PreventionType 6 4 / 0, 4 alone 0 / 2. A row that
#    another press writes and that goes out inside a lock belongs in `LOCK_IGNORING_CAST_IDS`. ~12 min.
npx tsx packages/eval/scripts/verify/run.ts <605 capture> --out <dir> --scans corpusFactScan5 --workers 6 --only lockedWentOut,notStoppedNeverOut
# 3c. Cooldown-changing buffs the ledger cannot see (2026-09-25, GH #106 follow-up): every aura a player
#    applied to themselves, fed through the talent generator's own target resolution against the spells
#    extractMajorCooldowns really put in that spec's ledger; reports UNSEEN (never reached — a talent that
#    grants the buff through a script), CONDITIONAL (reached, dropped as a finite buff) and MODELLED. First
#    run (605 files, 1,433 auras, DB2 69594): one UNSEEN — Heart of the Wild 319454 (Call of the Elder
#    Druid) +1 Frenzied Regeneration charge for Restoration Druid; logged, not modelled (BACKLOG §58).
#    Event-driven reductions (Frostbound Will per Rime, Anger Management per rage) are not buffs and stay
#    with the recast-floor table (6b-pre-9). ~12 min at --every 30; --from-dump re-runs pass 2 alone.
npx tsx packages/eval/scripts/auraCooldownModScan.ts --manifest <newseason manifest> --every 30 --dump <dump.json>
# 4. Buff durations: the two hand tables that assert how long a buff LASTS
#    (BUFF_DURATION_TALENT_MODIFIERS, CORPUS_DURATION_PATCHES) re-measured against
#    the season's own corpus. ROT = a registered entry no longer reproduces the
#    observed lifetime; GAP = an unregistered aura whose observation disagrees with
#    the predicate. Nothing here is auto-applied: the DB2 half of the evidence
#    (SpellClassOptions mask) is still a manual check, see the table's header.
#    Since 2026-09-22 (GH #65 item 4) it also re-measures every CORPUS_DURATION_PATCHES
#    value (PATCH block, same verdict rule as ROT) and prints the patch table's own
#    promotion bar on each GAP row (modal clean lifetime >= 60 % of >= 100 lifetimes,
#    LONGER direction only, control keeps its official number). `--dose-unclean`
#    counts SPELL_AURA_APPLIED_DOSE as a dirty segment — the stack-refresh guard the
#    09-07 batch used; use it whenever the run feeds a patch decision. ~0.5 s per
#    file: --every 120 ≈ 5 min, --every 30 (the GH #65 re-run, 2,110 files) ≈ 18 min.
#    A FLAG or a GAP nomination is then chased with `--detail <aura>[:<talentSpellId>],…`:
#    per aura, the observed distribution split by caster spec × log month × holder —
#    month drift = hotfix, spec split = specBaseSeconds, holder split = a modifier entry
#    (the third evidence leg). Legs (a)+(b) come from the M6 INVENTORY
#    (packages/analysis/src/data/talentEffectInventoryGenerated.json: misc0 = SpellModOp, 1 = duration;
#    targets[].via = mask OR label) — NOT from the talent catalog's `modsRaw`, which only lists the
#    class-mask half (aura 107/108) and misses every SpellLabel-keyed row (aura 218/219; 54 duration
#    rows, the 2026-09-22 lesson). The batch path: every inventory duration row as a (talent → aura)
#    pair, corpus split + predeclared promotion rule in durationTalentScan:
npx tsx packages/eval/scripts/durationCandidatesFromInventory.ts $GLADLOG_EVAL_HOME/reports/buff-duration-<date>/candidates.json
npx tsx packages/eval/scripts/durationTalentScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt --every 60 \
  --candidates $GLADLOG_EVAL_HOME/reports/buff-duration-<date>/candidates.json --tag inventory-<date>
#    When NO SpellMod in either encoding explains a tier, ask which ability PRODUCED the aura
#    (Game-Behaviour Rule 6): auraProducerScan.ts --auras <ids> splits lifetimes by the caster's cast
#    within 300 ms before each application (Survival of the Fittest's MM 3 s = Exhilaration via Smoke
#    Screen; Trick Shots 6 s = Volley's own 6 s); totemLifetimeScan.ts measures a pulsing totem by its
#    own last event, split by the owner's talent rank (Healing Stream 15 / 18 / 21.5).
#    PROMOTE = an increase that reproduces; REDUCTION-CONFIRMED = a decrease with its mechanism; a
#    multi-rank talent still needs the rank read (buffDurationScan --detail prints `holder rN`).
#    PENDING lines (2026-11-06): CC_DURATION_TALENT_MODIFIERS entries written on DB2 + tooltip alone
#    (`corpusPending`, e.g. Airborne Irritant → Blind −35 %, no holder in the corpus when added). Read
#    each one: holders measured near `expected` → drop `corpusPending`; holders elsewhere → a ruling.
#    (Airborne Irritant's was dropped 2026-12-08 on the per-lifetime columns over the archive's 105
#    holder files: 0 holder lifetimes longer than expected + 0.5 s. Its cell verdict stayed "not
#    promoted": Blind 2094 had 10 holder cells, under the 20-cell gate, and 427773 had 37 with only 8
#    near expected, most holder Blinds ending early. For a CC reduction read the `longer` column.
#    No entry is pending now.)
npx tsx packages/eval/scripts/buffDurationScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt --every 120 --gap --dose-unclean
#    A length that grows with presses after the application (TOOLTIP_PER_EVENT_DURATIONS,
#    SET_BONUS_PER_EVENT_DURATIONS — Recklessness under the Fury 2pc, GH #175) has no per-caster
#    value for the cell mode above: `--per-app <aura>,…` reads every clean lifetime against the
#    predicate AT its application, split by set holder (2026-11-09 on the 605's 29 Recklessness
#    files: holders 32 of 48 exact, 5 at the static 18 s; non-holders 111 of 187 at 18 s).
#    Re-run it for every aura in both tables each season:
#    buffDurationScan.ts --manifest <same> --per-app 1719,79206
#    REDUCTIONS (pipeline T48, 2026-11-10): durationTalentScan never promotes one (rule 7), so the
#    corpus leg of a shortening row is scan5/t48 `shortenedDuration` over a capture: every DB2
#    duration reduction (inventory misc0 1, negative, both encodings) × the holders' clean lives,
#    summons included (SPELL_SUMMON → UNIT_DIED); auras through `cleanAuraRuns`, the per-app reader. Its report lists each pair as lives / at the
#    model's length / at the cut length; a `shortLife` violation is an UNPRICED pair whose lives sit
#    at the cut length. Add a row when lives at the cut length are ≥ 5 and none sit at the uncut one.
#    Known open (FLAGged, not priced): Tear (4 lives). Ebon Fever → Virulent Plague / Dread Plague is
#    priced since pipeline T193 (2026-11-24) although lives sit at the uncut length too (149 / 14 at
#    18 s, 36 / 9 at 24 s): the plague is kept running with no REFRESH row, so lives land on every
#    second past 18 s (raw histogram: 176 at 18 s, 53 at 23 s, 53 at 24 s) — 24 s is no peak. A life a dispel, a death or the
#    round's end closed is no sample (the report's last column counts those dropped).
#    npx tsx packages/eval/scripts/verify/run.ts <capture> --out <dir> --scans corpusFactScan5 --only shortenedDuration --workers 6
# 4. Official durations vs the game (GH #44 tail, 2026-09-02): every CC / root id's observed aura lifetime
#    (APPLIED→REMOVED, 0.5 s-bin mode) against ccFullDurationSeconds (DB2 PvP duration + CORPUS_DURATION_PATCHES).
#    ~1 min on every 30th archive file. A FLAG row is a ruling question — DB2 wins unless the corpus contradicts it
#    this clearly (Binding Shot 2 s vs 3.0 s ×1084 was the one that did); fix goes into CORPUS_DURATION_PATCHES.
npx tsx packages/eval/scripts/ccLifetimeScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt --every 30
# 5. Offensive cooldowns, FORWARD (2026-09-18): which >= 45 s buttons DPS players press lift their own damage
#    like the registered OFFENSIVE_CD_SPELL_IDS do, yet are not in the table. The pair of step 2 for that table:
#    rot found 137639 dead, nothing could find that its successor Zenith was never listed. ~25 min on every 20th
#    file. `report` prints the registered cooldowns' own lift distribution as the yardstick; there is NO baked-in
#    cut — read a high lift together with `coPressed` (rides along with a registered cooldown) and the profile
#    column (items / racials / CC pressed during a go). Additions are a ruling, never automatic. Also read the
#    REGISTERED block bottom-up: a registered id with a tiny share next to an unregistered twin of the same name
#    is a renumber (Bladestorm 227847 5 % vs 446035 93 %). `--min-rating 0`: the lift is within-player,
#    within-round, and 2100+ alone leaves most specs under n = 30.
npx tsx packages/eval/scripts/offensiveCdGapScan.ts scan \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt --every 20 --min-rating 0 \
  --out $GLADLOG_EVAL_HOME/reports/offensive-cd-gap-<date>/cells.json
npx tsx packages/eval/scripts/offensiveCdGapScan.ts report \
  --in $GLADLOG_EVAL_HOME/reports/offensive-cd-gap-<date>/cells.json --min-n 50 --min-share 0.1
# 6. Racial ↔ PvP trinket lock (2026-09-25 W1j; by role since fact6 F20, 2026-10-28):
#    racialTrinketLockoutMs(id, isHealer) — Will to Survive 90 s DPS / tank, 60 s healer; the rest 30 s
#    (DB2 CategoryRecoveryTime of category 1166, healer cap = trigger 1228476's 60 s; the corpus chose
#    them). Cells per racial × role, racial → trinket split by whether the trinket's own cooldown was
#    still running, plus trinket → racial. Successes bound the lock from above, refusals
#    (ITEM_NOT_READY_REASONS, any locale) from below. FLAG = a press the table contradicts under
#    max(own cooldown end, press + lock); adjudicate every one. ~5 min on every 5th file.
npx tsx packages/eval/scripts/racialTrinketLockScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt --every 5
# 7. Major-cooldown ledger roster (2026-09-26, reliability round 2 W1g): forward — every cast with an
#    official cooldown ≥ MIN_CD_SECONDS that the player's ledger (extractMajorCooldowns) never admits,
#    with its official ability profile (WALL = mitigation / absorb / immunity); reverse — every
#    SPEC_EXCLUSIVE_SPELLS row a cast from an excluded spec contradicts (check it against the DB2 talent
#    trees before editing the row). ~10 min on every 30th file. A WALL near the top of the forward list is
#    a missing defensive; offensive rows belong to the offensive-set owners.
npx tsx packages/eval/scripts/ledgerGapScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt --every 30
#    The same forward pass against the RENDERED prompt (fact7 class 3): every press with an official
#    cooldown ≥ 30 s that no press line names, ranked by id at the end of the report; `offList` = on no roster key.
npx tsx packages/eval/scripts/corpusFactScan5.ts <capture> --only listGapPress
# 8. Talent replacement pairs (2026-09-26, reliability audit C1): TALENT_REPLACES is a hand table for the
#    CONDITIONAL replacements neither PvpTalent/TraitDefinition.OverridesSpellID nor the aura-332
#    replace_spell rows encode (Ancestral Swiftness 448861 → Nature's Swiftness 378081). Reverse — every
#    registered pair re-measured on raw casts (CONTRADICTED = a holder pressed the "replaced" spell; the
#    table is wrong or the pair became unconditional); forward — nominations (holders never cast Y,
#    non-holders do), each with counter-evidence, correlated talents and the spell holders press instead.
#    A nomination enters the table only with the tooltip sentence quoted in its note. ~5 min on every 30th file.
npx tsx packages/eval/scripts/talentReplaceScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt --every 30
# 9. Cast ranges vs the game (2026-09-26, range audit, GH #120): every targeted SPELL_CAST_SUCCESS on a
#    player is the game accepting the range at that instant; the scan compares caster → target distance
#    with spellRangeForCaster (DB2 range + held range talents + spec passives), per spell × spec. SHORT =
#    ≥ 2 % of casts land > model + 5 yd (a missing range talent / spec passive / wrong row — a "could not
#    reach" claim built on it is false); PLACEHOLDER = model ≥ 100 yd (DB2's vision-range row sits on a
#    triggered or effect id — the kick-eaten Skull Bash 100 yd bug); LONG is weak evidence (players rarely
#    use full range). Stealth openers, Charge, Shadowstep and other gap-closers read SHORT because the cast
#    line's position is sampled before the teleport — noise, not a range fact. Fix a real SHORT in datagen
#    with the DB2 mechanism (Game-Behaviour Rule: row + mask + this corpus split), never by hand. ~15 min
#    on every 20th file.
npx tsx packages/eval/scripts/spellRangeGroundTruth.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt --every 20 --limit 1000 \
  --out $GLADLOG_EVAL_HOME/reports/spell-range-<date>.json
# 10. Offensive-cooldown EFFECTS under another id (2026-09-26, GH #119): the completeness pair of
#    OFFENSIVE_EFFECT_ACTIVATION_IDS. Candidates come from DB2 only (EffectTriggerSpell ≤ 2 hops from every
#    registered cooldown, AURA_ONLY_ACTIVATION_IDS, registered activations); everything is counted inside the
#    round. Per candidate: the nearest cast of each root within ±3 s of every application (signed, exact id
#    vs same-name cast with its actual id, ambiguity counted — temporal association, never inferred from the
#    aura itself), presses followed by the aura, observed lifetimes from buildAuraIntervals vs the DB2 base
#    and the effective duration, raw-event patterns with examples, casters / unit-rounds, lift. Then the
#    forward residual (every aura id on a player the relations do not explain, one exclusion bucket per
#    application, all ids in the JSON), a self-applied / DPS / DB2 6–40 s slice ranked by lift with coPressed
#    and overlap with recognized offensive auras, and the auras that land on PETS (outside every aura
#    consumer). Admissions are a user ruling on the printed tables — no cut. ~6 min on every 30th file.
npx tsx packages/eval/scripts/offensiveEffectGapScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt --every 30 \
  --out $GLADLOG_EVAL_HOME/reports/offensive-effect-gap-<date>.json \
  --md $GLADLOG_EVAL_HOME/reports/offensive-effect-gap-<date>.md
```

npm aliases for the same three (identical flags): `npm run -w @gladlog/eval scan:rot` ·
`scan:dr-gap` · `scan:dispel`.

Read the report top-down: `gone` rows (in the baseline universe, absent this season) are the renumber
signature and get adjudicated first; `never` rows are either wrong-from-day-one or ids that legitimately don't
log as events (talent ids, passives). A table at 100% stale is the GH #23 case. When you add a new hand table
of spell ids anywhere in `packages/analysis`, register it in `curatedIdRegistry.ts` — the registry is the
index, and the rule was never the missing piece.

For non-player units (`CRITICAL_NON_PLAYER_NPC_NAMES` in `packages/analysis/src/context/timelineHelpers.ts`, the hand list of npcIds behind the `[UNIT DESTROYED]` prompt line and the English names of totem/guardian targets), `npcRosterScan.ts` checks the hand-maintained id list against the current season's corpus in both directions (a check `curatedRotScan` cannot perform because `curatedIdRegistry.ts` and `observedSpellIdsGenerated.json` are spell-id based):

```sh
# The --out file must not already exist
npx tsx packages/eval/scripts/npcRosterScan.ts \
  --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>-newseason.txt \
  --offset 3000 --limit 600 \
  --out $GLADLOG_EVAL_HOME/reports/npc-roster-<date>.json
```

In the reverse direction, inspect `reverse_listedButNeverSummoned` (listed npcIds with zero `SPELL_SUMMON` in the slice) as a lead rather than a verdict: look for the same unit name under a different npcId in `forward_unlistedAttacked` before deleting anything (e.g. on 2026-09-20, Psyfiend was listed as 121111 with 0 occurrences while the live 101398 was summoned 305 times and killed 146 times; Static Field Totem 179867 was absent from the 600-file slice but present in another sample, so absence alone was not proof). In the forward direction, review `forward_unlistedAttacked` sorted by `killedByOverkill`: an unlisted unit that enemy players actually kill is a candidate for the list, whereas one merely hit incidentally (damage guardians, `killedByOverkillShare` around 0.01) is not. For kill evidence, 12.x logs write no `UNIT_DIED` for totems/guardians; a kill is a damage event with `overkill > 0` (see `nonPlayerUnitKill`), and a summon with neither is `END UNKNOWN`, never 'survived'.


### 7b.1 Action windows and recharge verification

Run the generation step before writing the manifest. Prepare `ACTION_INPUTS` in private storage
for the pinned live build. Use separate main and holdout archives, with no repeated archive
between cohorts. Start with four absent output directories. The aggregate readers hash archives
and emit counts only. Do not commit the aggregates or the SimC query.

```bash
T=packages/eval/scripts/roundState
npx tsx "$T/paymentCensus.mts" "$ACTION_INPUTS/census-main" "${archives[@]}"
npx tsx "$T/paymentCensus.mts" "$ACTION_INPUTS/census-held" "${holdouts[@]}"
npx tsx "$T/powerWitness.mts" "$ACTION_INPUTS/witness-main" "${archives[@]}"
npx tsx "$T/powerWitness.mts" "$ACTION_INPUTS/witness-held" "${holdouts[@]}"
"$SIMC" 'spell_query=spell.id>0' | gzip > "$ACTION_INPUTS/simc-$DATAGEN_BUILD.gz"
```

After writing the manifest, run the same generator in read-only mode on a runner provisioned
with those inputs. Missing inputs, mixed builds or any byte difference fail the check.

```bash
python3 packages/analysis/scripts/datagen/actionWindows/refresh.py --check "$ACTION_INPUTS"
npx vitest run packages/analysis/test/mechanismBuilds.test.ts
```

| Generator | Main inputs | Output under analysis/src/actionWindows |
| --- | --- | --- |
| generate_gcd_timers.py | offGcdGenerated, observed spell IDs, SpellCooldowns | actionGcdTimers.json |
| generate_base_timers.py | observed cast IDs, SpellCooldowns, SpellCategories | baseTimers.json |
| generate_action_overrides.py | base timers, SpellEffect and override relations | actionOverrides.json |
| generate_gcd_categories.py | GCD timers, SpellCategory, SpellCategories | actionGcdCategories.json |
| generate_gcd_spell_haste.py | GCD timers, ally targeting, class, trait, effect, power and label rows | actionGcdSpellHaste.json |
| generate_action_effects.py | GCD timers, channel and ability data, SpellEffect, SpellMisc | actionEffects.json |
| recharge_sources.py | observed spell IDs, talent inventory, spell durations, SpellEffect, SpellMisc | ../data/rechargeSources.json |
| generate_action_power.py | census cohorts, observed casts, SpellPower, SpellCooldowns | actionPower.json |
| generateStepCosts.mts | witness cohorts, costs, durations, channels and effects | stepCosts.json |
| generateSimcModifiers.mts | witness cohorts, live SimC query, talent inventory, DB2 masks and durations | instantProcs.json |

On a runner with only the pinned DB2 cache, `--check --db2-only` verifies the first seven outputs.
The full ten-output check above is still required for a refresh.

The hand-reviewed `actionAreaReceipts.json` is covered by the reverse scan. Recheck each expired
mechanism in `data/mechanismBuilds.ts` against DB2 and real cases before extending its inclusive
range. Keep the upper bound at the last verified build. Never advance all rows by substitution.

### 7c. Standing Prompt-Level Scans (Shared-Predicate Audits)

Steps 7/7b audit the **id tables**. These three audit the **rendered prompt** and are equally standing
— run them after any data refresh, and after any change to the candidate menu or the timeline.
Their `--prompts` / `--dir` argument is an **A/B run's `prompts/` directory** (e.g.
`$GLADLOG_EVAL_HOME/ab/<abId>/treatment/prompts`), **not** the `runs/<runId>` root and not the arm
root — pointing at the arm root finds zero `.txt` files and exits 1, which reads like "clean".

```bash
# 1. crisis-HP ⟺ same-second [STATE] tick (11th hardFailure class; flag is --prompts, not --dir)
npx tsx packages/eval/scripts/crisisHpStateScan.ts \
  --prompts "$GLADLOG_EVAL_HOME/ab/<abId>/treatment/prompts" [--examples 5]
# or: npm run -w @gladlog/eval scan:crisis-hp -- --prompts <prompts-dir>

# 2. candidate-menu time facts vs fmtTime-floored timeline markers (13th hardFailure class)
npx tsx packages/eval/scripts/menuTRenderGridScan.ts \
  --dir "$GLADLOG_EVAL_HOME/ab/<abId>/treatment/prompts"
# or: npm run -w @gladlog/eval scan:menu-t -- --dir <prompts-dir>
```

Both re-run the _same_ function their hard-failure gate calls (`crisisHpStateProbes`,
`scanMenuTRenderGrid` in `promptQualityCheck.ts`) — there is no second implementation to drift.
The gate answers pass/fail on one prompt; these answer "how many, of what type, and here are
examples" over a whole corpus, which is what a before/after number needs.

**3. `signalOutcomeProbe.ts` — outcome reference probe for coaching signals.**
**Not on `main`.** It lives on branch `probe/signal-outcomes` at `abdf08df`; check that branch out to
run it. It walks the archive corpus (3,000 matches / 272,841 decision points in the 2026-08-30 run)
and asks, per signal, whether the thing the signal fires on actually precedes a worse outcome —
the instrument that replaced seven-dimension baselines for signal keep/retire rulings. Output landed
in `$GLADLOG_EVAL_HOME/reports/signal-outcomes-2026-08-30/`. Run it whenever a new season's data
could have moved a signal's grounding, and read it next to
[`docs/coaching-grounding-audit.md`](../coaching-grounding-audit.md).

### 8. Summary

```bash
git diff --stat packages/analysis/src/data/
```

Report: changed files, old/new builds, key counts (number of mined entries, talentModifiers ability count, spec count). Note the build number in the commit message.

## Notes

### Candidate-list completeness (2026-08-17/18 — read this before trusting any "official data covers it" claim)

Three generators (`genSpellEffects`, `genSpellClassMap`, `genSpellIcons`) mine DB2 only for ids returned by
`lib/candidates.ts`'s `collectCandidateIds`, and `genTalentModifiers` filters its output through its own
`trackedSpellIds`. Both lists are assembled from HAND-MAINTAINED tables. That makes them part of the predicate:
a spell nobody listed is not "absent from Blizzard's data", it is **never asked about**, and downstream that is
indistinguishable from "the game says no".

Both lists now include `observedSpellIdsGenerated.json` (corpus-observed ids) as a source — keep it that way, and
when adding a new generator of this shape, include it from the start. See CLAUDE.md's **Curated-List Completeness
Rule** for the measured cost (76.5% of all corpus dispels were invisible).

**A second universe on the same generator (2026-09-11).** `genTalentModifiers` also has a _talent-side_ universe —
`talentClassMap`, built from `talentIdMap.json` — and the SpellEffect scan skips any row whose SpellID is not in it.
PvP talents are not in the node tree, so every PvP-talent cooldown modifier was silently absent for the file's whole
life, even though the runtime (`applyCdModifiers`) has always checked `pvpTalentIds`. `genTalentMitigation` had already
hit and fixed exactly this ("PvP talents are NOT in the node tree — without this half the 473909 positive control is
missed entirely"); the two generators simply disagreed. `PVP_TALENT_POOL_GENERATED` is now a source here too:
tracked spells 360 → 402, +70 mined rows (Aura Mastery −30 s from Divine Vision, Evangelism −45 s from Ultimate
Radiance, Cleanse +4 s from Cleanse the Weak as a NEGATIVE `reduce_cd`, Purify +1 charge from Purification …).
When adding any generator that mines "what a talent does", check BOTH universes: which targets it may write, and
which talents it is willing to look at.

**The completeness check** (re-run it whenever a list changes): pull the ground truth out of raw.txt and ask what the
official path fails to explain, e.g. for dispels —

```bash
# every cross-unit DEBUFF dispel performed by a real dispel ability, by removed spell id
find "$GLADLOG_MATCH_DIR" -maxdepth 2 -name raw.txt -print0 | xargs -0 grep -h "SPELL_DISPEL" \
  | awk -F',' '$2 != $6 && $16 ~ /DEBUFF/ {print $13"|"$14"|"$10"|"$11}' | sort | uniq -c | sort -rn
```

then cross-reference the removed ids against `spellEffectGenerated.json`'s `dispelType`. Note the same file also
records self-removals — Disengage / Master's Call / Tiger's Lust / Rescue strip snares and are logged as
`SPELL_DISPEL` too, so filter to cross-unit (`$2 != $6`) and check the casting ability before concluding anything.

### DB2 gotchas found the hard way

- **`SpellCategories.DispelType` enum**: 1=Magic, 2=Curse, 3=Disease, 4=Poison, **11=Bleed**, 9=Enrage
  (soothe/Tranquilizing Shot territory — an OFFENSIVE dispel, not a defensive cleanse). 11 was missing from
  `genSpellEffects`'s map until 2026-08-18, so the whole Bleed branch (`BLEED_REMOVERS`, `canDefensiveCleanse`'s
  Bleed case) was dead code with no data to feed it.
- **Signs are meaningful — never `Math.abs` a cooldown effect.** `EffectBasePointsF` is negative for a reduction and
  positive for an INCREASE. Celerity (115173) → −5000 = Roll −5s; Unyielding Will (457574) → +20000 = Anti-Magic
  Shell **+20s** (wowhead: "increases its cooldown by 20 sec"). Stripping the sign turned that into a −20s
  reduction — a 40s error in the wrong direction, which would have the ledger claim AMS was ready 40s early.
- **Hero talents live in `heroNodes` / `subTreeNodes`**, not `classNodes`/`specNodes`. Any scan that walks only the
  latter two silently drops every hero talent (build 12.1.0.69273: 695 of them, carrying 44 CD/charge effect rows).
- **Charge abilities carry their cooldown as a charge-recovery aura** (`EffectAura=453`, `MiscValue_0` = the
  ChargeCategory, matched via the charge-category path), not as a `SPELLMOD_COOLDOWN` flat mod.
- **PvP variants usually get their own spell id** rather than a PvP-specific cooldown column (there is none in
  `SpellCooldowns`). Bloodlust: PvE `2825` = 40s/300s and is rejected in arena (corpus: 3 occurrences, all
  `SPELL_CAST_FAILED`); the usable PvP-talent version is `204361` = 10s/60s. Durations DO have a PvP column and
  `genSpellEffects` already prefers `PvPDurationIndex`.

### Talent lookups

`murlok.io` (note the spelling — not "murloc") serves per-spec talent pages with usable effect text, e.g.
`https://murlok.io/evoker/preservation/talents`. wowhead spell pages are JS-rendered and WebFetch reads only the
shell — the "cooldown" it returns is the cast time/GCD, not the real cooldown; use wowhead via search-result
snippets or the DB2 CSVs instead.

- Override layer maintenance tax (final judgment by spec on record): when a deviation from DB2 is corpus-evidenced, add `SPELL_EFFECT_OVERRIDES` / `CORPUS_DURATION_PATCHES` entries in place. **Do not** assume the deviation is "PvP not encoded in DB2" — it usually is: `SpellMisc.PvPDurationIndex` (durations; `genSpellEffects` prefers it) and `SpellEffect.PvpMultiplier` (percentages / coefficients / base points in PvP combat — 3,607 spells carry one ≠ 1 at 12.1.0.69404; Mortal Wounds −50 × 0.5 = −25 %, Lay on Hands 100 × 0.75 = 75 %). The old note "PvP durations / server-side modifiers are not encoded in DB2" cost the kick-lockout corpus scan (GH #62) and left the mitigation generators emitting PvE percentages (BACKLOG #41).
- `spellNames.json` at 12MB is expected; optimizing slow dev initial load is a separate matter.
- Icons are fetched at runtime + cached to disk, not involved in data updates.
