/**
 * castCommitSpans — empowered holds and channels, the two commitments with
 * no SPELL_CAST_START bar (triage missed-cleanse F-C10 / other F-O6).
 * Repro numbers are 539fef93's 47.052–63.050 Deathmark window: the owner's
 * Dream Breath 49.839 → 50.386, Fire Breath 54.310 → 54.858, Disintegrate
 * 61.971 with its self-aura to 63.797, and two Chrono Flames bars.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { CHANNELED_SPELL_IDS } from "../src/data/channeledGenerated";
import { ensureAnalysisData } from "../src/data/ensure";
import { channelSpans, empowerSpans } from "../src/utils/castCommitSpans";
import { CANCEL_CC_NEAR_S } from "../src/utils/castStopEvidence";
import { occupancyWithin } from "../src/utils/dispelAnalysis";
import { makeReplayControl } from "../src/utils/replayControl";
import { RESYNC_BATCH_MIN_APPLIED } from "../src/utils/resyncBatch";
import {
  makeAuraEvent,
  makeHealEvent,
  makeInterruptEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_700_000_000_000;
const DREAM_BREATH = "355936";
const FIRE_BREATH = "357208";
const DISINTEGRATE = "356995";
const CHRONO_FLAMES = "431443";

const ETERNITY_SURGE = "359073";
const HAMMER_OF_JUSTICE = "853";

describe("channel replay occupancy", () => {
  const holder = "player-1";
  const enemy = makeUnit("enemy-1");
  const castId = "115175";
  const at = T0 + 1400;
  const removedAt = at + 46;
  const stopAura = (id = HAMMER_OF_JUSTICE, ms = at, line = 20) => ({
    ...makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, ms, enemy.id, holder),
    logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: ms, lineIndex: line },
  });
  function replay(
    stops: ReturnType<typeof makeAuraEvent>[],
    kicks = [] as ReturnType<typeof makeInterruptEvent>[],
    id = castId,
    closesAt = removedAt,
  ) {
    const press = makeSpellCastEvent(id, T0 + 1000, holder);
    press.logLine.lineIndex = 10;
    const tick = makeHealEvent(at + 17, holder, 4200, 2200);
    tick.logLine.event = LogEvent.SPELL_PERIODIC_HEAL;
    tick.spellId = id;
    const unit = makeUnit(holder, {
      spellCastEvents: [press],
      auraEvents: [
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, T0 + 1001, holder, holder, "BUFF"),
        ...stops,
        makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, id, closesAt, holder, holder, "BUFF"),
      ],
      actionIn: kicks,
      healOut: [tick],
    }) as ICombatUnit;
    const combat = {
      startTime: T0, endTime: T0 + 60_000, units: { [holder]: unit, [enemy.id]: enemy },
    } as unknown as AtomicArenaCombat;
    return { unit, tick, read: makeReplayControl(combat, unit, [enemy], []) };
  }

  it("ends both views at an actual hard-control landing and retains the channel aura and heal tick", () => {
    const { unit, tick, read } = replay([stopAura()]);
    expect(read(at - 1, "review").castEvidence).toMatchObject({
      id: castId, basis: "channel", line: 10, to: at, endLine: 20,
    });
    expect(read(at - 1, "live").castEvidence?.to).toBeNull();
    for (const ms of [at, at + 17, removedAt])
      for (const mode of ["live", "review"] as const)
        expect(read(ms, mode).castEvidence).toBeNull();
    expect(channelSpans(unit)[0]?.endMs).toBe(removedAt);
    expect(unit.healOut).toEqual([tick]);
    expect(tick.effectiveAmount).toBe(2000);
  });

  it("ends on the exact interrupt, with unrelated or earlier rows providing no cut", () => {
    const kick = makeInterruptEvent("1766", "Kick", castId, "Soothing Mist", at);
    kick.logLine.lineIndex = 20;
    expect(replay([], [kick]).read(at - 1, "review").castEvidence).toMatchObject({ to: at, endLine: 20 });
    expect(replay([], [kick]).read(at, "review").castEvidence).toBeNull();
    const unrelated = { ...kick, extraSpellId: DISINTEGRATE };
    const otherTarget = { ...kick, destUnitId: "someone-else" };
    const earlier = { ...kick, timestamp: T0 + 1000, logLine: { ...kick.logLine, timestamp: T0 + 1000, lineIndex: 9 } };
    for (const other of [unrelated, otherTarget, earlier])
      expect(replay([], [other]).read(at, "review").castEvidence?.to).toBe(removedAt);
  });

  it("keeps the normal aura end after a root, an earlier control or a documented aura restatement", () => {
    const relisted = [
      stopAura(),
      ...Array.from({ length: RESYNC_BATCH_MIN_APPLIED - 1 }, (_, i) =>
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(80000 + i), at + 2, holder, holder, "BUFF"),
      ),
    ];
    for (const stops of [[stopAura("122")], [stopAura(HAMMER_OF_JUSTICE, T0 + 1000, 9)], relisted])
      expect(replay(stops).read(at, "review").castEvidence?.to).toBe(removedAt);
  });

  it("keeps a long Emerald Communion through an isolated Polymorph observation", () => {
    const communion = "370960";
    const closesAt = at + 3633;
    const { read } = replay([stopAura("161354")], [], communion, closesAt);
    expect(read(at + 500, "review").castEvidence).toMatchObject({
      id: communion, to: closesAt,
    });
  });

  it("uses the existing stop proximity limit for an aura but does not apply it to a named kick", () => {
    const boundary = at + CANCEL_CC_NEAR_S * 1000;
    const cut = replay([stopAura()], [], castId, boundary).read;
    const missing = replay([stopAura()], [], castId, boundary + 1).read;
    const kick = makeInterruptEvent("1766", "Kick", castId, "Soothing Mist", at);
    kick.logLine.lineIndex = 20;
    const exact = replay([], [kick], castId, boundary + 1).read;
    expect(cut(at, "review").castEvidence).toBeNull();
    expect(missing(at, "review").castEvidence?.to).toBe(boundary + 1);
    expect(exact(at, "review").castEvidence).toBeNull();
  });
});

beforeAll(async () => {
  await ensureAnalysisData();
});

const emp = (spellId: string, ms: number, level?: number) => ({
  spellId,
  spellName: spellId,
  timestamp: T0 + ms,
  ...(level === undefined ? {} : { level }),
});

function evoker(
  o: {
    starts?: ReturnType<typeof emp>[];
    ends?: ReturnType<typeof emp>[];
    interrupts?: ReturnType<typeof emp>[];
    casts?: { spellId: string; ms: number }[];
    bars?: { spellId: string; ms: number }[];
    auras?: ReturnType<typeof makeAuraEvent>[];
  } = {},
): ICombatUnit {
  const u = makeUnit("player-1", {
    class: CombatUnitClass.Evoker,
    spec: CombatUnitSpec.Evoker_Preservation,
    spellCastEvents: (o.casts ?? []).map((c) =>
      makeSpellCastEvent(c.spellId, T0 + c.ms, "player-1"),
    ),
    auraEvents: o.auras ?? [],
  }) as ICombatUnit;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const any = u as any;
  any.castStartEvents = (o.bars ?? []).map((b) => ({
    spellId: b.spellId,
    spellName: b.spellId,
    timestamp: T0 + b.ms,
  }));
  // absent unless given: an old stored document has no such field
  // (makeUnit writes [] like convert.ts does today)
  if (o.starts) any.empowerStarts = o.starts;
  else delete any.empowerStarts;
  any.empowerEnds = o.ends ?? [];
  if (o.interrupts) any.empowerInterrupts = o.interrupts;
  else delete any.empowerInterrupts;
  return u;
}

describe("empowerSpans", () => {
  it("pairs each START with its own END / INTERRUPT, in order", () => {
    const spans = empowerSpans(
      evoker({
        starts: [
          emp(DREAM_BREATH, 1_000),
          emp(DREAM_BREATH, 3_000),
          emp(FIRE_BREATH, 3_600),
        ],
        interrupts: [emp(DREAM_BREATH, 1_400, 0)],
        ends: [emp(DREAM_BREATH, 5_800, 3), emp(FIRE_BREATH, 4_100, 1)],
      }),
    )!;
    expect(
      spans.map((s) => [s.spellId, s.startMs - T0, s.endMs - T0, s.level]),
    ).toEqual([
      [DREAM_BREATH, 1_000, 1_400, 0],
      [DREAM_BREATH, 3_000, 5_800, 3],
      [FIRE_BREATH, 3_600, 4_100, 1],
    ]);
    expect(spans.map((s) => s.interrupted)).toEqual([true, false, false]);
  });

  it("a hold cut and re-pressed on the same millisecond: the INTERRUPT closes the first hold only, the re-press keeps its END", () => {
    const at = (
      spellId: string,
      ms: number,
      lineIndex: number,
      level?: number,
    ) => ({
      ...emp(spellId, ms, level),
      logLine: { lineIndex },
    });
    const spans = empowerSpans(
      evoker({
        starts: [at(DREAM_BREATH, 30_000, 10), at(DREAM_BREATH, 32_000, 21)],
        // written BEFORE the second START (line 20 < 21), same millisecond
        interrupts: [at(DREAM_BREATH, 32_000, 20, 0)],
        ends: [at(DREAM_BREATH, 33_000, 30, 1)],
      }),
    )!;
    expect(
      spans.map((s) => [s.startMs - T0, s.endMs - T0, s.interrupted]),
    ).toEqual([
      [30_000, 32_000, true],
      [32_000, 33_000, false],
    ]);
  });

  it("without line indexes one closing event still closes one hold only", () => {
    const spans = empowerSpans(
      evoker({
        starts: [emp(DREAM_BREATH, 30_000), emp(DREAM_BREATH, 32_000)],
        interrupts: [emp(DREAM_BREATH, 32_000, 0)],
        ends: [emp(DREAM_BREATH, 33_000, 1)],
      }),
    )!;
    expect(
      spans.map((s) => [s.startMs - T0, s.endMs - T0, s.interrupted]),
    ).toEqual([
      [30_000, 32_000, true],
      [32_000, 33_000, false],
    ]);
  });

  it("a START with no closing event before the next START of that spell is dropped, not stretched", () => {
    const spans = empowerSpans(
      evoker({
        starts: [emp(DREAM_BREATH, 1_000), emp(DREAM_BREATH, 40_000)],
        ends: [emp(DREAM_BREATH, 40_500, 1)],
      }),
    )!;
    expect(spans.map((s) => s.startMs - T0)).toEqual([40_000]);
  });

  it("no empowerStarts on the document → null (unknown), not []", () => {
    expect(empowerSpans(evoker({ ends: [emp(DREAM_BREATH, 500, 1)] }))).toBe(
      null,
    );
  });
});

describe("channelSpans", () => {
  const selfAura = (ev: LogEvent, spellId: string, ms: number) =>
    makeAuraEvent(ev, spellId, T0 + ms, "player-1", "player-1", "BUFF");

  it("Disintegrate is an officially channelled spell (the fixture's premise)", () => {
    expect(CHANNELED_SPELL_IDS.has(DISINTEGRATE)).toBe(true);
    expect(CHANNELED_SPELL_IDS.has(CHRONO_FLAMES)).toBe(false);
  });

  it("a channel runs from its success to the removal of the caster's own same-id aura", () => {
    const spans = channelSpans(
      evoker({
        casts: [{ spellId: DISINTEGRATE, ms: 61_971 }],
        auras: [
          selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 61_971),
          selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 63_797),
        ],
      }),
    );
    expect(spans.map((s) => [s.startMs - T0, s.endMs - T0])).toEqual([
      [61_971, 63_797],
    ]);
  });

  it("a same-id self-aura that no success started within 0.1 s is not a channel", () => {
    const spans = channelSpans(
      evoker({
        casts: [{ spellId: DISINTEGRATE, ms: 61_000 }],
        auras: [
          selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 61_971),
          selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 63_797),
        ],
      }),
    );
    expect(spans).toEqual([]);
  });

  it("the aura line may be written 1 ms before the success; the span starts at the aura", () => {
    const spans = channelSpans(
      evoker({
        casts: [{ spellId: DISINTEGRATE, ms: 61_971 }],
        auras: [
          selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 61_970),
          selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 63_797),
        ],
      }),
    );
    expect(spans.map((s) => [s.startMs - T0, s.endMs - T0])).toEqual([
      [61_970, 63_797],
    ]);
  });

  it("a re-broadcast REMOVED / APPLIED pair mid-channel (visage swap) does not end the span", () => {
    const spans = channelSpans(
      evoker({
        casts: [{ spellId: DISINTEGRATE, ms: 61_971 }],
        auras: [
          selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 61_971),
          selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 62_500),
          selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 62_500),
          selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 63_797),
        ],
      }),
    );
    expect(spans.map((s) => [s.startMs - T0, s.endMs - T0])).toEqual([
      [61_971, 63_797],
    ]);
  });

  // predicate-index 2026-10-01 (two readers of a channel's start / end),
  // closed 2026-10-24: one span per cast, its end kind, the measured lead
  it("an aura written up to the aura-before-cast lag ahead of the success pairs (the public testlogs: 30 of 77 were 2–13 ms ahead)", () => {
    const spans = channelSpans(
      evoker({
        casts: [{ spellId: DISINTEGRATE, ms: 61_971 }],
        auras: [
          selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 61_958),
          selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 63_797),
        ],
      }),
    );
    expect(spans.map((s) => [s.startMs - T0, s.endMs - T0, s.endedBy])).toEqual(
      [[61_958, 63_797, "removed"]],
    );
  });
  it("a re-cast mid-channel (its SUCCESS + the aura's REFRESH) ends the first span and opens its own", () => {
    const spans = channelSpans(
      evoker({
        casts: [
          { spellId: DISINTEGRATE, ms: 10_000 },
          { spellId: DISINTEGRATE, ms: 11_400 },
        ],
        auras: [
          selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 10_000),
          selfAura(LogEvent.SPELL_AURA_REFRESH, DISINTEGRATE, 11_400),
          selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 12_009),
        ],
      }),
    );
    expect(spans.map((s) => [s.castMs - T0, s.endMs - T0, s.endedBy])).toEqual([
      [10_000, 11_400, "recast"],
      [11_400, 12_009, "removed"],
    ]);
  });
  it("D1 (user 2026-10-24): a channel whose REMOVED was lost ends at its official length, not at the next cast's take-over", () => {
    const spans = channelSpans(
      evoker({
        casts: [
          { spellId: DISINTEGRATE, ms: 10_000 },
          { spellId: DISINTEGRATE, ms: 40_000 },
        ],
        auras: [
          selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 10_000),
          // no REMOVED: the next cast's APPLIED 30 s later closes it
          selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 40_000),
          selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 42_000),
        ],
      }),
    );
    const first = spans[0]!;
    expect(first.endedBy).toBe("recast");
    // Disintegrate's DB2 channel is 3 s — far short of the 30 s gap
    expect(first.endMs - first.startMs).toBeLessThanOrEqual(4_000);
    expect(spans[1]!.endMs - T0).toBe(42_000);
  });
  it("a REFRESH no cast started is the running channel's own row", () => {
    const spans = channelSpans(
      evoker({
        casts: [{ spellId: DISINTEGRATE, ms: 10_000 }],
        auras: [
          selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 10_000),
          selfAura(LogEvent.SPELL_AURA_REFRESH, DISINTEGRATE, 11_000),
          selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 13_000),
        ],
      }),
    );
    expect(spans.map((s) => [s.endMs - T0, s.endedBy])).toEqual([
      [13_000, "removed"],
    ]);
  });

  it("an instant self-buff outside the channelled list is ignored", () => {
    const spans = channelSpans(
      evoker({
        casts: [{ spellId: CHRONO_FLAMES, ms: 10_000 }],
        auras: [
          selfAura(LogEvent.SPELL_AURA_APPLIED, CHRONO_FLAMES, 10_000),
          selfAura(LogEvent.SPELL_AURA_REMOVED, CHRONO_FLAMES, 18_000),
        ],
      }),
    );
    expect(spans).toEqual([]);
  });
});

describe("occupancyWithin counts empowered holds and channels", () => {
  const selfAura = (ev: LogEvent, spellId: string, ms: number) =>
    makeAuraEvent(ev, spellId, T0 + ms, "player-1", "player-1", "BUFF");
  const owner = () =>
    evoker({
      bars: [
        { spellId: CHRONO_FLAMES, ms: 53_404 },
        { spellId: CHRONO_FLAMES, ms: 59_556 },
      ],
      casts: [
        { spellId: DREAM_BREATH, ms: 49_840 },
        { spellId: CHRONO_FLAMES, ms: 54_140 },
        { spellId: FIRE_BREATH, ms: 54_311 },
        { spellId: CHRONO_FLAMES, ms: 60_297 },
        { spellId: DISINTEGRATE, ms: 61_971 },
      ],
      starts: [emp(DREAM_BREATH, 49_839), emp(FIRE_BREATH, 54_310)],
      ends: [emp(DREAM_BREATH, 50_386, 1), emp(FIRE_BREATH, 54_858, 1)],
      auras: [
        selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 61_971),
        selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 63_797),
      ],
    });

  it("539fef93's window: 1.477 s of bars + 0.547 + 0.548 of breaths + 1.079 of Disintegrate (clipped) = 3.651 s", () => {
    const occ = occupancyWithin(owner(), new Set(), T0 + 47_052, T0 + 63_050)!;
    expect(occ.occupiedMs).toBe(736 + 741 + 547 + 548 + 1_079);
    // English names (F-C17), whatever the log's locale wrote.
    expect(occ.spellNames).toEqual([
      "Dream Breath",
      "Chrono Flames",
      "Fire Breath",
      "Chrono Flames",
      "Disintegrate",
    ]);
    expect(occ.kinds.sort()).toEqual(["channel", "empower", "hardcast"]);
    expect(occ.startedBeforeWindow).toBe(false);
  });

  it("a hold already running when the window opens is a pre-commitment", () => {
    const occ = occupancyWithin(owner(), new Set(), T0 + 50_000, T0 + 51_000)!;
    expect(occ.occupiedMs).toBe(386);
    expect(occ.startedBeforeWindow).toBe(true);
  });

  it("an interrupted hold counts up to the interrupt", () => {
    const u = evoker({
      starts: [emp(DREAM_BREATH, 34_102)],
      interrupts: [emp(DREAM_BREATH, 34_519, 1)],
      casts: [{ spellId: DREAM_BREATH, ms: 34_103 }],
    });
    expect(
      occupancyWithin(u, new Set(), T0 + 30_000, T0 + 40_000)!.occupiedMs,
    ).toBe(417);
  });

  it("a unit with no bars at all is still read for holds and channels", () => {
    const u = evoker({
      starts: [emp(FIRE_BREATH, 1_000)],
      ends: [emp(FIRE_BREATH, 1_500, 1)],
    });
    expect(occupancyWithin(u, new Set(), T0, T0 + 10_000)!.occupiedMs).toBe(
      500,
    );
  });

  it("an enemy CC ends the commitment: a hold is cut where the cannot-cast interval starts", () => {
    // Fire Breath held 1.000 → 3.000; Hammer of Justice lands at 1.800.
    const u = evoker({
      starts: [emp(FIRE_BREATH, 1_000)],
      ends: [emp(FIRE_BREATH, 3_000, 3)],
      auras: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          HAMMER_OF_JUSTICE,
          T0 + 1_800,
          "enemy-1",
          "player-1",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          HAMMER_OF_JUSTICE,
          T0 + 4_800,
          "enemy-1",
          "player-1",
        ),
      ],
    });
    expect(occupancyWithin(u, new Set(), T0, T0 + 10_000)!.occupiedMs).toBe(
      2_000,
    );
    expect(
      occupancyWithin(u, new Set(["enemy-1"]), T0, T0 + 10_000)!.occupiedMs,
    ).toBe(800);
  });

  it("overlapping commitments are unioned, never summed", () => {
    // A bar 1.000 → 3.000 and a channel 2.000 → 4.000: 3 s, not 4.
    const u = evoker({
      bars: [{ spellId: CHRONO_FLAMES, ms: 1_000 }],
      casts: [
        { spellId: DISINTEGRATE, ms: 2_000 },
        { spellId: CHRONO_FLAMES, ms: 3_000 },
      ],
      auras: [
        selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 2_000),
        selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 4_000),
      ],
    });
    const occ = occupancyWithin(u, new Set(), T0, T0 + 10_000)!;
    expect(occ.occupiedMs).toBe(3_000);
    expect(occ.spellNames).toEqual(["Chrono Flames", "Disintegrate"]);
  });

  it("an empower is one entry, its hold, whatever DB2's channel bits say (fact8 D4)", () => {
    expect(CHANNELED_SPELL_IDS.has(ETERNITY_SURGE)).toBe(false);
    const u = evoker({
      starts: [emp(ETERNITY_SURGE, 1_000)],
      ends: [emp(ETERNITY_SURGE, 2_500, 2)],
      casts: [{ spellId: ETERNITY_SURGE, ms: 1_001 }],
      auras: [
        selfAura(LogEvent.SPELL_AURA_APPLIED, ETERNITY_SURGE, 1_000),
        selfAura(LogEvent.SPELL_AURA_REMOVED, ETERNITY_SURGE, 2_500),
      ],
    });
    const occ = occupancyWithin(u, new Set(), T0, T0 + 10_000)!;
    expect(occ.occupiedMs).toBe(1_500);
    expect(occ.spellNames).toEqual(["Eternity Surge"]);
    expect(occ.kinds).toEqual(["empower"]);
  });

  it("a channel that follows its own cast bar extends the bar instead of listing the spell twice", () => {
    // Bar 1.000 → success 2.500, then the channel's aura to 6.000.
    const u = evoker({
      bars: [{ spellId: DISINTEGRATE, ms: 1_000 }],
      casts: [{ spellId: DISINTEGRATE, ms: 2_500 }],
      auras: [
        selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 2_500),
        selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 6_000),
      ],
    });
    const occ = occupancyWithin(u, new Set(), T0, T0 + 10_000)!;
    expect(occ.occupiedMs).toBe(5_000);
    expect(occ.spellNames).toEqual(["Disintegrate"]);
    expect(occ.kinds).toEqual(["hardcast"]);
  });

  it("a bar takes one channel: a second same-spell channel right after it is its own press", () => {
    // Bar 1.000 → success 2.500, channel to 5.500, then a second channel
    // 5.550 → 8.500 (within CHANNEL_AURA_LAG_MS of the first one's end).
    const u = evoker({
      bars: [{ spellId: DISINTEGRATE, ms: 1_000 }],
      casts: [
        { spellId: DISINTEGRATE, ms: 2_500 },
        { spellId: DISINTEGRATE, ms: 5_550 },
      ],
      auras: [
        selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 2_500),
        selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 5_500),
        selfAura(LogEvent.SPELL_AURA_APPLIED, DISINTEGRATE, 5_550),
        selfAura(LogEvent.SPELL_AURA_REMOVED, DISINTEGRATE, 8_500),
      ],
    });
    const occ = occupancyWithin(u, new Set(), T0, T0 + 10_000)!;
    expect(occ.occupiedMs).toBe(7_450);
    expect(occ.spellNames).toEqual(["Disintegrate", "Disintegrate"]);
    expect(occ.kinds).toEqual(["hardcast", "channel"]);
  });

  it("without empowerStarts no hold is counted — bars and channels still are", () => {
    const u = evoker({
      bars: [{ spellId: CHRONO_FLAMES, ms: 53_404 }],
      casts: [{ spellId: CHRONO_FLAMES, ms: 54_140 }],
      ends: [emp(DREAM_BREATH, 50_386, 1)],
    });
    expect(
      occupancyWithin(u, new Set(), T0 + 47_052, T0 + 63_050)!.occupiedMs,
    ).toBe(736);
  });
});
