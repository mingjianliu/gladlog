/**
 * Two registers of the renderer, held against the source
 * (support/lazyTableReaders.ts reads both off the type checker):
 *
 *  - support/lazyTableReaders.tsv: every place that keeps a computed value. A
 *    `useMemo` whose computation can reach a lazily loaded analysis table has
 *    `useAnalysisDataEpoch()` among its deps (`useAnalysisData()` when the
 *    result is sent or stored); a memo without it goes on showing
 *    what it read before the tables were in.
 *  - support/modelEntries.tsv: every call that sends something to a model,
 *    stores, copies or exports it. It stands behind an awaited
 *    `loadAnalysisData()`.
 *
 * Red after adding one? Give it the dep / the await, and add its line. One
 * that needs neither gets the reason, and the test that shows the reason
 * holds: `file › title` (the start of the title is enough).
 */
import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

import {
  type KeptSite,
  keptSites,
  modelEntries,
  type ModelEntry,
} from "./support/lazyTableReaders";

const SHORT: Readonly<Record<string, string>> = {
  spellNamesMap: "names",
  nodeMaps: "talents",
  heroTalentMap: "hero",
  given: "given",
};
const reads = (s: KeptSite) => s.reads.map((r) => SHORT[r]).join("+");
const rows = (file: string) =>
  readFileSync(new URL(`./support/${file}`, import.meta.url), "utf-8")
    .split(/\r?\n/)
    .filter((l) => l !== "" && !l.startsWith("#"))
    .map((l) => l.split("\t"));

/** The reasons whose test is not there. */
const unproven = (list: ReadonlyArray<readonly [at: string, proof: string]>) =>
  list
    .filter(([, proof]) => {
      const [file, title] = proof.split(" › ");
      if (!file || !title) return true;
      try {
        const text = readFileSync(
          new URL(`../${file}`, import.meta.url),
          "utf-8",
        );
        return !["it(", "it(\n", "it(\n    ", "it(\n  "].some((call) =>
          ['"', "`"].some((q) => text.includes(call + q + title)),
        );
      } catch {
        return true;
      }
    })
    .map(([at, proof]) => `${at}: ${proof}`);

let sites: KeptSite[];
let entries: ModelEntry[];
beforeAll(() => {
  sites = keptSites();
  entries = modelEntries();
}, 120_000);

describe("渲染端存下的值:读懒加载数据表的都等就绪", () => {
  const register = rows("lazyTableReaders.tsv").map(
    ([at, kind, read = "", why, proof]) => ({ at, kind, read, why, proof }),
  );

  it("登记表与源码一一对应", () => {
    expect(sites.map((s) => `${s.at} | ${s.kind} | ${reads(s)}`)).toEqual(
      register.map((r) => `${r.at} | ${r.kind} | ${r.read}`),
    );
  });

  it("读数据表的都依赖就绪;不依赖的写明理由,理由有测试证明", () => {
    const row = new Map(register.map((r) => [r.at, r]));
    const exempt = sites.filter((s) => s.reads.length > 0 && !s.waits);
    expect(exempt.filter((s) => !row.get(s.at)?.why).map((s) => s.at)).toEqual(
      [],
    );
    expect(
      unproven(exempt.map((s) => [s.at, row.get(s.at)?.proof ?? ""])),
    ).toEqual([]);
    // a reason left behind on a site that needs none says something untrue
    expect(
      sites
        .filter((s) => !exempt.includes(s) && row.get(s.at)?.why)
        .map((s) => s.at),
    ).toEqual([]);
  });

  it("扫描本身看得见:三张表都有人读到", () => {
    const all = new Set(sites.flatMap((s) => s.reads));
    for (const table of ["spellNamesMap", "nodeMaps", "heroTalentMap"])
      expect(all).toContain(table);
  });
});

describe("发模型、落盘、复制、导出的入口:都等三张表", () => {
  const register = rows("modelEntries.tsv").map(
    ([at, call, gate, why, proof]) => ({ at, call, gate, why, proof }),
  );

  it("登记表与源码一一对应", () => {
    expect(
      entries.map((e) => `${e.at} | ${e.call} | ${e.awaits ? "awaits" : ""}`),
    ).toEqual(register.map((r) => `${r.at} | ${r.call} | ${r.gate}`));
  });

  it("自己没等的写明谁挡着,并有测试证明", () => {
    const exempt = register.filter((r) => r.gate !== "awaits");
    expect(exempt.filter((r) => !r.why).map((r) => r.at)).toEqual([]);
    expect(
      unproven(exempt.map((r) => [r.at ?? "", r.proof ?? ""])),
    ).toEqual([]);
  });
});
