import {
  CLOCK_ROLLBACK_BASIS,
  replayCooldownGap,
} from "@gladlog/analysis/src/utils/replayCooldownGap";
import { expect, it } from "vitest";

import { missingSourceEvidence, touchExplosionEvidence } from "./damageEvidence";

it("explains missing cooldown reads without guessing that a spell is ready", () => {
  expect(replayCooldownGap(undefined, undefined)).toBe("noTable");
  expect(replayCooldownGap(undefined, 0)).toBe("zeroBase");
  expect(replayCooldownGap(undefined, 29)).toBe("short");
  expect(replayCooldownGap(undefined, 30)).toBe("notTracked");
  const read = { state: "unknown", pressMs: null, basis: "unverified" };
  expect(replayCooldownGap(read, 60)).toBe("noSpend");
  expect(replayCooldownGap({ ...read, pressMs: 1 }, 60)).toBe("variable");
  expect(
    replayCooldownGap({ ...read, pressMs: 1, basis: CLOCK_ROLLBACK_BASIS }, 60),
  ).toBe("clock");
  expect(replayCooldownGap({ ...read, state: "ready-modeled" }, 60)).toBeNull();
});
const priest = "Player-1-00000001",
  target = "Player-1-00000002",
  nil = "0000000000000000";
const line = (
  second: number,
  source: string,
  dest: string,
  id: number,
  event = "SPELL_DAMAGE",
) =>
  `6/30/2026 19:10:${second}.1000  ${event},${source},"x",0x548,0x80000000,${dest},"x",0x511,0x80000000,${id},"x",0x1,${dest},${nil},100,120,304,2954,761,2116,0,0,0,272876,273000,0,1004.81,-323.10,0,2.0923,298,10,11,-1,1,0,0,0,nil,nil,nil,AOE`;
it("links backlash to the victim’s preceding action, never to another priest or a later row", () => {
  const hit = line(42, nil, priest, 32409);
  const cast = line(41, priest, target, 32379, "SPELL_CAST_SUCCESS");
  const impact = line(41, priest, target, 32379);
  const other = line(41, target, priest, 32379, "SPELL_CAST_SUCCESS");
  expect(missingSourceEvidence([cast, impact, other, hit], 3)).toEqual({
    kind: "backlash",
    line: 3,
    cast: 0,
    impact: 1,
    delayMs: 1000,
  });
  expect(missingSourceEvidence([impact, hit], 1)).toEqual({
    kind: "backlash",
    line: 1,
    impact: 0,
  });
  expect(missingSourceEvidence([other, hit, cast], 1)?.cast).toBeUndefined();
  expect(missingSourceEvidence([impact], 0)).toBeNull();
  expect(missingSourceEvidence([line(42, nil, priest, 111)], 0)?.kind).toBe(
    "unresolved",
  );
});

const mage = "Player-1-00000003";
const splash = "Player-1-00000004";
const aura = (event: string, source = mage, dest = target, time = "42.1000") =>
  `6/30/2026 19:10:${time}  SPELL_AURA_${event},${source},"x",0x548,0x80000000,${dest},"x",0x511,0x80000000,210824,"Touch of the Magi",0x40,DEBUFF`;
const explosion = (source = mage, dest = target, offset = "1000") =>
  line(42, source, dest, 210833).replace("42.1000", "42." + offset);
const applied = aura("APPLIED", mage, target, "30.1000");
const removed = aura("REMOVED");

it("links the logged Touch of the Magi primary explosion and leaves splash on its own row", () => {
  expect(
    touchExplosionEvidence([applied, removed, explosion(mage, splash), explosion()]),
  ).toEqual([{ application: 0, removal: 1, impact: 3 }]);
  expect(
    touchExplosionEvidence([applied, removed, explosion(mage, target, "1030")]),
  ).toEqual([{ application: 0, removal: 1, impact: 2 }]);
});

it("requires visible same-source and same-target rows in raw order", () => {
  for (const rows of [
    [removed, explosion()],
    [aura("REFRESH"), removed, explosion()],
    [applied, removed, explosion(mage, splash)],
    [applied, removed, explosion(priest, target)],
    [applied, explosion(), removed],
    [applied, removed, explosion(mage, target, "1040")],
    [applied, aura("REMOVED", nil), removed, explosion()],
  ])
    expect(touchExplosionEvidence(rows)).toEqual([]);
});

it("withholds Touch of the Magi ownership when the lifecycle or impact is ambiguous", () => {
  for (const rows of [
    [applied, removed, explosion(), explosion(mage, target, "1010")],
    [applied, removed, explosion(), aura("APPLIED", mage, target, "42.1010")],
    [
      applied,
      aura("APPLIED", mage, splash, "31.1000"),
      removed,
      aura("REMOVED", mage, splash, "42.1010"),
      explosion(),
    ],
    [applied, aura("APPLIED", mage, target, "31.1000"), removed, explosion()],
    [applied, aura("REFRESH", mage, target, "31.1000"), removed, explosion()],
  ])
    expect(touchExplosionEvidence(rows)).toEqual([]);
});

it("uses non-player removals to veto competing splash without emitting pet receipts", () => {
  const pet = "Pet-0-1-2-3-4-000001";
  const petOpen = aura("APPLIED", mage, pet, "31.1000");
  const petClose = aura("REMOVED", mage, pet, "42.1010");
  expect(touchExplosionEvidence([applied, petOpen, removed, petClose, explosion(mage, target, "1020")])).toEqual([]);
  expect(touchExplosionEvidence([petOpen, petClose, explosion(mage, pet, "1020")])).toEqual([]);
  for (const other of [aura("REMOVED", priest, pet), aura("REMOVED", mage, pet, "42.1040")])
    expect(touchExplosionEvidence([applied, removed, explosion(), other])).toEqual([
      { application: 0, removal: 1, impact: 2 },
    ]);
});
