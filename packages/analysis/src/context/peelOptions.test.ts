/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAdvancedAction,
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../test/ported/testHelpers";
import { ensureAnalysisData } from "../index";
import { fmtTime } from "../utils/renderGrid";
import {
  formatPeelOptions,
  PEEL_SECTION_HEADER,
  peelOptionsForDeaths,
} from "./peelOptions";

const T0 = 1_000_000;
const DEATH_S = 80;
const at = (s: number) => T0 + s * 1000;
const standAt = (x: number) =>
  Array.from({ length: 121 }, (_, s) => makeAdvancedAction(at(s), x, 0));

function scenario(opts: {
  ownerSpec: CombatUnitSpec;
  ownerClass: CombatUnitClass;
  ccSpellId: string;
  ccCastAtS?: number[];
  ownerAuras?: any[];
  attackerSpec?: CombatUnitSpec;
  attackerCasts?: any[];
  attackerX?: number;
  extraDamageIn?: any[];
}) {
  const owner = makeUnit("p1", {
    name: "Owner",
    spec: opts.ownerSpec,
    class: opts.ownerClass,
    reaction: CombatUnitReaction.Friendly,
    spellCastEvents: (opts.ccCastAtS ?? [5]).map((s) =>
      makeSpellCastEvent(
        opts.ccSpellId,
        at(s),
        "e1",
        "Attacker",
        "p1",
        "Owner",
      ),
    ),
    auraEvents: opts.ownerAuras ?? [],
    advancedActions: standAt(0),
  });
  const victim = makeUnit("v1", {
    name: "Victim",
    // No spec: without COMBATANT_INFO the ledger would hand a real spec its
    // whole kit (a Frost DK's untaken Asphyxiate) — production filters it.
    spec: CombatUnitSpec.None,
    reaction: CombatUnitReaction.Friendly,
    damageIn: Array.from({ length: 10 }, (_, i) => ({
      ...makeDamageEvent(at(DEATH_S - 9 + i), -60_000, "v1"),
      srcUnitId: "e1",
      srcUnitName: "Attacker",
    })).concat(opts.extraDamageIn ?? []),
    deathRecords: [{ timestamp: at(DEATH_S) }],
    advancedActions: standAt(1),
  });
  const attacker = makeUnit("e1", {
    name: "Attacker",
    spec: opts.attackerSpec ?? CombatUnitSpec.Rogue_Assassination,
    reaction: CombatUnitReaction.Hostile,
    spellCastEvents: opts.attackerCasts ?? [],
    advancedActions: standAt(opts.attackerX ?? 3),
  });
  const combat: any = {
    startTime: T0,
    endTime: at(120),
    startInfo: { zoneId: "" },
    units: { p1: owner, v1: victim, e1: attacker },
  };
  return peelOptionsForDeaths({
    combat,
    friends: [owner, victim],
    enemies: [attacker],
    friendlyDeaths: [{ name: "Victim", atSeconds: DEATH_S }],
    enemyCC: [],
  });
}

