/**
 * The ruler's cut side read from the log's own lines (`rawPrefix.ts`), on a log
 * written line by line: the two leaks of the stage-2 review a cut of the parsed
 * round could not see.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";
import { rawStreamsAbsoluteCollector } from "@gladlog/analysis/src/utils/rawStreams";
import { stackRoundOfUnit } from "@gladlog/analysis/src/utils/stackReadiness";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  FOE,
  HERO,
  KICK,
  MATE,
  ownedRow,
  PET,
  stamp,
  START,
  VIAL,
} from "../../analysis/test/support/stackRounds";
import { legacyOf } from "../src/actionStack/logRounds";
import { prefixMismatch, type Question } from "../src/actionStack/prefix";
import { rawPrefixes } from "../src/actionStack/rawPrefix";
import { roundRawStreams } from "../src/corpus/appCandidates";

const who = {
  [HERO]: `${HERO},"Hero-R",0x511,0x0`,
  [MATE]: `${MATE},"Mate-R",0x512,0x0`,
  [FOE]: `${FOE},"Foe-R",0x548,0x0`,
  [PET]: `${PET},"Pet",0x1112,0x0`,
} as Record<string, string>;
const T = "[(90740,112630,1)]";
const roster = (id: string, team: number) =>
  `${stamp(0, 1)}  COMBATANT_INFO,${id},${team},${"0,".repeat(22)}259,${T},(0,0,0,0),[],[],0,0`;
/** gate, roster and a row every two seconds; `more` rows in their place */
function log(more: Array<[s: number, line: string]>): string[] {
  const rows = [...more];
  for (let s = 2; s <= 60; s += 2)
    rows.push([s, `${stamp(s)}  SPELL_AURA_APPLIED,${who[FOE]},${who[FOE]},1,"x",0x1,BUFF`]);
  return [
    `${stamp(0)}  ARENA_MATCH_START,572,42,3v3,0`,
    roster(HERO, 0),
    roster(MATE, 0),
    roster(FOE, 1),
    ...rows.sort((a, b) => a[0] - b[0]).map(([, line]) => line),
    `${stamp(61)}  ARENA_MATCH_END,0,61,1500,1500`,
  ];
}
function parsed(lines: readonly string[]) {
  const parser = new GladLogParser();
  const raw = rawStreamsAbsoluteCollector({ roundLines: true });
  let match: GladMatch | undefined;
  parser.on("match", (m) => (match = m));
  for (const line of lines) {
    parser.push(line);
    raw.push(line);
  }
  const logged = legacyOf(match!);
  const { combat } = prepareAnalysedRound(
    logged as never,
    roundRawStreams(logged, raw.result())!,
  );
  return { whole: combat as unknown as AtomicArenaCombat, rawLines: match!.rawLines };
}

let restore = () => {};
beforeAll(() => ensureAnalysisData());
afterEach(() => {
  restore();
  restore = () => {};
});
const checked = (lines: readonly string[], q: Omit<Question, "unitId">) => {
  const { whole, rawLines } = parsed(lines);
  const { streams } = stackRoundOfUnit(whole.units[HERO]!)!;
  const cut = rawPrefixes(rawLines)(q.ms, q.cut);
  return prefixMismatch(whole, streams!, { ...q, unitId: HERO }, cut);
};

describe("真切的一侧由原始行重新解析", () => {
  it("30 s 才写出宠物归队友,5 s 的那一问不受影响", () => {
    restore = setActionStack("A", { foeOpening: true });
    const unsaid = ownedRow(PET, "0000000000000000", 2, 1);
    const lines = log([
      [2.001, unsaid],
      [3, `${stamp(3)}  SPELL_AURA_APPLIED,${who[PET]},${who[FOE]},${KICK},"Kick",0x1,DEBUFF`],
      [30, ownedRow(PET, MATE, 30)],
    ]);
    const { whole } = parsed(lines);
    // the parser gave the whole round's casts to the mate
    expect(whole.units[PET]!.ownerId).toBe(MATE);
    expect(whole.units[MATE]!.petSpellCastEvents).toHaveLength(2);
    expect(
      checked(lines, { read: "cooldown", spellId: KICK, ms: START + 5000, cut: "after" }),
    ).toBeUndefined();
  });

  it("时钟倒回去写的后一行,不进前一行的切片", () => {
    restore = setActionStack("A");
    const rows = log([
      [5, `${stamp(5)}  SPELL_AURA_APPLIED,${who[FOE]},${who[FOE]},2,"y",0x1,BUFF`],
      [
        5.0005,
        `${stamp(4, 999)}  SPELL_CAST_SUCCESS,${who[HERO]},${who[HERO]},${VIAL},"Vial",0x1,${HERO},0000000000000000,100,100,0,0,0,0,0,0,0,-1,0,0,0,0.00,0.00,572,0.0,80`,
      ],
    ]);
    const line = rows.findIndex((l) => l.includes(',2,"y"'));
    expect(
      checked(rows, { read: "cooldown", spellId: VIAL, ms: START + 5000, cut: { line } }),
    ).toBeUndefined();
  });
});
