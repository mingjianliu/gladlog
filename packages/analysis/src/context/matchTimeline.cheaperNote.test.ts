import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  ICCInstance,
  immunityBreak,
  IPlayerCCTrinketSummary,
} from "../utils/ccTrinketAnalysis";
import {
  findCheaperDefensiveAlternatives,
  IMajorCooldownInfo,
} from "../utils/cooldowns";
import { buildMatchTimeline, BuildMatchTimelineParams } from "./matchTimeline";

/**
 * Triage 2026-09-29, group G10 (the `cheaper available:` note):
 *  - hp-state F-T1: a nil-dest group wall (Spirit Link Totem, Aura Mastery)
 *    is a team save, so a self-only tool is not its cheaper alternative;
 *  - enemy-def F-E20: an owner stunned at the cast — strictly inside the stun,
 *    or pressing the immunity that ended it — is offered only buttons usable
 *    while stunned, and the `[CC ON TEAM]` line says the immunity broke it.
 */

const DIVINE_SHIELD = "642";
const DIVINE_PROTECTION = "498";
const SPELLWARDING = "204018";
const HOJ = "853";
const SPIRIT_LINK = "98008";
const ASTRAL_SHIFT = "108271";

function mkUnit(id: string, overrides: Partial<ICombatUnit> = {}): ICombatUnit {
  return {
    id,
    name: `${id}-Realm`,
    ownerId: "",
    isWellFormed: true,
    type: CombatUnitType.Player,
    class: CombatUnitClass.Paladin,
    spec: CombatUnitSpec.Paladin_Holy,
    reaction: CombatUnitReaction.Friendly,
    damageIn: [],
    damageOut: [],
    healIn: [],
    healOut: [],
    absorbsIn: [],
    absorbsOut: [],
    auraEvents: [],
    spellCastEvents: [],
    castStartEvents: [],
    petSpellCastEvents: [],
    actionIn: [],
    actionOut: [],
    deathRecords: [],
    advancedActions: [],
    ...overrides,
  };
}

const castSuccess = (spellId: string, spellName: string, t: number) => ({
  spellId,
  spellName,
  timestamp: t,
  srcUnitId: "o",
  srcUnitName: "o-Realm",
  destUnitId: "0000000000000000",
  destUnitName: "nil",
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: t, parameters: [] },
});

const ledgerEntry = (
  spellId: string,
  spellName: string,
  cooldownSeconds: number,
  casts: number[],
): IMajorCooldownInfo => ({
  spellId,
  spellName,
  tag: "Defensive",
  cooldownSeconds,
  maxChargesDetected: 1,
  casts: casts.map((timeSeconds) => ({ timeSeconds })),
  availableWindows: [{ fromSeconds: 0, toSeconds: 120, durationSeconds: 120 }],
  neverUsed: casts.length === 0,
});

const hoj = (atSeconds: number, durationSeconds: number): ICCInstance => ({
  atSeconds,
  durationSeconds,
  spellId: HOJ,
  spellName: "Hammer of Justice",
  sourceName: "e-Realm",
  sourceId: "e",
  sourceSpec: "Holy Paladin",
  damageTakenDuring: 0,
  trinketState: "on_cooldown",
  trinketCDSecondsLeft: 11,
  drInfo: { category: "Stun", level: "Full", sequenceIndex: 0 },
  distanceYards: null,
  losBlocked: null,
});

