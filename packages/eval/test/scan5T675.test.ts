/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5 `t675` (pipeline T675, ruling R235): a `(own)` Top sources entry for
 * a dispel-returned copy is a violation; a `(returned by N)` entry must name
 * the unit that dispelled the copy back.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t675";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const UA = "1259790";

const aura = (event: string, src: string, dest: string, s: number) => ({
  spellId: UA,
  spellName: "Unstable Affliction",
  auraType: "DEBUFF",
  srcUnitId: src,
  destUnitId: dest,
  logLine: { event, timestamp: at(s) },
});

function scan(line: string): string[] {
  const hits: string[] = [];
  const lock = {
    id: "lock",
    auraEvents: [
      aura(LogEvent.SPELL_AURA_APPLIED, "lock", "lock", 10),
      aura(LogEvent.SPELL_AURA_REMOVED, "lock", "lock", 25),
    ],
    actionOut: [],
    damageIn: [12, 13].map((s) => ({
      spellId: UA,
      spellName: "Unstable Affliction",
      srcUnitId: "lock",
      logLine: { event: LogEvent.SPELL_PERIODIC_DAMAGE, timestamp: at(s) },
    })),
    absorbsIn: [],
  };
  const monk = {
    id: "monk",
    auraEvents: [aura(LogEvent.SPELL_AURA_REMOVED, "lock", "monk", 10)],
    actionOut: [
      {
        extraSpellId: UA,
        srcUnitId: "monk",
        destUnitId: "monk",
        logLine: { event: LogEvent.SPELL_DISPEL, timestamp: at(10) },
      },
    ],
    damageIn: [],
    absorbsIn: [],
  };
  const other = { id: "other", auraEvents: [], actionOut: [], damageIn: [] };
  const units = [lock, monk, other];
  run({
    lines: line.split("\n"),
    start: START,
    units,
    unitOfPid: (pid: string) =>
      pid === "6" ? monk : pid === "4" ? other : pid === "2" ? lock : undefined,
    bump: () => {},
    violate: (check: string, kind: string) => hits.push(`${check}|${kind}`),
  } as any);
  return hits;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 t675", () => {
  it("(own) 写了被驱散送回的那份:违例", () => {
    expect(
      scan("0:14  [DEATH]  Top sources: Unstable Affliction (own) (20k)"),
    ).toEqual(["topSourceOwnReturned|Unstable Affliction"]);
  });
  it("(returned by 6):对;(returned by 4):违例", () => {
    expect(
      scan(
        "0:14  [DEATH]  Top sources: Unstable Affliction (returned by 6(WMonk)) (20k)",
      ),
    ).toEqual([]);
    expect(
      scan(
        "0:14  [DEATH]  Top sources: Unstable Affliction (returned by 4(DPriest)) (20k)",
      ),
    ).toEqual(["topSourceReturnedBy|no such return"]);
  });
  it("列表挂在别人的 [DEATH] 下(codex -1 #4):送回的那份不是这个人的,(returned by 6) 违例、(own) 不算", () => {
    const other = (list: string) =>
      scan(`0:14  [DEATH]  4(DPriest) (Discipline Priest — friendly)\n               ${list}`);
    expect(
      other("Top damage in final 10s: Unstable Affliction (returned by 6(WMonk)) (20k)"),
    ).toEqual(["topSourceReturnedBy|no such return"]);
    expect(other("Top damage in final 10s: Unstable Affliction (own) (20k)")).toEqual([]);
  });
  it("Top damage in final 10s 读到死亡前 10 s 为止(codex -1b #3):12–13 s 的跳在 0:24 的列表窗口外", () => {
    const at24 = (list: string) =>
      scan(`0:24  [DEATH]  2(ALock) (Affliction Warlock — enemy)\n               ${list}`);
    expect(
      at24("Top damage in final 10s: Unstable Affliction (returned by 6(WMonk)) (20k)"),
    ).toEqual(["topSourceReturnedBy|no such return"]);
    expect(at24("Top damage in final 10s: Unstable Affliction (own) (20k)")).toEqual([]);
  });
  it("窗口外(15 s 以前):(own) 不算违例", () => {
    expect(
      scan("0:40  [DEATH]  Top sources: Unstable Affliction (own) (20k)"),
    ).toEqual([]);
  });
});
