import { describe, expect, it } from "vitest";

import { rawMaxHpOf } from "../scripts/scan5/fact9d";
import { perRound } from "../scripts/scan5/perRound";

describe("scan5 perRound (pipeline T404 / T421)", () => {
  it("计算一次、同键复用、不同轮不共用", () => {
    const a = {};
    const b = {};
    let n = 0;
    const f = () => ++n;
    expect(perRound(a, "k", f)).toBe(1);
    expect(perRound(a, "k", f)).toBe(1);
    expect(perRound(a, "j", f)).toBe(2);
    expect(perRound(b, "k", f)).toBe(3);
  });

  it("抛错也缓存，每个读者都拿到同一个错", () => {
    const r = {};
    let n = 0;
    const boom = () => {
      n++;
      throw new Error("x");
    };
    expect(() => perRound(r, "k", boom)).toThrow("x");
    expect(() => perRound(r, "k", boom)).toThrow("x");
    expect(n).toBe(1);
  });
});

describe("fact9d rawMaxHpOf (pipeline T421)", () => {
  const viaRegex = (text: string, id: string, cur: number | string) => {
    const idRe = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`,${idRe},[^,]*,${cur},(\\d+),`).exec(text);
    return m ? +m[1]! : undefined;
  };

  it("和逐行编译的正则逐字一致（含重叠、前缀、缺逗号）", () => {
    const id = "Player-1-0A";
    const fixed = [
      `x,${id},0000,500,1000,0,`,
      `x,${id},${id},500,1000,`,
      `x,${id},0000,5000,1000,0,${id},1,500,2000,`,
      `x,${id},0000,500,10a0,${id},1,500,2000,`,
      `x,${id},0000,500,1000`,
      `x,${id},0000,500`,
      `,${id},,500,7,`,
      `x,${id}0,1,500,7,`,
      `x,${id},1,500,,`,
    ];
    for (const t of fixed)
      expect(rawMaxHpOf(t, id, 500)).toEqual(viaRegex(t, id, 500));
    // random comma strings over a tiny alphabet hit the edge cases often
    let seed = 7;
    const rnd = (k: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % k;
    };
    const parts = [id, "500", "50", "5000", "12", "a", "", "0", "-1"];
    for (let i = 0; i < 20_000; i++) {
      const n = 1 + rnd(9);
      const t = Array.from({ length: n }, () => parts[rnd(parts.length)]).join(
        ",",
      );
      const s = rnd(2) ? `,${t}` : t;
      expect(rawMaxHpOf(s, id, 500)).toEqual(viaRegex(s, id, 500));
    }
  });
});
