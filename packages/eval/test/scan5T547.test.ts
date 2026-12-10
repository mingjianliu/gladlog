/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t547 `mobilityAuraOverBeforeHit` (T547): a move pressed under the
 * `pressed +N.Ns` threshold after the hit renders `active` and is one of
 * the line's presses (codex 85-tk-L11-T547-1b #3: Bear Form pressed 20 ms
 * after the hit was credited, the scan checked only an earlier, expired
 * press and flagged the line).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { analyzePlayerCCAndTrinket } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { run } from "../scripts/scan5/t547";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const POLYMORPH = "118";
const BEAR = "5487";
const legacy = {
  startTime: START,
  endTime: START + 300_000,
  startInfo: { zoneId: "1672" },
};

function round(secondPressS: number) {
  const enemy = makeUnit("enemy-1", {
    name: "Enemy",
    spec: CombatUnitSpec.Mage_Frost,
    reaction: CombatUnitReaction.Hostile,
    spellCastEvents: [
      makeSpellCastEvent(
        POLYMORPH,
        at(20.2),
        "player-1",
        "Druid",
        "enemy-1",
        "Enemy",
        0,
        getEnglishSpellName(POLYMORPH),
      ),
    ],
  });
  const bear = (s: number) =>
    makeSpellCastEvent(
      BEAR,
      at(s),
      "0000000000000000",
      "nil",
      "player-1",
      "Druid",
      0,
      getEnglishSpellName(BEAR),
    );
  const aura = (e: LogEvent, s: number) =>
    makeAuraEvent(e, BEAR, at(s), "player-1", "player-1", "BUFF");
  const player = makeUnit("player-1", {
    name: "Druid",
    spec: CombatUnitSpec.Druid_Feral,
    reaction: CombatUnitReaction.Friendly,
    spellCastEvents: [bear(18.75), bear(secondPressS)],
    auraEvents: [
      aura(LogEvent.SPELL_AURA_APPLIED, 18.75),
      aura(LogEvent.SPELL_AURA_REMOVED, 19.2),
      aura(LogEvent.SPELL_AURA_APPLIED, secondPressS),
    ],
  });
  return { enemy, player };
}

function scan(secondPressS: number): { line: string; kinds: string[] } {
  const { enemy, player } = round(secondPressS);
  const s = analyzePlayerCCAndTrinket(player, [enemy], legacy as never);
  const a = s.ccAvoidedInstances[0];
  const line = a
    ? `0:20  [CC AVOIDED?]   1(FDruid): ${a.spellName} (by 2(FMage)) did not land; ${a.avoidanceSpellName} ${a.avoidancePressedAfterS === undefined ? "active" : `pressed +${a.avoidancePressedAfterS}s`}`
    : "";
  const kinds: string[] = [];
  run({
    lines: [line],
    players: [player, enemy],
    units: [player, enemy],
    legacy,
    start: START,
    unitOfPid: (pid: string) => (pid === "1" ? player : undefined),
    bump: () => {},
    violate: (_c: string, kind: string) => kinds.push(kind),
  } as any);
  return { line, kinds };
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 mobilityAuraOverBeforeHit (T547)", () => {
  it("a press 20 ms after the hit renders active and is read", () => {
    const r = scan(20.22);
    expect(r.line).toMatch(/Bear Form active$/);
    expect(r.kinds).toEqual([]);
  });
});
