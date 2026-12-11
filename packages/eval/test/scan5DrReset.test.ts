import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import type { IRoundCtx } from "../scripts/scan5/ctx";
import { run as drReaderAgreement } from "../scripts/scan5/dr";
import { drResetBandLength } from "../scripts/scan5/fact10";

beforeAll(ensureAnalysisData);

const start = Date.parse("2026-11-28T00:00:00Z");
const aura = (
  event: LogEvent,
  spellId: string,
  spellName: string,
  offset: number,
) => ({
  logLine: { event, timestamp: start + offset },
  spellId,
  spellName,
  auraType: "DEBUFF",
  srcUnitId: "caster",
  destUnitId: "holder",
});

function inspect(
  run: (ctx: IRoundCtx) => void,
  spellId: string,
  name: string,
  lastEnd: number,
  apply: number,
  hold: number,
  printed: "Full" | "50%",
  options: { dispelled?: boolean; roundEnd?: number } = {},
) {
  const removed = apply + hold;
  const holder = {
    id: "holder",
    name: "Holder",
    spec: "71",
    reaction: 2,
    spellCastEvents: [],
    auraEvents: [
      aura(LogEvent.SPELL_AURA_APPLIED, spellId, name, lastEnd - 3_000),
      aura(LogEvent.SPELL_AURA_REMOVED, spellId, name, lastEnd),
      aura(LogEvent.SPELL_AURA_APPLIED, spellId, name, apply),
      aura(LogEvent.SPELL_AURA_REMOVED, spellId, name, removed),
    ],
    actionIn: options.dispelled
      ? [
          {
            extraSpellId: spellId,
            spellId: "527",
            spellName: "Purify",
            srcUnitId: "dispeller",
            srcUnitName: "Dispeller",
            logLine: {
              event: LogEvent.SPELL_DISPEL,
              timestamp: start + removed,
            },
          },
        ]
      : [],
  };
  const caster = { id: "caster", name: "Caster", spec: spellId === "117526" ? "254" : "63", reaction: 1 };
  const time = `${Math.floor(apply / 60_000)}:${String(Math.floor(apply / 1000) % 60).padStart(2, "0")}`;
  const violations: Array<[string, string]> = [];
  const counts: Record<string, number> = {};
  run({
    start,
    roundEndAt: start + (options.roundEnd ?? 160_000),
    owner: caster,
    units: [caster, holder],
    players: [caster, holder],
    unitOfPid: (pid: string) => (pid === "2" ? holder : undefined),
    lines: [
      `${time}  [CC ON ENEMY]  2(AWarrior) ← ${name} (by 1(FMage)) [DR: Stun ${printed}]`,
    ],
    bump: (check: string) => {
      counts[check] = (counts[check] ?? 0) + 1;
    },
    violate: (check: string, kind: string) => violations.push([check, kind]),
  } as unknown as IRoundCtx);
  return { counts, violations };
}

describe("scan5 DR reset evidence", () => {
  it("reads a naturally ended 3 s Polymorph in the reset tick as 50%", () => {
    const result = inspect(
      drReaderAgreement,
      "118",
      "Polymorph",
      109_180,
      129_377,
      3_000,
      "50%",
    );
    expect(result).toEqual({
      counts: { drReaderAgreement: 1 },
      violations: [],
    });
  });

  it("keeps checking a half-length claim outside the reset tick", () => {
    const result = inspect(
      drReaderAgreement,
      "118",
      "Polymorph",
      109_180,
      129_700,
      3_000,
      "50%",
    );
    expect(result.violations).toEqual([["drReaderAgreement", "ccTag"]]);
  });

  it("uses the logged Purify when the printed Binding Shot has no end note", () => {
    const result = inspect(
      drResetBandLength,
      "117526",
      "Binding Shot",
      16_173,
      36_391,
      1_559,
      "Full",
      { dispelled: true },
    );
    expect(result).toEqual({ counts: { drBandForcedEnd: 1 }, violations: [] });
  });
  it.each([
    { dispelled: true },
    { roundEnd: 131_000 },
  ])("rejects half-length evidence from an ineligible removal (%j)", (options) => {
    const result = inspect(
      drReaderAgreement,
      "118",
      "Polymorph",
      109_180,
      129_377,
      3_000,
      "50%",
      options,
    );
    expect(result.violations).toEqual([["drReaderAgreement", "ccTag:boundary"]]);
  });

  it("still checks 50% claims when Purify ended Binding Shot near half length", () => {
    const result = inspect(
      drResetBandLength,
      "117526",
      "Binding Shot",
      16_173,
      36_391,
      1_559,
      "50%",
      { dispelled: true },
    );
    expect(result.violations).toEqual([["drBandForcedEnd", "Binding Shot"]]);
  });

  it("keeps the length check when a logged dispel falls near full length", () => {
    const result = inspect(
      drResetBandLength,
      "117526",
      "Binding Shot",
      16_173,
      36_391,
      3_000,
      "50%",
      { dispelled: true },
    );
    expect(result.violations).toEqual([["drResetBandLength", "Binding Shot"]]);
  });

});
