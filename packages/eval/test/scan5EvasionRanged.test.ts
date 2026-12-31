/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5 `evasionRanged` (FIX-EVASION-RANGED): the clause of an Evasion's
 * `[ENEMY DEF]` line against the round. The two regression rounds in the
 * log's own row order, their lines written out by hand; each mutation is one
 * the text-only gate lets through (codex on 791188d2f, P2).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  type IRangedIntoEvasion,
  RANGED_INTO_EVASION_LEGEND,
} from "@gladlog/analysis/src/utils/evasionRangedShots";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  evasionRound,
  type EvasionRow,
  FULL209_ROUND5,
  FULL285_ROUND2,
  LIVE9_BOOMSTICK,
} from "../../analysis/test/support/evasionRound";
import { checkOwnRows, run } from "../scripts/scan5/evasionRanged";
import { checkRangedIntoEvasion } from "../src/quality/promptQualityCheck";

beforeAll(() => ensureAnalysisData());

const line = (at: string, clause: string) =>
  `${at}  [ENEMY DEF]   4(SRogue) (Subtlety Rogue): Evasion (dodge, 10.0s) (at 41% HP)${clause}`;
const L285 = line(
  "0:25",
  " | 3 ranged attacks fired into it by 2(MHunter): 3 dodged",
);
const L209 = line(
  "0:43",
  " | 4 ranged attacks fired into it by 2(MHunter): 3 dodged, 1 hit",
);

function round(rows: EvasionRow[], lines: string[]) {
  const { legacy, friends, enemies } = evasionRound(rows);
  const [hunter, rogue] = [friends[0]!, enemies[0]!];
  for (const u of [hunter, rogue]) (u as any).info = {};
  const hits: string[] = [];
  const counted: Record<string, number> = {};
  const ctx = {
    lines,
    start: legacy.startTime,
    legacy,
    unitOfPid: (pid?: string) =>
      pid === "2"
        ? hunter
        : pid === "4"
          ? rogue
          : pid === "3"
            ? { id: "F2", name: "Other" }
            : undefined,
    pidOf: (n: string) => (n === hunter.name ? "2" : undefined),
    bump: (c: string) => (counted[c] = (counted[c] ?? 0) + 1),
    violate: (c: string, kind: string) => hits.push(`${c}|${kind}`),
  } as any;
  return { ctx, hits, counted, rogue, hunter };
}
function scan(rows: EvasionRow[], ...lines: string[]) {
  const { ctx, hits, counted } = round(rows, lines);
  run(ctx);
  return { hits, counted };
}
const withLegend = (...l: string[]) => [...RANGED_INTO_EVASION_LEGEND, ...l];
/** the text gate's own word on the same prompt */
const textGate = (...l: string[]) => checkRangedIntoEvasion(l);

describe("scan5 evasionRanged:两场指定回归", () => {
  it("full285 第 2 局、full209 第 5 局:正确的行不报,逐发也和日志对得上", () => {
    // its first Arcane Shot has another 1.35 s behind it: not read alone
    expect(scan(FULL285_ROUND2, ...withLegend(L285))).toEqual({
      hits: [],
      counted: { rangedIntoEvasion: 1, rangedIntoEvasionOwnRow: 2 },
    });
    expect(scan(FULL209_ROUND5, ...withLegend(L209))).toEqual({
      hits: [],
      counted: { rangedIntoEvasion: 1, rangedIntoEvasionOwnRow: 4 },
    });
  });
});

describe("scan5 evasionRanged:光环行和按键行跨秒", () => {
  it("光环 42.999、按键 43.000:印在 0:43 的行算这一次;印在 0:44 的不算", () => {
    const rows = FULL209_ROUND5.map((r): EvasionRow =>
      r[2] === "UP" ? [42.999, r[1], r[2], r[3]] : r,
    );
    const at = (l: string) => {
      const { ctx, hits, rogue } = round(rows, withLegend(l));
      (rogue as any).spellCastEvents = [
        {
          spellId: "5277",
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: ctx.start + 43_000,
          },
        },
      ];
      run(ctx);
      return hits;
    };
    expect(at(L209)).toEqual([]);
    expect(at(L209.replace("0:43", "0:44"))).toEqual([
      "rangedIntoEvasion|extra",
      "rangedIntoEvasion|missing",
    ]);
  });
});

