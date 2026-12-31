import { describe, expect, it } from "vitest";

import { damageClassDifferences } from "../scripts/datagen/lib/damageClassDifferences";

// 类别表和它的全部读者(含 scan5 t380)共用同一份集合,误删一行只有直接问 DB2 才看得出。
describe("damageClassDifferences", () => {
  const cat = (SpellID: string, DefenseType: string, DifficultyID = "0") => ({
    SpellID,
    DefenseType,
    DifficultyID,
  });
  const misc = (SpellID: string, Attributes_3: string, DifficultyID = "0") => ({
    SpellID,
    Attributes_3,
    DifficultyID,
  });
  const diff = (
    over: Partial<Record<"melee" | "ranged" | "suppress", string[]>> = {},
  ) => {
    const of = (k: "melee" | "ranged" | "suppress", d: string[]) =>
      new Set(over[k] ?? d);
    return damageClassDifferences(
      new Set(["1", "2", "3", "4"]),
      [
        cat("4", "3", "1"),
        cat("1", "1"),
        cat("2", "2"),
        cat("3", "3"),
        cat("4", "0"),
        cat("9", "2"),
      ],
      [misc("1", "131072"), misc("2", "-131073"), misc("3", "-1")],
      {
        melee: of("melee", ["2"]),
        ranged: of("ranged", ["3"]),
        suppress: of("suppress", ["1", "3"]),
      },
    );
  };
  it("一致时为空;没观察到的 id 和别的难度的行不管", () => {
    expect(diff()).toEqual([]);
  });
  it("少一行、多一行、归错类、观察范围外的都报", () => {
    expect(diff({ melee: [] })).toEqual([
      "2: DB2 says melee, the table does not",
    ]);
    expect(diff({ ranged: ["3", "1"] })).toEqual([
      "1: ranged in the table, not in DB2",
    ]);
    expect(diff({ ranged: ["2", "3"], melee: [] })).toEqual([
      "2: DB2 says melee, the table does not",
      "2: ranged in the table, not in DB2",
    ]);
    expect(diff({ melee: ["2", "9"] })).toEqual([
      "9: melee in the table, outside the observed ids",
    ]);
    expect(diff({ suppress: ["3"] })).toEqual([
      "1: DB2 says suppress, the table does not",
    ]);
  });
});
