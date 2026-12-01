/**
 * Pipeline T370 (GH #143 item 2): a self-cleansing break (Stoneform 20594,
 * Fireblood 265221) ends a Magic / Poison silence by dispel type —
 * `breakPressEndedSilence`, read by the `[SILENCE]` tail and the racial's
 * `[TRINKET]` / `[ENEMY TRINKET]` `out of` clause.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { silenceEndedByBreakPress } from "../src/context/timelineSections/silence";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  breakPressEndedSilence,
  pressEndedSilence,
} from "../src/utils/ccTrinketAnalysis";

beforeAll(async () => {
  await ensureAnalysisData();
});

const FIREBLOOD = "265221";
const SILENCE = "15487"; // Magic, 4 s
const GARROTE_SILENCE = "1330"; // no dispel type
const T0 = 1_000_000;

describe("breakPressEndedSilence", () => {
  it("Fireblood 1 ms before a cut-short Magic silence's removal ended it (747e6472 r0 0:44)", () => {
    expect(
      breakPressEndedSilence(
        T0,
        T0 + 2460,
        { ts: T0 + 2459, spellId: FIREBLOOD },
        SILENCE,
      ),
    ).toBe(true);
  });
  it("a silence with no dispel type is not the press's", () => {
    expect(
      breakPressEndedSilence(
        T0,
        T0 + 1500,
        { ts: T0 + 1499, spellId: FIREBLOOD },
        GARROTE_SILENCE,
      ),
    ).toBe(false);
  });
  it("a silence that ran its official length ended on its own", () => {
    expect(
      breakPressEndedSilence(
        T0,
        T0 + 4000,
        { ts: T0 + 3999, spellId: FIREBLOOD },
        SILENCE,
      ),
    ).toBe(false);
  });
  it("a press well before the removal did not end it", () => {
    expect(
      breakPressEndedSilence(
        T0,
        T0 + 2460,
        { ts: T0 + 2000, spellId: FIREBLOOD },
        SILENCE,
      ),
    ).toBe(false);
  });
  it("a press before the silence landed did not end it", () => {
    expect(
      breakPressEndedSilence(
        T0,
        T0 + 5,
        { ts: T0 - 1, spellId: FIREBLOOD },
        SILENCE,
      ),
    ).toBe(false);
  });
});

/** codex 85-tk-L6-T370-1: the racial's `out of` clause reads the
 * `[SILENCE]` line's own end reading (`silenceEndReading`) */
const STONEFORM = "20594";
const aura = (event: LogEvent, atMs: number): any => ({
  spellId: SILENCE,
  spellName: "Silence",
  srcUnitId: "e1",
  srcUnitName: "e1",
  destUnitId: "f1",
  destUnitName: "f1",
  timestamp: atMs,
  logLine: { event, timestamp: atMs, parameters: [] },
  auraType: "DEBUFF",
});
const stoneformAt = (atMs: number): any => ({
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: atMs,
    parameters: [],
  },
  timestamp: atMs,
  spellId: STONEFORM,
  spellName: "Stoneform",
  srcUnitId: "f1",
  srcUnitName: "f1",
  destUnitId: "f1",
  destUnitName: "f1",
});
const holder = (over: Record<string, unknown>): any => ({
  id: "f1",
  name: "f1",
  spellCastEvents: [],
  auraEvents: [],
  actionIn: [],
  deathRecords: [],
  ...over,
});
const opts = {
  matchStartMs: T0,
  roundEndAtMs: T0 + 120_000,
  roster: [] as never[],
  trinketTimes: [] as number[],
};
const silencedAt20 = [
  aura(LogEvent.SPELL_AURA_APPLIED, T0 + 20_000),
  aura(LogEvent.SPELL_AURA_REMOVED, T0 + 22_000),
];
const pressAt = (ms: number) => ({ ts: ms, spellId: STONEFORM });

describe("silenceEndedByBreakPress — the [SILENCE] line's reading (codex 85-tk-L6-T370-1)", () => {
  it("a Stoneform in the removal's ms ended the silence (the positive control)", () => {
    const u = holder({
      auraEvents: silencedAt20,
      spellCastEvents: [stoneformAt(T0 + 21_999)],
    });
    expect(
      silenceEndedByBreakPress(u, new Set(["e1"]), pressAt(T0 + 21_999), opts)
        ?.spellId,
    ).toBe(SILENCE);
  });
  it("#1: a dispel the log names at the removal took it, not the racial", () => {
    const u = holder({
      auraEvents: silencedAt20,
      spellCastEvents: [stoneformAt(T0 + 21_999)],
      actionIn: [
        {
          logLine: {
            event: LogEvent.SPELL_DISPEL,
            timestamp: T0 + 22_000,
            parameters: [],
          },
          timestamp: T0 + 22_000,
          spellId: "527",
          spellName: "Purify",
          srcUnitId: "f2",
          srcUnitName: "f2",
          destUnitId: "f1",
          extraSpellId: SILENCE,
        },
      ],
    });
    expect(
      silenceEndedByBreakPress(u, new Set(["e1"]), pressAt(T0 + 21_999), opts),
    ).toBeUndefined();
  });
  it("#4: removed in the holder's death, the death reading stays", () => {
    const u = holder({
      auraEvents: silencedAt20,
      spellCastEvents: [stoneformAt(T0 + 21_999)],
      deathRecords: [{ timestamp: T0 + 22_030 }],
    });
    expect(
      silenceEndedByBreakPress(u, new Set(["e1"]), pressAt(T0 + 21_999), opts),
    ).toBeUndefined();
  });
  it("#3: a silence with no logged REMOVED gives the racial nothing to have ended", () => {
    const u = holder({
      // an Oppressing Roar on it at the landing: 5.2 s, while the
      // interval with no REMOVED ends at the table's 4 s
      auraEvents: [
        {
          ...aura(LogEvent.SPELL_AURA_APPLIED, T0 + 19_000),
          spellId: "372048",
          spellName: "Oppressing Roar",
          srcUnitId: "e2",
        },
        aura(LogEvent.SPELL_AURA_APPLIED, T0 + 20_000),
      ],
      spellCastEvents: [stoneformAt(T0 + 23_999)],
    });
    expect(
      silenceEndedByBreakPress(u, new Set(["e1"]), pressAt(T0 + 23_999), opts),
    ).toBeUndefined();
  });
});

