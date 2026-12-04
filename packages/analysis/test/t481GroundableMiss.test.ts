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

describe("isGroundableMiss — a placed effect the totem walked into (T481 review #1)", () => {
  // 62a69308 0:16: Binding Shot placed (no destination), its tether on the
  // shaman 8 ms later; the totem summoned 7.8 s on logs IMMUNE to its stun
  const BINDING_SHOT = "109248";
  const TETHER = "117405";
  const at = (
    event: string,
    t: number,
    spellId: string,
    dest: string | undefined,
  ) => ({
    logLine: { event, timestamp: t, parameters: [] },
    timestamp: t,
    spellId,
    spellName: "Binding Shot",
    srcUnitId: "hunter",
    destUnitId: dest,
  });
  // the stun's row (Arcane); the tether's own is Physical and no redirect
  const STUN = "117526";
  const totemMiss = at(LogEvent.SPELL_MISSED, 59_945, STUN, "totem") as any;
  const shaman = (appliedAt: number) =>
    ({
      id: "shaman",
      auraEvents: [
        at(LogEvent.SPELL_AURA_APPLIED, appliedAt, TETHER, "shaman"),
      ],
    }) as any;
  const hunter = (casts: any[]) =>
    ({
      id: "hunter",
      damageOut: [],
      missesOut: [totemMiss],
      spellCastEvents: casts,
    }) as any;

  it("it reached another unit after its placing: no redirect", () => {
    expect(
      isGroundableMiss(
        hunter([
          at(LogEvent.SPELL_CAST_SUCCESS, 51_271, BINDING_SHOT, undefined),
        ]),
        totemMiss,
        [shaman(51_279)],
      ),
    ).toBe(false);
  });

  it("what it reached before this placing is another cast's", () => {
    expect(
      isGroundableMiss(
        hunter([
          at(LogEvent.SPELL_CAST_SUCCESS, 51_271, BINDING_SHOT, undefined),
        ]),
        totemMiss,
        [shaman(51_221)],
      ),
    ).toBe(true);
  });

  it("… also when the totem's row comes inside 100 ms of the placing", () => {
    const early = at(LogEvent.SPELL_MISSED, 51_296, STUN, "totem") as any;
    expect(
      isGroundableMiss(
        {
          ...hunter([
            at(LogEvent.SPELL_CAST_SUCCESS, 51_271, BINDING_SHOT, undefined),
          ]),
          missesOut: [early],
        },
        early,
        [shaman(51_221)],
      ),
    ).toBe(true);
  });

  it("an aimed cast keeps the same-cast window: a landing 2 s earlier is an earlier cast", () => {
    expect(
      isGroundableMiss(
        hunter([at(LogEvent.SPELL_CAST_SUCCESS, 51_271, BINDING_SHOT, "x")]),
        totemMiss,
        [shaman(57_000)],
      ),
    ).toBe(true);
  });
});
