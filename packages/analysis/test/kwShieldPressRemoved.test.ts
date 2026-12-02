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
  kwShieldPressCloseS,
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

describe("kwShieldPressCloseS", () => {
  const NIL = "0000000000000000";
  const row = (
    event: LogEvent,
    s: number,
    src = "dk",
    name = src === "dk" ? "EnemyDK" : "Other",
    id = "410358",
  ) => ({
    ...makeAuraEvent(event, id, at(s), src, "dk", "BUFF"),
    srcUnitName: name,
  });
  const A = (s: number, src?: string, name?: string) =>
    row(LogEvent.SPELL_AURA_APPLIED, s, src, name);
  const F = (s: number, src?: string) =>
    row(LogEvent.SPELL_AURA_REFRESH, s, src);
  const R = (s: number, src?: string, name?: string) =>
    row(LogEvent.SPELL_AURA_REMOVED, s, src, name);
  const close = (rows: any[], pressS = 10, id = "410358") =>
    kwShieldPressCloseS(
      { id: "dk", name: "EnemyDK", auraEvents: rows } as any,
      id,
      at(pressS),
      T0,
    );
  it("the own run nearest the press, at its own REMOVED", () => {
    expect(close([A(10), R(11)])).toBe(11);
    expect(close([A(10.2), R(11)])).toBe(11);
  });
  it("no close of its own logged, no APPLIED to pair, another spell: undefined (the official hold)", () => {
    expect(close([A(10)])).toBeUndefined();
    expect(close([R(16)])).toBeUndefined(); // -3 #4: an inferred start
    expect(close([A(10), R(11)], 10, "48792")).toBeUndefined();
  });
  it("an earlier shield's run, closed before or in the press's millisecond, is not the press's (-1 #1, -3 #2)", () => {
    expect(close([A(9), R(9.2)])).toBeUndefined();
    expect(close([A(9.9), R(10), A(10.2), R(11)])).toBe(11);
  });
  it("a REMOVED and a re-APPLIED of one millisecond are two runs (-4 #1)", () => {
    expect(close([A(8), R(10), A(10), R(11)])).toBe(11);
  });
  it("an orphan REMOVED later does not hide the logged run (-4 #5)", () => {
    expect(close([A(10.2), R(11), R(15)])).toBe(11);
  });
  it("another caster's REMOVED never closes it (-3 #3, -4 #3, -4 #4)", () => {
    expect(close([A(10.2), R(15.7, "ally"), R(16.2)])).toBe(16.2);
    expect(close([A(10.2), R(16, "ally")])).toBeUndefined();
  });
  it("a source-less close: read when no other caster's run is open, passed over when one is (-4 #2, -4 #6, -3 #6)", () => {
    expect(close([A(10), R(11, NIL)])).toBe(11);
    expect(close([A(10), A(10.2, "ally"), R(11, NIL), R(13)])).toBe(13);
    expect(close([F(9, "ally"), A(10), R(11, NIL)])).toBeUndefined();
    expect(close([A(6, "ally"), R(7, NIL), A(10), R(11, NIL)])).toBe(11);
  });
  it("the holder's own run under another GUID of its name (-1 #3)", () => {
    expect(
      close([A(10, "dk-alias", "EnemyDK"), R(11, "dk-alias", "EnemyDK")]),
    ).toBe(11);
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
  it("only another caster's REMOVED: the official hold, not that end (codex 85-claude-b-T350-4 #4)", () => {
    const u = dk(SPELLWARDEN_AMS, undefined, 2.2);
    u.auraEvents.push({
      ...makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        SPELLWARDEN_AMS,
        at(2 + official(SPELLWARDEN_AMS) + 1),
        "ally",
        "dk",
        "BUFF",
      ),
      srcUnitName: "AllyDK",
    } as never);
    expect(firstFrom(u)).toBeCloseTo(2 + official(SPELLWARDEN_AMS), 6);
  });
  it("the same shield with no REMOVED keeps the official hold", () => {
    expect(firstFrom(dk(AMS))).toBeCloseTo(2 + official(AMS), 6);
  });
  it("another wall REMOVED early keeps D76's official length (Icebound Fortitude)", () => {
    expect(firstFrom(dk(ICEBOUND, 3))).toBeCloseTo(2 + official(ICEBOUND), 6);
  });
});
