/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5/t17 `noManaCostOffBase`: a [RES] `(no mana a/b)` tag's b against the
 * cost the owner's own cast rows imply (GH #129.1). The shape is 3282debd's:
 * a Holy Paladin whose max mana is above base, Divine Toll printed `8.2k`
 * (3 % of the max) where base prices it 7,500.
 */
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t17";

const START = 1_000_000;
/** the round's length; a row after it is a later Solo Shuffle round's */
const ROUND_MS = 120_000;
const HOLY_LIGHT = "82326"; // 7 %
const DIVINE_TOLL = "375576"; // 3 %
const VIVIFY = "116670"; // 3 % (Mistweaver)

const cast = (spellId: string, atMs: number, cost?: number): any => ({
  spellId,
  timestamp: START + atMs,
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: START + atMs },
  ...(cost !== undefined ? { powerCosts: [{ type: 0, cost }] } : {}),
});

function scan(
  owner: any,
  lines: string[],
): { checked: number; seen: string[] } {
  const seen: string[] = [];
  let checked = 0;
  run({
    lines,
    owner,
    start: START,
    legacy: { startTime: START, endTime: START + ROUND_MS },
    violate: (check: string, _k: string, _t: number, _f: string, d: string) =>
      seen.push(`${check}: ${d}`),
    bump: () => {
      checked++;
    },
  } as any);
  return { checked, seen };
}

const paladin = (casts: any[]) => ({
  name: "Paladin",
  spec: "65",
  spellCastEvents: casts,
});

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5/t17 noManaCostOffBase", () => {
  it("a percentage cost priced on the max is caught, on base it passes", () => {
    const owner = paladin([cast(HOLY_LIGHT, 5_000, 17_500)]); // base 250,000
    expect(
      scan(owner, [
        "      [RES] rdy:Δ +Divine Toll(no mana 4.1k/8.2k) +Blessing of Sacrifice  cd:—",
      ]).seen,
    ).toEqual([
      "noManaCostOffBase: Paladin Divine Toll 375576: printed 8.2k, the log implies 7.5k (base 250000)",
    ]);
    expect(
      scan(owner, [
        "      [RES] rdy:Aura Mastery,Divine Toll(no mana 4.1k/7.5k),2:Blessing of Sacrifice  cd:—",
      ]),
    ).toEqual({ checked: 1, seen: [] });
  });

  it("no percentage-priced cast row to read base mana from → not counted", () => {
    expect(
      scan(paladin([cast(DIVINE_TOLL, 5_000)]), [
        "      [RES] rdy:Δ +Divine Toll(no mana 4.1k/8.2k)",
      ]),
    ).toEqual({ checked: 0, seen: [] });
  });

  it("the spell's own stated cost is the truth when the owner's rows carry it", () => {
    // Divine Toll stated 7,500 in another round; no other pct row needed
    const owner = paladin([cast(DIVINE_TOLL, 5_000, 7_500)]);
    expect(
      scan(owner, ["      [RES] rdy:Δ +Divine Toll(no mana 4.1k/8.2k)"]).seen,
    ).toEqual([
      "noManaCostOffBase: Paladin Divine Toll 375576: printed 8.2k, the log implies 7.5k (its own cast rows)",
    ]);
  });

  it("a name carrying a comma is read whole, full and delta form (codex 85-tk-E-T17-1 #1)", () => {
    const monk = {
      name: "Monk",
      spec: "270",
      spellCastEvents: [cast(VIVIFY, 5_000, 7_500)], // base 250,000
    };
    for (const line of [
      "      [RES] rdy:Δ +Invoke Chi-Ji, the Red Crane(no mana 4.0k/13.1k)",
      "      [RES] rdy:Life Cocoon,Invoke Chi-Ji, the Red Crane(no mana 4.0k/13.1k),2:Blessing of Sacrifice",
    ])
      expect(scan(monk, [line])).toEqual({
        checked: 1,
        seen: [
          "noManaCostOffBase: Monk Invoke Chi-Ji, the Red Crane 325197: printed 13.1k, the log implies 12.5k (base 250000)",
        ],
      });
  });

  it("a flat cost is the truth even when the spell's rows state what it drained (codex 85-tk-E-T17-1b)", () => {
    // Arcane Surge 365350: 1 mana flat, its cast row states 320,773
    const mage = {
      name: "Mage",
      spec: "62",
      spellCastEvents: [cast("365350", 5_000, 320_773)],
    };
    expect(
      scan(mage, ["      [RES] rdy:Δ +Arcane Surge(no mana 0.0k/0.0k)"]),
    ).toEqual({ checked: 1, seen: [] });
  });

  it("only the round's own rows are read, through the producer's selection (batch review 80-PIPE-31-B31b #1)", () => {
    // Divine Toll stated 7,500 in this round, 8,250 twice in a later one
    const owner = paladin([
      cast(DIVINE_TOLL, 5_000, 7_500),
      cast(DIVINE_TOLL, ROUND_MS + 10_000, 8_250),
      cast(DIVINE_TOLL, ROUND_MS + 70_000, 8_250),
    ]);
    expect(
      scan(owner, ["      [RES] rdy:Δ +Divine Toll(no mana 4.1k/7.5k)"]),
    ).toEqual({ checked: 1, seen: [] });
    expect(
      scan(owner, ["      [RES] rdy:Δ +Divine Toll(no mana 4.1k/8.3k)"]).seen,
    ).toEqual([
      "noManaCostOffBase: Paladin Divine Toll 375576: printed 8.3k, the log implies 7.5k (its own cast rows)",
    ]);
    // base mana from a later round's row only: no truth for this round
    expect(
      scan(paladin([cast(HOLY_LIGHT, ROUND_MS + 5_000, 17_500)]), [
        "      [RES] rdy:Δ +Divine Toll(no mana 4.1k/8.2k)",
      ]),
    ).toEqual({ checked: 0, seen: [] });
  });
});

