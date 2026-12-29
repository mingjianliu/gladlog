/**
 * Advice repair, solo-shuffle order N3: a `[DEFENSIVE AVAILABLE]` line of the
 * recorder's own button points at the `[REJECTED]` lines that state refused
 * presses of it in the lethal window — "available but unused" beside a
 * refused press of the same second read as never tried (a Holy Paladin's Lay
 * on Hands, refused twice for line of sight in the death's last second).
 */
import { CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildKillSequenceBlock } from "../src/context/timelineHelpers";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  DEFENSIVE_AVAILABLE_REFUSED_ITEM_RE,
  DEFENSIVE_AVAILABLE_REFUSED_RE,
  defensiveAvailableRefusedNote,
  rejectRunTouchesLethalWindow,
} from "../src/utils/deathOutcomeAnalysis";
import { makeUnit } from "./ported/testHelpers";

const KARMA = "122470";
const DEATH_T = 15.4;

beforeAll(async () => {
  await ensureAnalysisData();
});

const at = (id: string, x: number) =>
  makeUnit(id, {
    name: `${id}-R`,
    advancedActions: [0, 5, 10, 15, 20].map((s) => ({
      timestamp: s * 1000,
      logLine: { timestamp: s * 1000 },
      advancedActorId: id,
      advancedActorCurrentHp: 100,
      advancedActorMaxHp: 100,
      advancedActorPositionX: x,
      advancedActorPositionY: 0,
    })) as never,
  });

const karma = {
  spellId: KARMA,
  spellName: "Touch of Karma",
  tag: "Defensive",
  cooldownSeconds: 90,
  casts: [],
  neverUsed: true,
  maxChargesDetected: 1,
  availableWindows: [],
};
type Run = {
  fromSeconds: number;
  toSeconds: number;
  spellId: string;
  spellName: string;
  kind: "out of range" | "no line of sight" | "vision obscured";
  obscuredBy?: string;
  count: number;
};
const run = (fromSeconds: number, toSeconds: number, count = 2): Run => ({
  fromSeconds,
  toSeconds,
  spellId: KARMA,
  spellName: "Touch of Karma",
  kind: "out of range",
  count,
});

/** The Windwalker dies at 15.4 s with Karma never pressed and an enemy in
 *  reach; `ownerIsHolder` decides whose log it is. */
const lines = (rejectRunsPrinted: Run[] | undefined, ownerIsHolder = true) => {
  const ww = at("ww", 0);
  ww.spec = CombatUnitSpec.Monk_Windwalker;
  const other = at("o", 0);
  return buildKillSequenceBlock({
    matchStartMs: 0,
    matchEndSeconds: 20,
    owner: ownerIsHolder ? ww : other,
    friends: ownerIsHolder ? [ww] : [other, ww],
    enemies: [at("e", 10)],
    ownerCDs: ownerIsHolder ? [karma] : [],
    teammateCDs: ownerIsHolder
      ? []
      : [{ player: ww, spec: "Windwalker Monk", cds: [karma] }],
    enemyCDTimeline: { alignedBurstWindows: [], players: [] } as never,
    ccTrinketSummaries: [],
    friendlyDeaths: [{ spec: "x", name: ww.name, atSeconds: DEATH_T }],
    enemyDeaths: [],
    isHealer: false,
    pid: (n: string) => n,
    actorLabel: (n: string) => n,
    rejectRunsPrinted,
  } as never).filter((l) => l.includes("[DEFENSIVE AVAILABLE]"));
};

const NOTE_14 =
  " — pressed and refused: see the 0:14 [REJECTED] line (Touch of Karma ×2 — out of range)";

