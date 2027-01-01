# gladlog developer guide

**English** · [Chinese](developer-guide.zh-CN.md)

For people who need to read or modify this codebase. Read alongside: `CLAUDE.md` at the repo root (the hard rules), `docs/verifiability-roadmap.md` (the verification system as a whole), and [`docs/README.md`](README.md) (the documentation map — it says which documents are kept current and which are frozen; design history lives in `docs/plans/` + `docs/specs/` up to 2026-08-05 and in `docs/superpowers/` after that).

## Development dependencies

- **Node 20+ / npm**: a single `npm install` covers every workspace (that's all the product build needs).
- **rclone (optional)**: used only by `corpus-tools` for archiving the PvP corpus to Google Drive (`syncPvpLogsToDrive.ts`); it never ships in the product. Install with `brew install rclone` on macOS or `winget install Rclone.Rclone` on Windows, then run `rclone config` once to create a Google Drive remote named `gdrive` (details in `.claude/skills/fetch-pvp-logs`). If it isn't installed or configured, the script prints the same instructions rather than hard-failing.

## Architecture overview

```
WoWCombatLog*.txt
   │  (worker process tails it with a checkpoint; or importLogs does a one-shot full pass)
   ▼
@gladlog/parser        L1 line decoding → L2 match segmentation → L3 collection into a GladMatch/GladShuffle doc
   │
   ▼
desktop main           MatchStore (one directory per match: meta.json + match.json + raw.txt,
   │                   NDJSON index) · AI service (findings generation/caching/marking/aggregation) · IPC
   ▼
desktop renderer       report/derive/* (pure functions over the doc) → the three view UIs
   │                   when an analysis predicate is needed: toLegacySafe(doc) → @gladlog/analysis
   ▼
@gladlog/analysis      the combat analysis core: CC / dispel / positioning / death / window analysis
                       plus prompt construction (data catalogs = curated whitelists + datagen output)
@gladlog/parser-compat conversion layer from the new doc to the old ICombatUnit shape (analysis's input)
@gladlog/eval          the prompt/response quality evaluation toolchain (corpus building, coverage gates, score validation)
```

The packages: `parser` (pure parsing, no dependencies), `parser-compat` (shape conversion), `analysis` (analysis + prompts + game data), `desktop` (the Electron app), `eval` (evaluation scripts), `corpus-tools`, and `log-pipeline` (cross-machine log relay).

The diagram above is the short version. For the full picture — every main-process
service, where data lands on disk with measured sizes, the cross-cutting
constraints, and five "start reading here" paths — see
[architecture](architecture.md). Two packages also have their own READMEs:
[`packages/analysis`](../packages/analysis/README.md) and
[`packages/desktop`](../packages/desktop/README.md).

Before adding a predicate that both analysis and a gate will evaluate, check
[the predicate index](predicate-index.md) first — the repo's most expensive
recurring bug is the same fact computed two slightly different ways.

## Three iron rules (all three have been violated, and all three cost us)

1. **The gate predicate is the spec (shared-predicate rule)** — any two consumers of the same fact (analysis vs. verification gate, main vs. renderer, prompt vs. UI) must import the same constant or function, anchored to the rendered value (floored seconds). Eleven independent bugs in this codebase's history were all two copies of a predicate quietly diverging. The fix is always to make the consumers share the predicate, never to loosen the verification gate. See the root `CLAUDE.md`.
2. **Whitelists rot** — every curated set of spell IDs (CC, dispels, interrupts, burst cooldowns, icons) silently decays each patch. Before adding new tracking, get **corpus evidence** (mine SPELL_CAST_SUCCESS / SPELL_DISPEL and look at the per-spec **rate**, not the absolute count). Missing values (cooldowns, durations) come from corpus measurements (minimum inter-cast gap, median from buff applied → removed), never from guesswork. The data refresh procedure in `docs/commands/update-wow-data.md` includes a rot-regression check step.
3. **Deterministic verification first** — anything a deterministic gate can decide (coverage, invariants, differential oracle) does not go to an LLM judge, and any judge dimension a gate can anchor must cite measured numbers. Changes to the prompt builder go through `/eval-ab`; the exception is low-frequency events, where A/B lacks the power to decide — there, follow precedent, verify on the next baseline, and say so explicitly.

## Development loop

```bash
npm ci
npm -w @gladlog/desktop run dev                         # real Electron (VITE_FIXTURE_MODE=1 npm -w @gladlog/desktop run dev = preview without real data)
npm -w @gladlog/desktop run dev:ui   # browser-only report UI test bed, HMR, http://localhost:5199
npm run typecheck                   # whole repo (never tsc -b — it emits .js into src)
npm test --workspaces
```

**Before pushing changes** (run `npm run presubmit` — do not hand-type the old three-piece):

```bash
npm run presubmit
```

`npm run presubmit` is a superset of the CI `test` workflow's `static` and `unit` jobs — `verify:doc-commands` runs only locally (`eslint .` from repo root + `verify:doc-commands` + `typecheck` + all-workspace tests + `verify:vision` + `electron-vite build`). Do **not** hand-type the old three-piece (`npm test --workspace=packages/desktop && npm run typecheck && npx eslint .`): it skips `verify:vision` and the production build, and the build step is the only local check that catches a renderer value-importing `src/main/*` — dev and vitest both let that through until the packaged app dies. After pushing, watch it go green with `gh run watch <explicit run id> --exit-status`.

Lint warnings are ratcheted: `npm run lint` passes `--max-warnings` with today's count (1,572 on 2026-10-20 — 1,570 `no-explicit-any`, 2 `react-hooks/exhaustive-deps`), so a new warning fails lint, the presubmit and CI. Fix the warning rather than raising the number; when you remove warnings, lower the number in the root `package.json` in the same commit. `npm run lint:fix` sorts imports, but it hoists side-effect imports (`import "./x.css"`) to the top, so it can change evaluation order and the CSS cascade. A file whose import order matters disables `simple-import-sort/imports` at the top and says why (`packages/desktop/src/renderer/src/main.tsx`).

**Local test isolation in `analysis` and `eval`.** Locally, `npm test` in these two packages runs in two passes: test files listed in the package's `vitest.shared.json` share one module cache per worker (the big data tables load once instead of once per file — `npm test` for analysis + eval went 146 s → 52 s, median of 3 interleaved runs on 2026-09-12, with lower peak memory), and every other file runs isolated as before. CI always runs fully isolated. Admission is fail-closed: a new test file is isolated until you add it to `vitest.shared.json`, which you should do only if it does not mutate module, global or process state; a listed file that starts to (`vi.mock`, `vi.spyOn`, `process.env` writes, …) is vetoed automatically. Flag singletons (`CANDIDATE_TYPE_FLAGS`, `DISPEL_FEATURE_FLAGS`, `HEALER_OFFENSE_FLAGS`) must be restored with a saved copy — a guard fails any test that leaves them changed. If a failure appears only locally, rerun with `GLADLOG_TEST_ISOLATE=all npm test --workspace=packages/analysis` to tell a state leak from a real bug. Details: `packages/analysis/test/support/testIsolation.ts`.

**Desktop code conventions** (the three data-flow paths, the seekReq nonce pattern, the synthetic-injection fixture testing approach, and more) are collected in `.claude/skills/desktop-dev/SKILL.md` — read it before touching `packages/desktop`.

**Parser changes** must pass the differential oracle in the private repo (`oracle/`, `npm run gate`, comparing old and new parser output across 164 pairs of real matches).

## Test map

- `packages/parser/test` — L1/L2/L3 unit tests over synthetic lines, plus fixtures.
- `packages/analysis/test` — 600+ cases: analysis predicates, prompt construction, gate consistency.
- `packages/desktop` (`test/` plus `*.test.tsx` beside the source) — derive pure functions, component rendering (jsdom), and a real anonymized fixture (`test/fixtures/real-match-sample.json`, trimmed to the first 90s with no player deaths — to test death-related paths, clone it and inject synthetic events).
- `packages/eval` — unit tests for the coverage gates and the scoring contract.

### Real logs, log shapes and teeth (2026-10-24)

A root-cause pass over three weeks of fixes (299, none caught by a unit test, 86 % of the fixed functions already directly tested) found that tests met only the logs their authors imagined. Four tools answer that; use them for any new reader of log events:

- **Real logs.** The public wowarenalogs testlogs (third-party data, never committed — [DATA-COMPLIANCE](DATA-COMPLIANCE.md) §4) run in CI's `real-logs` job at a pinned commit: the parser's real-log suites, every COMBATANT_INFO decoding, and every arena round × healer / dps / recorder view → prompt → every hardFailure gate, zero allowed (`packages/eval/test/realLogGates.test.ts`). Locally: `GLADLOG_FIXTURES=<dir of .txt logs> npx vitest run --root packages/eval realLogGates`.
- **The log-shape matrix.** `packages/analysis/test/support/logShapes.ts` mutates a synthetic scenario through the quirks real logs have (lost REMOVED, same-ms re-broadcast, fractional-ms stamps, pet damage folded into the owner, DoT ticks, the aura-before-cast-row lag, reversed in-ms order), each with its measured frequency. A new reader states what must not change under the neutral shapes and what bounds it under the one that matters (`logShapeMatrix.test.ts`). A newly found quirk joins the list once.
- **Helpers that look like the app's events.** `test/ported/testHelpers.ts` writes damage in the production sign, a `logLine.lineIndex`, and no field a real event lacks; `testHelpersContract.test.ts` holds them to the converted real fixtures. A local helper in a test file should match the same shape.
- **Teeth.** `npx tsx packages/eval/scripts/mutationProbe.ts <src file>` mutates the file one operator at a time and lists the mutants no test kills. Run it on a predicate before calling its tests done. `packages/eval/test/gateWiring.test.ts` keeps every `check*` gate wired into `checkMatch`.

## Corpus verification (`packages/eval/scripts/verify/`)

A fix to the fact layer is measured over two corpora: the 605 (605 logs, 3,519 owner views) and the wide corpus (728 logs, 10,039 views). `verify/cycle.ts` is the one command: the damage-id gate (no id that hit inside a round may be unknown to the damage class table; seconds), capture, gates, family diff against a base, every scan, the check-by-check comparison.

```
npx tsx packages/eval/scripts/verify/cycle.ts --manifest <list> --out <dir> [--base <earlier pass>] [--ledger <file>]
```

Before it existed each scan was its own process that parsed the whole corpus: nine parses per run, the legacy match rebuilt per owner, 94 minutes on the 605 and 5.5 hours on the wide corpus. The same nine scans now take 6 and 17 minutes. `verify/run.ts` walks a capture once and hands each owner's context to every scan. Worker processes each read a contiguous run of the contexts, never cutting an archive; their accumulators are merged in order, so the reports equal a serial run check for check, in a fixed order (archive, round, owner). What keeps that true:

- **A scan is `{ run, report, state, load }`** (`verify/scan.ts`). Everything `report` reads must be in `state()`: `test/verifyRunner.test.ts` fails on an accumulator that does not cross the merge. A field that does not simply add (a capped list, a fixed-length array, an id's name) names its own rule in `merge`.
- **Rows are shared.** One legacy match per round serves every owner and every scan, so a check must never write to one: no in-place `.sort` on `auraEvents`. `--freeze` deep-freezes the rows and proves it.
- **A verdict cannot depend on what was read so far.** Across runs there is no "so far"; a corpus-wide verdict is judged in `finalize`, on the merged state (`scan5/singles1.ts`).
- **It fails closed.** Reports go to a staging directory and are published only after the context count, the unmapped list and every scan's own exit pass; the previous run's reports are removed first. A dead worker, a truncated state file, a gate that throws, an empty capture or a signal leaves no report, no worker and no temp file. The one thing kept is a finished walk whose join threw: its accumulators stay on disk and `--join-from <dir>` joins them without walking again (the directory records its capture, split and scan list, and nothing else is accepted). `verify/capture.ts` refuses a directory in use, an unreadable archive and a manifest listing one twice, and writes `capture.sha256` only for a capture that passed. `verify/compare.ts` fails on an unsigned rise with or without `--ledger`, and on a report or a check missing from one side. Each worker is capped at a 4 GB heap, and below 20 % free memory the workers are stopped.
- **Memory stays flat.** Past 1 GB of heap a worker writes its accumulators to disk at the next archive boundary and starts them over. Serializing copies the strings, so a kept fragment of a line stops pinning its archive's text. Without this the wide corpus ran the machine down to 15 % free; with it the lowest reading is 46 %, and the merge reads the parts in order.
- **The wide corpus has two more limits.** `--chunks N` cuts the walk into N runs, `--workers` of them at a time, so no process holds a third of the corpus and a chunk whose node died of SIGILL (seen on the WSL host) is walked again alone, three times at most. A scan's `--json` report is written piece by piece (`verify/jsonWrite.ts`): as one `JSON.stringify` the wide violations list is past V8's string limit. Neither changes a byte of a report (`test/verifyRunner.test.ts`; measured on the 605).

The three sizes of a pass differ only in the list: the **cover set** (`verify/run.ts --coverage` then `verify/coverSet.ts`: 117 of the two corpora's 1,332 archives, about 7 % of the raw bytes, exercise every live check and every failing one, except the few judged only after the merge, which `coverage-gaps.json` lists and the 605 pass reads), the 605, and the wide corpus. Which size a batch runs is the maintainer's call, batch by batch: a small change may need no corpus pass at all. A failure counts for the cover set only when its kind counts in the report's total: each scan's `inTotal` is read by both its report and `verify/coverage.ts`. Measured 2026-11-02: before that, the cover set reproduced 85 of the 91 checks failing on the full corpora; now 90, the last one judged only after the merge. Every check whose failure count rose must be signed `real` or `lag` in the ledger (`verify/compare.ts`); an unsigned rise fails the pass. `capture.sha256` hashes the rendered prompts independently of the shard count and of where the corpus sits (archive paths are read relative to the capture's archive root, `verify/captureHash.ts`; `verify/capture.ts --rehash <captureDir>` prints an older capture's hash under this reading), so two passes of one tree, on one machine or two, can be compared directly: that replaces rerunning the whole chain to check determinism.

## The eval system (prompt/response quality)

The eval runbooks live in `docs/commands/` (the full list of ten runbooks, one line each, is in [`docs/README.md`](README.md)); output lands in the private repo at `$GLADLOG_EVAL_HOME`. The three you will use most:

- **/eval-baseline** — evaluate the current state to find problems: build the corpus → deterministic quality gates (coverage / noise / leading words) → generate responses → three-pass scoring (anchored rubric + discriminant validity) → report and ledger.
- **/eval-ab** — controlled A/B validation of a prompt-builder change (same corpus, blind scoring, bootstrap CI). Note that the worktree must run `npm ci` — symlinks will silently fall back to the main checkout's code.
- **/calibrate-judge** — calibrate the judge before trusting its scores.

Known measurement facts: under Sonnet, a single-round accuracy Δ of ≲0.6 was noise (measured by 2026-07-20 test–retest, paired SD ≈ 1.3, n=50); under Opus 5.0 (calibrated 7/7 on 2026-09-15), A/B-derived paired SD was 0.57 for accuracy and 0.92 for focusCalibration (n=40, 2026-09-16); under Opus 5.5 (the judge since 2026-09-23, calibrated 7/7), the formal test–retest (n=50) gives accuracy paired SD 0.65 (MDE 0.18) and focusCalibration 0.40. Batch responder/judge subagents use Opus 5.5 (`claude-opus-5-5`, since 2026-09-23), the same model as the product coach default (`AI_DEFAULT_MODEL`). From 2026-09-12 to 2026-09-22 both were Opus 5.0, and before that Sonnet: noise floors, judge calibrations and baselines are tied to the model that measured them and are not directly comparable across a switch — re-run `/calibrate-judge` and a fresh baseline before comparing across one.

## Game data pipeline

`packages/analysis/scripts/datagen/`: pulls DB2 tables from wago.tools to generate spell names, effects, talents, icons, and so on, with the build recorded in `datagen-manifest.json`. Refresh for a new patch by following `docs/commands/update-wow-data.md` (which includes the manual adjudication gate for curated catalogs and the whitelist rot regression check).

## Releasing

GitHub Actions builds the Windows x64 and macOS installers natively on tag (no Wine). The electron-builder traps — pin electronVersion, don't add `files`, `extraResources`, macOS ad-hoc signing — are in `docs/BUILD-WINDOWS.md` and the commit history.

## Language policy

User-facing documents are bilingual: the list in `CLAUDE.md`'s "Bilingual Docs Rule" (thirteen top-level documents plus every `packages/<pkg>/README.md` that has a `.zh-CN.md` twin) is written in English as the canonical version, with a Chinese twin that must stay equivalent — update both or neither. Everything else is deliberately free-form and is mostly Chinese: source comments, CI and commit messages, `.claude/skills`, `docs/plans` / `docs/specs` / `docs/superpowers`, `docs/BACKLOG.md`, runbooks under `docs/commands/`, and the archived handoffs. Do not "fix" that by translating it, and do not add a `.zh-CN.md` twin to a document that is not on the list; if a new document is user-facing, add it to the list and ship both languages together.

## Where to start reading the code

- How a match becomes a report: `packages/parser/src/api.ts` → `packages/desktop/src/main/matchStore.ts` → `packages/desktop/src/renderer/src/report/derive/` → `report/components/MatchReport.tsx`.
- How a match becomes an AI prompt: `packages/analysis/src/context/buildMatchContext.ts` (the `useTimelinePrompt` path) → `matchTimeline.ts`.
- How a finding gets verified: `packages/analysis/src/analysis/` (candidateFindings → buildFindingsPrompt → auditFindings).
