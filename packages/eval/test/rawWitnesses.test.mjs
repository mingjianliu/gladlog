import { expect, it } from "vitest";

import {
  compareSuccesses,
  rawSuccess,
} from "../scripts/roundState/rawWitnesses.mjs";
const row =
  '12/5/2026 02:19:09.984-5  SPELL_CAST_SUCCESS,Player-1,"A, B",0,0,Player-2,"C",0,0,17,"Shield"';
it("decodes the raw prefix independently and fails closed on broken rows", () => {
  expect(rawSuccess(row)).toEqual([
    "Player-1",
    "17",
    "Player-2",
    1796455149984,
  ]);
  expect(rawSuccess(row.replace("SUCCESS", "START"))).toBeNull();
  expect(() => rawSuccess(row.replace(",17,", ",xx,"))).toThrow();
});
it("distinguishes lost, invented, reassigned and repeated source lines", () => {
  const a = [10, ...rawSuccess(row)],
    b = [11, ...a.slice(1)];
  expect(compareSuccesses([a, b], [b, a])).toEqual([]);
  expect(compareSuccesses([a], [b]).map((x) => x.kind)).toEqual([
    "raw-only",
    "parsed-only",
  ]);
  for (let i = 1; i < a.length; i++) {
    const changed = [...a];
    changed[i] = "changed";
    expect(compareSuccesses([a], [changed])[0].kind).toBe("disagreement");
  }
  expect(() => compareSuccesses([a], [a, a])).toThrow();
});
