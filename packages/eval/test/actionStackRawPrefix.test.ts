/**
 * The ruler's cut side read from the log's own lines (`rawPrefix.ts`), on a log
 * written line by line: the two leaks of the stage-2 review a cut of the parsed
 * round could not see.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { stackRoundOfUnit } from "@gladlog/analysis/src/utils/stackReadiness";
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
import { prefixMismatch, type Question } from "../src/actionStack/prefix";
import { rawPrefixes } from "../src/actionStack/rawPrefix";
import { parsed, who, written as log } from "./support/writtenRound";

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
