/**
 * GH #159 family 2 (pipeline T365): md-cyclone-window's strategic-reserve
 * gate asks the shared cooldown model whether an immunity was out of hand
 * through a window (`unitCooldownDownThrough`) — the holder's own entry,
 * Cold Snap's reset on Ice Block included — instead of re-simulating the
 * cooldown from its own cast list and a separate reset list.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  unitCooldownDownThrough,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const PID = "mage-1";
const T0 = 1_000_000;
const ICE_BLOCK = "45438";
const COLD_SNAP = "235219";

// Cold Snap's Frost talent node / entry (talentIdMap): the model applies the
// reset for a loadout that holds it
const COLD_SNAP_TALENT = { id1: 108653, id2: 134181, count: 1 };
const mage = (casts: Array<[string, number]>) =>
  makeUnit(PID, {
    class: CombatUnitClass.Mage,
    spec: CombatUnitSpec.Mage_Frost,
    info: { talents: [COLD_SNAP_TALENT], pvpTalents: [] },
    spellCastEvents: casts.map(([id, s]) =>
      makeSpellCastEvent(id, T0 + s * 1000, ""),
    ),
    auraEvents: [],
  } as any);
const combatOf = (u: any) =>
  ({
    startTime: T0,
    endTime: T0 + 400_000,
    units: { [PID]: u },
  }) as unknown as AtomicArenaCombat;

describe("unitCooldownDownThrough (T365)", () => {
  it("Ice Block pressed at 10 s: down through 40–50 s, back by 300 s", () => {
    const u = mage([[ICE_BLOCK, 10]]);
    const c = combatOf(u);
    const cd = unitCooldownEntry(u, c, ICE_BLOCK)!.cooldownSeconds;
    expect(unitCooldownDownThrough(u, c, ICE_BLOCK, 40, 50)).toBe(true);
    expect(unitCooldownDownThrough(u, c, ICE_BLOCK, 40, 10 + cd + 1)).toBe(
      false,
    );
  });

  it("Cold Snap at 30 s brings it back: not down through 40–50 s, still down through 15–25 s", () => {
    const u = mage([
      [ICE_BLOCK, 10],
      [COLD_SNAP, 30],
    ]);
    const c = combatOf(u);
    expect(unitCooldownDownThrough(u, c, ICE_BLOCK, 15, 25)).toBe(true);
    expect(unitCooldownDownThrough(u, c, ICE_BLOCK, 15, 35)).toBe(false);
    expect(unitCooldownDownThrough(u, c, ICE_BLOCK, 40, 50)).toBe(false);
  });

  it("a press inside the span is not read: pressed at 45 s after a back-up block, the span from 40 s was not down", () => {
    const u = mage([
      [ICE_BLOCK, 10],
      [COLD_SNAP, 30],
      [ICE_BLOCK, 45],
    ]);
    const c = combatOf(u);
    expect(unitCooldownDownThrough(u, c, ICE_BLOCK, 40, 50)).toBe(false);
  });

  it("a press inside the span proves it was in hand, whatever the model's count (codex 85-tk-L10-T365-1 #1)", () => {
    const u = mage([
      [ICE_BLOCK, 10],
      [ICE_BLOCK, 45],
    ]);
    const c = combatOf(u);
    expect(unitCooldownDownThrough(u, c, ICE_BLOCK, 40, 50)).toBe(false);
    expect(unitCooldownDownThrough(u, c, ICE_BLOCK, 20, 30)).toBe(true);
  });

  it("both ends are read at the instant, not through the rendered-second slack (codex 85-tk-L10-T365-1b #2)", () => {
    const u = mage([[ICE_BLOCK, 10.4]]);
    const c = combatOf(u);
    const cd = unitCooldownEntry(u, c, ICE_BLOCK)!.cooldownSeconds;
    const back = 10.4 + cd;
    expect(unitCooldownDownThrough(u, c, ICE_BLOCK, 20, Math.floor(back))).toBe(
      true,
    );
    expect(
      unitCooldownDownThrough(u, c, ICE_BLOCK, 20, Math.floor(back) + 1),
    ).toBe(false);
  });

  it("a press logged before the round's start still spends it (codex 85-tk-L10-T365-1e #2)", () => {
    const u = mage([[ICE_BLOCK, -0.1]]);
    expect(unitCooldownDownThrough(u, combatOf(u), ICE_BLOCK, 40, 51)).toBe(
      true,
    );
  });

  it("no DB2 row → undefined (the static reading stays)", () => {
    const u = mage([]);
    expect(
      unitCooldownDownThrough(u, combatOf(u), "999999991", 0, 10),
    ).toBeUndefined();
  });
});
