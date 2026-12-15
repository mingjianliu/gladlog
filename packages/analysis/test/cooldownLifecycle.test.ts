import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { buildResourceSnapshot } from "../src/context/resourceSnapshot";
import { emitOffListPressEntries } from "../src/context/timelineSections/offListPress";
import { ensureAnalysisData } from "../src/data/ensure";
import items from "../src/data/trinketItemIds.json";
import { earlierObservedCooldownPress } from "../src/utils/cooldownLifecycle";
import { unitCooldownEntry, unitCooldownExactAt } from "../src/utils/cooldowns";
import { makeReplayCooldown } from "../src/utils/replayCooldown";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 13);
const sprint = "2983";
const adrenalineRush = "13750";
const playerId = "Player-owner";

beforeAll(async () => {
  await ensureAnalysisData();
});

function cast(id: string, seconds: number, source = playerId) {
  return makeSpellCastEvent(id, start + seconds * 1000, source, source, source);
}

function fixture(
  events: ReturnType<typeof cast>[],
  overrides: Partial<AtomicArenaCombat> = {},
) {
  const unit = makeUnit(playerId, {
    name: "Owner-Time",
    spec: CombatUnitSpec.Rogue_Outlaw,
    class: CombatUnitClass.Rogue,
    spellCastEvents: events,
  });
  const combat = {
    startTime: start,
    endTime: start + 180_000,
    units: { [unit.id]: unit },
    startInfo: {},
    rawLines: [],
    ...overrides,
  } as AtomicArenaCombat;
  return { combat, friends: [unit], enemies: [], owner: unit };
}

