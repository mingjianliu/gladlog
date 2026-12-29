/**
 * Codex review of cd-hoarded F-W6, round 6 (2026-10-06): Touch of Karma is
 * pressed ON AN ENEMY (DB2 ImplicitTarget 6, UNIT_TARGET_ENEMY), so it is
 * "ready and held" only with a living enemy in its reach. The reproduction: a
 * Windwalker who never casts Karma, rooted 18–26 s, drops to 30 % at 20 s
 * while the only enemy stays 40 yd away — the baseline row named Karma as
 * held. `enemyTargetReaches` is the one predicate, read by cd-hoarded's
 * accusation set and the kill sequence's [DEFENSIVE AVAILABLE].
 */
import { CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  cdHoardedEvents,
  type ICdHoardedCrisisSource,
} from "../src/analysis/candidates/cooldownTiming";
import { buildMatchTimeline } from "../src/context/matchTimeline";
import { emitFriendlyDeathEntries } from "../src/context/matchTimelineSections";
import { ENEMY_CC_IN_WINDOW_LEGEND } from "../src/context/matchTimelineSections";
import { buildKillSequenceBlock } from "../src/context/timelineHelpers";
import { CC_BROKEN_WASTED_LEGEND } from "../src/context/timelineSections/ccBroken";
import {
  DEATH_UNUSED_LEGEND,
  ownerPerspectiveNote,
} from "../src/context/timelineSections/formatTimeline";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  BASELINE_DEFENSIVE_BY_SPEC,
  ENEMY_TARGET_DEFENSIVE_IDS,
} from "../src/utils/cooldowns";
import { enemyTargetReaches } from "../src/utils/deathOutcomeAnalysis";
import { makeUnit } from "./ported/testHelpers";

const KARMA = "122470";
const DIVINE_SHIELD = "642";

beforeAll(async () => {
  await ensureAnalysisData();
});

const at = (
  id: string,
  x: number,
  opts: { samples?: boolean; diedAtS?: number } = {},
) => {
  const u = makeUnit(id, {
    name: `${id}-R`,
    advancedActions:
      opts.samples === false
        ? []
        : ([0, 5, 10, 15, 20, 25, 30].map((s) => ({
            timestamp: s * 1000,
            logLine: { timestamp: s * 1000 },
            advancedActorId: id,
            advancedActorCurrentHp: 100,
            advancedActorMaxHp: 100,
            advancedActorPositionX: x,
            advancedActorPositionY: 0,
          })) as never),
  });
  if (opts.diedAtS !== undefined)
    (u as any).deathRecords = [{ timestamp: opts.diedAtS * 1000 }];
  return u;
};

describe("the official enemy-target set", () => {
  it("is Touch of Karma, and Karma is the Windwalker's baseline row", () => {
    expect([...ENEMY_TARGET_DEFENSIVE_IDS]).toEqual([KARMA]);
    expect(BASELINE_DEFENSIVE_BY_SPEC["269"]).toContain(KARMA);
  });
});

