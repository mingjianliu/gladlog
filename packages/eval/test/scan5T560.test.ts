/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t560 `controlReasonOffTable` (T560, codex 85-tk-L11-T560-1): a
 * reason another table words is no defect (#3), a press in its control's
 * REMOVED millisecond is inside it (#4), two spells refused in one ms are
 * two facts (#5).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t560";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const OWNER = "Player-1-EVOKER";
const CYCLONE = "33786";
const cyclone = (event: string, s: number) => ({
  spellId: CYCLONE,
  srcUnitId: "Player-2-DRUID",
  destUnitId: OWNER,
  logLine: { event, timestamp: at(s) },
});

function scan(
  failed: Array<{ t: number; reason: string; spellId?: number }>,
): Array<{ kind: string; key: string }> {
  const out: Array<{ kind: string; key: string }> = [];
  run({
    owner: {
      id: OWNER,
      auraEvents: [
        cyclone("SPELL_AURA_APPLIED", 10),
        cyclone("SPELL_AURA_REMOVED", 16),
      ],
    },
    start: START,
    rawStreams: () => ({
      available: true,
      castFailed: failed.map((f) => ({
        tSeconds: f.t,
        unitGuid: OWNER,
        spellId: f.spellId ?? 355936,
        spellName: "Dream Breath",
        reason: f.reason,
      })),
    }),
    bump: () => {},
    violate: (_c: string, kind: string, _ms: number, key: string) =>
      out.push({ kind, key }),
  } as any);
  return out;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 controlReasonOffTable (T560)", () => {
  it("an untabled text under one control is flagged", () => {
    expect(scan([{ t: 12, reason: "Unbekannter Grund" }])).toEqual([
      { kind: "m18 | Unbekannter Grund", key: `${OWNER}#${at(12)}#355936` },
    ]);
  });
  it("a reason another table words is no defect (codex -1 #3)", () => {
    expect(
      scan([
        { t: 12, reason: "Item is not ready yet" },
        { t: 13, reason: "No target" },
      ]),
    ).toEqual([]);
  });
  it("the arena's own restriction is no control defect (codex -1b #1)", () => {
    expect(
      scan([
        { t: 12, reason: "You can't do that in an arena." },
        { t: 13, reason: "No puedes hacer eso en una arena." },
        { t: 14, reason: "Vous ne pouvez pas faire ça en arène." },
      ]),
    ).toEqual([]);
  });
  it("the fr horror text is tabled (codex -1b #2)", () => {
    expect(
      scan([{ t: 12, reason: "Impossible lorsque vous êtes horrifié(e)" }]),
    ).toEqual([]);
  });
  it("a press in the REMOVED millisecond is inside the control (codex -1 #4)", () => {
    expect(scan([{ t: 16, reason: "Unbekannter Grund" }])).toHaveLength(1);
  });
  it("two spells refused in one ms are two facts (codex -1 #5)", () => {
    const keys = scan([
      { t: 12, reason: "Unbekannter Grund", spellId: 370553 },
      { t: 12, reason: "Unbekannter Grund", spellId: 357208 },
    ]).map((v) => v.key);
    expect(new Set(keys).size).toBe(2);
  });
});
