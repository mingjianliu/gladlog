/**
 * Pipeline T488 — two wrong ends from `extractOwnerCDBuffExpiry`.
 *
 * (a) GH #225 §E 10 (bfa9e37e): Recklessness APPLIED 0:15.7, REFRESHed by
 * the next press at 0:52.5, REMOVED 1:24.8 — `[BUFF FADED] … (expired,
 * estimated)` printed at 0:39, the press plus the table length, inside the
 * run. A REFRESH row is the log saying the copy was still up.
 *
 * (b) GH #257 c9 (ec3ec11e 5:36): Touch of Karma's total stopped at the
 * companion aura 125174's REMOVED; the hit that used the shield up is logged
 * under 122470 one ms later.
 */
import {
  CombatUnitClass,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  extractOwnerCDBuffExpiry,
  pressRefreshedCopy,
} from "../src/context/timelineHelpers";
import { ensureAnalysisData } from "../src/data/ensure";
import { auraEndFromLog } from "../src/utils/auraEndCause";
import { buffFullDurationForCaster } from "../src/utils/buffDuration";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_700_000_000_000;
const ME = "player-1";
const RECKLESSNESS = "1719";

beforeAll(async () => {
  await ensureAnalysisData();
});

const aura = (event: LogEvent, s: number, id = RECKLESSNESS) =>
  makeAuraEvent(event, id, T0 + s * 1000, ME, ME, "BUFF");
const cdRow = (casts: number[]) =>
  [
    {
      spellId: RECKLESSNESS,
      spellName: "Recklessness",
      tag: "Offensive",
      casts: casts.map((timeSeconds) => ({ timeSeconds })),
      cooldownSeconds: 90,
      neverUsed: false,
      availableWindows: [],
    },
  ] as never;
const warrior = (presses: number[], auraEvents: unknown[]) =>
  makeUnit(ME, {
    class: CombatUnitClass.Warrior,
    spec: CombatUnitSpec.Warrior_Fury,
    spellCastEvents: presses.map((s) =>
      makeSpellCastEvent(RECKLESSNESS, T0 + s * 1000, ME),
    ),
    auraEvents: auraEvents as never,
  }) as ICombatUnit;
const expiry = (u: ICombatUnit, presses: number[], roundEndS: number) =>
  extractOwnerCDBuffExpiry(
    cdRow(presses),
    ME,
    [u],
    T0,
    u,
    [],
    T0 + roundEndS * 1000,
  );

