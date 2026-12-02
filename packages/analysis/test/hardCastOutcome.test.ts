import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { hardCastLandedImpacts } from "../src/utils/hardCastOutcome";

/** Pipeline T407 (GH #173.53, foreman ruling option A): the one reading of
 * a hard-cast bolt reaching its target, for `[ENEMY HARD CAST]` and the
 * fact2Scan `hardCastLanded` gate. */
const CB = "116858";
const ll = (event: string, timestamp: number, lineIndex = 0) => ({
  event,
  timestamp,
  lineIndex,
  parameters: [],
});
const dmg = (spellId: string, dest: string, ms: number, line = 0) => ({
  spellId,
  destUnitId: dest,
  logLine: ll(LogEvent.SPELL_DAMAGE, ms, line),
});
const miss = (
  spellId: string,
  src: string,
  dest: string,
  ms: number,
  missType: string,
  line = 0,
) => ({
  spellId,
  srcUnitId: src,
  destUnitId: dest,
  timestamp: ms,
  missType,
  logLine: ll(LogEvent.SPELL_MISSED, ms, line),
});
const absorbed = (attackerId: string, spellId: string, ms: number) => ({
  attackerId,
  attackSpellId: spellId,
  timestamp: ms,
  logLine: ll(LogEvent.SPELL_ABSORBED, ms),
});
const unit = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, damageOut: [], missesOut: [], absorbsIn: [], ...over }) as never;

describe("hardCastLandedImpacts", () => {
  it("一发箭只认施法 id:召唤物的同名技能(Overfiend 434589)不算", () => {
    const w = unit("w", { damageOut: [dmg("434589", "t", 1_000)] });
    expect(hardCastLandedImpacts(w, CB, [w, unit("t")])).toEqual([]);
  });

  it("只有 SPELL_ABSORBED 的命中(守护之魂吃下)算到达;有命中行的同一击不重复", () => {
    const w = unit("w", { damageOut: [dmg(CB, "t", 2_000)] });
    const t = unit("t", {
      absorbsIn: [
        absorbed("w", CB, 1_000),
        absorbed("w", CB, 1_000),
        absorbed("w", CB, 2_001),
      ],
    });
    expect(hardCastLandedImpacts(w, CB, [w, t]).map((x) => x.ms)).toEqual([
      1_000, 2_000,
    ]);
  });

  it("目标反射回来的箭(反射者名下)不算反射者自己的命中:每次反射只认其后第一行", () => {
    // t's bolt reflected by w at 0, comes back on t at 940 under w's name;
    // w's own bolt lands on t at 2,500
    const w = unit("w", { damageOut: [dmg(CB, "t", 2_500)] });
    const t = unit("t", {
      missesOut: [miss(CB, "t", "w", 0, "REFLECT")],
      absorbsIn: [absorbed("w", CB, 940)],
    });
    expect(hardCastLandedImpacts(w, CB, [w, t]).map((x) => x.ms)).toEqual([
      2_500,
    ]);
    // past the return's flight the row is the caster's own
    const late = unit("t", {
      missesOut: [miss(CB, "t", "w", 0, "REFLECT")],
      absorbsIn: [absorbed("w", CB, 3_100)],
    });
    expect(
      hardCastLandedImpacts(unit("w"), CB, [late]).map((x) => x.ms),
    ).toEqual([3_100]);
    // a unit's REFLECT row at itself is no reflect (`isCountedReflectRow`)
    const self = unit("t", {
      missesOut: [miss(CB, "w", "w", 0, "REFLECT")],
      absorbsIn: [absorbed("w", CB, 940)],
    });
    expect(
      hardCastLandedImpacts(unit("w"), CB, [self]).map((x) => x.ms),
    ).toEqual([940]);
  });

  it("同一毫秒的行按日志顺序排", () => {
    const w = unit("w", {
      damageOut: [dmg(CB, "t", 1_000, 9)],
      missesOut: [miss(CB, "w", "t", 1_000, "ABSORB", 4)],
    });
    expect(
      hardCastLandedImpacts(w, CB, [w, unit("t")]).map((x) => x.lineIndex),
    ).toEqual([4, 9]);
  });
});