describe("cooldown lifecycle", () => {
  it("renders a witnessed recast from PRESS facts and restores the old number when combat is omitted", () => {
    const { owner, friends, combat } = fixture([
      cast(sprint, 10.4),
      cast(sprint, 35.1),
    ]);
    const lines: string[] = [];
    const context: Parameters<typeof emitOffListPressEntries>[0] = {
      owner,
      friends,
      pid: () => "1(ORogue)",
      enemyPid: () => "",
      addEntry: (_at, ...entries) => {
        lines.push(...entries.filter((entry) => typeof entry === "string"));
        return true;
      },
      entries: [],
      presses: [
        {
          unit: owner,
          spellId: sprint,
          timeSeconds: 10.4,
          cooldownSeconds: 60,
          charges: 1,
          readyAgainAtSeconds: 59,
        },
      ],
    };
    emitOffListPressEntries(context);
    emitOffListPressEntries({ ...context, combat });
    expect(lines[0]).toContain("back 0:59");
    expect(lines[1]).toContain(
      "return time unverified — next observed press 0:35",
    );
  });

  it("preserves the duration, cooldown and return beside an incidental disarm witness", () => {
    const { owner, friends, combat } = fixture([cast(sprint, 85.3)]);
    const lines = [
      "1:25  [DISARM]   1(ORogue) ← Sticky Tar Bomb (by 5(SHunter)) | 4s | Sprint successfully cast at 1:25 during this disarm",
    ];
    emitOffListPressEntries({
      owner,
      friends,
      combat,
      pid: () => "1(ORogue)",
      enemyPid: () => "",
      entries: [{ timeSeconds: 85.2, lines: [...lines] }],
      addEntry: (_at, ...entries) => {
        lines.push(...entries.filter((entry) => typeof entry === "string"));
        return true;
      },
      presses: [
        {
          unit: owner,
          spellId: sprint,
          timeSeconds: 85.3,
          durationSeconds: 12,
          cooldownSeconds: 60,
          charges: 1,
          readyAgainAtSeconds: 145.3,
        },
      ],
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Sprint successfully cast at 1:25");
    expect(lines[1]).toBe(
      "1:25  [YOU] [PRESS]   Sprint (lasts 12s, 60s cd, back 2:25)",
    );
  });

  it("renders a witnessed recast directly from RES facts", () => {
    const { owner, combat } = fixture([
      cast(adrenalineRush, 25.4),
      cast(adrenalineRush, 82.1),
    ]);
    const entry = unitCooldownEntry(owner, combat, adrenalineRush)!;
    const context = {
      timeSeconds: 25,
      ownerCDs: [
        { ...entry, cooldownSeconds: 90, earliestCooldownSeconds: undefined },
      ],
      ownerName: owner.name,
      ownerSpec: "Outlaw Rogue",
      teammateCDs: [],
      ccTrinketSummaries: [],
      enemyCDTimeline: {
        players: [],
        burstWindows: [],
        alignedBurstWindows: [],
      } as never,
      ownerUnit: owner,
      matchStartMs: combat.startTime,
      allUnits: [owner],
    };
    expect(buildResourceSnapshot(context)).toMatch(/Adrenaline Rush\(\d+s\)/);
    expect(buildResourceSnapshot({ ...context, combat })).toContain(
      "Adrenaline Rush(return time unverified — next observed press 1:22)",
    );
  });

  it("withholds an exact return correction after a delayed upload", () => {
    const instants = [
      11_000,
      35_000,
      ...Array.from({ length: 120 }, (_, i) => 35_090 + Math.floor(i / 2)),
    ];
    const rawLines = instants.map(
      (ms) =>
        `12/13/2026 ${new Date(start + ms).toISOString().slice(11, 23)}+0  SPELL_CAST_SUCCESS,`,
    );
    const { combat, owner } = fixture(
      [cast(sprint, 10.4), cast(sprint, 35.12)],
      { rawLines },
    );
    const entry = unitCooldownEntry(owner, combat, sprint);
    expect(
      earlierObservedCooldownPress(combat, owner, entry, 10, 59, true),
    ).toBeUndefined();
  });

  it("exposes a future cast only when queried at that witnessed instant", () => {
    const { owner, combat } = fixture([
      cast(adrenalineRush, 10.4),
      cast(adrenalineRush, 85.1),
    ]);
    const replay = makeReplayCooldown(combat, owner);
    const read = (ms: number) =>
      replay(start + ms, "live").find((spell) => spell.id === adrenalineRush);
    expect(read(5000)?.pressMs ?? null).toBeNull();
    expect(read(20000)).toMatchObject({
      pressMs: start + 10400,
      nextPressMs: null,
    });
    expect(read(85099)?.pressMs).toBe(start + 10400);
    expect(read(85100)?.pressMs).toBe(start + 85100);
  });

  it("uses an observed named reset only when its success has happened", () => {
    const input = fixture([cast(adrenalineRush, 10), cast("1277933", 40)]);
    const read = makeReplayCooldown(input.combat, input.owner);
    const rush = (at: number) =>
      read(start + at * 1000, "live").find(
        (spell) => spell.id === adrenalineRush,
      );
    expect(rush(39)?.state).not.toBe("ready-modeled");
    expect(rush(40)).toMatchObject({
      state: "ready-modeled",
      pressMs: start + 10_000,
      basis: `observed reset at ${start + 40_000} ms`,
    });
  });

  it("does not use a later trinket press to change live readiness", () => {
    const initial = cast("336126", 10);
    const later = cast("336126", 40);
    const failed = cast("336126", 18);
    failed.logLine.event = LogEvent.SPELL_CAST_FAILED;
    const before = fixture([initial, failed]);
    const after = fixture([initial, failed, later]);
    const read = (input: typeof before, mode: "live" | "review") =>
      makeReplayCooldown(input.combat, input.owner)(start + 20_000, mode).find(
        (spell) => spell.id === "336126",
      );
    expect(read(before, "live")).toEqual(read(after, "live"));
    expect(read(after, "live")).toMatchObject({
      state: "on-cooldown-modeled",
      pressMs: start + 10_000,
    });
    expect(read(after, "review")).toMatchObject({
      state: "unknown",
      pressMs: start + 10_000,
      readyMs: null,
    });
  });

  it("treats Ironbark 69.990 seconds apart as inside shared return slack without consuming the upcoming cast", () => {
    const ironbark = "102342";
    const first = cast(ironbark, 10);
    const second = cast(ironbark, 79.99);
    const setup = (rows: (typeof first)[]) => {
      const owner = makeUnit(playerId, {
        class: CombatUnitClass.Druid,
        spec: CombatUnitSpec.Druid_Restoration,
        info: { talents: [{ id1: 82081, id2: 103139, count: 1 }] },
        spellCastEvents: rows,
      });
      const { combat } = fixture([], { units: { [owner.id]: owner } });
      const read = makeReplayCooldown(combat, owner);
      return (ms: number, mode: "live" | "review") =>
        read(start + ms, mode).find((s) => s.id === ironbark);
    };
    const read = setup([first, second]);
    expect(read(79_499, "review")).toMatchObject({
      state: "on-cooldown-modeled",
      readyMs: start + 80_000,
    });
    for (const mode of ["live", "review"] as const) {
      expect(read(79_989, mode)).toMatchObject({
        state: "ready-modeled",
        pressMs: start + 10_000,
        readyMs: start + 80_000,
        returnWithinSlack: true,
      });
      expect(read(79_990, mode)).toMatchObject({
        state: "on-cooldown-modeled",
        pressMs: start + 79_990,
        readyMs: start + 149_990,
        returnWithinSlack: false,
      });
    }
    expect(read(79_989, "live")).toEqual(setup([first])(79_989, "live"));
    expect(read(79_989, "review")?.nextPressMs).toBe(start + 79_990);
  });
});

describe("replay press identity and clock boundaries", () => {
  const pi = "10060";
  const mate = makeUnit("Player-mate");
  function priest(
    spellCastEvents: ReturnType<typeof cast>[],
    auraEvents: ReturnType<typeof makeAuraEvent>[] = [],
    samples: number[] = [],
    twins = false,
    allyAuras: ReturnType<typeof makeAuraEvent>[] = [],
  ) {
    const owner = makeUnit(playerId, {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Discipline,
      ...(twins && {
        info: { talents: [{ id1: 108731, id2: 134284, count: 1 }] },
      }),
      spellCastEvents,
      auraEvents,
      advancedActions: samples.map((ms, lineIndex) => {
        const sample = makeAdvancedAction(start + ms, 2, 3);
        sample.logLine.lineIndex = lineIndex;
        return sample;
      }),
    });
    const { combat } = fixture([], {
      units: {
        [owner.id]: owner,
        [mate.id]: makeUnit(mate.id, { auraEvents: allyAuras }),
      },
    });
    const read = makeReplayCooldown(combat, owner);
    return (at: number, mode: "live" | "review" = "live") =>
      read(start + at, mode).find((x) => x.id === pi);
  }
  const ally = () =>
    makeSpellCastEvent(pi, start + 10000, mate.id, "Mate", playerId);
  const buff = (src = playerId) =>
    makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      pi,
      start + 10184,
      src,
      playerId,
      "BUFF",
    );
  it("keeps both SUCCESS rows but spends only the ally press with its preceding self aura", () => {
    const a = ally(),
      b = buff(),
      self = cast(pi, 10.184);
    const read = priest([a, self], [b]);
    for (const mode of ["live", "review"] as const) {
      expect(read(10184, mode)).toMatchObject({
        pressMs: start + 10000,
        readyMs: start + 130000,
      });
      expect(read(10183, mode)?.nextPressMs).toBeNull();
    }
    expect(read(10183)).toEqual(priest([a])(10183));
  });
  it("does not use a later row, another priest's buff, or a stale ally cast as proof", () => {
    const a = ally(),
      other = buff("enemy"),
      self = cast(pi, 10.184),
      late = buff();
    for (const evidence of [[], [other], [late]])
      expect(priest([a, self], evidence)(10184)?.pressMs).toBe(start + 10184);
    expect(priest([a, cast(pi, 12)], [late])(12000)?.pressMs).toBe(
      start + 12000,
    );
  });
  it("pairs delayed Twins only with both adjacent applications and the talent", () => {
    const first = ally();
    const applied = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      pi,
      start + 10001,
      playerId,
      mate.id,
      "BUFF",
    );
    const copy = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      pi,
      start + 18611,
      playerId,
      playerId,
      "BUFF",
    );
    const self = cast(pi, 18.611);
    first.logLine.lineIndex = 10;
    applied.logLine.lineIndex = 11;
    copy.logLine.lineIndex = 13;
    self.logLine.lineIndex = 14;
    const read = priest([first, self], [copy], [], true, [applied]);
    expect(read(18610)).toEqual(
      priest([first], [], [], true, [applied])(18610),
    );
    for (const mode of ["live", "review"] as const)
      expect(read(18611, mode)).toMatchObject({
        pressMs: start + 10000,
        readyMs: start + 130000,
      });
    const separate = start + 18611;
    expect(
      priest([first, self], [copy], [], false, [applied])(18611)?.pressMs,
    ).toBe(separate);
    expect(priest([first, self], [copy], [], true)(18611)?.pressMs).toBe(
      separate,
    );
    self.logLine.lineIndex++;
    expect(
      priest([first, self], [copy], [], true, [applied])(18611)?.pressMs,
    ).toBe(separate);
  });
  it.each([
    [24999, 10001, 11, 24999, LogEvent.SPELL_AURA_APPLIED, 10000],
    [25000, 10001, 11, 25000, LogEvent.SPELL_AURA_APPLIED, 25000],
    [130000, 10001, 11, 130000, LogEvent.SPELL_AURA_APPLIED, 130000],
    [18611, 10501, 11, 18611, LogEvent.SPELL_AURA_APPLIED, 18611],
    [18611, 10001, 12, 18611, LogEvent.SPELL_AURA_APPLIED, 18611],
    [18611, 10001, 11, 18610, LogEvent.SPELL_AURA_APPLIED, 18611],
    [18611, 10001, 11, 18611, LogEvent.SPELL_AURA_REFRESH, 18611],
  ] as const)(
    "checks delayed Twins at %i with ally %i line %i and copy %i %s",
    (at, allyAt, line, copyAt, event, expected) => {
      const first = ally();
      const applied = makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        pi,
        start + allyAt,
        playerId,
        mate.id,
        "BUFF",
      );
      const copy = makeAuraEvent(
        event,
        pi,
        start + copyAt,
        playerId,
        playerId,
        "BUFF",
      );
      const self = cast(pi, at / 1000);
      first.logLine.lineIndex = 10;
      applied.logLine.lineIndex = line;
      copy.logLine.lineIndex = 13;
      self.logLine.lineIndex = 14;
      const read = priest([first, self], [copy], [], true, [applied]);
      expect(read(at)?.pressMs).toBe(start + expected);
    },
  );
  it("never reports a spent charge at the rounded return millisecond", () => {
    const read = priest([cast(pi, 2.067)]);
    expect(read(121566)?.state).toBe("on-cooldown-modeled");
    expect(read(122066)).toMatchObject({
      state: "ready-modeled",
      returnWithinSlack: true,
    });
    expect(read(122067)).toMatchObject({
      state: "ready-modeled",
      returnWithinSlack: false,
    });
  });
  it("abstains only when the rollback can change the answer", () => {
    const first = cast(pi, 10);
    const jumps = [92695, 92703, 91068, 91091];
    const read = priest([first], [], jumps);
    expect(read(90000)).toEqual(priest([first])(90000));
    expect(read(125000)?.state).toBe("on-cooldown-modeled");
    expect(read(128751)).toMatchObject({
      state: "unknown",
      readyMs: null,
      basis: "log clock moved backwards during recharge",
    });
    expect(read(130000)?.state).toBe("ready-modeled");
    expect(
      priest([first], [], [92695, 92703, 91068, 92710])(128751)?.state,
    ).toBe("on-cooldown-modeled");
    expect(priest([cast(pi, 95)], [], jumps)(96000)?.state).toBe(
      "on-cooldown-modeled",
    );
  });
  it("keeps two hunter charges distinct across the observed clock rollback", () => {
    const spell = "264735";
    const presses = [cast(spell, 30.863), cast(spell, 54.06)];
    function hunter(samples: number[], includeThird = false) {
      const owner = makeUnit(playerId, {
        class: CombatUnitClass.Hunter,
        spec: CombatUnitSpec.Hunter_Marksmanship,
        info: { talents: [{ id1: 102406, id2: 126470, count: 1 }] },
        advancedActions: samples.map((t, lineIndex) => {
          const a = makeAdvancedAction(start + t, 12, 9);
          a.logLine.lineIndex = lineIndex;
          return a;
        }),
        spellCastEvents: includeThird
          ? [...presses, cast(spell, 119.614)]
          : presses,
      });
      const { combat } = fixture([], { units: { [owner.id]: owner } });
      const read = makeReplayCooldown(combat, owner);
      return (ms: number) =>
        read(start + ms, "live").find((x) => x.id === spell);
    }
    const samples = [92695, 92703, 91068, 91091];
    const read = hunter(samples);
    expect(read(30863)?.state).toBe("ready-modeled");
    expect(read(54060)).toMatchObject({
      state: "on-cooldown-modeled",
      readyMs: start + 120863,
    });
    expect(hunter([])(119613)?.state).toBe("on-cooldown-modeled");
    expect(read(119613)).toMatchObject({ state: "unknown", readyMs: null });
    expect(hunter(samples, true)(119613)).toEqual(read(119613));
    expect(hunter(samples, true)(119614)?.pressMs).toBe(start + 119614);
  });
});

