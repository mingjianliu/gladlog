import { existsSync,readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parseLine } from "@gladlog/parser";
import { expect, it } from "vitest";

import { paymentFacts, recordedCredits } from "../scripts/roundState/mechanismFacts";

const actor = "Player-1";
const row = (t: number, line: number, current: number, target = actor) => ({
  line,
  raw: parseLine("12/4/2026 20:07:14." + t + "-5  SPELL_CAST_SUCCESS," +
    actor + ",nil,0x511,0x0," + actor + ",nil,0x511,0x0,143924,Leech,1," + target +
    ",0000000000000000,1026131,1094920,351,4258,1031,2920,0,0,3," + current +
    ",100,35,-2038.41,6666.87,0,1.1882,344,191,191,0,0,nil")!,
});

it("保留成功行扣前余额及名义支出，不用后来读数、其他人或断钟前的余额", () => {
  const sample = row(500, 1, 80);
  const t = sample.raw.timestamp;
  const rows = [sample, row(600, 2, 45, "Player-2"), row(700, 3, 45), row(800, 4, 5)];
  const data = paymentFacts(rows, actor, t, t + 200);
  expect(data.pools).toEqual([{ type: 3, atMs: t, line: 1, current: 80, max: 100, valid: true }]);
  expect(data.changes[0]?.reported).toEqual([{ type: 3, cost: 35 }]);
  expect(data.changes[1]?.reported).toBeUndefined();
  expect(data.endpoint).toEqual([3]);
  expect(paymentFacts(rows, actor, t + 1, t + 200).pools).toEqual([]);
  expect(paymentFacts(rows, actor, null, t + 200).pools).toEqual([]);
  expect(paymentFacts([sample, row(500, 2, 79)], actor, t, t + 2).pools[0]?.valid).toBe(false);
});

it("机制索引覆盖原始45题，不重号，引用的实现和测试仍在", () => {
  const doc = new URL("../scripts/roundState/MECHANISMS.md", import.meta.url);
  const text = readFileSync(doc, "utf8");
  const ids = [...text.matchAll(/^\|([0-9、]+)\|/gm)].flatMap(m => m[1]!.split("、").map(Number));
  expect(ids.sort((a,b) => a-b)).toEqual(Array.from({ length: 45 }, (_,i) => i+1));
  for (const m of text.matchAll(/\]\(([^)]+)\)/g)) {
    const file = fileURLToPath(new URL(m[1]!, doc));
    expect(existsSync(file),file).toBe(true);
  }
});

it("单层从每次施法读取减免，多层以共享事件为准，不叠加两种表示", () => {
  const a = { atSeconds: 3, seconds: 5 };
  const b = { atSeconds: 8, seconds: 5 };
  const casts = [{ reductions: [a] }, {}, { reductions: [b] }];
  expect(recordedCredits({ casts })).toEqual([a, b]);
  expect(recordedCredits({ casts, chargeEffects: { reductions: [a] } })).toEqual([a]);
  expect(recordedCredits({ casts, chargeEffects: { reductions: [] } })).toEqual([]);
});