function timeline(opts: {
  ownerCDs: IMajorCooldownInfo[];
  ownerCasts?: ReturnType<typeof castSuccess>[];
  cc?: ICCInstance[];
  /** damage rows on the owner / on a teammate "m" (U-T2: who was under fire) */
  ownerDamageIn?: unknown[];
  mateDamageIn?: unknown[];
  /** the teammate's death, seconds from the match start */
  mateDeathS?: number;
  /** rows done to the owner (T100: an enemy SPELL_INTERRUPT) */
  ownerActionIn?: unknown[];
  /** aura rows on the owner (T100: a fear) */
  ownerAuras?: unknown[];
}): string {
  const owner = mkUnit("o", {
    spellCastEvents: (opts.ownerCasts ?? []) as never,
    damageIn: (opts.ownerDamageIn ?? []) as never,
    actionIn: (opts.ownerActionIn ?? []) as never,
    auraEvents: (opts.ownerAuras ?? []) as never,
  });
  const mate = mkUnit("m", {
    damageIn: (opts.mateDamageIn ?? []) as never,
    deathRecords: (opts.mateDeathS === undefined
      ? []
      : [{ timestamp: opts.mateDeathS * 1000 }]) as never,
  });
  const enemy = mkUnit("e", { reaction: CombatUnitReaction.Hostile });
  const summary: IPlayerCCTrinketSummary = {
    playerName: owner.name,
    playerSpec: "Holy Paladin",
    trinketType: "Gladiator",
    trinketCooldownSeconds: 90,
    ccInstances: opts.cc ?? [],
    trinketUseTimes: [],
    missedTrinketWindows: [],
    rootInstances: [],
    disarmInstances: [],
    interruptInstances: [],
    ccAvoidedInstances: [],
  };
  const params: BuildMatchTimelineParams = {
    owner,
    ownerSpec: "Paladin_Holy",
    ownerCDs: opts.ownerCDs,
    teammateCDs: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    ccTrinketSummaries: [summary],
    dispelSummary: {
      allyCleanse: [],
      ourPurges: [],
      hostilePurges: [],
      missedCleanseWindows: [],
      lateCleanseWindows: [],
      ccEfficiency: [],
      missedPurgeWindows: [],
    },
    friendlyDeaths: [],
    enemyDeaths: [],
    pressureWindows: [],
    healingGaps: [],
    friends: opts.mateDamageIn ? [owner, mate] : [owner],
    enemies: [enemy],
    matchStartMs: 0,
    matchEndMs: 120_000,
    isHealer: true,
    criticalWindowSeconds: new Set<number>(),
  };
  return buildMatchTimeline(params);
}

const lineWith = (t: string, ...needles: string[]) =>
  t.split("\n").find((l) => needles.every((n) => l.includes(n)));

describe("cheaper note for a team save (hp-state F-T1)", () => {
  it("a nil-dest Spirit Link Totem is not offered the self-only Astral Shift", () => {
    const t = timeline({
      ownerCDs: [
        ledgerEntry(SPIRIT_LINK, "Spirit Link Totem", 180, [30]),
        ledgerEntry(ASTRAL_SHIFT, "Astral Shift", 120, []),
      ],
    });
    const line = lineWith(t, "[YOU] [CD]", "Spirit Link Totem");
    expect(line).toBeDefined();
    expect(line).not.toContain("cheaper available");
  });

  it("a personal wall still gets the cheaper personal wall", () => {
    const t = timeline({
      ownerCDs: [
        ledgerEntry(DIVINE_SHIELD, "Divine Shield", 210, [30]),
        ledgerEntry(DIVINE_PROTECTION, "Divine Protection", 60, []),
      ],
    });
    expect(lineWith(t, "[YOU] [CD]", "Divine Shield")).toContain(
      "cheaper available: Divine Protection",
    );
  });
});

