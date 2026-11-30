import {
  CombatUnitReaction,
  CombatUnitType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import { observedEffectCopy } from "../src/utils/enemyCDs";
import {
  dropAuraRebroadcasts,
  REAPPLY_CAST_LEAD_MS,
  withReapplicationRefreshes,
} from "../src/utils/auraRebroadcast";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

// pipeline T331 (user ruling 2026-11-28, scope Q): a DoT pressed again on
// its own copy is logged as REMOVED + APPLIED inside one millisecond with no
// REFRESH row; with the source's cast of it on that unit in the 0.5 s
// before, the pair is a re-application and the readers re-anchor there.

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const GARROTE = "703"; // 18 s

function round(opts: {
  casts: number[];
  pairs: number[];
  removed?: number;
  castOn?: string;
}) {
  const rogue = makeUnit("r1", {
    name: "Rogue",
    reaction: CombatUnitReaction.Hostile,
    info: {},
    spellCastEvents: opts.casts.map((s) =>
      makeSpellCastEvent(GARROTE, at(s), opts.castOn ?? "t1", "T", "r1", "R"),
    ),
  });
  const rows = [
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, GARROTE, at(10), "r1", "t1"),
  ];
  for (const s of opts.pairs)
    rows.push(
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, GARROTE, at(s), "r1", "t1"),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        GARROTE,
        at(s) + 1,
        "r1",
        "t1",
      ),
    );
  if (opts.removed !== undefined)
    rows.push(
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        GARROTE,
        at(opts.removed),
        "r1",
        "t1",
      ),
    );
  const target = makeUnit("t1", { name: "T", auraEvents: rows });
  return {
    target,
    rogue,
    combat: {
      startTime: T0,
      endTime: at(120),
      units: { r1: rogue, t1: target },
    },
  };
}

