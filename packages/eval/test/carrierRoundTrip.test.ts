/**
 * Offline capture contract. GLADLOG_CARRIER_FIXTURES contains manifest.json,
 * logs/<file>.txt and base/<file>-1-<view>.gz (gzip JSON with a full prompt).
 * The manifest maps each reader group to a file, view and two SHA-256 digests.
 * Fixtures must be independent copies. Tests and reviewers may modify them.
 * Keep the private inputs outside the checkout. When configured, absent or
 * changed inputs must fail, never silently shorten this suite.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { buildFindingsPrompt, ensureAnalysisData } from "@gladlog/analysis";
import { buildMatchContext } from "@gladlog/analysis/src/context/buildMatchContext";
import { beforeAll, describe, expect, it } from "vitest";

import { buildRound, parseLines } from "../scripts/verify/rounds";
import {
  candidatesAsTheAppRuns,
  roundRawStreams,
} from "../src/corpus/appCandidates";
import { rawStreamsOfLines, readLogLines } from "../src/corpus/logLines";
import { splitTeams } from "../src/explore/storeAccess";
import {
  type CarrierObserver,
  unknownTimelineTags,
} from "../src/quality/promptCarriers";
import * as gates from "../src/quality/promptQualityCheck";

const root = process.env.GLADLOG_CARRIER_FIXTURES?.trim();
if (!root)
  console.warn(
    "Skipping private carrier captures: GLADLOG_CARRIER_FIXTURES is unset or empty.",
  );
const samples = [
  {
    group: "control",
    checks: [
      gates.checkKickWaitedOutConsistency,
      gates.checkKickEatenRefusedForAnotherReason,
      gates.checkKickEatenOwnCdInsideLockout,
      gates.checkKickEatenLowInsideLockout,
      gates.checkKickEatenRangeFacts,
      gates.checkRootSampledSeconds,
      gates.checkDeathSetupGaps,
      gates.checkCcEndCauseNotLogged,
      gates.checkHealingShortTail,
      gates.checkCcAvoidedMissType,
      gates.checkHealerExposureLegendCarrier,
      gates.checkOffensiveWindowSpikeMarker,
      gates.checkMenuTRenderGrid,
    ],
  },
  {
    group: "karma",
    checks: [
      gates.checkSyncWindowLockLength,
      gates.checkSyncWindowReadyCdHolders,
      gates.checkSyncWindowOwnerPart,
      gates.checkKarmaFedClause,
      gates.checkBurstLedgerSpellSpans,
      gates.checkSyncWindowRefConsistency,
    ],
  },
  {
    group: "damage",
    checks: [gates.checkVulnerableOwnerDamage],
  },
];
type Sample = { file: string; view: number; log: string; capture: string };

function readManifest(dir: string): Record<string, Sample> {
  const entries = JSON.parse(
    readFileSync(join(dir, "manifest.json"), "utf8"),
  ) as Record<string, Sample>;
  const validDigest = (v: unknown) =>
    typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  if (Object.keys(entries).length !== samples.length)
    throw new Error("Expected one carrier fixture per reader group");
  for (const { group } of samples) {
    const row = entries[group];
    if (
      !row ||
      typeof row.file !== "string" ||
      !/^\d+$/.test(row.file) ||
      !Number.isSafeInteger(row.view) ||
      row.view < 1 ||
      !validDigest(row.log) ||
      !validDigest(row.capture)
    )
      throw new Error(`Invalid carrier fixture for ${group}`);
  }
  return entries;
}

const manifest = root ? readManifest(root) : undefined;
const digest = (input: Buffer | string) =>
  createHash("sha256").update(input).digest("hex");
it("covers all twenty distinct readers", () =>
  expect(new Set(samples.flatMap((s) => s.checks)).size).toBe(20));
for (const { group, checks } of samples) {
  describe.skipIf(!root)(`carrier fixture ${group}`, () => {
    let stored: string[], rendered: string[];
    beforeAll(async () => {
      const { file, view, log, capture } = manifest![group]!;
      await ensureAnalysisData();
      const path = join(root!, "logs", file + ".txt");
      if (digest(readFileSync(path)) !== log)
        throw new Error(`Carrier log mismatch for ${group}`);
      const { full } = JSON.parse(
        gunzipSync(
          readFileSync(join(root!, "base", `${file}-1-${view}.gz`)),
        ).toString("utf8"),
      );
      if (digest(full) !== capture)
        throw new Error(`Carrier capture mismatch for ${group}`);
      stored = full.split("\n");
      const lines = readLogLines(path);
      const streams = rawStreamsOfLines(lines);
      const { legacy } = buildRound(parseLines(lines)[0], false);
      const { friends, enemies } = splitTeams(legacy);
      const owner = friends[view - 1];
      const context = buildMatchContext(legacy, friends, enemies, {
        owner,
        rawStreams: roundRawStreams(legacy, streams),
      });
      rendered = buildFindingsPrompt(
        candidatesAsTheAppRuns(legacy, owner.id, streams),
        context,
        owner.spec,
      ).split("\n");
      expect(unknownTimelineTags(rendered)).toEqual([]);
    }, 120000);
    for (const check of checks) {
      function assertParsed(lines: string[]) {
        const counts: Parameters<CarrierObserver>[0][] = [];
        const failures = check(lines, (c) => counts.push(c));
        expect(failures.length).toBe(0);
        expect(counts).toHaveLength(
          check === gates.checkMenuTRenderGrid ? 2 : 1,
        );
        for (const c of counts) expect(c.parsed).toBeGreaterThan(0);
      }
      it(check.name + " reads the pinned capture", () => assertParsed(stored));
      it(check.name + " reads real renderer output", () =>
        assertParsed(rendered),
      );
    }
  });
}
