import {
  CLOCK_ROLLBACK_BASIS,
  replayCooldownGap,
} from "@gladlog/analysis/src/utils/replayCooldownGap";
import { expect, it } from "vitest";

import { missingSourceEvidence } from "./damageEvidence";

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