describe("replay cooldown reductions", () => {
  function chastise(
    events: ReturnType<typeof cast>[],
    spec = CombatUnitSpec.Priest_Holy,
  ) {
    const u = makeUnit(playerId, {
      class: CombatUnitClass.Priest,
      spec,
      spellCastEvents: [cast("88625", 1), ...events],
    });
    const { combat } = fixture([], { units: { [playerId]: u } });
    const read = makeReplayCooldown(combat, u);
    return (sec: number) =>
      read(start + sec * 1000, "live").find((e) => e.id === "88625");
  }
  it("credits Smite only after its success, and does not infer readiness from a later Chastise", () => {
    const plain = chastise([]);
    const read = chastise([cast("585", 10), cast("88625", 65)]);
    expect(read(9)).toEqual(plain(9));
    expect(read(56.999)?.state).toBe("unknown");
    expect(read(57)?.state).toBe("ready-modeled");
    expect(read(58)?.state).toBe("ready-modeled");
    expect(plain(58)?.state).toBe("unknown");
    expect(read(65)?.state).toBe("unknown");
  });
  it("excludes another priest, pre-round casts and a failed cast", () => {
    const failed = cast("585", 15);
    failed.logLine.event = LogEvent.SPELL_CAST_FAILED;
    const read = chastise([
      cast("585", 10, "Player-other"),
      cast("585", -1),
      failed,
    ]);
    expect(read(58)).toEqual(chastise([])(58));
  });
});

