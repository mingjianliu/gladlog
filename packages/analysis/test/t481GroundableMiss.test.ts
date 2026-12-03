/* eslint-disable @typescript-eslint/no-explicit-any -- hand-built rows */
/**
 * Pipeline T481, branch review 85-tk-L3-T481-1 #3: the cast's own hit on
 * another unit says the totem took nothing — a periodic tick of an earlier
 * cast of the spell, or a pet's damage folded into the owner's rows, does
 * not.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import { isGroundableMiss } from "../src/utils/groundingRedirects";

beforeAll(async () => {
  await ensureAnalysisData();
});

const POLYMORPH = "118";
const row = (event: string, t: number, dest: string, src = "mage") => ({
  logLine: { event, timestamp: t, parameters: [] },
  timestamp: t,
  spellId: POLYMORPH,
  spellName: "Polymorph",
  srcUnitId: src,
  destUnitId: dest,
});
const miss = row(LogEvent.SPELL_MISSED, 10_000, "totem") as any;
const caster = (damageOut: any[]) =>
  ({ id: "mage", damageOut, missesOut: [miss] }) as any;

describe("isGroundableMiss — which damage row is the cast's own (T481)", () => {
  it("a direct hit of the spell on another unit 40 ms later: not grounded", () => {
    expect(
      isGroundableMiss(
        caster([row(LogEvent.SPELL_DAMAGE, 10_040, "other")]),
        miss,
        [],
      ),
    ).toBe(false);
  });

  it("a periodic tick of an earlier cast, or a pet's hit, leaves the redirect", () => {
    expect(
      isGroundableMiss(
        caster([row(LogEvent.SPELL_PERIODIC_DAMAGE, 10_040, "other")]),
        miss,
        [],
      ),
    ).toBe(true);
    expect(
      isGroundableMiss(
        caster([row(LogEvent.SPELL_DAMAGE, 10_040, "other", "pet")]),
        miss,
        [],
      ),
    ).toBe(true);
  });
});