describe("a group save and the ally-only Blessing of Sacrifice (user ruling U-T2)", () => {
  const AURA_MASTERY = "31821";
  const SACRIFICE = "6940";
  // one hit above any pressure threshold (no advanced data → the role fallback)
  const hit = (tS: number) => ({
    logLine: {
      event: LogEvent.SPELL_DAMAGE,
      timestamp: tS * 1000,
      parameters: [],
    },
    timestamp: tS * 1000,
    effectiveAmount: -2_000_000,
    amount: -2_000_000,
    spellId: "1",
    srcUnitId: "e",
  });
  const ledger = [
    ledgerEntry(AURA_MASTERY, "Aura Mastery", 180, [30]),
    ledgerEntry(SACRIFICE, "Blessing of Sacrifice", 120, []),
    ledgerEntry(DIVINE_PROTECTION, "Divine Protection", 60, []),
  ];
  const auraMastery = (o: {
    ownerDamageIn?: unknown[];
    mateDamageIn?: unknown[];
    mateDeathS?: number;
  }) =>
    lineWith(
      timeline({ ownerCDs: ledger, ...o }),
      "[YOU] [CD]",
      "Aura Mastery",
    );

  it("only the owner under fire at the press → Sacrifice is not offered (it cannot go on the caster)", () => {
    const line = auraMastery({ ownerDamageIn: [hit(29)], mateDamageIn: [] });
    expect(line).toBeDefined();
    expect(line).not.toContain("Blessing of Sacrifice");
    // and the self-only wall stays out, as F-T1 ruled for a team save
    expect(line).not.toContain("cheaper available");
  });

  it("a teammate under fire (alone, or with the owner) → Sacrifice had a recipient", () => {
    expect(auraMastery({ mateDamageIn: [hit(31)] })).toContain(
      "cheaper available: Blessing of Sacrifice",
    );
    expect(
      auraMastery({ ownerDamageIn: [hit(29)], mateDamageIn: [hit(31)] }),
    ).toContain("cheaper available: Blessing of Sacrifice");
  });

  it("a teammate who died just before the press is not 'another friendly under fire': his fatal hits are inside the window", () => {
    const line = auraMastery({
      ownerDamageIn: [hit(29)],
      mateDamageIn: [hit(28.4)],
      mateDeathS: 28.5,
    });
    expect(line).toBeDefined();
    expect(line).not.toContain("Blessing of Sacrifice");
    // the same hits on a teammate who lived keep the alternative
    expect(
      auraMastery({ ownerDamageIn: [hit(29)], mateDamageIn: [hit(28.4)] }),
    ).toContain("cheaper available: Blessing of Sacrifice");
  });

  it("nobody under fire (a pre-emptive press) is outside the ruling: unchanged", () => {
    expect(auraMastery({ mateDamageIn: [] })).toContain(
      "cheaper available: Blessing of Sacrifice",
    );
    // the hit is outside the ±3 s threat window of the press
    expect(
      auraMastery({ ownerDamageIn: [hit(20)], mateDamageIn: [] }),
    ).toContain("cheaper available: Blessing of Sacrifice");
  });

  it("findCheaperDefensiveAlternatives: the flag removes only the self-cast no-op set", () => {
    const cds = ledger;
    expect(
      findCheaperDefensiveAlternatives(cds[0]!, cds, 30, {
        castTargetIsTeammate: true,
      }),
    ).toEqual(["Blessing of Sacrifice"]);
    expect(
      findCheaperDefensiveAlternatives(cds[0]!, cds, 30, {
        castTargetIsTeammate: true,
        onlyCasterUnderFire: true,
      }),
    ).toEqual([]);
  });
});

describe("Divine Shield is never the cheaper choice (user ruling P-FU-b7-DS; the cost-norm sign-off book)", () => {
  const BOP = "1022";
  const ICE_BLOCK = "45438";
  it("a Blessing of Protection on oneself is not told Divine Shield was cheaper — stunned or not", () => {
    const ledger = [
      ledgerEntry(BOP, "Blessing of Protection", 300, [44]),
      ledgerEntry(DIVINE_SHIELD, "Divine Shield", 210, []),
      ledgerEntry(DIVINE_PROTECTION, "Divine Protection", 60, []),
    ];
    const free = lineWith(
      timeline({ ownerCDs: ledger }),
      "[YOU] [CD]",
      "Blessing of Protection",
    );
    expect(free).toContain("cheaper available: Divine Protection");
    expect(free).not.toContain("Divine Shield");
    // under a stun Divine Shield is pressable (ruling U-T1) and still not offered
    const stunned = lineWith(
      timeline({ ownerCDs: ledger, cc: [hoj(42.494, 6)] }),
      "[YOU] [CD]",
      "Blessing of Protection",
    );
    expect(stunned).toContain("cheaper available: Divine Protection");
    expect(stunned).not.toContain("Divine Shield");
  });
  it("the same sign-off entry covers Ice Block", () => {
    const cds = [
      ledgerEntry("55342", "Mirror Image", 120, [30]),
      ledgerEntry(ICE_BLOCK, "Ice Block", 60, []),
    ];
    expect(findCheaperDefensiveAlternatives(cds[0]!, cds, 30)).toEqual([]);
  });
});

