/**
 * T471 (GH #256): scan5 checks held to the producer's own predicates.
 *  - S5a1 t194b: "acted on another school" is a violation only when the lock
 *    covers every school of the switched spell (`schoolLockedBy`).
 *  - S5a4 t256: a renderer target left out of the printed line is a
 *    difference, not only an extra one.
 *  - S5b6 t356: a Capacitor Totem logged dead before the window is not a
 *    totem to move.
 */
import { describe, expect, it } from "vitest";

import { anotherSchoolKind } from "../scripts/scan5/t194b";
import { controlTargetsKind } from "../scripts/scan5/t256";
import { totemDestroyedBetween } from "../scripts/scan5/t356";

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

describe("scan5/t256 controlTargetsKind (S5a4)", () => {
  const engine = new Set(["a", "b"]);
  it("引擎有两个目标、只印了一个:漏印也算不同", () => {
    expect(controlTargetsKind(["a"], engine)).toBe("a target is left out");
  });
  it("多印或印错:targets differ", () => {
    expect(controlTargetsKind(["a", "c"], engine)).toBe("the targets differ");
    expect(controlTargetsKind(["a", "b", "b"], engine)).toBe(
      "the targets differ",
    );
  });
  it("完全一致:无违规", () => {
    expect(controlTargetsKind(["b", "a"], engine)).toBe(null);
  });
});

describe("scan5/t356 totemDestroyedBetween (S5b6)", () => {
  const T0 = 1_760_000_000_000;
  const totem = (deathAt?: number, ownerId = "sham") => ({
    id: `Creature-${deathAt ?? 0}`,
    ownerId,
    name: "Capacitor Totem",
    deathRecords: deathAt === undefined ? [] : [{ timestamp: deathAt }],
  });
  it("图腾 10.0 s 放下、11.6 s 被打掉、窗口 12.0 s:已不在", () => {
    expect(
      totemDestroyedBetween(
        [totem(T0 + 11_600)],
        "sham",
        [T0 + 10_000],
        T0 + 12_000,
      ),
    ).toBe(true);
  });
  it("没有死亡记录、死在窗口之后、或别人的图腾:仍算在场", () => {
    expect(
      totemDestroyedBetween([totem()], "sham", [T0 + 10_000], T0 + 12_000),
    ).toBe(false);
    expect(
      totemDestroyedBetween(
        [totem(T0 + 12_500)],
        "sham",
        [T0 + 10_000],
        T0 + 12_000,
      ),
    ).toBe(false);
    expect(
      totemDestroyedBetween(
        [totem(T0 + 11_600, "other")],
        "sham",
        [T0 + 10_000],
        T0 + 12_000,
      ),
    ).toBe(false);
  });
  it("前一个图腾死了、之后又放了一个:看最后一次按下", () => {
    expect(
      totemDestroyedBetween(
        [totem(T0 + 9_000)],
        "sham",
        [T0 + 8_000, T0 + 10_000],
        T0 + 12_000,
      ),
    ).toBe(false);
  });
  it("窗口内没有按下:不算", () => {
    expect(
      totemDestroyedBetween([totem(T0 + 11_600)], "sham", [], T0 + 12_000),
    ).toBe(false);
  });
});
