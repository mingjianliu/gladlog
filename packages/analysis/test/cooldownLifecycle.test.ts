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
  reviewCooldown,
} from "../src/utils/cooldownLifecycle";
import { unitCooldownEntry } from "../src/utils/cooldowns";
import { makeReplayCooldown } from "../src/utils/replayCooldown";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const start = Date.UTC(2026, 11, 13);
const sprint = "2983";
const adrenalineRush = "13750";
const sprintLine =
  "0:10  [YOU] [PRESS]   Sprint (lasts 12s, 60s cd, back 0:59)";
const rushLine =
  "      [RES] rdy:Δ -Adrenaline Rush  cd:Adrenaline Rush(64–180s)  focus:1";
const playerId = "Player-owner";

beforeAll(async () => {
  await ensureAnalysisData();
});

function cast(id: string, seconds: number, source = playerId) {
  return makeSpellCastEvent(id, start + seconds * 1000, source, source, source);
}

function fixture(
  events: ReturnType<typeof cast>[],
  text: string,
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
  return { combat, friends: [unit], enemies: [], owner: unit, text };
}

describe("cooldown lifecycle experiment", () => {
  it("substitutes a witnessed next press for a contradicted exact return", () => {
    const input = fixture([cast(sprint, 10.4), cast(sprint, 35.1)], sprintLine);
    const result = reviewCooldown(input);
    expect(result.text).toContain(
      "return time unverified — next observed press 0:35",
    );
    expect(result.text).toContain("lasts 12s, 60s cd");
    expect(result.evidence).toEqual([
      expect.objectContaining({
        surface: "press",
        action: "rewritten",
        press: expect.objectContaining({ timestampMs: start + 10_400 }),
        nextPress: expect.objectContaining({ timestampMs: start + 35_100 }),
        before: sprintLine,
        after: result.text,
      }),
    ]);
  });

  it("renders a witnessed recast from PRESS facts and restores the old number when combat is omitted", () => {
    const { owner, friends, combat } = fixture(
      [cast(sprint, 10.4), cast(sprint, 35.1)],
      "",
    );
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

  it("renders a witnessed recast directly from RES facts", () => {
    const { owner, combat } = fixture(
      [cast(adrenalineRush, 25.4), cast(adrenalineRush, 82.1)],
      "",
    );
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

  it("changes the contradicted cooldown entry within a full RES row", () => {
    const text = "0:25  [YOU] [CD] Adrenaline Rush\n" + rushLine;
    const result = reviewCooldown(
      fixture([cast(adrenalineRush, 25.4), cast(adrenalineRush, 82.1)], text),
    );
    expect(result.text).toContain(
      "cd:Adrenaline Rush(return time unverified — next observed press 1:22)  focus:1",
    );
    expect(result.evidence[0]).toMatchObject({
      surface: "res",
      rowSecond: 25,
      printedEarliestSecond: 89,
    });
  });

  it("suppresses changes when the next row is another unit's or after round end", () => {
    const input = fixture(
      [
        cast(sprint, 10.4),
        cast(sprint, 30, "Player-other"),
        cast(sprint, 35.1),
      ],
      sprintLine,
      { endTime: start + 33_000 },
    );
    expect(reviewCooldown(input)).toEqual({ text: sprintLine, evidence: [] });
  });

  it("reports a delayed batch with unknown timing", () => {
    const timestamp = (s: number) =>
      new Date(start + s * 1000).toISOString().slice(11, 23);
    const rawLines = [
      11,
      ...Array.from({ length: 101 }, (_, i) => 35 + i / 2000),
    ].map((s) => `12/13/2026 ${timestamp(s)}+0  SPELL_CAST_SUCCESS,`);
    const result = reviewCooldown(
      fixture([cast(sprint, 10.4), cast(sprint, 35.1)], sprintLine, {
        rawLines,
      }),
    );
    expect(result.text).toBe(sprintLine);
    expect(result.evidence[0]).toMatchObject({
      reason: "log-gap-followed-by-batch",
      action: "uncertain",
      timingGap: { beforeMs: start + 11_000, resumedMs: start + 35_000 },
    });
  });

  it("exposes a future cast only when queried at that witnessed instant", () => {
    const input = fixture([cast(sprint, 10.4), cast(sprint, 35.1)], sprintLine);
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
    const input = fixture([cast(adrenalineRush, 10), cast("1277933", 40)], "");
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
    const before = fixture([initial, failed], "");
    const after = fixture([initial, failed, later], "");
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
});