describe("N9: alternatives on the owner's Divine Shield break", () => {
  // Holy paladin, round 2: Psychic Scream removal 1 ms before the press.
  const fear = {
    ...hoj(33.464, 1.435),
    spellId: "8122",
    spellName: "Psychic Scream",
    drInfo: null,
  };
  const press = castSuccess(DIVINE_SHIELD, "Divine Shield", 34_900);
  const render = (cc: ICCInstance[], protection = DIVINE_PROTECTION) =>
    timeline({
      ownerCDs: [
        ledgerEntry(DIVINE_SHIELD, "Divine Shield", 210, [34.9]),
        ledgerEntry(protection, "Divine Protection", 60, []),
        ledgerEntry("31821", "Aura Mastery", 180, []),
      ],
      ownerCasts: [press],
      cc,
    });

  it.each([DIVINE_PROTECTION, "403876"])(
    "omits only Divine Protection %s and keeps Aura Mastery",
    (id) => {
      const t = render([fear], id);
      expect(lineWith(t, "[CC ON TEAM]", "Psychic Scream")).toContain(
        "Divine Shield broke this CC",
      );
      const line = lineWith(t, "[YOU] [CD]", "Divine Shield");
      expect(line).toContain("cheaper available: Aura Mastery");
      expect(line).not.toContain("Divine Protection");
    },
  );

  it("does not borrow another Shield press in the same displayed second", () => {
    const t = timeline({
      ownerCDs: [
        ledgerEntry(DIVINE_SHIELD, "Divine Shield", 210, [34.9]),
        ledgerEntry(DIVINE_PROTECTION, "Divine Protection", 60, []),
      ],
      ownerCasts: [castSuccess(DIVINE_SHIELD, "Divine Shield", 34_200), press],
      cc: [{ ...fear, durationSeconds: 0.735 }],
    });
    expect(t).toContain("Divine Shield broke this CC");
    expect(lineWith(t, "[YOU] [CD]", "Divine Shield")).toContain(
      "cheaper available: Divine Protection",
    );
  });

  it("keeps Protection when the control is credited to the trinket", () => {
    const t = render([{ ...fear, trinketState: "used" }]);
    expect(t).toContain("trinket broke this CC");
    expect(lineWith(t, "[YOU] [CD]", "Divine Shield")).toContain(
      "cheaper available: Divine Protection",
    );
  });

  it("does not borrow a break from a backlash rendered as silence", () => {
    const t = render([{ ...fear, spellId: "196364", spellName: "Unstable Affliction" }]);
    expect(t).toContain("[SILENCE]");
    expect(t).not.toContain("Divine Shield broke this CC");
    expect(lineWith(t, "[YOU] [CD]", "Divine Shield")).toContain(
      "cheaper available: Divine Protection",
    );
  });

  it("keeps a single remaining option when two controls end together", () => {
    const t = render([fear, { ...fear, spellId: "118699", spellName: "Fear" }]);
    expect(t.match(/Divine Shield broke this CC/g)).toHaveLength(2);
    const line = lineWith(t, "[YOU] [CD]", "Divine Shield");
    expect(line).toContain("cheaper available: Aura Mastery");
    expect(line).not.toContain("Divine Protection");
  });

  it("does not infer a break from an unprinted zero-duration control", () => {
    const t = render([{ ...fear, atSeconds: 34.899, durationSeconds: 0 }]);
    expect(t).not.toContain("Divine Shield broke this CC");
    expect(lineWith(t, "[YOU] [CD]", "Divine Shield")).toContain(
      "cheaper available: Divine Protection",
    );
  });
});