describe("enemyTargetReaches", () => {
  it("Karma (20 yd): an enemy at 15 yd yes, at 40 yd no", () => {
    expect(enemyTargetReaches(KARMA, at("ww", 0), [at("e", 15)], 20_000)).toBe(
      true,
    );
    expect(enemyTargetReaches(KARMA, at("ww", 0), [at("e", 40)], 20_000)).toBe(
      false,
    );
  });

  it("any one living enemy in reach is enough; a dead one is not a target", () => {
    expect(
      enemyTargetReaches(
        KARMA,
        at("ww", 0),
        [at("a", 40), at("b", 10)],
        20_000,
      ),
    ).toBe(true);
    expect(
      enemyTargetReaches(
        KARMA,
        at("ww", 0),
        [at("b", 10, { diedAtS: 12 })],
        20_000,
      ),
    ).toBe(false);
  });

  it("no position sample (holder or enemy) or no enemy fails closed", () => {
    expect(
      enemyTargetReaches(
        KARMA,
        at("ww", 0, { samples: false }),
        [at("e", 5)],
        20_000,
      ),
    ).toBe(false);
    expect(
      enemyTargetReaches(
        KARMA,
        at("ww", 0),
        [at("e", 5, { samples: false })],
        20_000,
      ),
    ).toBe(false);
    expect(enemyTargetReaches(KARMA, at("ww", 0), [], 20_000)).toBe(false);
  });

  it("GH #141 (T25): an enemy in reach behind a pillar is no target; an unmapped zone does not falsify", () => {
    // zone 1505's north pillar: centre (-2044.5, 6623.5), radius 4
    const pos = (id: string, x: number, y: number) => {
      const u = at(id, 0);
      for (const a of u.advancedActions) {
        a.advancedActorPositionX = x;
        a.advancedActorPositionY = y;
      }
      return u;
    };
    const ww = pos("ww", -2052, 6623.5);
    const behind = pos("e", -2037, 6623.5); // 15 yd, through the pillar
    const clear = pos("c", -2052, 6638.5); // 15 yd, open ground
    expect(enemyTargetReaches(KARMA, ww, [behind], 20_000, "1505")).toBe(false);
    expect(enemyTargetReaches(KARMA, ww, [behind, clear], 20_000, "1505")).toBe(
      true,
    );
    expect(enemyTargetReaches(KARMA, ww, [behind], 20_000, "999999")).toBe(
      true,
    );
    expect(enemyTargetReaches(KARMA, ww, [behind], 20_000)).toBe(true);
  });

  it("codex review of B5: LoS reads raw samples, so an interpolated point inside the pillar does not falsify it", () => {
    // zone 1505's north pillar: centre (-2044.5, 6623.5), radius 4. The enemy
    // is sampled clear of it at 18 s and 22 s; the straight line between the
    // two samples passes through it at 20 s.
    const unit = (id: string, pts: [number, number, number][]) =>
      makeUnit(id, {
        name: `${id}-R`,
        advancedActions: pts.map(([s, x, y]) => ({
          timestamp: s * 1000,
          logLine: { timestamp: s * 1000 },
          advancedActorId: id,
          advancedActorCurrentHp: 100,
          advancedActorMaxHp: 100,
          advancedActorPositionX: x,
          advancedActorPositionY: y,
        })) as never,
      });
    const ww = unit("ww", [
      [18, -2054.5, 6623.5],
      [20, -2054.5, 6623.5],
      [22, -2054.5, 6623.5],
    ]);
    const enemy = unit("e", [
      [18, -2044.5, 6629.5],
      [22, -2044.5, 6617.5],
    ]);
    expect(enemyTargetReaches(KARMA, ww, [enemy], 18_000, "1505")).toBe(true);
    expect(enemyTargetReaches(KARMA, ww, [enemy], 20_000, "1505")).toBe(true);
  });

  it("a spell that is not cast on an enemy is never gated here", () => {
    expect(
      enemyTargetReaches(DIVINE_SHIELD, at("p", 0, { samples: false }), [], 0),
    ).toBe(true);
  });
});

describe("cd-hoarded: Karma is ready only with an enemy in reach (codex round 6)", () => {
  const OWNER = { id: "ww", name: "ww-R" };
  const crisis: ICdHoardedCrisisSource = {
    crisisUnit: OWNER,
    own: true,
    points: [
      {
        tSec: 20,
        hpPct: 30,
        dmg2s: 0.3,
        attackers2s: 1,
        enemyBurst: false,
        inCC: false,
        dangerous: true,
      },
    ],
  };
  const karma = {
    spellId: KARMA,
    spellName: "Touch of Karma",
    tag: "Defensive",
    cooldownSeconds: 90,
    casts: [] as { timeSeconds: number }[],
    neverUsed: true,
    baselineOnly: true,
  };
  const run = (enemyX: number) => {
    const ww = at("ww", 0);
    const enemy = at("e", enemyX);
    return cdHoardedEvents(
      [crisis],
      [karma],
      OWNER,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (spellId, tSec) => enemyTargetReaches(spellId, ww, [enemy], tSec * 1000),
    );
  };

  it("the only enemy 40 yd away → Karma is not named (the reproduction)", () => {
    expect(run(40)).toEqual([]);
  });

  it("an enemy 10 yd away → Karma is named", () => {
    const evts = run(10);
    expect(evts).toHaveLength(1);
    expect(evts[0]!.facts["readyCds"]).toBe("Touch of Karma");
  });
});

