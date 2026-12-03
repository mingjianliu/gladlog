import {
  CombatUnitReaction,
  CombatUnitType,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import {
  dropAuraRebroadcasts,
  EXPIRY_REAPPLY_TOLERANCE_MS,
  EXPIRY_REAPPLYING_AURAS,
  REAPPLY_CAST_LEAD_MS,
  REAPPLYING_CAST_IDS_BY_AURA,
  withReapplicationRefreshes,
} from "../src/utils/auraRebroadcast";
import { buffFullDurationForCaster } from "../src/utils/buffDuration";
import { observedEffectCopy } from "../src/utils/enemyCDs";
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

// pipeline T343: the same pair shape with ANOTHER spell behind it. Lava
// Lash spreads Flame Shock (Molten Assault) — a pair on the cast's target
// and on the units around it; Unstable Affliction re-applies itself on
// running out (Fatal Echoes) — a cast-less pair on the copy's end.

const FLAME_SHOCK = "188389";
const LAVA_LASH = "60103";
const UA = "1259790";
const ev = (
  rows: readonly { logLine: { event: string }; timestamp: number }[],
) => rows.map((a) => [a.logLine.event, a.timestamp - T0]);

/** one aura's rows from `s1` on `dest`: an APPLIED at `appliedS`, then a
 * REMOVED + APPLIED pair at each of `pairs` (seconds) */
function auraRows(
  spellId: string,
  appliedS: number,
  pairs: number[],
  dest = "t1",
) {
  const rows = [
    makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      spellId,
      at(appliedS),
      "s1",
      dest,
    ),
  ];
  for (const s of pairs)
    rows.push(
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, spellId, at(s), "s1", dest),
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, spellId, at(s), "s1", dest),
    );
  return rows as unknown as ICombatUnit["auraEvents"];
}

