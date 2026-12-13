import { CombatUnitSpec } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  castPricedRemovalBackAtMs,
  cleanseReachSourcesAt,
  removalIdsInHandOver,
} from "../src/utils/dispelAnalysis";
import {
  holdsGrimoireImpLord,
  impLordCleanseAt,
} from "../src/utils/grimoireImpLord";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const summon = "1276452";
const singe = "132411";
const petSinge = "89808";
const tempImp = "Creature-0-1-1-1-258584-0000000001";
const petImp = "Pet-0-1-1-1-416-0000000002";
const start = 1_000_000;
const at = (sec: number) => start + sec * 1000;
const cast = (id: string, sec: number, source = "w") =>
  makeSpellCastEvent(id, at(sec), "w", "Lock", source);
const lock = (spellCastEvents = [cast(summon, 10)]) =>
  makeUnit("w", {
    name: "Lock",
    spec: CombatUnitSpec.Warlock_Demonology,
    info: { talents: [] },
    spellCastEvents,
  });

describe("Imp Lord and the two distinct Singe Magic casters", () => {
  it("keeps the ready Grimoire on the warlock and uses the replacement only from +15 to +120", () => {
    const u = lock();
    expect(impLordCleanseAt(u, "Lock", at(0))).toBe(summon);
    expect(impLordCleanseAt(u, "Ally", at(0))).toBeUndefined();
    expect(impLordCleanseAt(u, "Ally", at(10))).toBeUndefined();
    expect(impLordCleanseAt(u, "Ally", at(24.999))).toBeUndefined();
    expect(impLordCleanseAt(u, "Ally", at(25))).toBe(singe);
    expect(impLordCleanseAt(u, "Ally", at(129.999))).toBe(singe);
    expect(impLordCleanseAt(u, "Ally", at(129), at(131))).toBeUndefined();
    expect(impLordCleanseAt(u, "Ally", at(130))).toBeUndefined();
    expect(impLordCleanseAt(u, "Lock", at(130))).toBe(summon);
  });

  it("an Imp Lord whose press the log lost starts the Grimoire cycle at its own first row, never a ready Grimoire (review T670-3 #2: b7016150)", () => {
    // no 1276452 press in the round; the Imp Lord's 89808 at 29.7 s
    const u = lock([]);
    const impLord = makeUnit(tempImp, {
      ownerId: u.id,
      spellCastEvents: [cast(petSinge, 29.7, tempImp)],
    });
    const units = [u, impLord];
    expect(holdsGrimoireImpLord(u, units)).toBe(true);
    // on cooldown from 29.7 to 149.7: no self-only Grimoire in between
    // (the owner's own Singe covers itself from +15 s)
    expect(impLordCleanseAt(u, "Lock", at(40), at(40), units)).toBeUndefined();
    expect(impLordCleanseAt(u, "Lock", at(149.6), at(149.6), units)).toBe(
      singe,
    );
    expect(impLordCleanseAt(u, "Lock", at(149.7), at(149.7), units)).toBe(
      summon,
    );
    // the owner's button from +15 s
    expect(
      impLordCleanseAt(u, "Ally", at(44.6), at(44.6), units),
    ).toBeUndefined();
    expect(impLordCleanseAt(u, "Ally", at(44.7), at(44.7), units)).toBe(singe);
    // an earlier press still in the round does not make it ready either
    const pressedEarlier = lock([cast(summon, -200)]);
    const imp2 = makeUnit(tempImp, {
      ownerId: pressedEarlier.id,
      spellCastEvents: [cast(petSinge, 29.7, tempImp)],
    });
    expect(
      impLordCleanseAt(pressedEarlier, "Lock", at(40), at(40), [
        pressedEarlier,
        imp2,
      ]),
    ).toBeUndefined();
    // with its press logged just before, the press is the anchor
    const pressed = lock([cast(summon, 29.69)]);
    const imp3 = makeUnit(tempImp, {
      ownerId: pressed.id,
      spellCastEvents: [cast(petSinge, 29.7, tempImp)],
    });
    expect(
      impLordCleanseAt(pressed, "Ally", at(44.69), at(44.69), [pressed, imp3]),
    ).toBe(singe);
    // another warlock's Imp Lord is not this one's
    const other = makeUnit(tempImp, {
      ownerId: "someone-else",
      spellCastEvents: [cast(petSinge, 29.7, tempImp)],
    });
    expect(holdsGrimoireImpLord(u, [u, other])).toBe(false);
  });

  it("accepts the known Imp Lord choice or its press, with no guess for an unread choice", () => {
    const unknown = lock([]);
    expect(holdsGrimoireImpLord(unknown)).toBe(false);
    for (const [entry, hasImp] of [
      [0, false],
      [136725, false],
      [136726, true],
    ] as const) {
      const u = makeUnit("w", {
        spec: CombatUnitSpec.Warlock_Demonology,
        info: { talents: [{ id1: 110197, id2: entry, count: 1 }] },
      });
      expect(holdsGrimoireImpLord(u)).toBe(hasImp);
    }
    expect(holdsGrimoireImpLord(lock())).toBe(true);
  });

  it("prices the owner's Singe separately from permanent and summoned Imp rows", () => {
    const u = lock([cast(summon, 10), cast(singe, 30)]);
    const summonPet = makeUnit(tempImp, {
      ownerId: u.id,
      spellCastEvents: [cast(petSinge, 10.03, tempImp)],
    });
    const pet = makeUnit(petImp, {
      ownerId: u.id,
      spellCastEvents: [cast(petSinge, 20, petImp)],
    });
    expect(impLordCleanseAt(u, "Ally", at(44.999))).toBeUndefined();
    expect(impLordCleanseAt(u, "Ally", at(45))).toBe(singe);
    expect(
      castPricedRemovalBackAtMs(u, petSinge, at(33), [summonPet, pet]),
    ).toBe(at(35));
    expect(castPricedRemovalBackAtMs(u, petSinge, at(33), [summonPet])).toBe(
      -Infinity,
    );
  });

  it("uses the player's reach even with a Felguard active and keeps Grimoire self-only", () => {
    const u = lock();
    const teammate = makeUnit("a", { name: "Ally" });
    const units = [u, teammate];
    const win = {
      matchStartMs: start,
      fromMs: at(28),
      toMs: at(34),
      targetName: teammate.name,
    };
    expect(removalIdsInHandOver(u, "Magic", false, win, units)).toEqual([
      singe,
    ]);
    expect(
      cleanseReachSourcesAt(u, teammate, "Magic", units, at(28), at(34)),
    ).toEqual([{ caster: u, yards: 30 }]);
    expect(
      cleanseReachSourcesAt(u, teammate, "Magic", units, at(2), at(8)),
    ).toEqual([]);
    expect(cleanseReachSourcesAt(u, u, "Magic", units, at(2), at(8))).toEqual([
      { caster: u, yards: 0 },
    ]);
  });
});
