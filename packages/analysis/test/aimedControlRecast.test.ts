/**
 * Advice repair 01b (C2, 1fe061e1 r5 2:00): an aimed control's landing was
 * every aura of its id from its caster inside the 3 s after the cast row —
 * so a cast that missed "landed" as the aura of the same caster's NEXT cast
 * of the same spell on the same target (Sleep Walk SUCCESS + MISS at
 * 120.538 s, cast again, aura at 122.506 s: the line credited the first
 * cast, "in 0.2s"). `aimedControlLandingEndMs` ends a cast's landing window
 * where the next such cast's own begins; the credit line and the gate
 * (scan5 t563) both read it.
 */
import { describe, expect, it } from "vitest";

import {
  AIMED_CONTROL_LANDING_LEAD_MS,
  aimedControlLanded,
  aimedControlLandingAuras,
  aimedControlLandingEndMs,
} from "../src/analysis/burstWindowDecisionPoints";

const SLEEP_WALK = "360806";
const CASTER = "F1";
const DEST = "E1";
const none = () => undefined;

const aura = (ms: number, event = "SPELL_AURA_APPLIED") => ({
  timestamp: ms,
  spellId: SLEEP_WALK,
  srcUnitId: CASTER,
  logLine: { event },
});
const cast = (
  ms: number,
  o: { spellId?: string; dest?: string; event?: string; src?: string } = {},
) => ({
  spellId: o.spellId ?? SLEEP_WALK,
  srcUnitId: o.src ?? CASTER,
  destUnitId: o.dest ?? DEST,
  logLine: { event: o.event ?? "SPELL_CAST_SUCCESS", timestamp: ms },
});
const read = (
  casts: ReturnType<typeof cast>[],
  auras: ReturnType<typeof aura>[],
  castMs: number,
  roundEndMs = Infinity,
) => {
  const end = aimedControlLandingEndMs(
    { id: CASTER, spellCastEvents: casts },
    SLEEP_WALK,
    DEST,
    castMs,
    roundEndMs,
  );
  const dest = { auraEvents: auras };
  return {
    end,
    landed: aimedControlLanded(
      dest,
      CASTER,
      SLEEP_WALK,
      castMs,
      none,
      false,
      end,
    ),
    at: aimedControlLandingAuras(
      dest,
      CASTER,
      SLEEP_WALK,
      castMs,
      none,
      end,
    ).map((a) => a.atMs),
  };
};

