/**
 * Pipeline T502 (GH #257 c10): `[STACKED DEFENSIVES]` counts no ally's copy
 * of a talent-shared wall priced below the wall floor — 4d4404b9 r0 2:16
 * "had Obsidian Scales (from <Evoker>) and Ice Block": the Scales on the
 * mage was the evoker's 15 % copy (`MITIGATION_TABLE['363916'].pctOnOthers`),
 * which the burst ledger and KILL ATTEMPTS keep below the floor.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { stackedDefensivePairs } from "../src/analysis/stackedDefensives";
import { ensureAnalysisData } from "../src/data/ensure";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const ICE_BLOCK = "45438";
const SCALES = "363916";
const PAIN_SUPPRESSION = "33206";

const aura = (
  t: number,
  event: string,
  spellId: string,
  src: string,
  dest: string,
) => ({
  spellId,
  spellName: spellId,
  srcUnitId: src,
  srcUnitName: `${src}-R`,
  destUnitId: dest,
  timestamp: T0 + t,
  logLine: { event, timestamp: T0 + t },
});
const unit = (id: string, spec: CombatUnitSpec, auraEvents: unknown[] = []) => ({
  id,
  name: `${id}-R`,
  spec,
  reaction: CombatUnitReaction.Friendly,
  info: { teamId: "0" },
  advancedActions: [
    { timestamp: T0, advancedActorCurrentHp: 100, advancedActorMaxHp: 100 },
  ],
  damageIn: [],
  absorbsIn: [],
  auraEvents,
  spellCastEvents: [],
});

/** the mage in Ice Block 10–18 s; `other` from `src` on the mage 12–20 s;
 * the evoker carries its own 30 % Scales 12–20 s */
const pairsWith = (other: string, src: string) => {
  const { SPELL_AURA_APPLIED: APPLIED, SPELL_AURA_REMOVED: REMOVED } =
    LogEvent;
  const mage = unit("M", CombatUnitSpec.Mage_Frost, [
    aura(10_000, APPLIED, ICE_BLOCK, "M", "M"),
    aura(12_000, APPLIED, other, src, "M"),
    aura(18_000, REMOVED, ICE_BLOCK, "M", "M"),
    aura(20_000, REMOVED, other, src, "M"),
  ]);
  const evoker = unit("E", CombatUnitSpec.Evoker_Preservation, [
    aura(12_000, APPLIED, SCALES, "E", "E"),
    aura(20_000, REMOVED, SCALES, "E", "E"),
  ]);
  const priest = unit("P", CombatUnitSpec.Priest_Discipline);
  return stackedDefensivePairs(
    mage as never,
    {
      startTime: T0,
      endTime: T0 + 60_000,
      units: { M: mage, E: evoker, P: priest },
      startInfo: { bracket: "3v3" },
    } as never,
  );
};

describe("[STACKED DEFENSIVES] — an ally's 15 % Obsidian Scales copy is no major wall (T502)", () => {
  it("Ice Block + the evoker's Scales copy on the mage: no stack", () => {
    expect(pairsWith(SCALES, "E")).toEqual([]);
  });
  it("Ice Block + a Pain Suppression from the priest: the stack stands", () => {
    expect(pairsWith(PAIN_SUPPRESSION, "P")).toHaveLength(1);
  });
});
