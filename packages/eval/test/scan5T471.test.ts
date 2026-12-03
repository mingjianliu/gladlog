/**
 * T471 (GH #256): scan5 t194b held to the producer's own predicate.
 *  - S5a1 t194b: "acted on another school" is a violation only when the lock
 *    covers every school of the switched spell (`schoolLockedBy`).
 */
import { describe, expect, it } from "vitest";

import { anotherSchoolKind } from "../scripts/scan5/t194b";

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
