/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * User ruling R50 (2026-11-18, GitHub #223): in the kill-window span
 * machine an absorb shield — Anti-Magic Shell 48707 / 410358 — ends its
 * press's hold at its own REMOVED row; every other wall keeps D76's official
 * length (605: a Spellwarden shield REMOVED ~1 s after its press held
 * `defenseless` off for 5 s more).
 */
import {
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  computeOffensiveWindows,
  KW_HOLD_ENDS_AT_REMOVED_IDS,
  kwShieldPressRemovedS,
  kwTimedPressLengthS,
} from "../src/utils/offensiveWindows";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("kwShieldPressRemovedS", () => {
  const DK = { id: "dk", name: "EnemyDK" };
  const iv = (over: Record<string, unknown>) =>
    ({
      spellId: "48707",
      fromS: 10,
      toS: 11,
      inferredEnd: false,
      srcUnitId: "dk",
      srcUnitName: "EnemyDK",
      ...over,
    }) as any;
  it("the holder's own run nearest the press, at its logged end", () => {
    expect(kwShieldPressRemovedS("48707", DK, 10, [iv({})])).toBe(11);
    expect(
      kwShieldPressRemovedS("410358", DK, 10, [iv({ spellId: "410358" })]),
    ).toBe(11);
    expect(
      kwShieldPressRemovedS("48707", DK, 10, [
        iv({ fromS: 10.4, toS: 14 }),
        iv({ fromS: 10.01, toS: 10.9 }),
      ]),
    ).toBe(10.9);
    // REMOVED in the press's own millisecond: an earlier shield's (-3 #2)
    expect(
      kwShieldPressRemovedS("48707", DK, 10, [iv({ toS: 10 })]),
    ).toBeUndefined();
    expect(
      kwShieldPressRemovedS("48707", DK, 10, [
        iv({ fromS: 9.9, toS: 10 }),
        iv({ fromS: 10.2, toS: 11 }),
      ]),
    ).toBe(11);
  });
  it("a run that closed before the press is an earlier shield's (codex 85-claude-b-T350-1 #1)", () => {
    expect(
      kwShieldPressRemovedS("410358", DK, 1, [
        iv({ spellId: "410358", fromS: 0, toS: 0.2 }),
      ]),
    ).toBeUndefined();
    expect(
      kwShieldPressRemovedS("48707", DK, 10, [
        iv({ fromS: 9, toS: 9.2 }),
        iv({ fromS: 10, toS: 12.5 }),
      ]),
    ).toBe(12.5);
  });
  it("a run with no APPLIED to pair (inferred start) keeps the official hold (codex 85-claude-b-T350-3 #4)", () => {
    expect(
      kwShieldPressRemovedS("48707", DK, 10, [
        iv({ fromS: 11, toS: 16, inferredStart: true }),
      ]),
    ).toBeUndefined();
  });
  it("a run the builder closed on another caster's REMOVED keeps the official hold (-3 #3)", () => {
    const close = (src: string, srcName: string) => ({
      spellId: "48707",
      srcUnitId: src,
      srcUnitName: srcName,
      logLine: { event: "SPELL_AURA_REMOVED", timestamp: 15_700 },
    });
    const run = iv({ fromS: 10.2, toS: 15.7, toRow: { ms: 15_700 } });
    expect(
      kwShieldPressRemovedS(
        "48707",
        { ...DK, auraEvents: [close("ally", "AllyDK")] as any },
        10,
        [run],
      ),
    ).toBeUndefined();
    expect(
      kwShieldPressRemovedS(
        "48707",
        { ...DK, auraEvents: [close("dk", "EnemyDK")] as any },
        10,
        [run],
      ),
    ).toBe(15.7);
  });
  it("the holder's own run under another GUID of its name still counts (#3)", () => {
    expect(
      kwShieldPressRemovedS("48707", DK, 10, [iv({ srcUnitId: "dk-alias" })]),
    ).toBe(11);
  });
  it("nothing for another wall, an end never logged, another caster's copy, or a run away from the press", () => {
    expect(
      kwShieldPressRemovedS("48792", DK, 10, [iv({ spellId: "48792" })]),
    ).toBeUndefined();
    expect(
      kwShieldPressRemovedS("48707", DK, 10, [iv({ inferredEnd: true })]),
    ).toBeUndefined();
    expect(
      kwShieldPressRemovedS("48707", DK, 10, [
        iv({ srcUnitId: "other", srcUnitName: "OtherDK" }),
      ]),
    ).toBeUndefined();
    expect(
      kwShieldPressRemovedS("48707", DK, 10, [iv({ fromS: 20, toS: 21 })]),
    ).toBeUndefined();
  });
  it("the ruling's two ids only", () => {
    expect([...KW_HOLD_ENDS_AT_REMOVED_IDS].sort()).toEqual([
      "410358",
      "48707",
    ]);
  });
});

describe("computeOffensiveWindows — R50: a broken Anti-Magic Shell is down", () => {
  const AMS = "48707";
  const SPELLWARDEN_AMS = "410358";
  const ICEBOUND = "48792";
  const combat = { startTime: T0, endTime: at(60), units: {} } as never;
  const aura = (event: LogEvent, id: string, s: number) => ({
    ...makeAuraEvent(event, id, at(s), "dk", "dk", "BUFF"),
    srcUnitName: "EnemyDK",
  });
  const press = (id: string, s: number) =>
    makeSpellCastEvent(id, at(s), "dk", "EnemyDK", "dk", "EnemyDK");
  const dk = (id: string, removedAt?: number, appliedAt = 2) =>
    makeUnit("dk", {
      name: "EnemyDK",
      spec: CombatUnitSpec.DeathKnight_Unholy,
      reaction: CombatUnitReaction.Hostile,
      spellCastEvents: [press(id, 2)],
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, id, appliedAt),
        ...(removedAt === undefined
          ? []
          : [aura(LogEvent.SPELL_AURA_REMOVED, id, removedAt)]),
      ],
    });
  const firstFrom = (u: ReturnType<typeof dk>) =>
    computeOffensiveWindows([u] as never, [], combat)[0]?.fromSeconds;
  const official = (id: string) => kwTimedPressLengthS(dk(id), id, at(2))!;

  it.each([AMS, SPELLWARDEN_AMS])(
    "%s REMOVED 1 s after its press: the span opens at the REMOVED, not at press + official",
    (id) => {
      expect(official(id)).toBeGreaterThan(1.5);
      expect(firstFrom(dk(id, 3))).toBeCloseTo(3, 6);
    },
  );
  it("an aura applied 20 ms before the press: the own-save cut ends at the REMOVED too, not 20 ms past it (codex 85-claude-b-T350-1 #2)", () => {
    expect(firstFrom(dk(SPELLWARDEN_AMS, 2.99, 1.98))).toBeCloseTo(2.99, 6);
  });
  it("an aura applied 0.2 s after the press and REMOVED past press + official: the span opens at the REMOVED, not while the shield is up (codex 85-claude-b-T350-2 #1)", () => {
    const end = 2.2 + official(SPELLWARDEN_AMS);
    expect(firstFrom(dk(SPELLWARDEN_AMS, end, 2.2))).toBeCloseTo(end, 6);
  });
  it("the same shield with no REMOVED keeps the official hold", () => {
    expect(firstFrom(dk(AMS))).toBeCloseTo(2 + official(AMS), 6);
  });
  it("another wall REMOVED early keeps D76's official length (Icebound Fortitude)", () => {
    expect(firstFrom(dk(ICEBOUND, 3))).toBeCloseTo(2 + official(ICEBOUND), 6);
  });
});