describe("silenceEndedByBreakPress — codex 85-tk-L6-T370-2", () => {
  it("#1: another unit's BROKEN_SPELL closed it — the racial a ms later ended nothing", () => {
    const u = holder({
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, T0 + 20_000),
        {
          ...aura(LogEvent.SPELL_AURA_BROKEN_SPELL, T0 + 21_000),
          srcUnitId: "e2",
        },
      ],
      spellCastEvents: [stoneformAt(T0 + 21_001)],
    });
    expect(
      silenceEndedByBreakPress(u, new Set(["e1"]), pressAt(T0 + 21_001), opts),
    ).toBeUndefined();
  });
  it("a REMOVED written by another attacker still closes it (codex 85-tk-L6-T370-3)", () => {
    const u = holder({
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, T0 + 20_000),
        { ...aura(LogEvent.SPELL_AURA_REMOVED, T0 + 22_000), srcUnitId: "e2" },
      ],
      spellCastEvents: [stoneformAt(T0 + 21_999)],
    });
    expect(
      silenceEndedByBreakPress(
        u,
        new Set(["e1", "e2"]),
        pressAt(T0 + 21_999),
        opts,
      ),
    ).toBeDefined();
  });
  it("#2: only the very press — a neighbouring row 1 ms later is not it", () => {
    const u = holder({
      auraEvents: silencedAt20,
      spellCastEvents: [stoneformAt(T0 + 21_999)],
    });
    expect(
      silenceEndedByBreakPress(u, new Set(["e1"]), pressAt(T0 + 22_000), opts),
    ).toBeUndefined();
  });
});

describe("breakPressEndedSilence — DR included (codex 85-tk-L6-T370-1 #2)", () => {
  it("a second Silence on 50 % that ran its 2 s ran out; the racial after it broke nothing", () => {
    const u = holder({
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, T0 + 10_000),
        aura(LogEvent.SPELL_AURA_REMOVED, T0 + 14_000),
        aura(LogEvent.SPELL_AURA_APPLIED, T0 + 16_000),
        aura(LogEvent.SPELL_AURA_REMOVED, T0 + 18_000),
      ],
    });
    const press = pressAt(T0 + 17_999);
    // with no holder there is no DR history: the undiminished 4 s reads it
    // cut short — the reading this fix replaces
    expect(
      breakPressEndedSilence(T0 + 16_000, T0 + 18_000, press, SILENCE),
    ).toBe(true);
    expect(
      breakPressEndedSilence(T0 + 16_000, T0 + 18_000, press, SILENCE, u),
    ).toBe(false);
    // the PvP trinket's path reads no DR yet (older than T370, out of its
    // scope): unchanged here
    expect(
      pressEndedSilence(T0 + 16_000, T0 + 18_000, T0 + 17_999, SILENCE, u),
    ).toBe(true);
  });
});

describe("breakPressEndedSilence — the caster's own DR level (codex 80-PIPE-267-M8 #3)", () => {
  it("two priests' Silences on one ms: the second, on 50 %, ran its 2 s — the racial after it broke nothing", () => {
    const from = (src: string, event: LogEvent, atMs: number) => ({
      ...aura(event, atMs),
      srcUnitId: src,
      srcUnitName: src,
    });
    const u = holder({
      auraEvents: [
        from("e1", LogEvent.SPELL_AURA_APPLIED, T0 + 10_000),
        from("e2", LogEvent.SPELL_AURA_APPLIED, T0 + 10_000),
        from("e2", LogEvent.SPELL_AURA_REMOVED, T0 + 12_000),
        from("e1", LogEvent.SPELL_AURA_REMOVED, T0 + 14_000),
      ],
    });
    const press = pressAt(T0 + 11_999);
    // without the caster the lookup finds the first priest's Full landing:
    // the 2 s read as cut short — the reading this fix replaces
    expect(
      breakPressEndedSilence(T0 + 10_000, T0 + 12_000, press, SILENCE, u),
    ).toBe(true);
    expect(
      breakPressEndedSilence(T0 + 10_000, T0 + 12_000, press, SILENCE, u, "e2"),
    ).toBe(false);
  });
});
