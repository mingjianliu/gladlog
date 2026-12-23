import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { buffFullDurationForCaster } from "../src/utils/buffDuration";
import { indexRecharge, recoveryEffects } from "../src/utils/replayRecharge";
import { RESYNC_BATCH_MIN_APPLIED } from "../src/utils/resyncBatch";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 13);
const holder = "Player-1";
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
const picks = [{ id1: 90625, id2: 112510, count: 1 }];
const first = aura("392401", 2000, 3);
const press = cast("703", 3000, 8);
const later = cast("703", 5100, 17);
function setup(rows = [first], uses = [press], talents = picks, spec = CombatUnitSpec.Rogue_Assassination) {
  const u = makeUnit(holder, {
    spec, info: { talents, pvpTalents: [] }, auraEvents: rows, spellCastEvents: uses,
  });
  const q = indexRecharge(u, u, u.spellCastEvents, start)("703");
  return (end = 6000, cut?: number) => q?.(uses.filter(r => r.timestamp <= start + end)
    .map(r => r.timestamp), start + end, 1, [], [], 6, cut);
}
beforeAll(async () => ensureAnalysisData());

describe("强化锁喉不启动冷却", () => {
  it("同一持续增益可覆盖多次本人施放，不重置、不授予充能", () => {
    const read = setup([first], [press, later]);
    expect(read(3005)?.evidence ?? []).toEqual([]);
    expect(read(4000, 8)?.evidence ?? []).toEqual([]);
    expect(read(4000, 9)?.paid).toEqual([]);
    const result = read();
    expect(result?.paid).toEqual([]);
    expect(result?.evidence).toMatchObject([
      { kind: "waiver", source: "392401", lines: [3, 8] },
      { kind: "waiver", source: "392401", lines: [3, 17] },
    ]);
    expect(recoveryEffects(result!.evidence, start)).toEqual([]);
    expect(setup([first, aura("392401", 4000, 12, LogEvent.SPELL_AURA_REMOVED)], [press, later])()?.paid)
      .toEqual([later.timestamp]);
  });

  const subterfuge = { id1: 90688, id2: 112576, count: 2 };
  it.each([[0, 6], [1, 9], [2, 12]])("诡诈 %i 点时光环和豁免同在 %i 秒截止", (rank, seconds) => {
    const talents = rank ? [...picks, { ...subterfuge, count: rank }] : picks;
    const u = makeUnit(holder, {
      spec: CombatUnitSpec.Rogue_Assassination, info: { talents, pvpTalents: [] },
    });
    expect(buffFullDurationForCaster("392401", u)).toBe(seconds);
    const end = 2000 + seconds * 1000;
    const at = (ms: number) => setup([first], [cast("703", ms, 8)], talents)(end + 100);
    expect(at(end - 1)?.paid).toEqual([]);
    expect(at(end)?.paid).toEqual([start + end]);
  });

  it("延长需要有效的开场购买，不能越过移除或从刷新续算", () => {
    const talents = [...picks, subterfuge];
    const late = cast("703", 10000, 18);
    const removed = aura("392401", 9000, 16, LogEvent.SPELL_AURA_REMOVED);
    const refresh = aura("392401", 9000, 16, LogEvent.SPELL_AURA_REFRESH);
    for (const bad of [
      [{ ...picks[0]!, id2: 1 }, subterfuge],
      [...talents, subterfuge], [...picks, { ...subterfuge, count: 3 }],
      [...picks, { ...subterfuge, id2: 1 }],
    ]) expect(setup([first], [late], bad)(15000)?.evidence ?? []).toEqual([]);
    expect(setup([first, removed], [late], talents)(15000)?.paid).toEqual([late.timestamp]);
    expect(setup([first, refresh], [cast("703", 14000, 18)], talents)(15000)?.paid)
      .toEqual([start + 14000]);
  });

  it("缺天赋、过期、时间冲突、其他来源、重报和孤立刷新均不豁免", () => {
    const id = "392401";
    const batch = Array.from({ length: RESYNC_BATCH_MIN_APPLIED - 1 }, (_, i) => aura(String(7000+i), 2005, i+4));
    for (const q of [
      setup([first], [press], []), setup([first], [press], picks, CombatUnitSpec.Rogue_Subtlety),
      setup([first, ...batch]), setup([first, ...Array.from({ length: RESYNC_BATCH_MIN_APPLIED }, (_,i) =>
        aura(String(90000+i), 2400, i+4))]), setup([aura(id, 2000, 3, LogEvent.SPELL_AURA_REFRESH)]),
      setup([aura(id, 2000, 3, LogEvent.SPELL_AURA_APPLIED, "foreign")]),
      setup([first], [cast("703", 3000, 8, "foreign")]), setup([aura(id, 2000, 9)]),
      setup([first, aura(id, 3000, 9, LogEvent.SPELL_AURA_REMOVED)]),
      setup([first, aura(id, 2500, 11, LogEvent.SPELL_AURA_REMOVED)]),
      setup([aura(id, 3000, 3)]), setup([first], [press, cast("703", 3000, 9)]),
      setup([first, aura(id, 7000, 5, LogEvent.SPELL_AURA_REFRESH)], [cast("703", 8000, 8)]),
    ]) expect(q(9500)?.evidence ?? []).toEqual([]);
  });
});
