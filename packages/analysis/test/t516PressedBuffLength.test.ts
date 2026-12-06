/**
 * Pipeline T516 (branch review 85-tk-L3-T516-1 #1, a9cb90b3): with no end
 * of a press's buff logged, the owner's buff window falls back to the
 * buff's hard-cast length, never to the shorter run a talent's proc of the
 * same buff has. User ruling R163 keeps the window on the cut round.
 */
import { CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { buffFullDurationForCaster } from "../src/utils/buffDuration";
import { pressedBuffSeconds } from "../src/utils/enemyCDs";
import { makeUnit } from "./ported/testHelpers";

describe("a pressed buff's fallback length (T516)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("Resto Ascendance with Deeply Rooted Elements: the press's 15 s, not the proc's 6 s", () => {
    const DRE = { id1: 81051, id2: 101937, count: 1 };
    const resto = makeUnit("Player-1-resto", {
      spec: CombatUnitSpec.Shaman_Restoration,
      info: { talents: [DRE], pvpTalents: [] },
    } as unknown as Parameters<typeof makeUnit>[1]);
    expect(buffFullDurationForCaster("114052", resto)).toBe(6);
    expect(pressedBuffSeconds("114052", resto)).toBe(15);
  });

  it("buffs without a proc length keep theirs (Power Infusion 15 s, Innervate 8 s)", () => {
    const priest = makeUnit("Player-1-priest", {
      spec: CombatUnitSpec.Priest_Holy,
      info: { talents: [], pvpTalents: [] },
    } as unknown as Parameters<typeof makeUnit>[1]);
    expect(pressedBuffSeconds("10060", priest)).toBe(
      buffFullDurationForCaster("10060", priest),
    );
    const druid = makeUnit("Player-1-druid", {
      spec: CombatUnitSpec.Druid_Restoration,
      info: { talents: [], pvpTalents: [] },
    } as unknown as Parameters<typeof makeUnit>[1]);
    expect(pressedBuffSeconds("29166", druid)).toBe(
      buffFullDurationForCaster("29166", druid),
    );
  });
});
