import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { indexRecharge, recoveryEffects } from "../src/utils/replayRecharge";
import { RESYNC_BATCH_MIN_APPLIED } from "../src/utils/resyncBatch";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 13);
const holder = "Player-1";
const breath = "115181";
const keg = "121253";
const exploding = "325153";
const empty = "1265307";
const cast = (id: string, at: number, line: number, source = holder) => {
  const c = makeSpellCastEvent(id, start + at, holder, "Player", source);
  c.logLine.lineIndex = line;
  return c;
};
const aura = (id: string, at: number, line: number, event = LogEvent.SPELL_AURA_APPLIED, source = holder) => {
  const a = makeAuraEvent(event, id, start + at, source, holder, "BUFF");
  a.logLine.lineIndex = line;
  return a;
};
const talents = [
  { id1: 101188, id2: 124988, count: 1 },
  { id1: 101197, id2: 125001, count: 1 },
  { id1: 110435, id2: 137075, count: 1 },
  { id1: 110435, id2: 137074, count: 2 },
];
function replay(
  casts = [cast(keg, 3500, 12)],
  auras: ReturnType<typeof aura>[] = [],
  picks = talents,
  spec = CombatUnitSpec.Monk_Brewmaster,
) {
  const unit = makeUnit(holder, {
    spec, spellCastEvents: casts, auraEvents: auras,
    info: { talents: picks, pvpTalents: [] },
  });
  const read = indexRecharge(unit, unit, unit.spellCastEvents, start);
  return (id: string, ms: number, cut?: number) =>
    read(id)?.([start + 2000], start + ms, id === keg ? 2 : 1, [], [], 8, cut);
}

beforeAll(async () => ensureAnalysisData());

describe("Brewmaster recharge observations", () => {
  it("restarts Breath of Fire from a same-holder Keg Smash with the selected choice", () => {
    const q = replay();
    expect(q(breath, 3505)?.evidence ?? []).toEqual([]);
    expect(q(breath, 3506, 12)?.evidence ?? []).toEqual([]);
    const seen = q(breath, 3506, 13);
    expect(seen?.paid).toEqual([start + 2000]);
    expect(seen?.evidence).toMatchObject([{ kind: "reset", source: "383697", lines: [12] }]);
    expect(recoveryEffects(seen!.evidence, start)).toEqual([
      { atSeconds: 3.5, seconds: Infinity, oneCharge: undefined },
    ]);
    for (const bad of [
      replay([cast(keg, 3500, 12, "foreign")]),
      replay([cast("1265351", 3500, 12)]),
      replay([cast(keg, 3500, 12)], [], talents.slice(1)),
      replay([cast(keg, 3500, 12)], [], talents, CombatUnitSpec.Monk_Windwalker),
    ])
      expect(bad(breath, 3600)?.evidence ?? []).toEqual([]);
  });

  it("observes separate capped Keg refunds from Exploding Keg and Empty Barrel", () => {
    const rows = [
      aura(empty, 4000, 15),
      aura(empty, 4030, 16, LogEvent.SPELL_AURA_REFRESH),
      aura(empty, 4800, 20, LogEvent.SPELL_AURA_REMOVED),
    ];
    const q = replay([cast(exploding, 3500, 12), cast(exploding, 3501, 13)], rows);
    expect(q(keg, 4005)?.evidence).toMatchObject([{ kind: "refund", source: exploding }]);
    expect(q(keg, 5000)?.evidence).toMatchObject([
      { kind: "refund", source: exploding, lines: [12] },
      { kind: "refund", source: empty, lines: [15] },
    ]);
    expect(recoveryEffects(q(keg, 5000)!.evidence, start).map(e => e.oneCharge)).toEqual([true, true]);
    expect(replay([cast(exploding, 4000, 12)], rows)(keg, 5000)?.evidence).toHaveLength(1);
  });

  it("does not count an unchosen, foreign, relisted or prematurely visible Empty Barrel", () => {
    const receipt = aura(empty, 4000, 14);
    const batch = [
      receipt,
      ...Array.from({ length: RESYNC_BATCH_MIN_APPLIED - 1 }, (_, i) =>
        aura(String(80000 + i), 4005, 15 + i),
      ),
    ];
    for (const q of [
      replay([], [receipt], talents.slice(0, -1)),
      replay([], [aura(empty, 4000, 14, LogEvent.SPELL_AURA_APPLIED, "foreign")]),
      replay([], [aura(empty, 4000, 14, LogEvent.SPELL_AURA_REFRESH)]),
      replay([], batch),
    ])
      expect(q(keg, 5000)?.evidence ?? []).toEqual([]);
    const q = replay([], [receipt]);
    expect(q(keg, 4006, 14)?.evidence ?? []).toEqual([]);
    expect(q(keg, 4006, 15)?.evidence).toMatchObject([{ source: empty, lines: [14] }]);
  });
});
