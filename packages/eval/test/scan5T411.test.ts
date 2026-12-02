/**
 * scan5/t194a `sacrificeKitLasts` (T411): a Sacrifice life is read on the
 * aura's own clock — the seconds a Time Stop on the holder held it are not
 * a life past the kit (1215 5e2218a8 r4: 16.96 s under a 5.0 s Time Stop).
 * Synthetic rows.
 */
import { describe, expect, it } from "vitest";

import type { IRoundCtx } from "../scripts/scan5/ctx";
import { run } from "../scripts/scan5/t194a";

const T0 = 1_760_000_000_000;
let line = 0;

const aura = (
  event: string,
  spellId: string,
  src: string,
  dest: string,
  sec: number,
) => ({
  spellId,
  spellName: spellId === "6940" ? "Blessing of Sacrifice" : "Time Stop",
  srcUnitId: src,
  destUnitId: dest,
  timestamp: T0 + sec * 1000,
  logLine: {
    event,
    timestamp: T0 + sec * 1000,
    parameters: [],
    lineIndex: ++line,
  },
});

function scan(lifeEndS: number, timeStop?: [number, number]) {
  const holderRows = [
    aura("SPELL_AURA_APPLIED", "6940", "pal", "h", 10),
    ...(timeStop
      ? [
          aura("SPELL_AURA_APPLIED", "378441", "evo", "h", timeStop[0]),
          aura("SPELL_AURA_REMOVED", "378441", "evo", "h", timeStop[1]),
        ]
      : []),
    aura("SPELL_AURA_REMOVED", "6940", "pal", "h", lifeEndS),
  ].sort((a, b) => a.timestamp - b.timestamp);
  const pal = {
    id: "pal",
    name: "Pal",
    spec: "65",
    auraEvents: [],
    spellCastEvents: [],
    deathRecords: [],
  };
  const h = {
    id: "h",
    name: "H",
    spec: "71",
    auraEvents: holderRows,
    spellCastEvents: [],
    deathRecords: [],
  };
  const out: Array<{ check: string; kind: string; detail: string }> = [];
  run({
    firstOwnerOfRound: false,
    start: T0,
    roundEndAt: T0 + 300_000,
    roundKey: "a|1",
    legacy: { startTime: T0, endTime: T0 + 300_000, units: { pal, h } },
    players: [pal, h],
    units: [pal, h],
    lines: [
      `  <unit id="1" name="Pal" spec="Holy Paladin" role="teammate">`,
      `    <cooldowns>Blessing of Sacrifice [105s, lasts 12s]</cooldowns>`,
    ],
    bump: () => undefined,
    violate: (
      check: string,
      kind: string,
      _at: number,
      _key: string,
      detail: string,
    ) => out.push({ check, kind, detail }),
  } as unknown as IRoundCtx);
  return out.filter((x) => x.check === "sacrificeKitLasts");
}

describe("scan5/t194a sacrificeKitLasts reads Time Stop as held time", () => {
  it("5 秒 Time Stop 期间不算寿命:16.96 秒的一次与 12 秒的 kit 一致", () => {
    const r = scan(26.96, [12, 17.005]);
    expect(r.map((x) => x.kind)).toEqual(["agrees"]);
    expect(r[0]?.detail).toContain("longest un-cut 12.0 s");
    expect(r[0]?.detail).toContain("after 5.0 s held by a Time Stop");
  });
  it("没有 Time Stop:超过 kit 的寿命照样是违规", () => {
    const r = scan(22.94);
    expect(r.map((x) => x.kind)).toEqual([
      "kit 12s, longest full life 13s (aura 6940)",
    ]);
  });
  it("Sacrifice 移除之后才开始的 Time Stop 不算", () => {
    const r = scan(26.96, [27, 32]);
    expect(r.map((x) => x.kind)).toEqual([
      "kit 12s, longest full life 17s (aura 6940)",
    ]);
  });
});
