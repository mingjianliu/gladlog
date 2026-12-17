import { expect, it } from "vitest";

import {
  priestIntervals,
  requiredRecharge,
} from "../scripts/roundState/calibrateActionTimers.mjs";

it("checks every suffix against the initial charge bank", () => {
  expect(requiredRecharge([10, 12], 2)).toBe(Infinity);
  expect(requiredRecharge([10, 12, 25, 38], 2)).toBe(14);
  expect(requiredRecharge([0, 100, 101, 106], 2)).toBe(6);
});
it("groups shields, excludes Evangelism and resets between rounds", () => {
  const cast = (t, id) =>
    "12/2/2026 12:08:" +
    t +
    "-6  SPELL_CAST_SUCCESS,Player-1,name,x,x,target,n,x,x," +
    id +
    ",spell";
  const gate = "12/2/2026 12:08:00.911-6  ARENA_MATCH_START,1,42,3v3,0";
  const player = "12/2/2026 12:08:00.911-6  COMBATANT_INFO,Player-1,256,[0]";
  const rows = [];
  priestIntervals(
    [
      gate,
      player,
      cast("02.100", 17),
      cast("06.100", 1253593),
      cast("09.100", 194509),
      cast("09.160", 472433),
      cast("11.100", 194509),
      cast("12.100", 194509),
      cast("26.100", 194509),
      gate,
      player,
      cast("27.100", 194509),
    ],
    (...v) => rows.push(v),
  );
  expect(rows).toEqual([
    ["256/17/1", 4000],
    ["256/194509/2", 15000],
  ]);
});