describe("指向性控制的落地不记到同一人下一次同法术施法的光环上", () => {
  it("第一次没落地、再放一次才落地:光环归第二次", () => {
    // 1fe061e1 r5: 120.538 s (missed), 122.505 s, aura 122.506 s
    const casts = [cast(120_538), cast(122_505)];
    const auras = [aura(122_506)];
    expect(read(casts, auras, 120_538)).toMatchObject({
      landed: false,
      at: [],
    });
    expect(read(casts, auras, 122_505)).toMatchObject({
      landed: true,
      at: [122_506],
    });
  });

  it("没有再放:三秒内的光环照旧是这次的落地", () => {
    const r = read([cast(10_000)], [aura(10_300), aura(12_900)], 10_000);
    expect(r.end).toBe(Infinity);
    expect(r).toMatchObject({ landed: true, at: [10_300, 12_900] });
  });

  it("两次都落地:各认各的光环", () => {
    const casts = [cast(10_000), cast(12_000)];
    const auras = [aura(10_200), aura(12_000, "SPELL_AURA_REFRESH")];
    expect(read(casts, auras, 10_000).at).toEqual([10_200]);
    expect(read(casts, auras, 12_000).at).toEqual([12_000]);
  });

  it("光环行比下一次的施法行早记不到 100 毫秒:仍归下一次", () => {
    const casts = [cast(10_000), cast(12_000)];
    const edge = 12_000 - AIMED_CONTROL_LANDING_LEAD_MS;
    expect(read(casts, [aura(edge)], 10_000).landed).toBe(false);
    expect(read(casts, [aura(edge)], 12_000).at).toEqual([edge]);
    // one millisecond earlier it is still the first cast's
    expect(read(casts, [aura(edge - 1)], 10_000).at).toEqual([edge - 1]);
  });

  it("只有同一人、同一法术、同一目标的成功行才截短", () => {
    const auras = [aura(11_968)];
    for (const other of [
      cast(11_967, { dest: "E2" }),
      cast(11_967, { spellId: "118" }),
      cast(11_967, { src: "F2" }),
      cast(11_967, { event: "SPELL_CAST_START" }),
      cast(11_967, { event: "SPELL_CAST_FAILED" }),
    ])
      expect(
        read([cast(10_000), other], auras, 10_000),
        JSON.stringify(other),
      ).toMatchObject({ end: Infinity, landed: true, at: [11_968] });
  });

  it("回合终点更早时以回合终点为准,更晚时以下一次施法为准", () => {
    const casts = [cast(10_000), cast(12_000)];
    expect(read(casts, [], 10_000, 10_500).end).toBe(10_500);
    expect(read(casts, [], 10_000, 20_000).end).toBe(
      12_000 - AIMED_CONTROL_LANDING_LEAD_MS - 1,
    );
    // the last cast of the run is bounded by the round alone
    expect(read(casts, [], 12_000, 20_000).end).toBe(20_000);
  });

  it("同一毫秒的另一条成功行不截短自己", () => {
    const casts = [cast(10_000), cast(10_000)];
    expect(read(casts, [aura(10_100)], 10_000)).toMatchObject({
      end: Infinity,
      at: [10_100],
    });
  });

  it("100 毫秒内重播的成功行不算下一次施法", () => {
    // a replayed row is the same press: both keep the aura, as before
    const casts = [cast(10_000), cast(10_000 + AIMED_CONTROL_LANDING_LEAD_MS)];
    const auras = [aura(10_020)];
    expect(read(casts, auras, 10_000)).toMatchObject({
      end: Infinity,
      at: [10_020],
    });
    expect(
      read(casts, auras, 10_000 + AIMED_CONTROL_LANDING_LEAD_MS).at,
    ).toEqual([10_020]);
    // …and one millisecond further apart it is a cast of its own
    const apart = [cast(10_000), cast(10_001 + AIMED_CONTROL_LANDING_LEAD_MS)];
    expect(read(apart, auras, 10_000).end).toBe(10_000);
  });

  // The two cases the first independent review asked to see pinned (codex,
  // round 1 on cbc5d1a0f, non-blocking): the landing's other two forms.
  it("效果光环换了编号:照样归后一次施法", () => {
    // Fear 5782 lands as 118699 (`castEffectAuras.ts`)
    const FEAR = "5782";
    const casts = [
      cast(10_000, { spellId: FEAR }),
      cast(12_000, { spellId: FEAR }),
    ];
    const dest = {
      auraEvents: [{ ...aura(12_001), spellId: "118699" }],
    };
    const landedAt = (castMs: number, notAfterMs?: number) =>
      aimedControlLanded(
        dest,
        CASTER,
        FEAR,
        castMs,
        none,
        false,
        notAfterMs ??
          aimedControlLandingEndMs(
            { id: CASTER, spellCastEvents: casts },
            FEAR,
            DEST,
            castMs,
          ),
      );
    expect(landedAt(10_000)).toBe(false);
    expect(landedAt(12_000)).toBe(true);
    // the reading this replaced: the round's end as the only bound
    expect(landedAt(10_000, Infinity)).toBe(true);
  });

  it("打断的落地(SPELL_INTERRUPT 行)也归后一次", () => {
    // a kick that hit nothing, pressed again 0.9 s later (a second charge /
    // a reset) and interrupting then: inside the first press's own 1 s pair
    // window, so only the bound keeps the first from claiming it
    const KICK = "1766";
    const casts = [
      cast(10_000, { spellId: KICK }),
      cast(10_900, { spellId: KICK }),
    ];
    const dest = {
      auraEvents: [],
      actionIn: [
        {
          timestamp: 10_905,
          srcUnitId: CASTER,
          logLine: { event: "SPELL_INTERRUPT" },
        },
      ],
    };
    const landedAt = (castMs: number, notAfterMs?: number) =>
      aimedControlLanded(
        dest,
        CASTER,
        KICK,
        castMs,
        none,
        true,
        notAfterMs ??
          aimedControlLandingEndMs(
            { id: CASTER, spellCastEvents: casts },
            KICK,
            DEST,
            castMs,
          ),
      );
    expect(landedAt(10_000)).toBe(false);
    expect(landedAt(10_900)).toBe(true);
    expect(landedAt(10_000, Infinity)).toBe(true);
  });
});