describe("talent-gated replay credits", () => {
  function warrior(
    talents: { id1: number; id2: number; count: number }[],
    casts: ReturnType<typeof cast>[],
    auras: ReturnType<typeof makeAuraEvent>[] = [],
    advancedActions: ReturnType<typeof makeAdvancedAction>[] = [],
  ) {
    const u = makeUnit(playerId, {
      advancedActions,
      spec: CombatUnitSpec.Warrior_Arms,
      class: CombatUnitClass.Warrior,
      info: { talents },
      spellCastEvents: casts,
      auraEvents: auras,
    });
    const { combat } = fixture([], { units: { [playerId]: u } });
    return makeReplayCooldown(combat, u);
  }
  it("charges only actual, eligible rage costs to a holder's running timer", () => {
    const spend = (id: string, at: number) => ({
      ...cast(id, at),
      powerCosts: [{ type: 1, cost: 300 }],
    });
    const events = [
      spend("12294", 1),
      cast("167105", 5),
      spend("190456", 8),
      cast("1464", 9),
      spend("12294", 10),
      spend("1269383", 10),
    ];
    const read = warrior([{ id1: 108543, id2: 134032, count: 1 }], events);
    const plain = warrior([], events);
    const at = (f: typeof read, sec: number) =>
      f(start + sec * 1000, "live").find((e) => e.id === "167105");
    const ready = (at(plain, 6)!.readyMs! - start) / 1000;
    expect(ready).toBeGreaterThan(10);
    // 30 Rage at the maximum 33% discount plus 30 undiscounted.
    // Do not add the ordinary half-second tolerance or count the
    // pre-press cast, Ignore Pain, or a cast with no cost.
    expect(at(read, ready - 2.506)?.state).toBe("unknown");
    expect(at(read, ready - 2.505)?.state).toBe("ready-modeled");
    expect(at(read, ready - 1.5)?.state).toBe("ready-modeled");
    expect(at(plain, ready - 1.5)?.state).toBe("on-cooldown-modeled");
  });
  it("waits for an unambiguous full-cost drop before adding the rest of the Rage credit", () => {
    const spend = cast("12294", 48.7);
    spend.powerCosts = [{ type: 1, cost: 300 }];
    spend.logLine.lineIndex = 11;
    const sample = (line: number, ms: number, current: number, max = 1000) => {
      const row = makeAdvancedAction(start + ms, 0, 0);
      row.advancedActorId = playerId;
      row.logLine.lineIndex = line;
      row.advancedActorPowers = [{ type: 1, current, max }];
      return row;
    };
    const check = (
      post: ReturnType<typeof sample>,
      extra: ReturnType<typeof cast>[] = [],
    ) => {
      const read = warrior(
        [{ id1: 108543, id2: 134032, count: 1 }],
        [cast("167105", 5), spend, ...extra],
        [],
        [sample(11, 48700, 850), post],
      );
      return (ms: number) =>
        read(start + ms, "live").find((x) => x.id === "167105")?.state;
    };
    const confirmed = check(sample(15, 48800, 550));
    expect(confirmed(48799)).toBe("unknown");
    expect(confirmed(48800)).toBe("ready-modeled");
    expect(check(sample(15, 48800, 649))(48800)).toBe("unknown");
    expect(check(sample(15, 48800, 550, 950))(48800)).toBe("unknown");
    expect(check(sample(15, 48800, 550), [cast("1464", 48.75)])(48800)).toBe(
      "unknown",
    );
  });
  it("credits the paired Execute only after the proc removal, without borrowing a future Execute", () => {
    const aura = (id: string, sec: number, ev: LogEvent) =>
      makeAuraEvent(ev, id, start + sec * 1000, playerId, playerId, "BUFF");
    const rows = [
      aura("445584", 4, LogEvent.SPELL_AURA_APPLIED),
      aura("52437", 5, LogEvent.SPELL_AURA_APPLIED),
      aura("52437", 10, LogEvent.SPELL_AURA_REMOVED),
    ];
    const bladestorm = cast("446035", 1);
    const before = warrior(
      [{ id1: 94820, id2: 117417, count: 1 }],
      [bladestorm, cast("163201", 9.95)],
      rows,
    );
    const later = warrior(
      [{ id1: 94820, id2: 117417, count: 1 }],
      [bladestorm, cast("163201", 10.05)],
      rows,
    );
    const at = (f: typeof before, sec: number) =>
      f(start + sec * 1000, "live").find((e) => e.id === "446035");
    const plain = warrior([], [bladestorm]);
    const ready = (at(plain, 2)!.readyMs! - start) / 1000;
    expect(ready).toBeGreaterThan(15);
    expect(at(before, ready - 5)?.state).toBe("ready-modeled");
    expect(at(later, ready - 5)?.state).toBe("unknown");
  });
});

