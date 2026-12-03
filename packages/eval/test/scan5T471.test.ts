/**
 * T471 (GH #256): scan5 t194b held to the producer's own predicate.
 *  - S5a1 t194b: "acted on another school" is a violation only when the lock
 *    covers every school of the switched spell (`schoolLockedBy`).
 */
import { describe, expect, it } from "vitest";

import { anotherSchoolKind, sameNameSwitchCast } from "../scripts/scan5/t194b";

const FIRE = 4;
const SHADOW = 32;

describe("scan5/t194b anotherSchoolKind (S5a1)", () => {
  it("火 + 暗的法术在暗系锁里仍能放:不算违规", () => {
    expect(
      anotherSchoolKind("Dark Harvest", FIRE | SHADOW, SHADOW, 0.8, 3),
    ).toBe(null);
  });
  it("纯暗法术在暗系锁里:锁内 / 锁后分开", () => {
    expect(anotherSchoolKind("Shadow Bolt", SHADOW, SHADOW, 0.8, 3)).toBe(
      "Shadow Bolt (mask 32) inside a lock on mask 32",
    );
    expect(anotherSchoolKind("Shadow Bolt", SHADOW, SHADOW, 3.2, 3)).toBe(
      "Shadow Bolt (mask 32) after a lock on mask 32",
    );
  });
  it("和锁没有共同学派:不算", () => {
    expect(anotherSchoolKind("Fireball", FIRE, SHADOW, 0.8, 3)).toBe(null);
  });
});

describe("scan5/t194b sameNameSwitchCast(codex 85-tk-L9-T471-1)", () => {
  const ts = (c: { t: number }) => c.t;
  // 1215 5f4d0319 r4: Consume (mask 106) kicked; Voidblade logs 1245414
  // (mask 106) and 1245412 (Physical) at the same 52.402 s
  const fused = { spellId: "1245414", t: 52_402 };
  const physical = { spellId: "1245412", t: 52_402 };
  it("同一毫秒两条同名:取锁外学派那条(产品的选法)", () => {
    expect(sameNameSwitchCast([fused, physical], ts, 106)).toBe(physical);
  });
  it("只有一条、或同名不在同一毫秒:取第一条,照旧判锁内", () => {
    expect(sameNameSwitchCast([fused], ts, 106)).toBe(fused);
    const later = { ...physical, t: 53_000 };
    expect(sameNameSwitchCast([fused, later], ts, 106)).toBe(fused);
  });
  it("都在锁内:取第一条", () => {
    const fused2 = { spellId: "1245414", t: 52_402 };
    expect(sameNameSwitchCast([fused, fused2], ts, 106)).toBe(fused);
    expect(sameNameSwitchCast([], ts, 106)).toBe(undefined);
  });
});
