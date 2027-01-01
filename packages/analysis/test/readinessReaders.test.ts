/**
 * Every reader of "could they press it" is known, and what became of it with
 * the action stack (`support/readinessReaders.ts`; the table beside it). A new
 * one, one more in a function that had some, or a new export that sounds like
 * one, is red until it has a row: the three-world ruler cannot see a reader
 * that never asks.
 */
import { readFileSync } from "node:fs";
import { relative } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ONLY_SOUNDS_LIKE,
  PACKAGES,
  productFiles,
  productReaders,
  readersIn,
  tableRows,
  TRACKED,
  unlistedExports,
  VERDICTS,
} from "./support/readinessReaders";

const rows = tableRows();
const found = productReaders();

describe("就绪读者清单", () => {
  it("产品里的每个调用点都在表里,次数一致", () => {
    const wrong = [...found].flatMap(([key, n]) =>
      rows.get(key)?.count === n ? [] : [`${key}: ${n}, table ${rows.get(key)?.count ?? "none"}`],
    );
    expect(wrong).toEqual([]);
  });

  it("表里没有已经不在的调用点", () => {
    expect([...rows.keys()].filter((key) => !found.has(key))).toEqual([]);
  });

  it("每行有归类;不问栈的写明理由", () => {
    const bad = [...rows].flatMap(([key, { verdict, note }]) =>
      verdict in VERDICTS && (note || verdict === "stack" || verdict === "unsure")
        ? []
        : [key],
    );
    expect(bad).toEqual([]);
  });

  it("名字像就绪类的导出函数都登记过", () => {
    const unlisted = productFiles().flatMap((path) =>
      unlistedExports(relative(PACKAGES, path), readFileSync(path, "utf8")),
    );
    expect(unlisted).toEqual([]);
    const both = Object.values(TRACKED).flat().filter((n) => ONLY_SOUNDS_LIKE[n]);
    expect(both).toEqual([]);
  });

  it("蓝量一列:登记的读者都还在,每行写明该不该读三态", () => {
    const text = readFileSync(
      new URL("./support/manaReaders.tsv", import.meta.url),
      "utf8",
    );
    const mana = text.split("\n").filter((l) => l && !l.startsWith("#"));
    expect(mana.length).toBeGreaterThan(10);
    for (const row of mana) {
      const [at, reads, should, then, more] = row.split("\t");
      const [file, name] = at!.split("#") as [string, string];
      const src = readFileSync(`${PACKAGES}/${file}`, "utf8");
      expect([at, new RegExp(`function ${name}\\b|${name} = `).test(src)]).toEqual([at, true]);
      expect([at, !!reads && !!should && !!then && more === undefined]).toEqual([at, true]);
    }
  });

  // what the finder must see
  const at = (text: string) =>
    readersIn("x.ts", text).map((r) => `${r.at} ${r.what}`);
  it.each([
    ["调用", "function f() { return cdReadyInTimeAt(cd, 1); }", ["x.ts#f cdReadyInTimeAt"]],
    ["改名", "const mine = cdAvailableAt;", ["x.ts#mine cdAvailableAt"]],
    ["当参数传", "function f() { return cds.filter(isInterruptUsable); }", ["x.ts#f isInterruptUsable"]],
    ["字段", "const f = (s) => s.trinketState === 'used';", ["x.ts#f .trinketState"]],
    ["解构", "function f({ readyWindows }) { return 1; }", ["x.ts#f .readyWindows"]],
    ["STANDING 当回调", "const f = (rs) => rs.every(STANDING.ready);", ["x.ts#f STANDING"]],
    ["自己做减法", "const f = (c, cd, t) => c.timeSeconds + cd.cooldownSeconds <= t;", ["x.ts#f sum"]],
    ["两个时长相比不算", "const f = (a, b) => a.cooldownSeconds < b.cooldownSeconds;", []],
    ["类型与导入不算", "import { cdAvailableAt } from 'y';\ntype T = typeof cdAvailableAt;", []],
  ])("认得出:%s", (_name, text, want) => {
    expect(at(text)).toEqual(want);
  });
  it("认得出:新导出的同类名字", () => {
    expect(unlistedExports("x.ts", "export function wallReadyAt(a: number) {")).toEqual(["x.ts#wallReadyAt"]);
  });
});
