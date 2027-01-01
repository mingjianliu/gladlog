/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t560 `controlReasonOffTable` (T560, codex 85-tk-L11-T560-1): a
 * reason another table words is no defect (#3), a press in its control's
 * REMOVED millisecond is inside it (#4), two spells refused in one ms are
 * two facts (#5).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { CONTROL_REJECT_REASONS } from "@gladlog/analysis/src/context/controlRejectedPresses";
import {
  refusalWhy,
  REJECT_WHY_UNWORDED,
} from "@gladlog/analysis/src/context/spellOutcomeLines";
import { beforeAll, describe, expect, it } from "vitest";

import { controlShaped, run } from "../scripts/scan5/t560";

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

// Garrote - Silence on the owner, 20-23 s
const garrote = (event: string, s: number) => ({
  spellId: "1330",
  srcUnitId: "Player-3-ROGUE",
  destUnitId: OWNER,
  logLine: { event, timestamp: at(s) },
});

// the check's denominator: one bump per refusal under exactly one control
let bumps = 0;
function scan(
  failed: Array<{ t: number; reason: string; spellId?: number }>,
  extraAuras: unknown[] = [],
): Array<{ kind: string; key: string }> {
  const out: Array<{ kind: string; key: string }> = [];
  bumps = 0;
  run({
    owner: {
      id: OWNER,
      auraEvents: [
        cyclone("SPELL_AURA_APPLIED", 10),
        cyclone("SPELL_AURA_REMOVED", 16),
        garrote("SPELL_AURA_APPLIED", 20),
        garrote("SPELL_AURA_REMOVED", 23),
        ...extraAuras,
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
    bump: () => {
      bumps++;
    },
    violate: (_c: string, kind: string, _ms: number, key: string) =>
      out.push({ kind, key }),
  } as any);
  return out;
}

// a control-shaped text the table lacks (the de template, a state no
// client writes)
const UNTABLED = "Das geht nicht, während Euer Status 'versteinert' ist.";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 controlReasonOffTable (T560)", () => {
  it("an untabled text under one control is flagged", () => {
    expect(scan([{ t: 12, reason: UNTABLED }])).toEqual([
      { kind: `m18 | ${UNTABLED}`, key: `${OWNER}#${at(12)}#355936` },
    ]);
  });
  it("an untabled text under a logged silence alone is flagged (B293-2 #3)", () => {
    expect(scan([{ t: 21, reason: UNTABLED }])).toEqual([
      { kind: `silence | ${UNTABLED}`, key: `${OWNER}#${at(21)}#355936` },
    ]);
  });
  it("a silence beside one control is read as that control (T678)", () => {
    // Garrote - Silence 11-14 s inside Cyclone's 10-16 s: before bec992a6e
    // the refusal at 12 s was checked as the Cyclone; then it was two kinds
    // and skipped
    expect(
      scan(
        [{ t: 12, reason: UNTABLED }],
        [garrote("SPELL_AURA_APPLIED", 11), garrote("SPELL_AURA_REMOVED", 14)],
      ),
    ).toEqual([{ kind: `m18 | ${UNTABLED}`, key: `${OWNER}#${at(12)}#355936` }]);
  });
  it("the short fr fleeing text is tabled (B293-2 #4)", () => {
    expect(CONTROL_REJECT_REASONS.control).toContain("Impossible en fuite");
    expect(scan([{ t: 12, reason: "Impossible en fuite" }])).toEqual([]);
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
    expect(scan([{ t: 16, reason: UNTABLED }])).toHaveLength(1);
  });
  it("two spells refused in one ms are two facts (codex -1 #5)", () => {
    const keys = scan([
      { t: 12, reason: UNTABLED, spellId: 370553 },
      { t: 12, reason: UNTABLED, spellId: 357208 },
    ]).map((v) => v.key);
    expect(new Set(keys).size).toBe(2);
  });
  it("a refusal not shaped like a control text is no defect (codex -1c #1)", () => {
    expect(
      scan([
        { t: 11, reason: "Must have a Melee Weapon equipped in the main hand" },
        { t: 12, reason: "必须在潜行中" },
        { t: 13, reason: "You do not have a pet." },
        { t: 14, reason: "Essence insuffisante" },
        { t: 15, reason: "在竞技场内不能那么做。" },
      ]),
    ).toEqual([]);
  });
  // Review L2 (2026-12-28, independent review round 1 P2; accepted by the
  // manager as a change of this scan's hits): these five texts have the
  // shape of a control text and no words of their own until that day, so a
  // refusal with one of them under a control was reported. They say "dead",
  // "shapeshifted" and "not on the ground" — no control causes them — and
  // now that `refusalWhy` words them the report is gone. The denominator
  // does not move, and a control-shaped text still unworded is still caught.
  it.each([
    "You are dead",
    "你死了",
    "Ihr seid tot",
    "Você está na forma metamorfoseada",
    "Impossible à utiliser au sol",
  ])(
    "a text worded on 2026-12-28 (%s): counted, no longer reported",
    (text) => {
      expect(controlShaped(text)).toBe(true);
      expect(refusalWhy(text)).not.toBe(REJECT_WHY_UNWORDED);
      expect(scan([{ t: 12, reason: text }])).toEqual([]);
      expect(bumps).toBe(1);
      // beside it, the unworded control-shaped text is reported as before
      expect(
        scan([
          { t: 12, reason: text },
          { t: 13, reason: UNTABLED },
        ]),
      ).toEqual([
        { kind: `m18 | ${UNTABLED}`, key: `${OWNER}#${at(13)}#355936` },
      ]);
      expect(bumps).toBe(2);
    },
  );
  it("the untabled text itself is still unworded", () => {
    expect(refusalWhy(UNTABLED)).toBe(REJECT_WHY_UNWORDED);
    expect(scan([{ t: 12, reason: UNTABLED }])).toHaveLength(1);
    expect(bumps).toBe(1);
  });
});

describe("controlShaped", () => {
  it("every table text, and a new state in each template, is shaped", () => {
    for (const t of [
      ...CONTROL_REJECT_REASONS.control,
      ...CONTROL_REJECT_REASONS.silence,
    ])
      expect(controlShaped(t), t).toBe(true);
    for (const t of [
      "Can't do that while petrified",
      "无法在石化时那样做",
      "Impossible lorsque vous êtes pétrifié(e)",
      "석화 중에는 불가능합니다.",
    ])
      expect(controlShaped(t), t).toBe(true);
  });
  it("other refusal classes are not", () => {
    for (const t of [
      "You can't do that right now.",
      "Not enough energy",
      "Requires combo points",
      "Must be in Stealth",
    ])
      expect(controlShaped(t), t).toBe(false);
  });
});
