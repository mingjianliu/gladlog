/**
 * Every real arena log in `GLADLOG_FIXTURES`, every round, three owner views
 * (healer / dps / recorder) → the prompt the app builds → every hardFailure
 * gate (`checkMatch`). Zero allowed.
 *
 * Why (weekly review 2026-10-24): 299 fixes in three weeks, none caught by a
 * unit test — the unit tests met only the logs their authors imagined. The
 * first run of this pipeline over the public wowarenalogs testlogs found two
 * product bugs no test had: COMBATANT_INFO decoding dropped players whose
 * interesting-auras list was three pairs (21 of 165 lines; rounds ran 3v2),
 * and a zhTW client's spell name leaked onto [KICK] lines (44 hardFailures).
 *
 * The logs are third-party data and never committed (DATA-COMPLIANCE §4):
 * CI's `real-logs` job sparse-checks-out a pinned commit of the public
 * repository at runtime and points `GLADLOG_FIXTURES` at it. Locally:
 *   GLADLOG_FIXTURES=<dir of .txt logs> npx vitest run --root packages/eval realLogGates
 * Without the variable the suite is skipped, as the parser's real-log
 * suites are.
 *
 * Each view is built twice: the bare context and the production findings
 * prompt (candidate menu + legend + context) — the menu-reading gates
 * (`checkMenuTRenderGrid`, …) only ever see a candidate row in the second
 * (codex 30-RV-01 #2: one six-round file, 0 menu rows → 18). The build is
 * `strict` and must write every round the parser yields that has an owner
 * of the view (`expectedCorpusRounds`): a per-file catch used to let a
 * generation error drop the file's remaining rounds and still pass (codex
 * 30-RV-01 #3).
 */
import { REFUSED_PRESSES_LEGEND } from "@gladlog/analysis/src/utils/refusedPressVisibility";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, describe, expect, it } from "vitest";

import { buildCorpus, type IndexEntry } from "../src/corpus/buildCorpus";
import type { CoverageManifest } from "../src/quality/coverageManifest";
import { checkMatch } from "../src/quality/promptQualityCheck";
import { expectedCorpusRounds } from "./helpers/corpusRounds";

const FIX = process.env.GLADLOG_FIXTURES ?? "";
const logs =
  FIX && existsSync(FIX)
    ? readdirSync(FIX)
        .filter((f) => f.endsWith(".txt"))
        // a battleground is not an arena match: no owner view of it is built
        .filter((f) => !f.startsWith("bg_"))
        .map((f) => join(FIX, f))
    : [];
const d = logs.length > 0 ? describe : describe.skip;