describe("owner stunned at the cast (enemy-def F-E20)", () => {
  // e10c6bea: Hammer of Justice 162.494 → REMOVED 165.286 inside Divine
  // Shield's purge, SPELL_CAST_SUCCESS 165.287.
  const ledger = [
    ledgerEntry(DIVINE_SHIELD, "Divine Shield", 210, [45.287]),
    ledgerEntry(SPELLWARDING, "Blessing of Spellwarding", 180, []),
    ledgerEntry(DIVINE_PROTECTION, "Divine Protection", 60, []),
  ];
  const brokenStun = timeline({
    ownerCDs: ledger,
    ownerCasts: [castSuccess(DIVINE_SHIELD, "Divine Shield", 45_287)],
    cc: [hoj(42.494, 2.792)],
  });

  it("N9: even a stun-usable Divine Protection cannot replace the break", () => {
    const line = lineWith(brokenStun, "[YOU] [CD]", "Divine Shield");
    expect(line).toBeDefined();
    expect(line).not.toContain("cheaper available:");
    expect(line).not.toContain("Blessing of Spellwarding");
    // the strict-inside tag is unchanged: the cast is after the stun's end
    expect(line).not.toContain("[while stunned");
  });

  it("the [CC ON TEAM] line names the immunity and keeps its duration", () => {
    const line = lineWith(brokenStun, "[CC ON TEAM]", "Hammer of Justice");
    expect(line).toContain(") | 3s");
    expect(line).toMatch(/\| Divine Shield broke this CC after 3s$/);
  });

  it("a cast strictly inside the stun is filtered the same way", () => {
    const t = timeline({
      ownerCDs: [
        ledgerEntry("33206", "Pain Suppression", 180, [44]),
        ledgerEntry("19236", "Desperate Prayer", 90, []),
      ],
      cc: [hoj(42.494, 6)],
    });
    const line = lineWith(t, "[YOU] [CD]", "Pain Suppression");
    expect(line).toContain("[while stunned: Hammer of Justice]");
    expect(line).not.toContain("cheaper available");
  });

  it("a cast after the stun ran out keeps every alternative and adds no note", () => {
    const t = timeline({
      ownerCDs: ledger,
      ownerCasts: [castSuccess(DIVINE_SHIELD, "Divine Shield", 45_287)],
      cc: [hoj(38, 6)],
    });
    expect(lineWith(t, "[YOU] [CD]", "Divine Shield")).toContain(
      "cheaper available: Blessing of Spellwarding, Divine Protection",
    );
    expect(lineWith(t, "[CC ON TEAM]", "Hammer of Justice")).not.toContain(
      "broke this CC",
    );
  });
});

describe("a cast just before the stun lands", () => {
  it("is not a stunned cast: the alternatives were pressable", () => {
    const t = timeline({
      ownerCDs: [
        ledgerEntry(DIVINE_SHIELD, "Divine Shield", 210, [42.3]),
        ledgerEntry(SPELLWARDING, "Blessing of Spellwarding", 180, []),
        ledgerEntry(DIVINE_PROTECTION, "Divine Protection", 60, []),
      ],
      cc: [hoj(42.494, 6)],
    });
    expect(lineWith(t, "[YOU] [CD]", "Divine Shield")).toContain(
      "cheaper available: Blessing of Spellwarding, Divine Protection",
    );
  });
});

