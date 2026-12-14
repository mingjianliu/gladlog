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
import {
  cooldownEvidenceAt,
  earlierObservedCooldownPress,
} from "../src/utils/cooldownLifecycle";
import { unitCooldownEntry } from "../src/utils/cooldowns";
import { makeReplayCooldown } from "../src/utils/replayCooldown";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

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

describe("cooldown lifecycle experiment", () => {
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
    const input = fixture([cast(sprint, 10.4), cast(sprint, 35.1)]);
    const read = (seconds: number) =>
      cooldownEvidenceAt(
        input.owner,
        input.combat,
        sprint,
        start + seconds * 1000,
      );
    expect(read(5)).toEqual({
      state: "unknown",
      reason: "no-verified-history",
    });
    expect(read(20)).toMatchObject({
      state: "modeled",
      lastPress: { timestampMs: start + 10_400 },
    });
    expect(read(35.1)).toMatchObject({
      state: "observed-press",
      event: { timestampMs: start + 35_100 },
    });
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