d("real logs → prompts → every hardFailure gate", () => {
  // Count across all six combinations. VULNERABLE has no healer example
  // in the public fixtures; promptCarriers tests its renderer directly.
  const parsed = new Map<string, number>();
  const checked = new Map<string, number>();
  const menuChecks = [
    "checkKickEatenCancelsCoverCastStopped",
    "checkCdHoardedOwnerFree",
    "checkCdHoardedAttemptInWindow",
    "checkKickEatenKickSilence",
    "checkStayedInForcedMove",
    "checkCdWasteReadScope",
  ];
  // No priority or backlash menu items in these logs. Production fixtures
  // in menuProducerKeys and menuEvidence exercise the three other readers.
  afterAll(() => {
    // Waited-out and outRangeable=yes do not occur in these public logs.
    // menuCarriers exercises both with real producer functions.
    for (const gate of [
      ...menuChecks,
      "checkKickEatenRefusedForAnotherReason",
      "checkKickEatenOwnCdInsideLockout",
      "checkKickEatenLowInsideLockout",
      "checkSyncWindowLockLength",
      "checkSyncWindowReadyCdHolders",
      "checkSyncWindowOwnerPart",
    ])
      expect(checked.get(gate) ?? 0, gate).toBeGreaterThan(0);

    for (const gate of [
      "checkKickWaitedOutConsistency",
      "checkKickEatenRefusedForAnotherReason",
      "checkKickEatenOwnCdInsideLockout",
      "checkKickEatenLowInsideLockout",
      "checkKickEatenRangeFacts",
      "checkSyncWindowLockLength",
      "checkSyncWindowReadyCdHolders",
      "checkSyncWindowOwnerPart",
      "checkRootSampledSeconds",
      "checkDeathSetupGaps",
      "checkSyncWindowRefConsistency",
      "checkKarmaFedClause",
      "checkHealingShortTail",
      "checkCcEndCauseNotLogged",
      "checkBurstLedgerSpellSpans",
      "checkCcAvoidedMissType",
      "checkHealerExposureLegendCarrier",
      "checkOffensiveWindowSpikeMarker",
      "checkMenuTRenderGrid",
    ])
      expect(parsed.get(gate) ?? 0, gate).toBeGreaterThan(0);
  });
  for (const prompt of ["context", "findings"] as const)
    for (const ownerFilter of ["healer", "dps", "recorder"] as const)
      it(`${ownerFilter} view, ${prompt} prompt: every round built, no hardFailure`, async () => {
        const out = mkdtempSync(
          join(tmpdir(), `gl-real-${ownerFilter}-${prompt}-`),
        );
        await buildCorpus({
          logPaths: logs,
          outDir: out,
          ownerFilter,
          prompt,
          strict: true,
        });
        // The CLI checks a persisted index, not the builder's in-memory entries.
        const entries = JSON.parse(
          readFileSync(join(out, "index.json"), "utf-8"),
        ) as IndexEntry[];
        expect(entries.length).toBeGreaterThan(0);
        // every round of every file: the parser's own rounds, in order
        const rounds = logs.flatMap((l) =>
          expectedCorpusRounds(l, ownerFilter),
        );
        expect(entries.map((e) => e.matchId)).toEqual(rounds.map((r) => r.id));
        const failures: string[] = [];
        let menuRows = 0;
        for (const [i, e] of entries.entries()) {
          const nnn = String(e.ordinal).padStart(3, "0");
          const manifest = JSON.parse(
            readFileSync(join(out, "manifests", `${nnn}.json`), "utf-8"),
          ) as CoverageManifest;
          const text = readFileSync(join(out, e.file), "utf-8");
          // whose log it is, before any gate that takes the line's word for it
          expect(
            `${nnn}${/ role="log owner"([^>]*)>/.exec(text)?.[1] ?? " (no owner line)"}`,
          ).toBe(`${nnn}${rounds[i]!.refusedPresses}`);
          expect(text.split(REFUSED_PRESSES_LEGEND)).toHaveLength(
            rounds[i]!.refusedPresses ? 2 : 1,
          );
          if (text.includes("<burst_ledger>")) {
            expect(e.healerHeldBurstOverlaps).toHaveLength(
              [...text.matchAll(/^\s*Burst #\d+ — /gm)].length,
            );
          }
          menuRows += text
            .split("\n")
            .filter((l) => l.trimStart().startsWith("- id=")).length;
          const { hardFailures, carrierCounts } = checkMatch(e, text, manifest);
          // No missed-sync window in the reference logs lacks a complete
          // timeline join. A rename or dropped row must not lower coverage.
          for (const gate of [
            ...menuChecks,
            "checkKickPriorityRefConsistency",
            "checkBacklashRefConsistency",
            "checkBacklashDispelWasPressed",
          ]) {
            const observed = carrierCounts[gate];
            expect(observed?.unjudged, gate).toEqual({});
            expect(observed?.checkedRows, gate).toBe(observed?.parsed);
          }
          const locks = carrierCounts.checkSyncWindowLockLength;
          expect(locks?.unjudged).toEqual({});
          expect(locks?.checkedRows).toBe(locks?.parsed);
          for (const [gate, counts] of Object.entries(carrierCounts)) {
            checked.set(gate, (checked.get(gate) ?? 0) + (counts.checked ?? 0));
            parsed.set(gate, (parsed.get(gate) ?? 0) + counts.parsed);
          }
          for (const f of hardFailures)
            failures.push(`${nnn} ${e.matchId.slice(0, 8)}: ${f}`);
        }
        // the findings prompt carries the candidate menu the gates read; the
        // bare context never does
        if (prompt === "findings") expect(menuRows).toBeGreaterThan(0);
        else expect(menuRows).toBe(0);
        expect(failures).toEqual([]);
      }, 600_000);
});