describe("immunityBreak", () => {
  const player = (spellId: string, t: number, destUnitId?: string) => ({
    id: "o",
    spellCastEvents: [
      {
        ...castSuccess(spellId, "x", t),
        ...(destUnitId ? { destUnitId } : {}),
      },
    ] as never,
  });
  const stun = { atSeconds: 42.494, durationSeconds: 2.792 };

  it("binds an immunity cast at the CC's removal", () => {
    expect(immunityBreak(stun, 0, player(DIVINE_SHIELD, 45_287))?.spellId).toBe(
      DIVINE_SHIELD,
    );
  });

  it("ignores an immunity pressed mid-CC when the CC ran on", () => {
    expect(immunityBreak(stun, 0, player("31224", 43_500))).toBeNull();
  });

  it("an immunity thrown on a teammate ended nothing of the caster's", () => {
    expect(immunityBreak(stun, 0, player("1022", 45_287, "mate"))).toBeNull();
    expect(immunityBreak(stun, 0, player("1022", 45_287, "o"))?.spellId).toBe(
      "1022",
    );
  });

  it("a press right after the CC ran out on its own did not break it", () => {
    // 45.286 is the removal; the purge signature is 0–10 ms
    expect(immunityBreak(stun, 0, player(DIVINE_SHIELD, 45_296))?.spellId).toBe(
      DIVINE_SHIELD,
    );
    expect(immunityBreak(stun, 0, player(DIVINE_SHIELD, 45_315))).toBeNull();
    expect(immunityBreak(stun, 0, player("31224", 45_320))).toBeNull();
  });

  it("a press before a very short CC landed did not end it", () => {
    const blip = { atSeconds: 10, durationSeconds: 0.005 };
    expect(immunityBreak(blip, 0, player(DIVINE_SHIELD, 9_998))).toBeNull();
    expect(immunityBreak(blip, 0, player(DIVINE_SHIELD, 10_006))?.spellId).toBe(
      DIVINE_SHIELD,
    );
  });

  it("ignores a cast past the tolerance, and a non-immunity", () => {
    expect(immunityBreak(stun, 0, player(DIVINE_SHIELD, 45_400))).toBeNull();
    expect(
      immunityBreak(stun, 0, player(DIVINE_PROTECTION, 45_287)),
    ).toBeNull();
  });
});

describe("findCheaperDefensiveAlternatives stunnedCaster", () => {
  it("keeps only buttons usable while stunned", () => {
    const cds = [
      ledgerEntry(DIVINE_SHIELD, "Divine Shield", 210, []),
      ledgerEntry(SPELLWARDING, "Blessing of Spellwarding", 180, []),
      ledgerEntry(DIVINE_PROTECTION, "Divine Protection", 60, []),
    ];
    expect(findCheaperDefensiveAlternatives(cds[0]!, cds, 30)).toEqual([
      "Blessing of Spellwarding",
      "Divine Protection",
    ]);
    expect(
      findCheaperDefensiveAlternatives(cds[0]!, cds, 30, {
        stunnedCaster: { pvpTalentIds: new Set() },
      }),
    ).toEqual(["Divine Protection"]);
  });
});

describe("cheaper note under a kick lockout (T100, fact13 D15)", () => {
  // Rebuke on the owner at 28.0 s: what it interrupted sets the locked school
  const kick = (interruptedId: string, interruptedName: string) => ({
    spellId: "96231",
    spellName: "Rebuke",
    extraSpellId: interruptedId,
    extraSpellName: interruptedName,
    timestamp: 28_000,
    srcUnitId: "e",
    srcUnitName: "e-Realm",
    destUnitId: "o",
    destUnitName: "o-Realm",
    logLine: {
      event: LogEvent.SPELL_INTERRUPT,
      timestamp: 28_000,
      parameters: [],
    },
  });
  const cds = () => [
    ledgerEntry(DIVINE_SHIELD, "Divine Shield", 210, [30]),
    ledgerEntry(DIVINE_PROTECTION, "Divine Protection", 60, []),
  ];

  it("a lockout on the alternative's school takes it off the note", () => {
    // Flash of Light is Holy, and so is Divine Protection
    const t = timeline({
      ownerCDs: cds(),
      ownerActionIn: [kick("19750", "Flash of Light")],
    });
    const line = lineWith(t, "[YOU] [CD]", "Divine Shield");
    expect(line).toBeDefined();
    expect(line).not.toContain("cheaper available");
  });

  it("a lockout on another school leaves it on", () => {
    // Shadow Word: Pain is Shadow: Divine Protection (Holy) stays pressable
    const t = timeline({
      ownerCDs: cds(),
      ownerActionIn: [kick("589", "Shadow Word: Pain")],
    });
    expect(lineWith(t, "[YOU] [CD]", "Divine Shield")).toContain(
      "cheaper available: Divine Protection",
    );
  });

  // T187: a fear is judged per spell from DB2's "Allow While Fleeing" —
  // Divine Protection does not carry it, so the note drops it (before T187
  // a fear was left unjudged and the note kept it). What a fear lets
  // through (Dark Pact, Barkskin) is pinned on `hardCcLetsPress` itself.
  it("a fear takes an alternative the game does not let through it off the note (T187)", () => {
    const fear = (event: LogEvent, t: number) => ({
      spellId: "5782",
      spellName: "Fear",
      timestamp: t,
      srcUnitId: "e",
      srcUnitName: "e-Realm",
      destUnitId: "o",
      destUnitName: "o-Realm",
      auraType: "DEBUFF",
      logLine: { event, timestamp: t, parameters: [] },
    });
    const t = timeline({
      ownerCDs: cds(),
      ownerAuras: [
        fear(LogEvent.SPELL_AURA_APPLIED, 28_000),
        fear(LogEvent.SPELL_AURA_REMOVED, 34_000),
      ],
    });
    const line = lineWith(t, "[YOU] [CD]", "Divine Shield");
    expect(line).toBeDefined();
    expect(line).not.toContain("cheaper available");
  });

  it("findCheaperDefensiveAlternatives drops what pressBlocked names", () => {
    const c = cds();
    expect(
      findCheaperDefensiveAlternatives(c[0]!, c, 30, {
        pressBlocked: (id) => id === DIVINE_PROTECTION,
      }),
    ).toEqual([]);
  });
});

