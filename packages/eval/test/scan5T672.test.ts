/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5 `t672` (pipeline T672, ruling R234): an `Unused:` entry / a
 * `[DEFENSIVE AVAILABLE]` line for a button a kick's school lock and the
 * holder's controls left without one contiguous pressable second in the
 * lethal window is a violation; the same button with the time left is not.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t672";

const START = 1_000_000;
const at = (s: number) => START + s * 1000;
const SKULL_BASH = "93985";
const CONVOKE = "391528";
const MAIM = "22570";
const MIGHTY_BASH = "5211";

const aura = (event: string, id: string, name: string, s: number) => ({
  timestamp: at(s),
  logLine: { event, timestamp: at(s) },
  spellId: id,
  spellName: name,
  srcUnitId: "e1",
  srcUnitName: "enemy",
  destUnitId: "u",
  destUnitName: "druid",
});

function scan(lines: string[], kickAtS: number | null): string[] {
  const hits: string[] = [];
  const druid = {
    id: "u",
    name: "druid",
    reaction: CombatUnitReaction.Friendly,
    class: CombatUnitClass.Druid,
    spec: CombatUnitSpec.Druid_Restoration,
    // Ironbark talented (node 82082, entry 103141), never pressed
    info: {
      pvpTalents: [],
      talents: [{ id1: 82082, id2: 103141, count: 1 }],
      teamId: "0",
    },
    spellCastEvents: [],
    auraEvents: [
      aura(LogEvent.SPELL_AURA_APPLIED, MAIM, "Maim", 79.475),
      aura(LogEvent.SPELL_AURA_REMOVED, MAIM, "Maim", 80.354),
      aura(LogEvent.SPELL_AURA_APPLIED, MIGHTY_BASH, "Mighty Bash", 81.476),
      aura(LogEvent.SPELL_AURA_REMOVED, MIGHTY_BASH, "Mighty Bash", 82.799),
    ],
    actionIn:
      kickAtS === null
        ? []
        : [
            {
              timestamp: at(kickAtS),
              logLine: {
                event: LogEvent.SPELL_INTERRUPT,
                timestamp: at(kickAtS),
              },
              spellId: SKULL_BASH,
              spellName: "Skull Bash",
              extraSpellId: CONVOKE,
              srcUnitId: "e1",
            },
          ],
    actionOut: [],
    advancedActions: [],
    damageIn: [],
    healIn: [],
    absorbsIn: [],
    deathRecords: [{ timestamp: at(82.8) }],
  };
  const enemy = {
    id: "e1",
    name: "enemy",
    reaction: CombatUnitReaction.Hostile,
    class: CombatUnitClass.Druid,
    spec: CombatUnitSpec.Druid_Feral,
    info: { pvpTalents: [], talents: [], teamId: "1" },
    spellCastEvents: [],
    auraEvents: [],
    actionIn: [],
    actionOut: [],
    advancedActions: [],
    damageIn: [],
    healIn: [],
    absorbsIn: [],
    deathRecords: [],
  };
  const players = [druid, enemy];
  run({
    lines,
    start: START,
    legacy: {
      startTime: START,
      endTime: at(90),
      startInfo: { bracket: "3v3", zoneId: "0" },
      units: { u: druid, e1: enemy },
    },
    units: players,
    players,
    unitOfPid: (pid: string) => (pid === "1" ? druid : undefined),
    rawStreams: () => ({ castFailed: [] }),
    bump: () => {},
    violate: (check: string, kind: string) => hits.push(`${check}|${kind}`),
  } as any);
  return hits;
}

const DEATH =
  "1:22  [DEATH]  1(RDruid) (Restoration Druid — friendly) (Unused: Barkskin, Ironbark)";
const AVAILABLE =
  "1:21  [DEFENSIVE AVAILABLE]  1(RDruid): Ironbark available but unused (free to press it for the last 0.0s before the death)";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 t672", () => {
  it("70ff0245 r0 的形状:铁木两处都算违例,树皮术不算", () => {
    expect(scan([DEATH, AVAILABLE], 77.96)).toEqual([
      "kickLockedUnused|Ironbark",
      "kickLockedAvailable|Ironbark",
    ]);
  });
  it("没有踢断:不算", () => {
    expect(scan([DEATH, AVAILABLE], null)).toEqual([]);
  });
});
