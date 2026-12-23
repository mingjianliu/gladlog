/**
 * The log-shape matrix (test/support/logShapes.ts) on the readers that the
 * three-week root-cause pass found re-learning the same log facts: aura
 * intervals, the control ledger, the unseen-end reading and the Cyclone
 * walk. Each states what must not change under a shape it is indifferent
 * to, and what bounds it under the one that matters to it.
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { damageImmuneControlUpAt } from "../src/analysis/candidates/massDispel";
import { ensureAnalysisData } from "../src/data/ensure";
import { ccFullDurationSeconds } from "../src/data/spellEffectData";
import { buildAuraIntervals } from "../src/utils/auraIntervals";
import { analyzePlayerCCAndTrinket } from "../src/utils/ccTrinketAnalysis";
import { unitCooldownAvailableAt } from "../src/utils/cooldowns";
import { observedEffectEndSeconds } from "../src/utils/enemyCDs";
import { untargetableEndS } from "../src/utils/enemyDefensives";
import { ccThreatReachYards } from "../src/utils/spellRange";
import { indexSurge } from "../src/utils/surgeRecharge";
import { interruptImmuneWindows } from "../src/utils/talentBehaviors";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeHealEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";
import {
  type LogShape,
  lostRemoved,
  NEUTRAL_SHAPES,
  rebroadcast,
} from "./support/logShapes";

const T0 = 1_000_000;
const ms = (s: number) => T0 + s * 1000;
const POLYMORPH = "118";
const BARKSKIN = "22812";
const GREATER_INVIS = "110960";
const CYCLONE = "33786";
const UNENDING_RESOLVE = "104773";

/** A Restoration Druid (the owner), an enemy Frost Mage and Balance Druid:
 * a Polymorph on the owner 10–14 s, the owner's Barkskin 20–28 s, the
 * mage's Greater Invisibility from 40 s with no REMOVED (the mage's next
 * own hit at 46 s), the enemy druid's Cyclone on the owner 50–56 s, and
 * steady damage both ways. */
function scenario(): ICombatUnit[] {
  const dmg = (from: string, to: string, s: number) => ({
    ...makeDamageEvent(ms(s), 20_000, to),
    srcUnitId: from,
    srcUnitName: from,
  });
  const owner = makeUnit("p1", {
    name: "Owner",
    spec: CombatUnitSpec.Druid_Restoration,
    reaction: CombatUnitReaction.Friendly,
    info: { teamId: "0" },
    spellCastEvents: [
      makeSpellCastEvent(BARKSKIN, ms(20), "p1", "Owner", "p1", "Owner"),
    ],
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, POLYMORPH, ms(10), "e1", "p1"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, POLYMORPH, ms(14), "e1", "p1"),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        BARKSKIN,
        ms(20),
        "p1",
        "p1",
        "BUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        BARKSKIN,
        ms(28),
        "p1",
        "p1",
        "BUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        UNENDING_RESOLVE,
        ms(34),
        "p1",
        "p1",
        "BUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        UNENDING_RESOLVE,
        ms(42),
        "p1",
        "p1",
        "BUFF",
      ),
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, CYCLONE, ms(50), "e2", "p1"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, CYCLONE, ms(56), "e2", "p1"),
    ],
    damageOut: [5, 17, 30, 44, 60].map((s) => dmg("p1", "e1", s)),
  } as never);
  const mage = makeUnit("e1", {
    name: "Mage",
    spec: CombatUnitSpec.Mage_Frost,
    reaction: CombatUnitReaction.Hostile,
    info: { teamId: "1" },
    spellCastEvents: [
      makeSpellCastEvent(POLYMORPH, ms(10), "p1", "Owner", "e1", "Mage"),
      makeSpellCastEvent(GREATER_INVIS, ms(40), "e1", "Mage", "e1", "Mage"),
    ],
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        GREATER_INVIS,
        ms(40),
        "e1",
        "e1",
        "BUFF",
      ),
    ],
    damageOut: [3, 9, 25, 46, 58].map((s) => dmg("e1", "p1", s)),
  } as never);
  const druid = makeUnit("e2", {
    name: "Boomkin",
    spec: CombatUnitSpec.Druid_Balance,
    reaction: CombatUnitReaction.Hostile,
    info: { teamId: "1" },
    spellCastEvents: [
      makeSpellCastEvent(CYCLONE, ms(50), "p1", "Owner", "e2", "Boomkin"),
    ],
  } as never);
  return [owner, mage, druid];
}
const combatOf = (units: ICombatUnit[]) => ({
  startTime: T0,
  endTime: ms(90),
  startInfo: { zoneId: "1672", bracket: "3v3" },
  units: Object.fromEntries(units.map((u) => [u.id, u])),
});
const byId = (units: ICombatUnit[], id: string) =>
  units.find((u) => u.id === id)!;