describe("T343 别的技能重新上的 DoT:同样的一对,不是同名施法", () => {
  it("熔岩猛击打在别的单位上、0.05 秒后烈焰震击出现一对:改写成 REFRESH", () => {
    const rows = auraRows(FLAME_SHOCK, 10, [20]);
    const casts = [
      makeSpellCastEvent(LAVA_LASH, at(19.95), "t2", "T2", "s1", "S"),
    ] as unknown as ICombatUnit["spellCastEvents"];
    expect(ev(withReapplicationRefreshes(rows, () => casts))).toEqual([
      [LogEvent.SPELL_AURA_APPLIED, 10_000],
      [LogEvent.SPELL_AURA_REFRESH, 20_000],
    ]);
  });

  it("熔岩猛击在 0.5 秒外、表里没有的技能、熔岩猛击对别的光环:原样不动", () => {
    const far = auraRows(FLAME_SHOCK, 10, [20]);
    expect(
      withReapplicationRefreshes(
        far,
        () =>
          [
            makeSpellCastEvent(
              LAVA_LASH,
              at(20) - REAPPLY_CAST_LEAD_MS - 1,
              "t2",
              "T2",
              "s1",
              "S",
            ),
          ] as never,
      ),
    ).toBe(far);
    const other = auraRows(FLAME_SHOCK, 10, [20]);
    expect(
      withReapplicationRefreshes(
        other,
        () =>
          [
            makeSpellCastEvent("470057", at(19.95), "t2", "T2", "s1", "S"),
          ] as never,
      ),
    ).toBe(other);
    const garroteRows = auraRows(GARROTE, 10, [20]);
    expect(
      withReapplicationRefreshes(
        garroteRows,
        () =>
          [
            makeSpellCastEvent(LAVA_LASH, at(19.95), "t2", "T2", "s1", "S"),
          ] as never,
      ),
    ).toBe(garroteRows);
  });

  it("同一毫秒里熔岩猛击记在 APPLIED 之后:不算", () => {
    const rows = auraRows(FLAME_SHOCK, 10, [20]);
    const casts = [
      makeSpellCastEvent(LAVA_LASH, at(20), "t2", "T2", "s1", "S"),
    ] as never;
    expect(withReapplicationRefreshes(rows, () => casts)).toBe(rows);
  });

  it("区间:熔岩猛击那一对之后按续时算(18 秒 + 顺延份额封顶)，没有时从第一次上算", () => {
    const build = (withCast: boolean) => {
      const shaman = makeUnit("s1", {
        name: "Source",
        reaction: CombatUnitReaction.Hostile,
        info: {},
        spellCastEvents: withCast
          ? [makeSpellCastEvent(LAVA_LASH, at(19.95), "t2", "T2", "s1", "S")]
          : [],
      });
      const target = makeUnit("t1", {
        name: "T",
        auraEvents: auraRows(FLAME_SHOCK, 10, [20]),
      });
      const combat = {
        startTime: T0,
        endTime: at(120),
        units: { s1: shaman, t1: target },
      };
      return buildAuraIntervals(target, combat)
        .filter((i) => i.spellId === FLAME_SHOCK)
        .map((i) => [i.fromS, i.toS]);
    };
    const plain = buffFullDurationForCaster(FLAME_SHOCK, {} as never, at(10))!;
    expect(build(false)).toEqual([[10, 10 + plain]]);
    const [[from, to]] = build(true) as [[number, number]];
    expect(from).toBe(10);
    expect(to).toBeGreaterThanOrEqual(20 + plain);
  });

  it("表里的时长就是时长模型给的那个数", () => {
    for (const [id, row] of Object.entries(EXPIRY_REAPPLYING_AURAS))
      expect(row.lengthMs).toBe(
        buffFullDurationForCaster(id, {} as never, at(10))! * 1000,
      );
    expect(Object.keys(REAPPLYING_CAST_IDS_BY_AURA)).toEqual([FLAME_SHOCK]);
  });

  it("痛苦无常:没有施法的一对落在这一份的结束(12 秒)上，改写成 REFRESH", () => {
    for (const off of [
      0,
      EXPIRY_REAPPLY_TOLERANCE_MS / 1000,
      -EXPIRY_REAPPLY_TOLERANCE_MS / 1000,
    ]) {
      const rows = auraRows(UA, 10, [22 + off]);
      expect(ev(withReapplicationRefreshes(rows, () => []))).toEqual([
        [LogEvent.SPELL_AURA_APPLIED, 10_000],
        [LogEvent.SPELL_AURA_REFRESH, 22_000 + off * 1000],
      ]);
    }
  });

  it("痛苦无常:一对在中途、在容差外、来源不明:原样不动", () => {
    for (const s of [
      16,
      22 + (EXPIRY_REAPPLY_TOLERANCE_MS + 1) / 1000,
      22 - (EXPIRY_REAPPLY_TOLERANCE_MS + 1) / 1000,
    ]) {
      const rows = auraRows(UA, 10, [s]);
      expect(withReapplicationRefreshes(rows, () => [])).toBe(rows);
    }
    // a pair in the middle moves no anchor: the one on the end still counts
    const two = auraRows(UA, 10, [16, 22]);
    expect(ev(withReapplicationRefreshes(two, () => []))).toEqual([
      [LogEvent.SPELL_AURA_APPLIED, 10_000],
      [LogEvent.SPELL_AURA_REMOVED, 16_000],
      [LogEvent.SPELL_AURA_APPLIED, 16_000],
      [LogEvent.SPELL_AURA_REFRESH, 22_000],
    ]);
  });

  it("痛苦无常:这一份被续过(REFRESH 行、重按、上一次自续)之后结束算不出，不再改写", () => {
    // a REFRESH row at 15 s
    const refreshed = [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, UA, at(10), "s1", "t1"),
      makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, UA, at(15), "s1", "t1"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, UA, at(22), "s1", "t1"),
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, UA, at(22), "s1", "t1"),
    ] as unknown as ICombatUnit["auraEvents"];
    expect(withReapplicationRefreshes(refreshed, () => [])).toBe(refreshed);
    // a re-press at 15 s (cast-backed pair), then a cast-less pair at 22 s
    const repressed = auraRows(UA, 10, [15, 22]);
    const casts = [
      makeSpellCastEvent(UA, at(14.9), "t1", "T", "s1", "S"),
    ] as never;
    expect(ev(withReapplicationRefreshes(repressed, () => casts))).toEqual([
      [LogEvent.SPELL_AURA_APPLIED, 10_000],
      [LogEvent.SPELL_AURA_REFRESH, 15_000],
      [LogEvent.SPELL_AURA_REMOVED, 22_000],
      [LogEvent.SPELL_AURA_APPLIED, 22_000],
    ]);
    // one self re-application at 22 s; the pair 12 s after it is not read
    const chain = auraRows(UA, 10, [22, 34]);
    expect(ev(withReapplicationRefreshes(chain, () => []))).toEqual([
      [LogEvent.SPELL_AURA_APPLIED, 10_000],
      [LogEvent.SPELL_AURA_REFRESH, 22_000],
      [LogEvent.SPELL_AURA_REMOVED, 34_000],
      [LogEvent.SPELL_AURA_APPLIED, 34_000],
    ]);
    // a dose row re-anchors the copy too (43304c6d r4)
    const dosed = [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, UA, at(10), "s1", "t1"),
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED_DOSE, UA, at(12.4), "s1", "t1"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, UA, at(22), "s1", "t1"),
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, UA, at(22), "s1", "t1"),
    ] as unknown as ICombatUnit["auraEvents"];
    expect(withReapplicationRefreshes(dosed, () => [])).toBe(dosed);
    // an APPLIED of a copy still on re-states it: the first APPLIED's end
    // is still the end (b0c45be2 r4), the re-statement's is not
    const restated = (pairS: number) =>
      [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, UA, at(10), "s1", "t1"),
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, UA, at(21), "s1", "t1"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, UA, at(pairS), "s1", "t1"),
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, UA, at(pairS), "s1", "t1"),
      ] as unknown as ICombatUnit["auraEvents"];
    expect(
      ev(withReapplicationRefreshes(restated(22), () => [])).slice(-1),
    ).toEqual([[LogEvent.SPELL_AURA_REFRESH, 22_000]]);
    const late = restated(33);
    expect(withReapplicationRefreshes(late, () => [])).toBe(late);
    // the same second APPLIED with its cast behind it is a new copy whose
    // REMOVED the log lost: the end is counted from it
    const recast = [
      makeSpellCastEvent(UA, at(21), "t1", "T", "s1", "S"),
    ] as never;
    expect(
      ev(withReapplicationRefreshes(restated(33), () => recast)).slice(-1),
    ).toEqual([[LogEvent.SPELL_AURA_REFRESH, 33_000]]);
    const early = restated(22);
    expect(withReapplicationRefreshes(early, () => recast)).toBe(early);
    // a real end, then a new application: its own end counts again
    const again = [
      ...auraRows(UA, 10, []),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, UA, at(18), "s1", "t1"),
      ...auraRows(UA, 30, [42]),
    ] as unknown as ICombatUnit["auraEvents"];
    expect(ev(withReapplicationRefreshes(again, () => [])).slice(-1)).toEqual([
      [LogEvent.SPELL_AURA_REFRESH, 42_000],
    ]);
  });

  it("随机布局:改写的恰好是有施法支撑的那些对，别的行一行不动", () => {
    // mulberry32
    let seed = 343;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <X>(xs: readonly X[]) => xs[Math.floor(rnd() * xs.length)]!;
    let rewritten = 0;
    let kept = 0;
    for (let layout = 0; layout < 300; layout++) {
      // presses and pairs on a 250 ms grid over 3 s, sorted by time; a tie
      // keeps its draw order, which becomes the line order
      type Item =
        | { kind: "cast"; ms: number; spell: string; dest: string }
        | { kind: "pair"; ms: number; dest: string; gap: 0 | 1 };
      const items: Item[] = [];
      const n = 3 + Math.floor(rnd() * 10);
      for (let i = 0; i < n; i++) {
        const ms = 12_000 + Math.floor(rnd() * 12) * 250;
        if (rnd() < 0.5)
          items.push({
            kind: "cast",
            ms,
            // Lava Lash, Flame Shock itself, a companion row, an unlisted
            // producer
            spell: pick([LAVA_LASH, FLAME_SHOCK, "1259101", "470057"]),
            dest: pick(["t1", "t2", "0000000000000000"]),
          });
        else
          items.push({
            kind: "pair",
            ms: ms + pick([0, 0, 50, 499, 500, 501]),
            dest: pick(["t1", "t2"]),
            gap: pick([0, 1]),
          });
      }
      items.sort((a, b) => a.ms - b.ms);
      const rows: ReturnType<typeof makeAuraEvent>[] = [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          FLAME_SHOCK,
          at(10),
          "s1",
          "t1",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          FLAME_SHOCK,
          at(10),
          "s1",
          "t2",
        ),
      ];
      const casts: ReturnType<typeof makeSpellCastEvent>[] = [];
      const pairs: { removed: object; applied: (typeof rows)[number] }[] = [];
      for (const it of items) {
        if (it.kind === "cast")
          casts.push(
            makeSpellCastEvent(it.spell, T0 + it.ms, it.dest, "T", "s1", "S"),
          );
        else {
          const removed = makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            FLAME_SHOCK,
            T0 + it.ms,
            "s1",
            it.dest,
          );
          const applied = makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            FLAME_SHOCK,
            T0 + it.ms + it.gap,
            "s1",
            it.dest,
          );
          rows.push(removed, applied);
          pairs.push({ removed, applied });
        }
      }
      // a round-end cut: half the layouts lose their closing REMOVED
      if (rnd() < 0.5)
        rows.push(
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            FLAME_SHOCK,
            at(60),
            "s1",
            "t1",
          ),
        );
      const out = withReapplicationRefreshes(
        rows as unknown as ICombatUnit["auraEvents"],
        () => casts as never,
      );
      const backed = (a: (typeof rows)[number]) =>
        casts.some(
          (c) =>
            (c.spellId === LAVA_LASH ||
              (c.spellId === FLAME_SHOCK && c.destUnitId === a.destUnitId)) &&
            a.timestamp - c.timestamp <= REAPPLY_CAST_LEAD_MS &&
            (c.timestamp < a.timestamp ||
              (c.timestamp === a.timestamp &&
                c.logLine.lineIndex < a.logLine.lineIndex)),
        );
      const expected: unknown[] = [];
      const gone = new Set<object>();
      const refresh = new Set<object>();
      for (const p of pairs)
        if (backed(p.applied)) {
          gone.add(p.removed);
          refresh.add(p.applied);
          rewritten += 1;
        } else kept += 1;
      for (const r of rows) {
        if (gone.has(r)) continue;
        expected.push(
          refresh.has(r)
            ? [LogEvent.SPELL_AURA_REFRESH, r.timestamp, r.destUnitId]
            : r,
        );
      }
      expect(
        out.map((r) =>
          (rows as unknown[]).includes(r)
            ? r
            : [r.logLine.event, r.timestamp, r.destUnitId],
        ),
      ).toEqual(expected);
      // what is left pairs up as before: no REMOVED of a rewritten pair
      // survives to end the aura
      const left = dropAuraRebroadcasts(out);
      expect(
        left.filter(
          (r) =>
            r.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
            r.timestamp < at(60),
        ),
      ).toEqual([]);
    }
    // the layouts exercise both readings
    expect(rewritten).toBeGreaterThan(100);
    expect(kept).toBeGreaterThan(100);
  });
});
