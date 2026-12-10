/**
 * Pipeline T111 (fact13 D2/D19), user ruling R47 2026-11-15 (option A): a
 * cooldown a spec passive scales by haste (DB2 aura 416) prints no exact
 * return — the repo reads no haste %. `[PRESS]` says the cooldown shortens
 * with haste, and a `[RES]` `cd:` entry reads `(≤Ns)`.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildResourceSnapshot } from "../src/context/resourceSnapshot";
import { emitOffListPressEntries } from "../src/context/timelineSections/offListPress";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  HASTE_SCALED_COOLDOWN_NOTE,
  isHasteScaledCooldown,
} from "../src/data/hasteScaledCooldowns";
import type { IMajorCooldownInfo } from "../src/utils/cooldowns";
import {
  createKillWindowFactsComputer,
  killWindowFactsSuffix,
} from "../src/utils/killWindowFacts";
import type { IOffListPress } from "../src/utils/offListPress";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const PIERCE_THE_VEIL = "1245483";
const EYE_BEAM = "198013";
const ESSENCE_BREAK = "258860";
const EXECUTION_SENTENCE = "343527";
const AVENGERS_SHIELD = "31935";

describe("T111 — the haste-scaled set is DB2's aura 416, by spec", () => {
  it("Devourer's Pierce the Veil, Protection's Avenger's Shield", () => {
    expect(
      isHasteScaledCooldown(
        PIERCE_THE_VEIL,
        CombatUnitSpec.DemonHunter_Devourer,
      ),
    ).toBe(true);
    expect(
      isHasteScaledCooldown(AVENGERS_SHIELD, CombatUnitSpec.Paladin_Protection),
    ).toBe(true);
  });
  it("Execution Sentence is scaled for Protection, not for Retribution", () => {
    expect(
      isHasteScaledCooldown(
        EXECUTION_SENTENCE,
        CombatUnitSpec.Paladin_Protection,
      ),
    ).toBe(true);
    expect(
      isHasteScaledCooldown(
        EXECUTION_SENTENCE,
        CombatUnitSpec.Paladin_Retribution,
      ),
    ).toBe(false);
  });
  it("Essence Break and Eye Beam are not (GH #217 is another cause)", () => {
    expect(
      isHasteScaledCooldown(ESSENCE_BREAK, CombatUnitSpec.DemonHunter_Havoc),
    ).toBe(false);
    expect(
      isHasteScaledCooldown(EYE_BEAM, CombatUnitSpec.DemonHunter_Havoc),
    ).toBe(false);
  });
  it("aura 416 is a flag: a row carrying 0 scales too (Preservation 356810 → Temporal Anomaly; pipeline T363, codex 85-claude-b-T363-1 #1)", () => {
    // T111 read basePoints 0 as "scales nothing"; Fists of Fury under a
    // 0-row is re-pressed below its unhasted base in 268 of 782 presses
    expect(
      isHasteScaledCooldown("373861", CombatUnitSpec.Evoker_Preservation),
    ).toBe(true);
  });
});

const dh = (spec: CombatUnitSpec) =>
  makeUnit("e1", {
    name: "EnemyDH",
    class: CombatUnitClass.DemonHunter,
    spec,
    reaction: CombatUnitReaction.Hostile,
  });
const owner = makeUnit("o1", {
  name: "Owner",
  class: CombatUnitClass.Priest,
  spec: CombatUnitSpec.Priest_Discipline,
  reaction: CombatUnitReaction.Friendly,
});

function pressLine(p: Partial<IOffListPress>): string {
  const lines: string[] = [];
  emitOffListPressEntries({
    owner,
    friends: [owner],
    pid: (n: string) => (n === "Owner" ? "1(DPriest)" : "?"),
    enemyPid: () => "6(DDHunter)",
    addEntry: (_t: number, l: string) => {
      lines.push(l);
      return true;
    },
    entries: [],
    presses: [
      {
        unit: dh(CombatUnitSpec.DemonHunter_Devourer),
        spellId: PIERCE_THE_VEIL,
        timeSeconds: 24.1,
        cooldownSeconds: 30,
        charges: 1,
        readyAgainAtSeconds: 54.1,
        ...p,
      } as IOffListPress,
    ],
  } as unknown as Parameters<typeof emitOffListPressEntries>[0]);
  return lines.join("\n");
}

describe("T111 — [PRESS] prints no exact back for a haste-scaled cooldown", () => {
  it("0a13e993 r0: Pierce the Veil (30s cd) — no `back 0:54`", () => {
    const l = pressLine({});
    expect(l).toContain(
      `Pierce the Veil (30s cd, ${HASTE_SCALED_COOLDOWN_NOTE})`,
    );
    expect(l).not.toMatch(/back \d/);
  });
  it("with a haste rating in the log the line prints the priced back again (T638, ruling R195)", () => {
    const statValues = Array<number>(22).fill(0);
    statValues[15] = 817;
    const rated = {
      ...dh(CombatUnitSpec.DemonHunter_Devourer),
      info: { statValues },
    };
    // any return the ledger holds is printed (the value here is injected:
    // for Pierce the Veil the ledger itself gives the shared pool's 54.1)
    const l = pressLine({
      unit: rated as unknown as IOffListPress["unit"],
      readyAgainAtSeconds: 49.4,
    });
    expect(l).toContain("Pierce the Veil (30s cd, back 0:49)");
    expect(l).not.toContain(HASTE_SCALED_COOLDOWN_NOTE);
    // a stat block of another length is no reading: the note stays
    const unread = {
      ...dh(CombatUnitSpec.DemonHunter_Devourer),
      info: { statValues: statValues.slice(1) },
    };
    expect(
      pressLine({ unit: unread as unknown as IOffListPress["unit"] }),
    ).toContain(`Pierce the Veil (30s cd, ${HASTE_SCALED_COOLDOWN_NOTE})`);
  });
  it("a cooldown no aura 416 covers keeps its back (Eye Beam)", () => {
    expect(
      pressLine({
        unit: dh(CombatUnitSpec.DemonHunter_Havoc),
        spellId: EYE_BEAM,
        readyAgainAtSeconds: 64.1,
        cooldownSeconds: 40,
      }),
    ).toContain("back 1:04");
  });
  it("a reset at the press still says so", () => {
    expect(pressLine({ readyAgainAtSeconds: 24.1 })).toContain(
      "reset, ready again",
    );
  });
});

describe("T111 — a [RES] cd entry of a haste-scaled cooldown reads ≤Ns", () => {
  const cd = (spellId: string, spellName: string) =>
    ({
      spellId,
      spellName,
      tag: "Offensive",
      cooldownSeconds: 60,
      maxChargesDetected: 1,
      charges: 1,
      casts: [{ timeSeconds: 10 }],
      availableWindows: [],
      neverUsed: false,
      isThroughput: true,
    }) as unknown as IMajorCooldownInfo;
  const res = (spec: CombatUnitSpec) =>
    buildResourceSnapshot({
      timeSeconds: 30,
      ownerCDs: [],
      ownerName: "Owner",
      ownerSpec: "Discipline Priest",
      teammateCDs: [
        {
          cds: [cd(EXECUTION_SENTENCE, "Execution Sentence")],
          playerLabel: "2",
          player: makeUnit("t1", {
            name: "Mate",
            class: CombatUnitClass.Paladin,
            spec,
            reaction: CombatUnitReaction.Friendly,
          }),
        },
      ],
      ccTrinketSummaries: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    } as unknown as Parameters<typeof buildResourceSnapshot>[0]);
  it("Protection's Execution Sentence: at most 40 s", () => {
    expect(res(CombatUnitSpec.Paladin_Protection)).toContain(
      "Execution Sentence(≤40s)",
    );
  });
  it("Retribution's: the exact 40 s", () => {
    expect(res(CombatUnitSpec.Paladin_Retribution)).toContain(
      ":Execution Sentence(40s)",
    );
  });
});

describe("T111 — a kill window's `back inside` is an upper bound for a haste-scaled cooldown (codex 85-tk-K-T111-2)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const START = 1_000_000;
  const SOUL_IMMOLATION = "1241937";
  const SMASH = "167105"; // Colossus Smash: not haste-scaled
  const facts = (
    spellId: string,
    spec: CombatUnitSpec,
    cls: CombatUnitClass,
  ) => {
    const f = makeUnit("P1", {
      class: cls,
      spec,
      spellCastEvents: [
        makeSpellCastEvent(
          spellId,
          START + 10_000,
          "E1",
          "Enemy",
          "P1",
          "P1",
          0,
        ),
      ],
    });
    const target = makeUnit("E1");
    return createKillWindowFactsComputer(
      {
        startTime: START,
        endTime: START + 300_000,
        units: { P1: f, E1: target },
      } as unknown as AtomicArenaCombat,
      [f],
      [target],
    ).facts(target, 11, 250);
  };
  it("a Devourer's Soul Immolation back inside the span prints `≤m:ss`", () => {
    expect(
      isHasteScaledCooldown(
        SOUL_IMMOLATION,
        CombatUnitSpec.DemonHunter_Devourer,
      ),
    ).toBe(true);
    const f = facts(
      SOUL_IMMOLATION,
      CombatUnitSpec.DemonHunter_Devourer,
      CombatUnitClass.DemonHunter,
    );
    expect(f.backInside).toHaveLength(1);
    expect(f.backInside![0]!.upperBound).toBe(true);
    expect(killWindowFactsSuffix(f)).toMatch(/back inside: [^;)]*≤\d+:\d\d/);
  });
  it("an Arms warrior's Colossus Smash keeps its exact second", () => {
    const f = facts(
      SMASH,
      CombatUnitSpec.Warrior_Arms,
      CombatUnitClass.Warrior,
    );
    expect(f.backInside).toEqual([{ name: "Colossus Smash", atSeconds: 55 }]);
    expect(killWindowFactsSuffix(f)).toContain(
      "back inside: Colossus Smash 0:55",
    );
  });
});