it("checks the discounted price but still derives the undiscounted base from the log", () => {
  const owner = {
    ...paladin([cast(DIVINE_TOLL, 5000, 7500)]),
    info: { talents: [{ id1: 81570, id2: 102551, count: 1 }] },
  };
  expect(
    scan(owner, [
      "0:07 event",
      "      [RES] rdy:Holy Light(no mana 4.1k/8.8k)",
    ]),
  ).toEqual({ checked: 1, seen: [] });
  expect(
    scan(owner, [
      "0:07 event",
      "      [RES] rdy:Holy Light(no mana 4.1k/17.5k)",
    ]).seen,
  ).toHaveLength(1);
});

it("uses the RES second for a temporary mana grant", () => {
  const owner = {
    id: "self",
    spec: "105",
    spellCastEvents: [cast("8936", 15000, 6300)],
    auraEvents: ["APPLIED", "REMOVED"].map((kind, i) => ({
      spellId: "16870",
      srcUnitId: "self",
      destUnitId: "self",
      timestamp: START + 5000 + i * 5000,
      logLine: {
        event: "SPELL_AURA_" + kind,
        timestamp: START + 5000 + i * 5000,
      },
    })),
  };
  const tag = "      [RES] rdy:Regrowth(no mana 4.1k/6.3k)";
  const res = scan(owner, [
    "0:03 event",
    tag,
    "0:06 event",
    tag,
    "0:10 event",
    tag,
  ]);
  expect(res.checked).toBe(3);
  expect(res.seen).toHaveLength(1);
});

it("validates the balance and a missing owner tag at the rendered second", () => {
  const owner = { ...paladin([cast(DIVINE_TOLL, 500, 7500)]), id: "self",
    advancedActions: [{advancedActorId: "self", logLine: {timestamp: START + 900},
      advancedActorPowers: [{type: 0, current: 4200, max: 250000}]}] };
  const check = (ready: string) => scan(owner, ["0:01 event", "  [RES] rdy:" + ready + "  cd:—"]).seen;
  expect(check("Divine Toll(no mana 4.2k/7.5k)")).toEqual([]);
  expect(check("Divine Toll(no mana 6.3k/7.5k)")).toHaveLength(1);
  expect(check("Divine Toll")).toHaveLength(1);
  expect(check("Δ +Divine Toll")).toHaveLength(1);
  expect(check("Δ -Divine Toll +2:Divine Toll")).toEqual([]);
});

it("checks a definite shortfall without claiming an uncertain balance", () => {
  const owner = {
    name: "Druid", id: "self", spec: "105",
    spellCastEvents: [{ ...cast("774", 900, 4725), srcUnitId: "self",
      logLine: { ...cast("774", 900).logLine, lineIndex: 1 } }],
    advancedActions: [{advancedActorId: "self", logLine: {timestamp: START + 900, lineIndex: 1},
      advancedActorPowers: [{type: 0, current: 5000, max: 250000}]}],
  };
  const check = (tag: string) => scan(owner, ["0:01 event", "  [RES] rdy:Tranquility" + tag + "  cd:—"]);
  expect(check("(no mana)")).toEqual({checked: 1, seen: []});
  expect(check("(no mana 0.3k/9.2k)").seen).toHaveLength(1);
  expect(check("").seen).toHaveLength(1);
});