/** Run `read` on the scenario and on each shape; the shaped reading must
 * equal the plain one. */
function expectIndifferent<T>(
  read: (units: ICombatUnit[]) => T,
  shapes: readonly LogShape[] = NEUTRAL_SHAPES,
) {
  const base = read(scenario());
  for (const shape of shapes)
    expect(read(shape.apply(scenario())), shape.name).toEqual(base);
}

const r2 = (n: number) => Math.round(n * 100) / 100;

describe("log-shape matrix", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("Reversion's missing-removal diagnostic stays outside factual uptime", () => {
    const spellId = "366155";
    const own = "p1";
    const caster = makeUnit(own, {
      spec: CombatUnitSpec.Evoker_Preservation,
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, spellId, ms(20), own, own, "BUFF"),
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, spellId, ms(36), own, own, "BUFF"),
      ],
      healIn: [22, 24].map((s) => {
        const heal = makeHealEvent(ms(s), own, 100);
        return {
          ...heal, spellId, destUnitId: own, reversionHealCrit: true,
          logLine: { ...heal.logLine, event: LogEvent.SPELL_PERIODIC_HEAL },
        };
      }),
    });
    const read = (units: ICombatUnit[]) => {
      const interval = buildAuraIntervals(byId(units, own), combatOf(units))[0]!;
      const estimate = interval.reversionCritPrediction;
      return [r2(interval.toS), interval.inferredEnd, estimate && r2(estimate.toS), estimate && r2(estimate.seenToS)];
    };
    expect(read([caster])).toEqual([36, false, undefined, undefined]);
    const open = lostRemoved([spellId]).apply([caster]);
    expect(read(open)).toEqual([32, true, 36, 24]);
    for (const shape of NEUTRAL_SHAPES)
      expect(read(shape.apply(open)), shape.name).toEqual([32, true, 36, 24]);
  });

  describe("buildAuraIntervals", () => {
    const read = (units: ICombatUnit[]) =>
      buildAuraIntervals(byId(units, "p1"), combatOf(units))
        .map((iv) => `${iv.spellId} ${r2(iv.fromS)}–${r2(iv.toS)}`)
        .sort();
    it("is indifferent to the neutral shapes", () => expectIndifferent(read));
    it("a lost REMOVED ends no later than the aura's official length", () => {
      for (const iv of buildAuraIntervals(
        byId(lostRemoved().apply(scenario()), "p1"),
        combatOf(scenario()),
      )) {
        const full = ccFullDurationSeconds(iv.spellId);
        if (full !== undefined)
          expect(iv.toS - iv.fromS, iv.spellId).toBeLessThanOrEqual(full + 1);
      }
    });
  });

  describe("ccThreatReachYards — Hammer of Justice under Spatial Paradox", () => {
    const paradox = "406789";
    const units = () => [
      makeUnit("paladin", {
        spec: CombatUnitSpec.Paladin_Holy,
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, paradox, ms(5), "evoker", "paladin", "BUFF"),
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, paradox, ms(14), "evoker", "paladin", "BUFF"),
        ],
      }),
      makeUnit("evoker", { spec: CombatUnitSpec.Evoker_Devastation }),
    ];
    const read = (players: ICombatUnit[]) => {
      const combat = combatOf(players);
      return [4, 10, 16].map((s) =>
        ccThreatReachYards(byId(players, "paladin"), "853", { combat, timestamp: ms(s) }),
      );
    };
    it("keeps the same reach across neutral log shapes and caps a lost removal", () => {
      const expected = [10, 20, 10];
      expect(read(units())).toEqual(expected);
      for (const shape of [...NEUTRAL_SHAPES, lostRemoved([paradox])]) {
        expect(read(shape.apply(units())), shape.name).toEqual(expected);
      }
    });
  });

  describe("interruptImmuneWindows — the owner's Unending Resolve", () => {
    const read = (units: ICombatUnit[]) =>
      interruptImmuneWindows(byId(units, "p1"), combatOf(units)).map(
        (w) =>
          `${w.reason} ${r2((w.from - T0) / 1000)}–${r2((w.to - T0) / 1000)}`,
      );
    it("is indifferent to the neutral shapes", () => expectIndifferent(read));
    it("a lost REMOVED ends no later than the aura's official length", () => {
      const [w] = interruptImmuneWindows(
        byId(lostRemoved().apply(scenario()), "p1"),
        combatOf(scenario()),
      );
      expect(w!.to - w!.from).toBeLessThanOrEqual(8_000);
    });
  });

  describe("analyzePlayerCCAndTrinket — the controls on the owner", () => {
    const read = (units: ICombatUnit[]) =>
      analyzePlayerCCAndTrinket(
        byId(units, "p1"),
        [byId(units, "e1"), byId(units, "e2")],
        combatOf(units) as never,
      )
        .ccInstances.map(
          (c) =>
            `${c.spellId} @${Math.floor(c.atSeconds)} ${r2(c.durationSeconds)}s`,
        )
        .sort();
    it("is indifferent to the neutral shapes", () => expectIndifferent(read));
    it("a lost REMOVED never reads a control longer than its full length", () => {
      const units = lostRemoved().apply(scenario());
      for (const c of analyzePlayerCCAndTrinket(
        byId(units, "p1"),
        [byId(units, "e1"), byId(units, "e2")],
        combatOf(units) as never,
      ).ccInstances) {
        const full = ccFullDurationSeconds(c.spellId);
        if (full !== undefined)
          expect(c.durationSeconds, c.spellId).toBeLessThanOrEqual(full + 0.5);
      }
    });
  });

  describe("untargetableEndS — Greater Invisibility with no logged end", () => {
    const read = (units: ICombatUnit[]) => {
      const mage = byId(units, "e1");
      const iv = buildAuraIntervals(mage, combatOf(units)).find(
        (x) => x.spellId === GREATER_INVIS,
      )!;
      return Math.floor(untargetableEndS(mage, iv, T0));
    };
    it("ends at the mage's own next action, whatever the shape", () => {
      expect(read(scenario())).toBe(46);
      expectIndifferent(read);
    });
  });

  describe("damageImmuneControlUpAt — the Cyclone on the owner", () => {
    const read = (units: ICombatUnit[]) =>
      [52, 55, 57, 60].map(
        (s) =>
          damageImmuneControlUpAt(byId(units, "p1"), ms(s), (id) =>
            ccFullDurationSeconds(id),
          ) !== undefined,
      );
    it("is indifferent to the neutral shapes", () => {
      expect(read(scenario())).toEqual([true, true, false, false]);
      expectIndifferent(read);
    });
    it("a lost REMOVED is over at its full length", () => {
      const full = ccFullDurationSeconds(CYCLONE)!;
      const units = lostRemoved([CYCLONE]).apply(scenario());
      const up = (s: number) =>
        damageImmuneControlUpAt(byId(units, "p1"), ms(s), (id) =>
          ccFullDurationSeconds(id),
        ) !== undefined;
      expect(up(50 + full - 0.5)).toBe(true);
      expect(up(50 + full + 0.5)).toBe(false);
    });
  });

  describe("unitCooldownAvailableAt — the owner's Barkskin after its press", () => {
    const read = (units: ICombatUnit[]) =>
      [19, 21, 79, 81].map((s) =>
        unitCooldownAvailableAt(
          byId(units, "p1"),
          combatOf(units) as never,
          BARKSKIN,
          s,
        ),
      );
    it("is indifferent to the neutral shapes", () => {
      const base = read(scenario());
      // ready before the press, then down for its cooldown
      expect(base[0]).toBe(true);
      expect(base[1]).toBe(false);
      expect(base[3]).toBe(true);
      expectIndifferent(read);
    });
  });

  describe("unitCooldownAvailableAt — Verdant Embrace under Primacy", () => {
    const verdant = "360995";
    const primacy = "431654";
    function evoker() {
      const id = "evoker";
      const aura = (event: LogEvent, seconds: number) =>
        makeAuraEvent(event, primacy, ms(seconds), id, id, "BUFF");
      return makeUnit(id, {
        spec: CombatUnitSpec.Evoker_Preservation,
        info: { talents: [], pvpTalents: [] },
        spellCastEvents: [makeSpellCastEvent(verdant, ms(1), id, id, id)],
        auraEvents: [
          { ...aura(LogEvent.SPELL_AURA_APPLIED_DOSE, 2), amount: 3 },
          aura(LogEvent.SPELL_AURA_REFRESH, 2),
          aura(LogEvent.SPELL_AURA_REFRESH, 6),
          aura(LogEvent.SPELL_AURA_REMOVED, 10),
        ],
      });
    }
    const ready = (units: ICombatUnit[]) =>
      unitCooldownAvailableAt(units[0]!, combatOf(units) as never, verdant, 18.1);

    it("keeps the observed haste through same-ms refresh and dose rows", () => {
      expect(ready([evoker()])).toBe(true);
      for (const shape of NEUTRAL_SHAPES)
        expect(ready(shape.apply([evoker()])), shape.name).toBe(true);
    });

    it("stops credit at the last observed row if the removal is missing", () => {
      const units = lostRemoved([primacy]).apply([evoker()]);
      expect(ready(units)).toBe(false);
    });
  });

  describe("unitCooldownAvailableAt — Felblade after a witnessed second press", () => {
    function hunter() {
      const cast = (id: string, seconds: number) =>
        makeSpellCastEvent(id, ms(seconds), "e1", "Enemy", "hunter");
      return makeUnit("hunter", {
        spec: CombatUnitSpec.DemonHunter_Havoc,
        info: { talents: [{ id1: 94911, id2: 123047, count: 1 }], pvpTalents: [] },
        spellCastEvents: [
          cast("213243", 39.843),
          cast("232893", 39.845),
          cast("198793", 41.146),
          cast("213243", 41.835),
          cast("232893", 41.836),
        ],
      });
    }
    const ready = (units: ICombatUnit[]) =>
      unitCooldownAvailableAt(units[0]!, combatOf(units) as never, "232893", 52.2);

    it("reads the second recharge after the neutral log shapes", () => {
      expect(ready([hunter()])).toBe(false);
      for (const shape of NEUTRAL_SHAPES)
        expect(ready(shape.apply([hunter()])), shape.name).toBe(false);
    });
  });

  describe("observedEffectEndSeconds — T308, an Avatar the log never closes", () => {
    const AVATAR = "107574";
    /** the owner's own row of Avatar (the chain reads its source by name) */
    const own = (event: LogEvent, s: number) =>
      ({
        ...makeAuraEvent(event, AVATAR, ms(s), "p1", "p1", "BUFF"),
        srcUnitName: "Owner",
      }) as never;
    /** the owner presses Avatar (20 s) at 10 s, no REMOVED; `evidence`: a
     * REFRESH of it at 33 s (past its official end) */
    const avatar = (evidence: boolean): ICombatUnit[] => {
      const units = scenario();
      const owner = byId(units, "p1");
      owner.spellCastEvents.push(
        makeSpellCastEvent(
          AVATAR,
          ms(10),
          "p1",
          "Owner",
          "p1",
          "Owner",
        ) as never,
      );
      owner.auraEvents.push(
        own(LogEvent.SPELL_AURA_APPLIED, 10),
        ...(evidence ? [own(LogEvent.SPELL_AURA_REFRESH, 33)] : []),
      );
      owner.auraEvents.sort((a, b) => a.timestamp - b.timestamp);
      return units;
    };
    const read = (units: ICombatUnit[]) => {
      const owner = byId(units, "p1");
      const at = owner.spellCastEvents.find((c) => c.spellId === AVATAR)!;
      return observedEffectEndSeconds(
        owner,
        AVATAR,
        r2((at.logLine.timestamp - T0) / 1000),
        Infinity,
        combatOf(units) as never,
      );
    };
    it("is indifferent to the neutral shapes, with and without the evidence", () => {
      // on the printed grid: under ruling (B) the end is a log row's own
      // instant (the REFRESH's renewed length), which a 4-decimal stamp
      // moves below a millisecond
      const onGrid = (v: number | null) => (v === null ? null : r2(v));
      for (const evidence of [true, false]) {
        const base = onGrid(read(avatar(evidence)));
        for (const shape of NEUTRAL_SHAPES)
          expect(
            onGrid(read(shape.apply(avatar(evidence)))),
            shape.name,
          ).toEqual(base);
      }
      expect(read(avatar(true))).toBe(53);
      expect(read(avatar(false))).toBeNull();
    });
    it("a re-broadcast mid-life is no lost end", () => {
      const units = avatar(true);
      const owner = byId(units, "p1");
      owner.auraEvents.push(
        own(LogEvent.SPELL_AURA_REMOVED, 25),
        own(LogEvent.SPELL_AURA_APPLIED, 25),
      );
      owner.auraEvents.sort((a, b) => a.timestamp - b.timestamp);
      expect(read(units)).toBe(read(rebroadcast.apply(avatar(true))));
    });
    it("a lost REMOVED reads no evidence it does not have: the official end stands", () => {
      // REMOVED at 25 s and the REFRESH at 22 s, inside the official 20 s
      const units = scenario();
      const owner = byId(units, "p1");
      owner.spellCastEvents.push(
        makeSpellCastEvent(
          AVATAR,
          ms(10),
          "p1",
          "Owner",
          "p1",
          "Owner",
        ) as never,
      );
      owner.auraEvents.push(
        own(LogEvent.SPELL_AURA_APPLIED, 10),
        own(LogEvent.SPELL_AURA_REFRESH, 22),
        own(LogEvent.SPELL_AURA_REMOVED, 25),
      );
      owner.auraEvents.sort((a, b) => a.timestamp - b.timestamp);
      expect(read(units)).toBe(25);
      expect(read(lostRemoved([AVATAR]).apply(units))).toBeNull();
    });
  });

  describe("the Solo Shuffle round end inside a control", () => {
    // the round ends at its first death (the enemy druid at 12 s); the log
    // runs on, the Polymorph's REMOVED at 14 s is after it
    const shuffle = (units: ICombatUnit[]) => {
      (
        byId(units, "e2") as unknown as { deathRecords: unknown[] }
      ).deathRecords = [{ timestamp: ms(12) }];
      return {
        units,
        combat: {
          ...combatOf(units),
          startInfo: { zoneId: "1672", bracket: "Rated Solo Shuffle" },
        },
      };
    };
    const controlsEnd = (units: ICombatUnit[]) => {
      const { combat } = shuffle(units);
      return analyzePlayerCCAndTrinket(
        byId(units, "p1"),
        [byId(units, "e1"), byId(units, "e2")],
        combat as never,
      ).ccInstances.map((c) => c.atSeconds + c.durationSeconds);
    };
    it("no control on the owner runs past it, plain or shaped", () => {
      // the Polymorph from 10 s is read, clipped at 12 s
      expect(controlsEnd(scenario())).toEqual([12]);
      for (const shape of [undefined, ...NEUTRAL_SHAPES, lostRemoved()]) {
        const units = shape ? shape.apply(scenario()) : scenario();
        for (const end of controlsEnd(units))
          expect(end, shape?.name ?? "plain").toBeLessThanOrEqual(12.001);
      }
    });
  });
});

it("奔腾重列不能再返一层，漏移除也不能续期", () => {
  const gain = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "77762", ms(3), "p1", "p1", "BUFF");
  const hit = makeDamageEvent(ms(3), 100, "p2");
  hit.spellId = "188389";
  hit.srcUnitId = "p1";
  hit.logLine.event = LogEvent.SPELL_PERIODIC_DAMAGE;
  const u = makeUnit("p1", { spec: CombatUnitSpec.Shaman_Elemental, damageOut: [makeDamageEvent(ms(1), 1, "p2"), hit], auraEvents: [
    gain, makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "77762", ms(8), "p1", "p1", "BUFF"),
  ] });
  for (const shape of [...NEUTRAL_SHAPES, lostRemoved()]) {
    const read = indexSurge(shape.apply([u])[0]!, [], T0)!;
    expect(read(ms(4)).refunds, shape.name).toHaveLength(1);
    expect(read(ms(14)).refunds.length, shape.name).toBeLessThanOrEqual(1);
    expect(read(ms(14)).instantCast, shape.name).toBeUndefined();
  }
});