describe("an Aura Mastery under Concentration Aura is no damage save (ruling R53; assembly review 80-PIPE-170c-B156, the reader sweep)", () => {
  const AURA_MASTERY = "31821";
  const IMMUNITY = "317929";
  const CONCENTRATION = "317920";
  const DEVOTION = "465";
  const SACRIFICE = "6940";
  const row = (
    event: LogEvent,
    spellId: string,
    tS: number,
    dest = "o",
  ): unknown => ({
    spellId,
    spellName: spellId,
    timestamp: tS * 1000,
    srcUnitId: "o",
    srcUnitName: "o-Realm",
    destUnitId: dest,
    destUnitName: `${dest}-Realm`,
    auraType: "BUFF",
    logLine: { event, timestamp: tS * 1000, parameters: [] },
  });
  const hit = (tS: number) => ({
    logLine: {
      event: LogEvent.SPELL_DAMAGE,
      timestamp: tS * 1000,
      parameters: [],
    },
    timestamp: tS * 1000,
    effectiveAmount: -2_000_000,
    amount: -2_000_000,
    spellId: "1",
    srcUnitId: "e",
  });
  /** the owner's standing aura over the round */
  const standing = (aura: string) => [
    row(LogEvent.SPELL_AURA_APPLIED, aura, 1),
  ];
  /** an Aura Mastery pressed at 30 s under `aura` */
  const pressed = (aura: string) => [
    ...standing(aura),
    row(LogEvent.SPELL_AURA_APPLIED, AURA_MASTERY, 30),
    ...(aura === CONCENTRATION
      ? [
          row(LogEvent.SPELL_AURA_APPLIED, IMMUNITY, 30),
          row(LogEvent.SPELL_AURA_REMOVED, IMMUNITY, 38),
        ]
      : []),
    row(LogEvent.SPELL_AURA_REMOVED, AURA_MASTERY, 38),
  ];

  describe("the press itself (class C): a press tagged as the immunity is not weighed against cheaper damage saves", () => {
    const ledger = [
      ledgerEntry(AURA_MASTERY, "Aura Mastery", 180, [30]),
      ledgerEntry(SACRIFICE, "Blessing of Sacrifice", 120, []),
    ];
    const line = (aura: string) =>
      lineWith(
        timeline({
          ownerCDs: ledger,
          ownerCasts: [castSuccess(AURA_MASTERY, "Aura Mastery", 30_000)],
          ownerAuras: pressed(aura),
          mateDamageIn: [hit(31)],
        }),
        "[YOU] [CD]",
        "Aura Mastery",
      );
    it("under Concentration Aura: tagged, and no cheaper note", () => {
      expect(line(CONCENTRATION)).toContain(
        "Aura Mastery (silence / interrupt immunity)",
      );
      expect(line(CONCENTRATION)).not.toContain("cheaper available");
    });
    it("对照:under Devotion Aura the wall keeps its note", () => {
      expect(line(DEVOTION)).not.toContain("immunity");
      expect(line(DEVOTION)).toContain(
        "cheaper available: Blessing of Sacrifice",
      );
    });
  });

  describe("in hand (class A): a ready Aura Mastery that is no wall this round is no cheaper defensive", () => {
    const ledger = [
      ledgerEntry(SPELLWARDING, "Blessing of Spellwarding", 300, [30]),
      ledgerEntry(AURA_MASTERY, "Aura Mastery", 180, []),
    ];
    const line = (aura: string) =>
      lineWith(
        timeline({
          ownerCDs: ledger,
          ownerAuras: standing(aura),
          mateDamageIn: [hit(31)],
        }),
        "[YOU] [CD]",
        "Blessing of Spellwarding",
      );
    it("under Concentration Aura all round: not named", () => {
      expect(line(CONCENTRATION)).toBeDefined();
      expect(line(CONCENTRATION)).not.toContain("Aura Mastery");
    });
    it("对照:under Devotion Aura it is named", () => {
      expect(line(DEVOTION)).toMatch(/cheaper available: [^|]*Aura Mastery/);
    });
    it("T464:按下那一刻就绪就算，哪怕就绪的那段不到 3 秒", () => {
      // Aura Mastery ready 0–2.5 s (pressed at 2.5 s): the stretch is under
      // the grace trim, so `availableWindows` does not hold it
      const short = { fromSeconds: 0, toSeconds: 2.5, durationSeconds: 2.5 };
      const pressed: IMajorCooldownInfo = {
        ...ledgerEntry(AURA_MASTERY, "Aura Mastery", 180, [2.5]),
        availableWindows: [],
        readyWindows: [short],
      };
      const l = [ledger[0]!, pressed];
      const opts = { castTargetIsTeammate: true };
      expect(findCheaperDefensiveAlternatives(l[0]!, l, 1, opts)).toEqual([
        "Aura Mastery",
      ]);
      // on cooldown after its press: not offered
      expect(findCheaperDefensiveAlternatives(l[0]!, l, 3, opts)).toEqual([]);
      // a hand-built entry without `readyWindows` reads `availableWindows`
      const { readyWindows: _none, ...bare } = pressed;
      expect(
        findCheaperDefensiveAlternatives(l[0]!, [l[0]!, bare], 1, opts),
      ).toEqual([]);
    });
    it("T464 (codex -1 #2):多层充能的技能按按下那一刻的充能算,不按采样出来的就绪段的开头算", () => {
      // 2 charges, 60 s each, spent at 10.4 s and 22.4 s: the first is back
      // at 70.4 s. The sampled stretch opens at 70 s (the render slack).
      const w = { fromSeconds: 70, toSeconds: 200, durationSeconds: 130 };
      const twoCharges: IMajorCooldownInfo = {
        ...ledgerEntry(AURA_MASTERY, "Aura Mastery", 60, [10.4, 22.4]),
        charges: 2,
        availableWindows: [w],
        readyWindows: [w],
      };
      const l = [ledger[0]!, twoCharges];
      const opts = { castTargetIsTeammate: true };
      const at = (s: number) =>
        findCheaperDefensiveAlternatives(l[0]!, l, s, opts);
      expect(at(70.2)).toEqual([]);
      expect(at(70.4)).toEqual(["Aura Mastery"]);
      expect(at(71)).toEqual(["Aura Mastery"]);
    });
    it("findCheaperDefensiveAlternatives: `isNoWall` removes exactly that button", () => {
      const opts = { castTargetIsTeammate: true };
      expect(
        findCheaperDefensiveAlternatives(ledger[0]!, ledger, 30, opts),
      ).toEqual(["Aura Mastery"]);
      expect(
        findCheaperDefensiveAlternatives(ledger[0]!, ledger, 30, {
          ...opts,
          isNoWall: (id) => id === AURA_MASTERY,
        }),
      ).toEqual([]);
    });
  });
});
