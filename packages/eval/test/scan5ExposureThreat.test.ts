/**
 * scan5/exposureThreat.ts — the shared reading of a `[HEALER EXPOSURE]`
 * `IN LoS:` group (t305 / t311 / t312). A bare spec is read as the enemies of
 * that spec whose threat sources — the producer's own `enemyThreatSources` —
 * list the printed control, each with that control's ids from its sources.
 * The verdicts below go through the gates' own predicates.
 *
 * Re-review 85-tk-L3-T305g-2 #1 (constructed): a silent second enemy of the
 * same spec fell back to every DR id of the printed name and passed a wrong
 * line — 7686e97d r5 1:33 Wake of Ashes against a Holy Priest; Polymorph
 * against a Prowling healer via 14621.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { specToString } from "@gladlog/analysis/src/utils/cooldowns";
import {
  controlLandsOnCreatureType,
  CREATURE_TYPE,
} from "@gladlog/analysis/src/utils/creatureType";
import {
  controlLandsOnHealer,
  enemySpecTemplateControl,
  enemyThreatSources,
} from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import { CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  exposureIdsOf,
  readExposureThreatGroup,
} from "../scripts/scan5/exposureThreat";

beforeAll(async () => {
  await ensureAnalysisData();
});

type History = Map<
  string,
  Array<{ spellName: string; spellId: string; category: string }>
>;

const unit = (id: string, spec: CombatUnitSpec) => ({
  id,
  name: id,
  spec,
  spellCastEvents: [],
  auraEvents: [],
});

function read(
  ref: string,
  name: string,
  enemies: ReturnType<typeof unit>[],
  history: History,
) {
  return readExposureThreatGroup(ref, name, {
    enemies,
    specOf: (u) => specToString(u.spec),
    unitOfLabel: () => undefined,
    sourcesOf: (u) => enemyThreatSources(u, history),
    usedOf: () => new Set<string>(),
    templateOf: enemySpecTemplateControl,
  });
}

const WAKE_STUN = "255941";
const POLYMORPH = "118";
const STEALTHED = { kind: "stealthed" as const, spellId: "5215", atMs: 1000 };

describe("scan5/exposureThreat 读印出的威胁组", () => {
  it("惩戒骑两名、只有一名打出过灰烬觉醒:裸专精读那一名，灰烬觉醒对人形牧师仍判错", () => {
    const logged = unit("ret1", CombatUnitSpec.Paladin_Retribution);
    const silent = unit("ret2", CombatUnitSpec.Paladin_Retribution);
    const history: History = new Map([
      [
        "ret1",
        [{ spellName: "Wake of Ashes", spellId: WAKE_STUN, category: "Stun" }],
      ],
    ]);
    const readings = read(
      "Retribution Paladin",
      "Wake of Ashes",
      [logged, silent],
      history,
    );
    expect(readings.map((r) => r.enemy.id)).toEqual(["ret1"]);
    expect(readings[0]!.ids).toEqual([WAKE_STUN]);
    const lands = readings.some(({ ids }) =>
      ids.some((id) => controlLandsOnCreatureType(id, CREATURE_TYPE.Humanoid)),
    );
    expect(lands).toBe(false);
    // the old any-id reading passed it: some DR id of the name has no
    // creature-type restriction
    expect(
      exposureIdsOf("Wake of Ashes").some((id) =>
        controlLandsOnCreatureType(id, CREATURE_TYPE.Humanoid),
      ),
    ).toBe(true);
  });

  it("冰法两名、一名变羊落地过、一名没有记录:两名都按产出端来源读 118,潜行的治疗仍判错", () => {
    const logged = unit("mage1", CombatUnitSpec.Mage_Frost);
    const silent = unit("mage2", CombatUnitSpec.Mage_Frost);
    const history: History = new Map([
      [
        "mage1",
        [{ spellName: "Polymorph", spellId: POLYMORPH, category: "Incap" }],
      ],
    ]);
    const readings = read("Frost Mage", "Polymorph", [logged, silent], history);
    expect(readings.map((r) => [r.enemy.id, r.ids])).toEqual([
      ["mage1", [POLYMORPH]],
      ["mage2", [POLYMORPH]],
    ]);
    const lands = readings.some(({ enemy, ids }) =>
      ids.some((id) => controlLandsOnHealer(STEALTHED, id, enemy)),
    );
    expect(lands).toBe(false);
    // the old any-id reading passed it through another Polymorph id
    expect(
      exposureIdsOf("Polymorph").some((id) =>
        controlLandsOnHealer(STEALTHED, id, silent as never),
      ),
    ).toBe(true);
  });

  it("名册上第二个同专精敌人不带威胁时，开着灵视、带出禁锢的那名恶魔猎手仍被读到，潜行的治疗这条成立(7710b7e8 r5 5.860 s 的形状)", () => {
    const carrier = {
      ...unit("dh1", CombatUnitSpec.DemonHunter_Havoc),
      auraEvents: [
        {
          spellId: "188501", // Spectral Sight
          destUnitId: "dh1",
          logLine: { event: "SPELL_AURA_APPLIED", timestamp: 500 },
        },
      ],
    };
    const silent = unit("dh2", CombatUnitSpec.DemonHunter_Havoc);
    const history: History = new Map([
      [
        "dh1",
        [{ spellName: "Imprison", spellId: "217832", category: "Incap" }],
      ],
    ]);
    const readings = read(
      "Havoc Demon Hunter",
      "Imprison",
      [carrier as never, silent],
      history,
    );
    expect(readings.map((r) => r.enemy.id)).toContain("dh1");
    expect(
      readings.some(({ enemy, ids }) =>
        ids.some((id) => controlLandsOnHealer(STEALTHED, id, enemy)),
      ),
    ).toBe(true);
    // the reading before #6 (no caster when the spec is not unique) failed it
    expect(controlLandsOnHealer(STEALTHED, "217832", undefined)).toBe(false);
  });

  it("火法只落地过龙息、没有变羊记录:印出的变羊读专精模板的 118,不退回变羊的全部编号(复审 85-tk-L3-T305g-3 #1)", () => {
    const mage = unit("fire1", CombatUnitSpec.Mage_Fire);
    const history: History = new Map([
      [
        "fire1",
        [
          {
            spellName: "Dragon's Breath",
            spellId: "31661",
            category: "Disorient",
          },
        ],
      ],
    ]);
    const readings = read("Fire Mage", "Polymorph", [mage], history);
    expect(readings.map((r) => [r.enemy.id, r.ids])).toEqual([
      ["fire1", [POLYMORPH]],
    ]);
    expect(exposureIdsOf("Polymorph").length).toBeGreaterThan(1);
  });

  it("没有一个候选在来源里列出该名字时，退回全部候选", () => {
    const a = unit("ret1", CombatUnitSpec.Paladin_Retribution);
    const b = unit("ret2", CombatUnitSpec.Paladin_Retribution);
    const readings = read(
      "Retribution Paladin",
      "Blinding Light",
      [a, b],
      new Map(),
    );
    expect(readings.map((r) => r.enemy.id)).toEqual(["ret1", "ret2"]);
  });
});