describe("[DEFENSIVE AVAILABLE]:记录者自己的按键在致命窗里被拒时指向 [REJECTED] 行", () => {
  it("没有被拒行:这一行照旧,不带注记", () => {
    const l = lines(undefined);
    expect(l).toHaveLength(1);
    expect(l[0]).toContain("Touch of Karma available but unused");
    expect(l[0]).not.toContain("pressed and refused");
    expect(lines([])).toEqual(l);
  });

  it("同一技能在死亡前一秒被拒两次:指向那条 [REJECTED] 行(时刻、技能、次数照抄)", () => {
    const l = lines([run(14.2, 14.9)]);
    expect(l).toHaveLength(1);
    expect(l[0]).toContain(`available but unused`);
    expect(l[0]).toContain(NOTE_14);
    // nothing else on the line moved
    expect(l[0]!.replace(NOTE_14, "")).toBe(lines(undefined)[0]);
  });

  it("致命窗外的被拒(死亡前 5 个整秒以前、或死亡那一秒之后才开始)不提", () => {
    expect(lines([run(8.1, 9.9)])).toEqual(lines(undefined));
    expect(lines([run(16.0, 16.5)])).toEqual(lines(undefined));
    // the window's two edges, on the printed seconds
    expect(lines([run(9.0, 10.0)])[0]).toContain("the 0:09 [REJECTED] line");
    expect(lines([run(15.9, 16.2)])[0]).toContain("the 0:15 [REJECTED] line");
  });

  it("别的技能被拒不算这个按键的", () => {
    expect(
      lines([
        { ...run(14.2, 14.9), spellId: "642", spellName: "Divine Shield" },
      ]),
    ).toEqual(lines(undefined));
  });

  it("两段被拒都在窗内:按时间都列出", () => {
    expect(lines([run(11.5, 12.0, 1), run(14.2, 14.9)])[0]).toContain(
      " — pressed and refused: see the 0:11 [REJECTED] line (Touch of Karma ×1 — out of range) and the 0:14 [REJECTED] line (Touch of Karma ×2 — out of range)",
    );
  });

  it("同一秒、同次数、原因不同的两段:注记带上各自的原因,分得开(复核第 1 轮)", () => {
    const l = lines([
      run(10.1, 10.3),
      { ...run(10.7, 11.1), kind: "no line of sight" },
      { ...run(12.0, 12.5), kind: "vision obscured", obscuredBy: "Smoke Bomb" },
    ]);
    expect(l[0]).toContain(
      " — pressed and refused: see the 0:10 [REJECTED] line (Touch of Karma ×2 — out of range) and the 0:10 [REJECTED] line (Touch of Karma ×2 — target not in line of sight) and the 0:12 [REJECTED] line (Touch of Karma ×2 — vision obscured (Smoke Bomb))",
    );
  });

  it("持有者不是记录者:日志里只有记录者自己的被拒,不挂注记", () => {
    const l = lines([run(14.2, 14.9)], false);
    expect(l).toHaveLength(1);
    expect(l[0]).toContain("Touch of Karma available but unused");
    expect(l[0]).not.toContain("pressed and refused");
  });
});

describe("注记的写法和读法", () => {
  it("写出来的注记能被门规的正则原样读回,放在「pressed at」注记之前也一样", () => {
    const note = defensiveAvailableRefusedNote([
      {
        atMss: "0:11",
        spellName: "Touch of Karma",
        count: 1,
        why: "out of range",
      },
      {
        atMss: "0:14",
        spellName: "Blessing of Protection (on an ally)",
        count: 12,
        why: "vision obscured (Smoke Bomb)",
      },
    ]);
    for (const line of [
      `x available but unused${note}`,
      `x available but unused${note} — pressed at 0:03: unused here is a further use the cooldown ledger reads as left after that press`,
    ]) {
      const m = DEFENSIVE_AVAILABLE_REFUSED_RE.exec(line);
      expect(m).not.toBeNull();
      expect(
        [...m![1]!.matchAll(DEFENSIVE_AVAILABLE_REFUSED_ITEM_RE)].map((x) => [
          `${x[1]}:${x[2]}`,
          x[3],
          Number(x[4]),
          x[5],
        ]),
      ).toEqual([
        ["0:11", "Touch of Karma", 1, "out of range"],
        [
          "0:14",
          "Blessing of Protection (on an ally)",
          12,
          "vision obscured (Smoke Bomb)",
        ],
      ]);
    }
    expect(defensiveAvailableRefusedNote([])).toBe("");
  });

  it("致命窗判据落在渲染的整秒上", () => {
    expect(rejectRunTouchesLethalWindow(10.0, 10.9, 15.99)).toBe(true);
    expect(rejectRunTouchesLethalWindow(9.0, 9.99, 15.0)).toBe(false);
    expect(rejectRunTouchesLethalWindow(15.99, 17, 15.0)).toBe(true);
    expect(rejectRunTouchesLethalWindow(16.0, 17, 15.99)).toBe(false);
    expect(rejectRunTouchesLethalWindow(2, 30, 15)).toBe(true);
  });
});
