/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * Pipeline T625 (ruling R177): the `[PRESS] … (hit nobody)` line against the
 * log (scan5/offListPress.ts). The gate reads the line without the tail —
 * read with it, the name swallowed the fields' parenthesis and every such
 * line was `noPress` (605 567 | 1215 453 on the head capture) — and re-reads
 * the claim by the producer's predicate (`hitNobodyButReached`). scan5
 * `t35` / `t111` read the line through the same `withoutHitNobody`.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { run, withoutHitNobody } from "../scripts/scan5/offListPress";

const START = 4_000_000;
const DK = "dk-1";
const SLEET = "207167";
const AT_S = 40;

const dk = () =>
  makeUnit(DK, {
    name: "Dk",
    class: CombatUnitClass.DeathKnight,
    spec: CombatUnitSpec.DeathKnight_Frost,
    reaction: CombatUnitReaction.Hostile,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: [
      makeSpellCastEvent(SLEET, START + AT_S * 1000, "", "nil", DK, "Dk"),
    ],
  } as any);
const owner = (auraEvents: any[] = []) =>
  makeUnit("p-1", { name: "Owner", auraEvents } as any);

function scan(units: any[], lines: string[]) {
  const seen: Array<{ check: string; kind: string }> = [];
  const end = START + 300_000;
  run({
    lines,
    units,
    players: units,
    owner: units[1],
    unitOfPid: (pid: string) => (pid === "4" ? units[0] : undefined),
    pidOf: (n: string) => (n === "Dk" ? "4" : n === "Owner" ? "1" : undefined),
    start: START,
    roundEndAt: end,
    legacy: {
      startTime: START,
      endTime: end,
      units: Object.fromEntries(units.map((u) => [u.id, u])),
    },
    roundKey: "r",
    violate: (check: string, kind: string) => seen.push({ check, kind }),
    bump: () => {},
  } as any);
  return seen;
}

const LINE =
  "0:40  [PRESS]   4(FDKnight) (Frost Death Knight): Blinding Sleet (60s cd, back 1:40) (hit nobody)";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T625: the gate reads a `(hit nobody)` [PRESS] line", () => {
  it("withoutHitNobody drops only the tail", () => {
    expect(withoutHitNobody(LINE)).toBe(
      "0:40  [PRESS]   4(FDKnight) (Frost Death Knight): Blinding Sleet (60s cd, back 1:40)",
    );
    expect(withoutHitNobody("0:40  [PRESS]   x (y)")).toBe(
      "0:40  [PRESS]   x (y)",
    );
  });

  it("a press that reached no one: the line finds its press, no violation", () => {
    const seen = scan([dk(), owner()], [LINE]);
    expect(seen.filter((v) => v.check === "offListPressLine")).toEqual([]);
  });

  it("a press whose aura landed on someone: hitNobodyButReached", () => {
    const landed = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      SLEET,
      START + AT_S * 1000 + 300,
      DK,
      "p-1",
      "DEBUFF",
    );
    const seen = scan([dk(), owner([landed])], [LINE]);
    expect(seen.map((v) => v.kind)).toContain("hitNobodyButReached");
    expect(seen.map((v) => v.kind)).not.toContain("noPress");
  });
});
