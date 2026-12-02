/**
 * scan5/t290 (T290): a periodic aura's stretches against its priced length.
 * Synthetic rows: Vampiric Touch (34914) from one source on one target.
 */
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { describe, expect, it } from "vitest";

import type { IRoundCtx } from "../scripts/scan5/ctx";
import { load, run, state, TOL_MS } from "../scripts/scan5/t290";

const VT = "34914";
const SRC = "Player-1";
const DEST = "Player-2";
const D = buffFullDurationForCaster(VT, undefined)!;

const aura = (event: string, s: number) => ({
  spellId: VT,
  srcUnitId: SRC,
  destUnitId: DEST,
  timestamp: s * 1000,
  logLine: { event, timestamp: s * 1000 },
});
const tick = (s: number) => ({
  spellId: VT,
  destUnitId: DEST,
  logLine: { event: "SPELL_PERIODIC_DAMAGE", timestamp: s * 1000 },
});

function scan(
  auras: ReturnType<typeof aura>[],
  ticks: number[],
  casts: unknown[] = [],
) {
  load({ rows: new Map(), noms: new Map(), unpressed: new Map() });
  const violations: Array<{ check: string; kind: string }> = [];
  const bumps: Record<string, number> = {};
  const ctx = {
    firstOwnerOfRound: true,
    start: 0,
    end: 300_000,
    units: [
      { id: SRC, damageOut: ticks.map(tick), spellCastEvents: casts },
      { id: DEST, auraEvents: auras },
    ],
    players: [{ id: SRC }, { id: DEST }],
    bump: (c: string) => {
      bumps[c] = (bumps[c] ?? 0) + 1;
    },
    violate: (check: string, kind: string) => violations.push({ check, kind }),
  } as unknown as IRoundCtx;
  run(ctx);
  return { violations, bumps, row: state().rows.get(VT) };
}