describe("(a) a press whose copy the next press REFRESHED did not fade at the table length", () => {
  it("refreshed past its table length, off later: one end, the refreshing press's (bfa9e37e)", () => {
    const u = warrior(
      [15.7, 52.5],
      [
        aura(LogEvent.SPELL_AURA_APPLIED, 15.7),
        aura(LogEvent.SPELL_AURA_REFRESH, 52.5),
        aura(LogEvent.SPELL_AURA_REMOVED, 84.8),
      ],
    );
    // the table gives it less than the 36.8 s to the next press
    expect(
      buffFullDurationForCaster(RECKLESSNESS, u, T0 + 15_700)!,
    ).toBeLessThan(36);
    const out = expiry(u, [15.7, 52.5], 200);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      castAtSeconds: 52.5,
      isEstimated: false,
      expiresAtSeconds: 84.8,
    });
  });
  it("the next press APPLIED it afresh: the first copy had gone — its estimate stays", () => {
    const u = warrior(
      [15.7, 52.5],
      [
        aura(LogEvent.SPELL_AURA_APPLIED, 15.7),
        aura(LogEvent.SPELL_AURA_APPLIED, 52.5),
        aura(LogEvent.SPELL_AURA_REMOVED, 84.8),
      ],
    );
    const out = expiry(u, [15.7, 52.5], 200);
    expect(out.map((e) => [e.castAtSeconds, e.isEstimated])).toEqual([
      [15.7, true],
      [52.5, false],
    ]);
  });
  it("pressRefreshedCopy: a REFRESH beside the next press, nothing ending the run before it", () => {
    const at = (s: number) => T0 + s * 1000;
    const rows = (...r: [LogEvent, number][]) =>
      r.map(([e, s]) => aura(e, s)) as never;
    const ask = (r: never) =>
      pressRefreshedCopy(r, RECKLESSNESS, ME, at(15.7), at(52.5));
    expect(
      ask(
        rows(
          [LogEvent.SPELL_AURA_APPLIED, 15.7],
          [LogEvent.SPELL_AURA_REFRESH, 52.5],
        ),
      ),
    ).toBe(true);
    // a proc's REFRESH in between keeps the run
    expect(
      ask(
        rows(
          [LogEvent.SPELL_AURA_APPLIED, 15.7],
          [LogEvent.SPELL_AURA_REFRESH, 30],
          [LogEvent.SPELL_AURA_REFRESH, 52.4],
        ),
      ),
    ).toBe(true);
    // off and on again between the two presses: not one run
    expect(
      ask(
        rows(
          [LogEvent.SPELL_AURA_APPLIED, 15.7],
          [LogEvent.SPELL_AURA_REMOVED, 30],
          [LogEvent.SPELL_AURA_APPLIED, 40],
          [LogEvent.SPELL_AURA_REFRESH, 52.5],
        ),
      ),
    ).toBe(false);
    // no REFRESH beside the next press
    expect(
      ask(
        rows(
          [LogEvent.SPELL_AURA_APPLIED, 15.7],
          [LogEvent.SPELL_AURA_REFRESH, 30],
        ),
      ),
    ).toBe(false);
    // no row of this press's own application: nothing shows its copy up
    // (06865b18 r1) — the next press's APPLIED + REFRESH in one ms
    expect(
      ask(
        rows(
          [LogEvent.SPELL_AURA_APPLIED, 52.5],
          [LogEvent.SPELL_AURA_REFRESH, 52.5],
        ),
      ),
    ).toBe(false);
    // …and with this press's APPLIED logged but its REMOVED lost, the fresh
    // APPLIED in the REFRESH's own ms still says a new copy
    expect(
      ask(
        rows(
          [LogEvent.SPELL_AURA_APPLIED, 15.7],
          [LogEvent.SPELL_AURA_APPLIED, 52.5],
          [LogEvent.SPELL_AURA_REFRESH, 52.5],
        ),
      ),
    ).toBe(false);
    // another caster's row is not this copy's
    expect(
      pressRefreshedCopy(
        rows(
          [LogEvent.SPELL_AURA_APPLIED, 15.7],
          [LogEvent.SPELL_AURA_REFRESH, 52.5],
        ),
        RECKLESSNESS,
        "someone-else",
        at(15.7),
        at(52.5),
      ),
    ).toBe(false);
  });
});

describe("(b) the absorb total reads through the companion aura's event", () => {
  const KARMA = "122470";
  const absorbRow = (s: number, amount: number) => ({
    spellId: KARMA,
    srcUnitId: ME,
    absorbedAmount: amount,
    logLine: { event: LogEvent.SPELL_ABSORBED, timestamp: T0 + s * 1000 },
  });
  const holder = {
    auraEvents: [aura(LogEvent.SPELL_AURA_APPLIED, 330, KARMA)],
    absorbsIn: [
      absorbRow(333, 600_000),
      absorbRow(336.38, 22_000),
      absorbRow(336.381, 12_633),
      absorbRow(336.5, 999),
    ],
  } as never;
  const span = { fromMs: T0 + 330_000, removedMs: T0 + 336_380 };
  it("by default the total stops at the removal's ms", () => {
    expect(auraEndFromLog(holder, KARMA, span, ME).absorb?.absorbed).toBe(
      622_000,
    );
  });
  it("with `absorbThroughMs` one ms on, the hit that emptied it counts — and nothing later", () => {
    expect(
      auraEndFromLog(
        holder,
        KARMA,
        { ...span, absorbThroughMs: span.removedMs + 1 },
        ME,
      ).absorb?.absorbed,
    ).toBe(634_633);
  });
});