describe("live cooldown roster at the Feign Death evidence boundary", () => {
  function reader(times: number[], success = false) {
    const hunter = makeUnit(playerId, {
      spec: CombatUnitSpec.Hunter_Marksmanship,
      class: CombatUnitClass.Hunter,
      info: {
        pvpTalents: [],
        equipment: Array.from({ length: 16 }, (_, i) => ({
          id: i === 12 ? items.badgeItemIds[0]! : "0",
          ilvl: 0,
          enchants: [],
          bonuses: [],
          gems: [],
        })),
      },
      spellCastEvents: success ? [cast("5384", 2)] : [],
      unconsciousRecords: times.map((t, i) => ({
        timestamp: start + t,
        event: LogEvent.UNIT_DIED,
        parameters: [],
        lineIndex: i + 1,
      })),
    });
    const read = makeReplayCooldown(
      fixture([], {
        units: { [playerId]: hunter },
      }).combat,
      hunter,
    );
    return read;
  }

  function replay(times: number[]) {
    const read = reader(times);
    return (time: number, mode: "live" | "review" = "live") =>
      read(start + time, mode).find((cd) => cd.id === "5384");
  }

  it("preserves opening equipment before the first timestamp without exposing a later row", () => {
    const before = reader([3000])(start - 1, "live");
    expect(before.some((cd) => cd.name === "Gladiator's Badge")).toBe(true);
    expect(before.some((cd) => cd.id === "5384")).toBe(false);
  });

  it("keeps prior success metadata and list order independent of later unconscious rows", () => {
    // Synthetic forward-compatibility case: current logs do not normally
    // supply a SPELL_CAST_SUCCESS for this button.
    const prefix = reader([], true);
    const full = reader([3000], true);
    const expected = prefix(start + 2000, "live");
    expect(expected.find((cd) => cd.id === "5384")?.pressMs).toBe(start + 2000);
    expect(expected.some((cd) => cd.name === "Gladiator's Badge")).toBe(true);
    expect(full(start + 2000, "live")).toEqual(expected);
  });

  it("does not expose a later unconscious row to earlier live queries", () => {
    const without = replay([]);
    const withRow = replay([90000, 55016]);
    expect(without(55015)).toBeUndefined();
    expect(withRow(55015)).toEqual(without(55015));
    expect(withRow(55016)).toMatchObject({ state: "unknown", pressMs: null });
    expect(withRow(55017)).toEqual(withRow(55016));
    expect(withRow(0, "review")).toEqual(withRow(55016));
    expect(withRow(0)).toBeUndefined();
  });
  it("ignores unconscious rows from outside the round", () => {
    expect(replay([-5, 180001])(1000)).toEqual(replay([])(1000));
  });
});

