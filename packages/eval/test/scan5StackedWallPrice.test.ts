/* eslint-disable @typescript-eslint/no-explicit-any -- the scan context is a fake */
/**
 * scan5 `stackedWallPrice` (pipeline T536, GH #267): the later wall is the
 * card's own interval of it (`stackedWallIntervals`) — a Smoke Screen copy
 * of Survival of the Fittest the hunter's press refreshed is two segments,
 * and the line prices the pressed one from the press. The scan read the
 * first aura row of the printed second: the copy's 12.5 %, from the copy,
 * with the hits before the press.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { stackedDefensivePairs } from "@gladlog/analysis/src/analysis/stackedDefensives";
import { formatStackedDefensiveLines } from "@gladlog/analysis/src/context/stackedDefensives";
import { fmtTime } from "@gladlog/analysis/src/utils/renderGrid";
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { stackedWallPrice } from "../scripts/scan5/damageBasis";

const T0 = 1_000_000;
const SOTF = "264735";
const EXHILARATION = "109304";
const PAIN_SUPPRESSION = "33206";

beforeAll(async () => {
  await ensureAnalysisData();
});

const unit = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: `${id}-R`,
  spec: CombatUnitSpec.Hunter_Marksmanship,
  reaction: CombatUnitReaction.Friendly,
  info: { teamId: "0" },
  advancedActions: [
    {
      timestamp: T0,
      advancedActorCurrentHp: 1_000_000,
      advancedActorMaxHp: 1_000_000,
    },
  ],
  damageIn: [],
  absorbsIn: [],
  auraEvents: [],
  spellCastEvents: [],
  ...over,
});
let row = 0;
const aura = (ms: number, event: string, spellId: string, src: string) => ({
  spellId,
  spellName: spellId,
  auraType: "BUFF",
  srcUnitId: src,
  srcUnitName: `${src}-R`,
  destUnitId: "H",
  timestamp: T0 + ms,
  logLine: { event, timestamp: T0 + ms, lineIndex: row++ },
});
const cast = (ms: number, spellId: string) => ({
  spellId,
  srcUnitId: "H",
  timestamp: T0 + ms,
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: T0 + ms,
    lineIndex: row++,
  },
});
const hit = (ms: number, amount: number) => ({
  logLine: { event: "SPELL_DAMAGE", timestamp: T0 + ms, parameters: [] },
  timestamp: T0 + ms,
  amount: -amount,
  effectiveAmount: -amount,
  spellId: "133",
  spellName: "Fireball",
  spellSchoolId: "0x4",
  srcUnitId: "E",
});

/** Pain Suppression on the hunter 12.0–20.0 s; a Smoke Screen copy at
 * `copyMs`, the hunter's own press refreshing it at `pressMs` */
function round(copyMs: number, pressMs: number, hits: [number, number][]) {
  row = 0;
  const owner = unit("P", { spec: CombatUnitSpec.Priest_Discipline });
  const hunter = unit("H", {
    damageIn: hits.map(([ms, n]) => hit(ms, n)),
    auraEvents: [
      aura(12_000, LogEvent.SPELL_AURA_APPLIED, PAIN_SUPPRESSION, "P"),
      aura(copyMs, LogEvent.SPELL_AURA_APPLIED, SOTF, "H"),
      aura(pressMs, LogEvent.SPELL_AURA_REFRESH, SOTF, "H"),
      aura(20_000, LogEvent.SPELL_AURA_REMOVED, PAIN_SUPPRESSION, "P"),
      aura(pressMs + 8_000, LogEvent.SPELL_AURA_REMOVED, SOTF, "H"),
    ],
    spellCastEvents: [cast(copyMs, EXHILARATION), cast(pressMs, SOTF)],
  });
  const enemy = unit("E", { reaction: CombatUnitReaction.Hostile });
  const combat = {
    startTime: T0,
    endTime: T0 + 60_000,
    units: { P: owner, H: hunter, E: enemy },
  };
  const pairs = stackedDefensivePairs(owner, combat);
  const lines = formatStackedDefensiveLines(pairs, undefined, {
    friendly: (n: string) => `${n === "H-R" ? 2 : 1}(${n})`,
  } as any).map((e) => `${fmtTime(e.atSeconds)}  ${e.line}`);
  const scan = (ls: string[]) => {
    let checked = 0;
    const details: string[] = [];
    const units = [owner, hunter, enemy];
    stackedWallPrice({
      lines: ls,
      menu: "",
      start: T0,
      end: T0 + 60_000,
      roundEndAt: T0 + 60_000,
      legacy: combat,
      logged: combat,
      units,
      players: units,
      owner,
      byName: new Map(units.map((u) => [u.name, u])),
      unitOfPid: (pid: string | undefined) =>
        pid === "2" ? hunter : pid === "1" ? owner : undefined,
      pidOf: (n: string) => (n === "H-R" ? "2" : "1"),
      bump: (c: string) => {
        if (c === "stackedWallPrice") checked++;
      },
      violate: (c: string, _k: string, _t: number, _f: string, d: string) => {
        if (c === "stackedWallPrice") details.push(d);
      },
    } as any);
    return { checked, details };
  };
  return { pairs, lines, scan };
}

describe("scan5 stackedWallPrice — the card's refresh segment (T536)", () => {
  it("a copy at 13.50 s and the press at 13.76 s: the pressed segment's price passes", () => {
    const r = round(13_500, 13_760, [
      [13_600, 100_000],
      [15_000, 300_000],
    ]);
    // 300k under the pressed 25 %: 300 × 0.25 / 0.75 = 100k = 10 %
    expect(r.pairs.map((p) => p.blockedOverlapPct)).toEqual([10]);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/up together 0:13–0:20/);
    expect(r.scan(r.lines)).toEqual({ checked: 1, details: [] });
  });
  it("the copy's price over the same line is reported", () => {
    const r = round(13_500, 13_760, [
      [13_600, 100_000],
      [15_000, 300_000],
    ]);
    // the old reading: 400k under 12.5 % = 57k = 6 %
    const got = r.scan([r.lines[0]!.replace("blocked ~10%", "blocked ~6%")]);
    expect(got.checked).toBe(1);
    expect(got.details).toHaveLength(1);
  });
  it("a hit in the press's own millisecond is the pressed segment's, one 1 ms before is not", () => {
    const r = round(13_500, 13_760, [
      [13_759, 900_000],
      [13_760, 300_000],
    ]);
    expect(r.pairs.map((p) => p.blockedOverlapPct)).toEqual([10]);
    expect(r.scan(r.lines)).toEqual({ checked: 1, details: [] });
  });
  it("copy and press in one second on either side of a whole second", () => {
    const r = round(13_900, 14_100, [
      [14_000, 300_000],
      [15_000, 300_000],
    ]);
    expect(r.lines[0]).toMatch(/up together 0:14–0:20/);
    expect(r.pairs.map((p) => p.blockedOverlapPct)).toEqual([10]);
    expect(r.scan(r.lines)).toEqual({ checked: 1, details: [] });
  });
});
