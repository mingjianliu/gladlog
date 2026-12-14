import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import {
  makeSpellCastEvent,
  makeUnit,
} from "@gladlog/analysis/test/ported/testHelpers";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { reviewCooldown } from "../scripts/roundState/cooldownReview";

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

describe("historical cooldown text review", () => {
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

  it("detects an upload burst straddling two fixed 100 ms buckets", () => {
    const timestamps = [
      11_000,
      35_000,
      ...Array.from(
        { length: 110 },
        (_, index) => 35_090 + Math.floor(index / 2),
      ),
    ];
    const rawLines = timestamps.map(
      (ms) =>
        `12/13/2026 ${new Date(start + ms).toISOString().slice(11, 23)}+0  SPELL_CAST_SUCCESS,`,
    );
    const input = fixture(
      [cast(sprint, 10.4), cast(sprint, 35.12)],
      sprintLine,
      { rawLines },
    );
    expect(reviewCooldown(input)).toMatchObject({
      text: sprintLine,
      evidence: [{ reason: "log-gap-followed-by-batch", action: "uncertain" }],
    });
  });
});