describe("per-press defensive recovery in the live replay", () => {
  function spirit(saved: boolean, talented = true) {
    const priest = makeUnit(playerId, {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Holy,
      info: {
        talents: talented ? [{ id1: 82636, id2: 128315, count: 1 }] : [],
      },
      spellCastEvents: [
        makeSpellCastEvent("47788", start + 10000, "ally", "Ally", playerId),
      ],
      healOut: saved
        ? [{ spellId: "48153", timestamp: start + 17000, effectiveAmount: 100 }]
        : [],
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "47788",
          start + 11000,
          playerId,
          playerId,
          "BUFF",
        ),
      ],
    });
    const ally = makeUnit("ally", {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "47788",
          start + 18000,
          playerId,
          "ally",
          "BUFF",
        ),
      ],
    });
    const { combat } = fixture([], {
      units: { [playerId]: priest, ally },
      endTime: start + 210000,
    });
    const read = makeReplayCooldown(combat, priest);
    return (ms: number) =>
      read(start + ms, "live").find((r) => r.id === "47788");
  }
  it("does not project a future save or price Guardian Angel from a copied aura", () => {
    const normal = spirit(false),
      saved = spirit(true);
    expect(saved(16000)).toEqual(normal(16000));
    expect(normal(16000)).toMatchObject({
      state: "on-cooldown-modeled",
      readyMs: null,
    });
    expect(normal(70000)).toMatchObject({
      state: "on-cooldown-modeled",
      readyMs: start + 77000,
    });
    expect(normal(76500)?.state).toBe("ready-modeled");
    expect(saved(90000)).toMatchObject({
      state: "on-cooldown-modeled",
      readyMs: start + 190000,
    });
    expect(saved(190000)?.state).toBe("ready-modeled");
    expect(spirit(false, false)(90000)?.readyMs).toBe(start + 190000);
  });
  it.each([playerId, "ally"])(
    "charges Spellwarden cast on %s to the baseline shell",
    (target) => {
      const owner = makeUnit(playerId, {
        class: CombatUnitClass.DeathKnight,
        spec: CombatUnitSpec.DeathKnight_Unholy,
        info: { talents: [] },
        spellCastEvents: [
          makeSpellCastEvent("410358", start + 10000, target, target, playerId),
        ],
      });
      const { combat } = fixture([], {
        units: { [playerId]: owner, ally: makeUnit("ally", {}) },
      });
      const read = makeReplayCooldown(combat, owner);
      const shell = (ms: number) =>
        read(start + ms, "live").find((x) => x.id === "48707");
      expect(shell(9999)?.pressMs).toBeNull();
      expect(shell(11000)).toMatchObject({
        pressMs: start + 10000,
        state: "on-cooldown-modeled",
      });
      expect(shell(75000)?.state).toBe("ready-modeled");
    },
  );
});