describe("kill sequence [DEFENSIVE AVAILABLE]: Karma at the Windwalker's own death", () => {
  const DEATH_T = 15;
  const lines = (enemyX: number) => {
    const ww = at("ww", 0);
    ww.spec = CombatUnitSpec.Monk_Windwalker;
    return buildKillSequenceBlock({
      matchStartMs: 0,
      matchEndSeconds: DEATH_T + 5,
      owner: ww,
      friends: [ww],
      enemies: [at("e", enemyX)],
      ownerCDs: [
        {
          spellId: KARMA,
          spellName: "Touch of Karma",
          tag: "Defensive",
          cooldownSeconds: 90,
          casts: [],
          neverUsed: true,
          maxChargesDetected: 1,
          availableWindows: [],
        },
      ],
      teammateCDs: [],
      enemyCDTimeline: { alignedBurstWindows: [], players: [] } as any,
      ccTrinketSummaries: [],
      friendlyDeaths: [{ spec: "x", name: ww.name, atSeconds: DEATH_T }],
      enemyDeaths: [],
      isHealer: false,
      pid: (n: string) => n,
      actorLabel: (n: string) => n,
    } as never).filter((l) => l.includes("[DEFENSIVE AVAILABLE]"));
  };

  it("the only enemy 40 yd away → not named", () => {
    expect(lines(40)).toEqual([]);
  });
  it("an enemy 10 yd away → named", () => {
    expect(lines(10).join("\n")).toContain(
      "Touch of Karma available but unused",
    );
  });
});

// The Karma row here is evidence-owned (no `baselineOnly`): a baseline-only
// row never reaches the Unused list at all (next block).
describe("[DEATH] Unused: Karma at the Windwalker's own death (codex round 7)", () => {
  const DEATH_T = 20;
  const deathLine = (enemyX: number | null) => {
    const ww = at("ww", 0);
    ww.spec = CombatUnitSpec.Monk_Windwalker;
    const entries: string[] = [];
    emitFriendlyDeathEntries<string>({
      friendlyDeaths: [
        { spec: "Windwalker", name: ww.name, atSeconds: DEATH_T },
      ],
      unitsByName: new Map([[ww.name, ww]]),
      ccTrinketSummaries: [],
      owner: ww,
      ownerCDs: [
        {
          spellId: KARMA,
          spellName: "Touch of Karma",
          tag: "Defensive",
          cooldownSeconds: 90,
          maxChargesDetected: 1,
          casts: [],
          availableWindows: [],
          neverUsed: true,
        },
      ],
      teammateCDs: [],
      ...(enemyX === null ? {} : { enemies: [at("e", enemyX)] }),
      matchStartMs: 0,
      pid: (n) => n,
      requestSnapshotPlaceholder: () => "snap",
      addEntry: (_t, ...lines) => {
        entries.push(String(lines[0]));
      },
    });
    return entries.find((l) => l.includes("[DEATH]")) ?? "";
  };

  it("the only enemy 40 yd away → Karma is not listed (codex's repro)", () => {
    expect(deathLine(40)).toContain("[DEATH]");
    expect(deathLine(40)).not.toContain("Touch of Karma");
  });
  it("an enemy 10 yd away → listed", () => {
    expect(deathLine(10)).toContain("(Unused: Touch of Karma)");
  });
  it("no enemy list passed → not listed (fails closed)", () => {
    expect(deathLine(null)).not.toContain("Touch of Karma");
  });
});

describe("[DEATH] Unused: a row owned on the spec baseline alone is never listed (Fable round 9; ruling P-W6)", () => {
  // Fable's repro: an Unholy Death Knight who never pressed Anti-Magic Shell
  // dies to pure physical damage. The baseline row has no school gate here;
  // cd-hoarded drops it through `coversCrisisSchool` at the same instant.
  const deathLine = (baselineOnly: boolean) => {
    const dk = at("dk", 0);
    dk.spec = CombatUnitSpec.DeathKnight_Unholy;
    const entries: string[] = [];
    emitFriendlyDeathEntries<string>({
      friendlyDeaths: [{ spec: "Unholy", name: dk.name, atSeconds: 40 }],
      unitsByName: new Map([[dk.name, dk]]),
      ccTrinketSummaries: [],
      owner: dk,
      ownerCDs: [
        {
          spellId: "48707",
          spellName: "Anti-Magic Shell",
          tag: "Defensive",
          cooldownSeconds: 60,
          maxChargesDetected: 1,
          casts: [],
          availableWindows: [],
          neverUsed: true,
          ...(baselineOnly ? { baselineOnly } : {}),
        },
      ],
      teammateCDs: [],
      matchStartMs: 0,
      pid: (n) => n,
      requestSnapshotPlaceholder: () => "snap",
      addEntry: (_t, ...lines) => {
        entries.push(String(lines[0]));
      },
    });
    return entries.find((l) => l.includes("[DEATH]")) ?? "";
  };

  it("baseline-only → not listed; the same row with evidence → listed as before", () => {
    expect(deathLine(true)).toContain("[DEATH]");
    expect(deathLine(true)).not.toContain("Anti-Magic Shell");
    expect(deathLine(false)).toContain("(Unused: Anti-Magic Shell)");
  });
});

