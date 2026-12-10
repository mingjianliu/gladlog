/**
 * Pipeline T626 (ruling R178; GH #268 F3 = GH #225 R9): an activation of
 * the unit's own aura with no cast row (a passive Frenzied Regeneration)
 * has its APPLIED row as the press's row — a reading of that ms logged
 * before it is the HP at the activation.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { castlessActivationRowLine, hpAtPress } from "../src/utils/cooldowns";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const ms = (s: number) => T0 + Math.round(s * 1000);
const FR = "22842";
const sample = (s: number, cur: number, line: number) => ({
  logLine: { timestamp: ms(s), parameters: [], lineIndex: line },
  timestamp: ms(s),
  advancedActorId: "P",
  advancedActorCurrentHp: cur,
  advancedActorMaxHp: 1000,
});
const aura = (
  event: LogEvent,
  s: number,
  line: number,
  o: { id?: string; src?: string } = {},
) => ({
  spellId: o.id ?? FR,
  srcUnitId: o.src ?? "P",
  destUnitId: "P",
  timestamp: ms(s),
  logLine: { event, timestamp: ms(s), lineIndex: line, parameters: [] },
});
const healRow = (
  event: LogEvent,
  s: number,
  line: number,
  o: { id?: string; src?: string } = {},
) => ({
  spellId: o.id ?? FR,
  srcUnitId: o.src ?? "P",
  destUnitId: "P",
  logLine: { event, timestamp: ms(s), lineIndex: line, parameters: [] },
});
const unit = (o: {
  samples: unknown[];
  auras: unknown[];
  heals?: unknown[];
  casts?: unknown[];
}) => ({
  ...makeUnit("P"),
  advancedActions: o.samples as never,
  auraEvents: o.auras as never,
  healIn: (o.heals ?? []) as never,
  spellCastEvents: (o.casts ?? []) as never,
});
const press = { spellId: FR, srcUnitId: "P" };

// f170d4e6 3:42.992: a reading 41.5 % at .779, a Dawnlight tick 39.4 % at
// .992 (line 32), the APPLIED (line 33), the first tick 44.8 % (line 34)
const shape = (o: { casts?: unknown[]; heals?: unknown[] } = {}) =>
  unit({
    samples: [
      sample(42.779, 415, 24),
      sample(42.992, 394, 32),
      sample(42.992, 448, 34),
    ],
    auras: [aura(LogEvent.SPELL_AURA_APPLIED, 42.992, 33)],
    heals: o.heals ?? [healRow(LogEvent.SPELL_PERIODIC_HEAL, 42.992, 34)],
    casts: o.casts ?? [],
  });

describe("T626 — a castless activation's APPLIED row is the press's row", () => {
  it("the reading of that ms logged before the APPLIED is the HP (39 %, was 42 %)", () => {
    expect(hpAtPress(shape(), ms(42.992), press)).toBe(39);
    expect(castlessActivationRowLine(shape(), ms(42.992), press)).toBe(33);
  });
  it("a reading logged after the APPLIED never counts", () => {
    const u = unit({
      samples: [sample(42.779, 415, 24), sample(42.992, 448, 34)],
      auras: [aura(LogEvent.SPELL_AURA_APPLIED, 42.992, 33)],
    });
    expect(hpAtPress(u, ms(42.992), press)).toBe(42);
  });
  it("a heal of anyone's logged before the APPLIED in the lead stands the reading down (R130)", () => {
    const u = shape({
      heals: [
        healRow(LogEvent.SPELL_HEAL, 42.98, 30, { id: "8936", src: "ally" }),
        healRow(LogEvent.SPELL_PERIODIC_HEAL, 42.992, 34),
      ],
    });
    expect(hpAtPress(u, ms(42.992), press)).toBe(42);
  });
  it("a press with a cast row keeps the cast row's rule", () => {
    // the cast row 55 ms after the aura: the press is pressed, the aura row
    // is not its row
    const pressed = shape({
      casts: [
        {
          ...makeSpellCastEvent(FR, ms(43.047), "P", "P", "P"),
          logLine: {
            event: LogEvent.SPELL_CAST_SUCCESS,
            timestamp: ms(43.047),
            lineIndex: 40,
            parameters: [],
          },
        },
      ],
    });
    expect(castlessActivationRowLine(pressed, ms(42.992), press)).toBe(
      undefined,
    );
  });
  it("a pressed refresh 92 ms on, its cast row beside it: the passive's row stays its own (4474203d r0)", () => {
    const castRow = (id: string, s: number, line: number) => ({
      ...makeSpellCastEvent(id, ms(s), "P", "P", "P"),
      logLine: {
        event: LogEvent.SPELL_CAST_SUCCESS,
        timestamp: ms(s),
        lineIndex: line,
        parameters: [],
      },
    });
    const both = unit({
      samples: [sample(42.779, 415, 24), sample(42.992, 394, 32)],
      auras: [
        aura(LogEvent.SPELL_AURA_APPLIED, 42.992, 33),
        aura(LogEvent.SPELL_AURA_REFRESH, 43.084, 38),
      ],
      casts: [castRow(FR, 43.085, 39)],
    });
    expect(castlessActivationRowLine(both, ms(42.992), press)).toBe(33);
    expect(hpAtPress(both, ms(42.992), press)).toBe(39);
    // Divine Hymn's cast row before the Guardian Spirit it brings: the
    // aura has that cast's row (codex 85-tk-L13-T626-1 #2)
    const hymn = unit({
      samples: [],
      auras: [aura(LogEvent.SPELL_AURA_APPLIED, 42.992, 33, { id: "47788" })],
      casts: [castRow("64843", 42.992, 31)],
    });
    expect(
      castlessActivationRowLine(hymn, ms(42.992), {
        spellId: "47788",
        srcUnitId: "P",
      }),
    ).toBe(undefined);
  });
  it("another unit's aura on the unit, a REFRESH, a reader that named the row: no aura-row cut", () => {
    const other = unit({
      samples: [],
      auras: [aura(LogEvent.SPELL_AURA_APPLIED, 42.992, 33, { src: "ally" })],
    });
    expect(
      castlessActivationRowLine(other, ms(42.992), {
        spellId: FR,
        srcUnitId: "ally",
      }),
    ).toBe(undefined);
    expect(castlessActivationRowLine(other, ms(42.992), press)).toBe(undefined);
    const refresh = unit({
      samples: [],
      auras: [aura(LogEvent.SPELL_AURA_REFRESH, 42.992, 33)],
    });
    expect(castlessActivationRowLine(refresh, ms(42.992), press)).toBe(
      undefined,
    );
    expect(
      castlessActivationRowLine(shape(), ms(42.992), {
        ...press,
        pressLineIndex: 20,
      }),
    ).toBe(undefined);
  });
});