describe("scan5/t290 periodic aura past its priced length", () => {
  it("codex 85-tk-L8-T290-1 #5 / #9:被完全吸收的一跳也算跳;只见到 REFRESH 的一段按重述放行", () => {
    load({ rows: new Map(), noms: new Map(), unpressed: new Map() });
    const violations: string[] = [];
    const ctx = {
      firstOwnerOfRound: true,
      start: 0,
      end: 300_000,
      units: [
        {
          id: SRC,
          damageOut: [tick(12)],
          missesOut: [
            {
              ...tick(10 + D + 4),
              missType: "ABSORB",
              logLine: {
                ...tick(10 + D + 4).logLine,
                event: "SPELL_PERIODIC_MISSED",
              },
            },
          ],
          spellCastEvents: [],
        },
        {
          id: DEST,
          auraEvents: [
            aura("SPELL_AURA_APPLIED", 10),
            aura("SPELL_AURA_REMOVED", 10 + D + 5),
          ],
        },
      ],
      players: [{ id: SRC }, { id: DEST }],
      bump: () => undefined,
      violate: (check: string) => violations.push(check),
    } as unknown as IRoundCtx;
    run(ctx);
    expect(violations).toEqual(["dotPastOfficial"]);
    // a first REFRESH with no APPLIED: checked, as a re-stated stretch
    const r = scan(
      [aura("SPELL_AURA_REFRESH", 1), aura("SPELL_AURA_REMOVED", 1 + 2 * D)],
      [1 + 2 * D - 1],
    );
    expect(r.violations).toEqual([
      { check: "dotPastPandemic", kind: "restated" },
    ]);
  });

  it("模型给这个光环定了时长", () => {
    expect(D).toBeGreaterThan(5);
  });

  it("bundle B 审查 80-WSL-BWB-2 #7:配对之后同一毫秒才记的施法不算支撑这一对(与 T331 同一谓词)", () => {
    const at = (event: string, s: number, lineIndex: number) => ({
      ...aura(event, s),
      logLine: { event, timestamp: s * 1000, lineIndex },
    });
    const cast = (lineIndex: number) => ({
      spellId: VT,
      destUnitId: DEST,
      timestamp: 10_000,
      logLine: { event: "SPELL_CAST_SUCCESS", timestamp: 10_000, lineIndex },
    });
    const ticks = [4, 7, 10 + 0.5, 13, 16, 1 + D];
    const rows = [
      at("SPELL_AURA_APPLIED", 1, 1),
      at("SPELL_AURA_REMOVED", 10, 2),
      at("SPELL_AURA_APPLIED", 10, 3),
      at("SPELL_AURA_REMOVED", 1 + D, 9),
    ];
    // the cast logged after the APPLIED: T331 drops the pair as a
    // re-broadcast, and the counter no longer calls it cast-backed
    const later = scan(rows, ticks, [cast(4)]).row;
    expect(later?.pair.o).toBe(1);
    expect(later?.pairBacked.o).toBe(0);
  });

  it("按时结束的一段不算超出,记为按时长结束", () => {
    const r = scan(
      [aura("SPELL_AURA_APPLIED", 10), aura("SPELL_AURA_REMOVED", 10 + D)],
      [13, 16, 10 + D],
    );
    expect(r.violations).toEqual([]);
    expect(r.bumps).toEqual({ dotPastOfficial: 1 });
    expect(r.row?.freshOnLength).toBe(1);
  });

  it("没有重述行却跳过官方时长的一段算 fresh 超出", () => {
    const r = scan(
      [aura("SPELL_AURA_APPLIED", 10), aura("SPELL_AURA_REMOVED", 16 + D)],
      [13, 10 + D, 13 + D, 16 + D],
    );
    expect(r.violations).toEqual([{ check: "dotPastOfficial", kind: "fresh" }]);
    expect(r.row?.over).toEqual({ "6": 1 });
    expect(r.row?.specs).toEqual({ "?": { p: 1, o: 0 } });
  });

  it("容差内的最后一跳不算", () => {
    const r = scan(
      [aura("SPELL_AURA_APPLIED", 10), aura("SPELL_AURA_REMOVED", 11 + D)],
      [10 + D + TOL_MS / 1000],
    );
    expect(r.violations).toEqual([]);
  });

  it("REFRESH 把一段切开:前一段到 REFRESH 为止,后一段按 1.3 倍放行", () => {
    const within = scan(
      [
        aura("SPELL_AURA_APPLIED", 10),
        aura("SPELL_AURA_REFRESH", 20),
        aura("SPELL_AURA_REMOVED", 20 + D * 1.3),
      ],
      [13, 19, 20 + D * 1.3],
    );
    expect(within.violations).toEqual([]);
    expect(within.bumps).toEqual({ dotPastOfficial: 1, dotPastPandemic: 1 });
    const past = scan(
      [
        aura("SPELL_AURA_APPLIED", 10),
        aura("SPELL_AURA_REFRESH", 20),
        aura("SPELL_AURA_REMOVED", 25 + D * 1.3),
      ],
      [13, 24 + D * 1.3],
    );
    expect(past.violations).toEqual([
      { check: "dotPastPandemic", kind: "restated" },
    ]);
  });

  it("产品已计价的机制不再算超出:平衡德的月火按 22 s", () => {
    const MF = "164812";
    const druid = { id: SRC, spec: "102", info: {}, spellCastEvents: [] };
    const d = buffFullDurationForCaster(MF, druid as never, 10_000)!;
    expect(d).toBe(22);
    const row = (event: string, sec: number) => ({
      ...aura(event, sec),
      spellId: MF,
    });
    load({ rows: new Map(), noms: new Map(), unpressed: new Map() });
    const violations: string[] = [];
    const ctx = {
      firstOwnerOfRound: true,
      start: 0,
      end: 300_000,
      units: [
        {
          ...druid,
          damageOut: [12, 28, 10 + d].map((sec) => ({
            ...tick(sec),
            spellId: MF,
          })),
        },
        {
          id: DEST,
          auraEvents: [
            row("SPELL_AURA_APPLIED", 10),
            row("SPELL_AURA_REMOVED", 10 + d),
          ],
        },
      ],
      players: [{ id: DEST }],
      bump: () => undefined,
      violate: (check: string) => violations.push(check),
    } as unknown as IRoundCtx;
    run(ctx);
    expect(violations).toEqual([]);
    expect(state().rows.get(MF)?.freshOnLength).toBe(1);
  });

  it("源没有这个光环的周期伤害行就不计", () => {
    const r = scan(
      [aura("SPELL_AURA_APPLIED", 10), aura("SPELL_AURA_REMOVED", 60)],
      [],
    );
    expect(r.bumps).toEqual({});
  });
});