describe("scan5 evasionRanged:文字门禁放过的改坏,这里都拦下", () => {
  it("闪避数和命中数对调", () => {
    const bad = withLegend(L209.replace("3 dodged, 1 hit", "1 dodged, 3 hit"));
    expect(textGate(...bad)).toEqual([]);
    expect(scan(FULL209_ROUND5, ...bad).hits).toEqual([
      "rangedIntoEvasion|differs",
    ]);
  });
  it("少记一发", () => {
    const bad = withLegend(
      L285.replace("3 ranged", "2 ranged").replace("3 dodged", "2 dodged"),
    );
    expect(textGate(...bad)).toEqual([]);
    expect(scan(FULL285_ROUND2, ...bad).hits).toEqual([
      "rangedIntoEvasion|differs",
    ]);
  });
  it("整段连同图例一起删掉", () => {
    const bad = [line("0:43", "")];
    expect(textGate(...bad)).toEqual([]);
    expect(scan(FULL209_ROUND5, ...bad).hits).toEqual([
      "rangedIntoEvasion|missing",
      "rangedIntoEvasion|legend",
    ]);
  });
  it("安到另一名队友头上", () => {
    const bad = withLegend(L209.replace("2(MHunter)", "3(MHunter)"));
    expect(textGate(...bad)).toEqual([]);
    expect(scan(FULL209_ROUND5, ...bad).hits).toEqual([
      "rangedIntoEvasion|extra",
      "rangedIntoEvasion|missing",
    ]);
  });
  it("写到另一次闪避上", () => {
    const bad = withLegend(L209.replace("0:43", "2:43"));
    expect(textGate(...bad)).toEqual([]);
    expect(scan(FULL209_ROUND5, ...bad).hits).toEqual([
      "rangedIntoEvasion|extra",
      "rangedIntoEvasion|missing",
    ]);
  });
  it("同一段写了两遍", () => {
    const bad = withLegend(L209, L209);
    expect(textGate(...bad)).toEqual([]);
    expect(scan(FULL209_ROUND5, ...bad).hits).toEqual([
      "rangedIntoEvasion|extra",
    ]);
  });
  it("本局没有闪避却印了一段", () => {
    expect(
      scan([[41, 110, "CAST", "19434"]], ...withLegend(L209)).hits,
    ).toEqual(["rangedIntoEvasion|extra", "rangedIntoEvasion|legend"]);
  });
});

describe("scan5 evasionRanged:live9 的 Boomstick 放进闪避里", () => {
  const L = (clause: string) =>
    line("0:40", ` | 2 ranged attacks fired into it by 2(MHunter): ${clause}`);
  it("引导读成没有单一结果:不报;写成整发吸收:报", () => {
    expect(
      scan(
        LIVE9_BOOMSTICK,
        ...withLegend(L("1 hit, 1 with no single result logged")),
      ).hits,
    ).toEqual([]);
    expect(
      scan(LIVE9_BOOMSTICK, ...withLegend(L("1 hit, 1 absorbed whole"))).hits,
    ).toEqual(["rangedIntoEvasion|differs"]);
  });
});

describe("scan5 evasionRanged:逐发结果对日志自己的行", () => {
  const read = (
    rows: EvasionRow[],
    casts: IRangedIntoEvasion["casts"],
  ): string[] => {
    const { ctx, hits, hunter, rogue } = round(rows, []);
    checkOwnRows(ctx, [
      {
        casterName: hunter.name,
        targetId: rogue.id,
        fromSeconds: 19.469,
        casts,
      } as IRangedIntoEvasion,
    ]);
    return hits;
  };
  // full199 round 6, 0:20: refused at the press
  const REFUSED: EvasionRow[] = [
    [19.469, 1100, "UP", "5277"],
    [20.796, 1205, "CAST", "257044"],
    [20.796, 1206, "DODGE", "257044"],
  ];
  const cast = (outcome: IRangedIntoEvasion["casts"][number]["outcome"]) => [
    { spellId: "257044", firedAtSeconds: 20.796, outcome },
  ];
  it("起手被闪读成没有结果:报;读成被闪:不报", () => {
    expect(read(REFUSED, cast("unread") as never)).toEqual([
      "rangedIntoEvasionOwnRow|dodged read as unread",
    ]);
    expect(read(REFUSED, cast("dodged") as never)).toEqual([]);
  });
  it("引导建起来了:日志自己的行说不出这一下的结果,不判", () => {
    expect(
      read(
        [...REFUSED.slice(0, 2), [20.797, 1207, "AURA", "257044"]],
        cast("unread") as never,
      ),
    ).toEqual([]);
  });
  it("引导建起来了却读成一个结果:报(光环在目标身上或猎人自己身上都一样)", () => {
    expect(
      read(
        [...REFUSED.slice(0, 2), [20.797, 1207, "AURA", "257044"]],
        cast("dodged") as never,
      ),
    ).toEqual(["rangedIntoEvasionOwnRow|unread read as dodged"]);
    const boomstick = (outcome: string) =>
      read(LIVE9_BOOMSTICK, [
        { spellId: "1261193", firedAtSeconds: 41, outcome },
      ] as never);
    expect(boomstick("absorbed")).toEqual([
      "rangedIntoEvasionOwnRow|unread read as absorbed",
    ]);
    expect(boomstick("unread")).toEqual([]);
  });
  it("起手被拒离按键太远:读成被闪要报", () => {
    const late: EvasionRow[] = [
      ...REFUSED.slice(0, 2),
      [21.696, 1300, "DODGE", "257044"],
    ];
    expect(read(late, cast("dodged") as never)).toEqual([
      "rangedIntoEvasionOwnRow|unread read as dodged",
    ]);
    expect(read(late, cast("unread") as never)).toEqual([]);
  });
  it("猎人身上有引导光环,或引导一行结果都没有:读成别的都要报", () => {
    for (const extra of [
      [[20.795, 1204, "SELF", "257044"]],
      [],
    ] as EvasionRow[][]) {
      const rows = [
        ...REFUSED.slice(0, extra.length ? 3 : 2),
        ...extra,
      ] as EvasionRow[];
      expect(read(rows, cast("dodged") as never)).toEqual([
        "rangedIntoEvasionOwnRow|unread read as dodged",
      ]);
      expect(read(rows, cast("unread") as never)).toEqual([]);
    }
  });
});