describe("Evangelism and Power Word: Radiance charge history", () => {
  const spell = "194509";
  const paid = (seconds: number) => ({
    ...cast(spell, seconds),
    powerCosts: [{ type: 0, cost: 1500 }],
  });
  function priest(rows: ReturnType<typeof cast>[]) {
    const unit = makeUnit(playerId, {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Discipline,
      // Light's Promise (322115) adds the second charge.
      info: { talents: [{ id1: 82592, id2: 103721, count: 1 }] },
      spellCastEvents: rows,
    });
    const { combat } = fixture([], { units: { [playerId]: unit } });
    const read = makeReplayCooldown(combat, unit, (id) => id === spell);
    return {
      presses: unitCooldownEntry(unit, combat, spell)?.casts.map(
        (c) => c.timeSeconds,
      ),
      before: (s: number) =>
        unitCooldownExactAt(unit, combat, spell, s, { pressesBefore: true })
          ?.remainingS,
      at: (ms: number, mode: "live" | "review" = "live") =>
        read(start + ms, mode).find((x) => x.id === spell),
    };
  }

  it("restores the spare charge only once the delayed Evangelism is visible", () => {
    const rows = [paid(3), cast(spell, 6)];
    const full = priest([...rows, cast("472433", 6.05), paid(9)]);
    expect(full.presses).toEqual([3, 9]);
    expect(full.before(9)).toBe(0);
    expect(full.at(6050)).toMatchObject({
      pressMs: start + 3000,
      state: "ready-modeled",
    });
    expect(full.at(6049)).toEqual(priest(rows).at(6049));
    expect(full.at(6049)?.pressMs).toBe(start + 6000);
    expect(full.at(4000, "review")?.nextPressMs).toBe(start + 9000);
    expect(full.at(9000)?.state).not.toBe("ready-modeled");
  });

  it("keeps a real spend even when Evangelism is simultaneous", () => {
    const trigger = cast("472433", 6);
    const free = { ...cast(spell, 6), powerCosts: [{ type: 0, cost: 0 }] };
    for (const rows of [
      [trigger, paid(6)],
      [trigger, paid(6), free],
      [free, paid(6), trigger],
    ]) {
      const read = priest([paid(3), ...rows]);
      expect(read.presses).toEqual([3, 6]);
      expect(read.before(9)).toBeGreaterThan(0);
      expect(read.at(7000)?.pressMs).toBe(start + 6000);
    }
  });

  it("requires the same holder, target, successful trigger and round", () => {
    const failed = cast("472433", 6);
    failed.logLine.event = LogEvent.SPELL_CAST_FAILED;
    for (const trigger of [
      failed,
      cast("472433", 6, "other"),
      { ...cast("472433", 6), destUnitId: "other" },
    ]) {
      expect(priest([cast(spell, 6), trigger]).presses).toEqual([6]);
    }
    expect(
      priest([cast(spell, 179.99), cast("472433", 180.01)]).presses,
    ).toEqual([179.99]);
  });
});