const garrote = (r: { spellId: string; fromS: number; toS: number }[]) =>
  r
    .filter((i) => i.spellId === GARROTE)
    .map((i) => [i.fromS, Math.round(i.toS * 1000) / 1000]);

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T331 重按 DoT:REMOVED + APPLIED 一对,前 0.5 秒有自己的施法就算续时", () => {
  it("一对之前 0.3 秒有施法:改写成一行 REFRESH,REMOVED 去掉", () => {
    const { target, rogue } = round({ casts: [10, 19.7], pairs: [20] });
    const out = withReapplicationRefreshes(target.auraEvents, (src) =>
      src === "r1" ? rogue.spellCastEvents : undefined,
    );
    expect(out.map((a) => [a.logLine.event, a.timestamp - T0])).toEqual([
      [LogEvent.SPELL_AURA_APPLIED, 10_000],
      [LogEvent.SPELL_AURA_REFRESH, 20_001],
    ]);
  });

  it("没有施法、施法在 0.5 秒外、施法打在别人身上:原样不动", () => {
    for (const r of [
      round({ casts: [10], pairs: [20] }),
      round({
        casts: [10, 20 - (REAPPLY_CAST_LEAD_MS + 2) / 1000],
        pairs: [20],
      }),
      round({ casts: [10, 19.7], pairs: [20], castOn: "other" }),
    ]) {
      const out = withReapplicationRefreshes(r.target.auraEvents, (src) =>
        src === "r1" ? r.rogue.spellCastEvents : undefined,
      );
      expect(out).toBe(r.target.auraEvents);
    }
  });

  it("丢了最后的 REMOVED:推断的结束从重按处算 18 秒,不是从第一次上", () => {
    const pressed = round({ casts: [10, 19.7], pairs: [20] });
    const unpressed = round({ casts: [10], pairs: [20] });
    expect(garrote(buildAuraIntervals(pressed.target, pressed.combat))).toEqual(
      [[10, 38.001]],
    );
    expect(
      garrote(buildAuraIntervals(unpressed.target, unpressed.combat)),
    ).toEqual([[10, 28]]);
  });

  it("有 REMOVED 时照样是一段", () => {
    const { target, combat } = round({
      casts: [10, 19.7],
      pairs: [20],
      removed: 35,
    });
    expect(garrote(buildAuraIntervals(target, combat))).toEqual([[10, 35]]);
  });

  it("两对重叠(REMOVED 1000、1001,APPLIED 1001、1002):沿用丢重播的同一配对，不留孤零零的 REMOVED", () => {
    const ms = (m: number) => T0 + m;
    const rows = [
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, GARROTE, ms(1000), "r1", "t1"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, GARROTE, ms(1001), "r1", "t1"),
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, GARROTE, ms(1001), "r1", "t1"),
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, GARROTE, ms(1002), "r1", "t1"),
    ] as unknown as ICombatUnit["auraEvents"];
    expect(dropAuraRebroadcasts(rows)).toEqual([]);
    const casts = [
      makeSpellCastEvent(GARROTE, ms(900), "t1", "T", "r1", "R"),
    ] as unknown as ICombatUnit["spellCastEvents"];
    const out = withReapplicationRefreshes(rows, () => casts);
    expect(out.map((a) => a.logLine.event)).toEqual([
      LogEvent.SPELL_AURA_REFRESH,
      LogEvent.SPELL_AURA_REFRESH,
    ]);
  });

  it("同一个 APPLIED 对象传了两次:两对都丢，不留假的 REMOVED", () => {
    const ms = (m: number) => T0 + m;
    const r1 = makeAuraEvent(
      LogEvent.SPELL_AURA_REMOVED,
      GARROTE,
      ms(1000),
      "r1",
      "t1",
    );
    const r2 = makeAuraEvent(
      LogEvent.SPELL_AURA_REMOVED,
      GARROTE,
      ms(1001),
      "r1",
      "t1",
    );
    const a = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      GARROTE,
      ms(1001),
      "r1",
      "t1",
    );
    const rows = [r1, r2, a, a] as unknown as ICombatUnit["auraEvents"];
    expect(dropAuraRebroadcasts(rows)).toEqual([]);
  });

  it("同一毫秒里施法行记在 APPLIED 之后:不算这次施加的施法", () => {
    const ms = (m: number) => T0 + m;
    const rows = [
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, GARROTE, ms(999), "r1", "t1"),
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, GARROTE, ms(1000), "r1", "t1"),
    ] as unknown as ICombatUnit["auraEvents"];
    const casts = [
      makeSpellCastEvent(GARROTE, ms(1000), "t1", "T", "r1", "R"),
    ] as unknown as ICombatUnit["spellCastEvents"];
    expect(withReapplicationRefreshes(rows, () => casts)).toBe(rows);
  });

  it("施法者表里没有来源时退到回合单位读施法，往回合单位里补的施法也让缓存失效", () => {
    const { target, rogue, combat } = round({ casts: [10], pairs: [20] });
    const only = new Map([[target.id, target]]);
    expect(garrote(buildAuraIntervals(target, combat, only))).toEqual([
      [10, 28],
    ]);
    rogue.spellCastEvents.push(
      makeSpellCastEvent(GARROTE, at(19.8), "t1", "T", "r1", "R") as never,
    );
    expect(garrote(buildAuraIntervals(target, combat, only))).toEqual([
      [10, 38.001],
    ]);
  });

  it("敌方大招读者:重按那次的施加时刻是重按的那一对，不是第一次上", () => {
    const { rogue, target, combat } = round({
      casts: [10, 19.7],
      pairs: [20],
      removed: 35,
    });
    for (const u of [rogue, target]) u.type = CombatUnitType.Player;
    rogue.name = "Source"; // the aura rows' source name
    const copy = observedEffectCopy(
      rogue,
      GARROTE,
      19.7,
      Number.POSITIVE_INFINITY,
      combat as never,
    );
    expect(copy?.appliedS).toBe(20.001);
  });
});