// Advice repair 02 (C9): the death line's `(Unused: X)` had no legend, and
// read like the kit's `[UNUSED]` (never went off this round) — 925a6afd r4
// printed `(Unused: Alter Time)` for a button pressed twice in the round and
// back 1.1 s before the death.
describe("[DEATH] (Unused: …) 的图例:死亡那一刻账本读就绪,不是整回合没用过", () => {
  const DEATH_T = 20;
  const timeline = (
    enemyX: number,
    ccBreakEvents: unknown[] = [],
    extra: Record<string, unknown> = {},
  ) => {
    const ww = at("ww", 0);
    ww.spec = CombatUnitSpec.Monk_Windwalker;
    const enemy = at("e", enemyX);
    const none = {
      allyCleanse: [],
      ourPurges: [],
      hostilePurges: [],
      missedCleanseWindows: [],
      missedPurgeWindows: [],
    };
    return buildMatchTimeline({
      owner: ww,
      ownerSpec: "Windwalker Monk",
      ownerCDs: [
        {
          spellId: KARMA,
          spellName: "Touch of Karma",
          tag: "Defensive",
          cooldownSeconds: 90,
          maxChargesDetected: 1,
          casts: [],
          availableWindows: [],
          neverUsed: true,
        },
      ],
      teammateCDs: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      ccTrinketSummaries: [],
      dispelSummary: none,
      enemyDispelSummary: none,
      enemyCCSummaries: [],
      friendlyDeaths: [
        { spec: "Windwalker", name: ww.name, atSeconds: DEATH_T },
      ],
      enemyDeaths: [],
      pressureWindows: [],
      healingGaps: [],
      friends: [ww],
      enemies: [enemy],
      allUnits: [ww, enemy],
      matchStartMs: 0,
      matchEndMs: (DEATH_T + 5) * 1000,
      isHealer: false,
      playerIdMap: new Map([[ww.name, 1]]),
      enemyIdMap: new Map([[enemy.name, 2]]),
      outgoingCCChains: [],
      criticalWindowSeconds: new Set<number>(),
      ccBreakEvents,
      ...extra,
    } as never).split("\n");
  };

  // Advice repair 03 (C12): `Ns of CC wasted` is the broken aura's own
  // remaining time, not the free time the target gained.
  const broke = (remainingSeconds: number | null) => ({
    atSeconds: 5,
    ccSpellId: "5484",
    ccSpellName: "Howl of Terror",
    holderName: "e",
    holderIsFriendly: false,
    casterName: "ww",
    breakerName: "ww",
    breakerIsFriendly: true,
    breakSpellId: "100780",
    breakSpellName: "Tiger Palm",
    heldSeconds: 0.7,
    remainingSeconds,
    isRoot: false,
  });

  it("[CC BROKEN] 行带 of CC wasted 时印它的图例", () => {
    const lines = timeline(40, [broke(5.3)]);
    expect(
      lines.some(
        (l) => l.includes("[CC BROKEN]") && l.endsWith("— 5.3s of CC wasted"),
      ),
    ).toBe(true);
    expect(lines).toContain(CC_BROKEN_WASTED_LEGEND);
  });

  it("[CC BROKEN] 行没有余量数字、或没有这种行时不印", () => {
    const noFigure = timeline(40, [broke(null)]);
    expect(noFigure.some((l) => l.includes("[CC BROKEN]"))).toBe(true);
    expect(noFigure).not.toContain(CC_BROKEN_WASTED_LEGEND);
    expect(timeline(40)).not.toContain(CC_BROKEN_WASTED_LEGEND);
  });

  it("CC wasted 图例说清:单个控制的预计余量、不扣其他控制、不看死亡和回合结束", () => {
    for (const part of [
      "at the end of a CC BROKEN line",
      "what that one control had left by its expected length",
      "an estimate",
      "Other control still on the target is not subtracted",
      "the target's death or the round's end coming sooner",
      "not the free time the target gained",
    ])
      expect(CC_BROKEN_WASTED_LEGEND).toContain(part);
    // readers find the lines by the bracketed tag: the legend must not carry it
    expect(CC_BROKEN_WASTED_LEGEND).not.toContain("[CC BROKEN]");
  });

  // Advice repair 03 (C13): the CC-cover note mirrors the [CC ON TEAM]
  // lines — a silence or a kick's lockout is not in it.
  it("伤害窗带 enemy CC in window 说明时印它的口径图例,没有这种行时不印", () => {
    const spike = {
      fromSeconds: 2,
      toSeconds: 12,
      totalDamage: 500_000,
      targetName: "ww",
      targetSpec: "Windwalker Monk",
    };
    const lines = timeline(40, [], { pressureWindows: [spike] });
    expect(
      lines.some(
        (l) => l.includes("[DMG SPIKE]") && l.endsWith("no enemy CC in window"),
      ),
    ).toBe(true);
    expect(lines).toContain(ENEMY_CC_IN_WINDOW_LEGEND);
    expect(timeline(40)).not.toContain(ENEMY_CC_IN_WINDOW_LEGEND);
    for (const part of [
      "count only the controls on your team that have a [CC ON TEAM] line",
      "A silence (its [SILENCE] line) or a kick's school lockout in the window is not in it",
      "does not say nobody on your team was silenced or locked out then",
    ])
      expect(ENEMY_CC_IN_WINDOW_LEGEND).toContain(part);
    // the gate finds data lines by the line's tag and by the words + colon
    expect(ENEMY_CC_IN_WINDOW_LEGEND).not.toContain("[DMG SPIKE]");
    expect(ENEMY_CC_IN_WINDOW_LEGEND).not.toContain("enemy CC in window:");
  });

  // Advice repair 03 (C16): the perspective note promised [YOU] on every
  // line about the owner; most lines about them carry no tag.
  it("视角说明给出本人的编号,[YOU] 只说是标本人,不承诺标在哪些行", () => {
    const lines = timeline(10);
    const note = lines.find((l) => l.startsWith("(You are the "));
    expect(note).toBeDefined();
    const label =
      /^\(You are the Windwalker Monk in this match — (.+?) where a line names players by label\./.exec(
        note!,
      )?.[1];
    expect(label).toBeDefined();
    expect(note).toBe(ownerPerspectiveNote("Windwalker Monk", label!));
    // the label is the one the timeline's own lines use for the owner
    expect(lines.some((l) => l.includes("[DEATH]") && l.includes(label!))).toBe(
      true,
    );
    expect(note).toContain(
      "[YOU] marks you in a line; what the line reports is in its other tags and words.",
    );
    expect(note).toContain("Not every line about you carries [YOU]");
    // codex 03d-r1: no claim about which lines carry the tag or how the
    // others name the owner — [NO HEAL CAST] and a [ROOT] victim carry it,
    // a [CAST STOPPED] line carries neither tag, label nor pronoun
    expect(note).not.toContain("is one of your own casts, presses or procs");
    expect(note).not.toContain("names you by that label, or says");
    expect(note).toContain("such a line may name you by that label");
    expect(note).not.toContain("effects on you are marked with [YOU]");
  });

  it("死亡行带 Unused 名单时印图例", () => {
    const lines = timeline(10);
    expect(lines.some((l) => l.includes("(Unused: Touch of Karma)"))).toBe(
      true,
    );
    expect(lines).toContain(DEATH_UNUSED_LEGEND);
  });

  it("死亡行没有 Unused 名单时不印", () => {
    const lines = timeline(40);
    expect(lines.some((l) => l.includes("[DEATH]"))).toBe(true);
    expect(lines.some((l) => l.includes("(Unused: "))).toBe(false);
    expect(lines).not.toContain(DEATH_UNUSED_LEGEND);
  });

  it("图例说清三件事:账本读数(含剩余充能)、不同于 [UNUSED]、不对按没按下结论", () => {
    expect(DEATH_UNUSED_LEGEND).toContain("available on the ledger");
    expect(DEATH_UNUSED_LEGEND).toContain("with a charge left");
    expect(DEATH_UNUSED_LEGEND).toContain("`[UNUSED]`");
    expect(DEATH_UNUSED_LEGEND).toContain("earlier in the round");
    // a charged button pressed 0.2 s before the death is still listed for
    // its other charge: the legend must not say it was not pressed
    expect(DEATH_UNUSED_LEGEND).not.toContain("not pressed");
  });
});