const paladin = {
  ownerSpec: CombatUnitSpec.Paladin_Retribution,
  ownerClass: CombatUnitClass.Paladin,
  ccSpellId: "853", // Hammer of Justice — instant stun
};

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("peelOptionsForDeaths (GH #77)", () => {
  it("offers a ready instant CC on the main attacker before a death", () => {
    const out = scenario(paladin);
    expect(out).toHaveLength(1);
    expect(out[0]!.spellId).toBe("853");
    expect(out[0]!.attackerName).toBe("Attacker");
    expect(out[0]!.usableSeconds.length).toBeGreaterThanOrEqual(3);
    const lines = formatPeelOptions(out, {
      friendly: (n) => n,
      enemy: (n) => n,
    });
    expect(lines[1]).toMatch(
      /\[PEEL OPTION\] {2}Owner Hammer of Justice → Attacker: usable \d+ s, not used/,
    );
    // Audit 121c: distance / DR / trinket are a snapshot stamped with the
    // span's first second, not a claim about the whole span.
    const from = out[0]!.usableSeconds[0]!;
    expect(lines[1]).toMatch(
      new RegExp(
        `^${fmtTime(from)}–\\d+:\\d{2} .* \\| at ${fmtTime(from)}: [\\d.]+yd, DR \\S+`,
      ),
    );
  });

  it("prices the attacker's share against ALL damage the victim took, not just mapped enemy damage", () => {
    const unmapped = Array.from({ length: 10 }, (_, i) => ({
      ...makeDamageEvent(at(DEATH_S - 9 + i), -60_000, "v1"),
      srcUnitId: "Creature-0-unmapped",
      srcUnitName: "Something",
    }));
    const out = scenario({ ...paladin, extraDamageIn: unmapped });
    expect(out).toHaveLength(1);
    expect(out[0]!.attackerShare).toBeCloseTo(0.5, 5);
  });

  it("says nothing when the CC was used inside the window", () => {
    expect(scenario({ ...paladin, ccCastAtS: [5, 75] })).toHaveLength(0);
  });

  it("never counts a second the owner spends in a casting lockout (Ice Block, aura 60)", () => {
    const lock = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "45438",
        at(69),
        "p1",
        "p1",
        "BUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "45438",
        at(80),
        "p1",
        "p1",
        "BUFF",
      ),
    ];
    expect(scenario({ ...paladin, ownerAuras: lock })).toHaveLength(0);
  });

  it("drops a fear the attacker can break himself (Berserker Rage ready), keeps it when it is on cooldown", () => {
    const priest = {
      ownerSpec: CombatUnitSpec.Priest_Discipline,
      ownerClass: CombatUnitClass.Priest,
      ccSpellId: "8122", // Psychic Scream — instant fear
      attackerSpec: CombatUnitSpec.Warrior_Arms,
    };
    const rage = (s: number) =>
      makeSpellCastEvent("18499", at(s), "e1", "Attacker", "e1", "Attacker");
    // Only the fear: a talent-less fixture priest now also owns the other
    // Priest control cooldowns in the roster (W1g added Void Nova).
    const scream = (out: ReturnType<typeof scenario>) =>
      out.filter((o) => o.spellId === "8122");
    expect(
      scream(scenario({ ...priest, attackerCasts: [rage(2)] })),
    ).toHaveLength(0);
    // Cast at 65 s: on cooldown for the whole window
    expect(
      scream(scenario({ ...priest, attackerCasts: [rage(65)] })),
    ).toHaveLength(1);
  });

  it("measures a targeted CC by its cast range, not range + splash radius (Storm Bolt 20 yd + 10 yd splash)", () => {
    const warrior = {
      ownerSpec: CombatUnitSpec.Warrior_Arms,
      ownerClass: CombatUnitClass.Warrior,
      ccSpellId: "107570", // Storm Bolt — 20 yd, 10 yd splash
    };
    const bolts = (out: ReturnType<typeof scenario>) =>
      out.filter((o) => o.spellId === "107570");
    expect(bolts(scenario({ ...warrior, attackerX: 15 }))).toHaveLength(1);
    expect(bolts(scenario({ ...warrior, attackerX: 24 }))).toHaveLength(0);
  });

  it("never offers a cast-time CC (Polymorph, 1.7 s)", () => {
    const out = scenario({
      ownerSpec: CombatUnitSpec.Mage_Frost,
      ownerClass: CombatUnitClass.Mage,
      ccSpellId: "118",
    });
    expect(out.some((o) => o.spellId === "118")).toBe(false);
  });

  it("does not count an immunity the attacker casts on OTHERS (Imprison) as their own breaker", () => {
    const monk = {
      ownerSpec: CombatUnitSpec.Monk_Windwalker,
      ownerClass: CombatUnitClass.Monk,
      ccSpellId: "115078", // Paralysis — instant incapacitate
      attackerSpec: CombatUnitSpec.DemonHunter_Havoc,
    };
    // Imprison (immune to everything, 45 s) cast at 2 s: ready in the window,
    // but its aura lands on the Imprison TARGET — it breaks nothing for the DH.
    const imprison = makeSpellCastEvent(
      "221527",
      at(2),
      "e1",
      "Attacker",
      "p1",
      "Owner",
    );
    const out = scenario({ ...monk, attackerCasts: [imprison] });
    expect(out.some((o) => o.spellId === "115078")).toBe(true);
  });
});

// Advice repair 02 (C3): the header said every counted second had the target
// "in range and line of sight" and its owner "free to act". The sampler
// (`ccSamplerFor`) passes an unknown line of sight, reads position, line of
// sight and DR once at the start of each whole second, and does not look at
// the owner's global cooldown; `usable N s` counts whole seconds that need not
// be consecutive (a8b99ed5 r2: `2:53–2:59 … usable 4 s`).
describe("PEEL OPTIONS 的说明不超出采样器能保证的", () => {
  it("视线写成没有检测到遮挡,不写成在视线内", () => {
    expect(PEEL_SECTION_HEADER).not.toContain("in range and line of sight");
    expect(PEEL_SECTION_HEADER).toContain(
      "in range with no detected line-of-sight obstruction",
    );
    expect(PEEL_SECTION_HEADER).toContain(
      "the log cannot confirm line of sight",
    );
  });

  it("写明位置、视线、递减在每个整秒开头读一次", () => {
    expect(PEEL_SECTION_HEADER).toContain(
      "read once, at the start of each whole second",
    );
  });

  it("写明没核公共冷却和本人别的按键", () => {
    expect(PEEL_SECTION_HEADER).not.toContain("its owner free to act");
    expect(PEEL_SECTION_HEADER).toContain(
      "global cooldown and whatever else they were pressing are not checked",
    );
  });

  it("写明 usable N s 数的是读到的秒,不一定连续,最后一秒只到死亡为止", () => {
    expect(PEEL_SECTION_HEADER).toContain(
      "`usable N s` counts the seconds read that way between the two printed times, each from its start; they need not be consecutive, and a counted second the death falls in runs only to the death",
    );
    // a second sampled 10 ms before the death is counted: not a whole second
    expect(PEEL_SECTION_HEADER).not.toContain("those whole seconds");
    // the last counted second can lie seconds before the death (codex
    // review 11 round 2): no claim that it reaches the death
    expect(PEEL_SECTION_HEADER).not.toContain("the last one runs");
  });

  it("两条使用限制原样保留", () => {
    expect(PEEL_SECTION_HEADER).toContain(
      "never say using it would have saved the teammate, and never call not using it a mistake.",
    );
    expect(PEEL_SECTION_HEADER).toContain("Enemy dispels are not considered.");
  });
});
