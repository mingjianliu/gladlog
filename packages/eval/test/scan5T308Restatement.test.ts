/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5/t308 reads a life's end through the builder's re-statement predicate
 * (pipeline T193, `builderNewApplication` → `tickingRestatement`): codex
 * 80-WSL-BW57-6 #3 — a Feral Frenzy bleed applied at 10 s ticks at 18 s past
 * its cap, is re-stated at 18.25 s and REMOVED at 23 s. The builder and the
 * ledger keep one 10–23 s span; the scan read the re-statement as the next
 * life and ignored the REMOVED.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { nextNewApplication } from "../scripts/scan5/t308";

const START = 1_000_000;
const BLEED = "274838"; // Feral Frenzy

const row = (event: string, s: number, line: number, src = "o") => ({
  spellId: BLEED,
  srcUnitId: src,
  destUnitId: "t",
  logLine: { event, timestamp: START + s * 1000, lineIndex: line },
});

function units(tickS: number[]) {
  const owner = { id: "o", spellCastEvents: [], info: {} };
  const target = {
    id: "t",
    damageIn: tickS.map((s, i) => ({
      spellId: BLEED,
      srcUnitId: "o",
      logLine: {
        event: LogEvent.SPELL_PERIODIC_DAMAGE,
        timestamp: START + s * 1000,
        lineIndex: 100 + i,
      },
    })),
    missesIn: [],
    auraEvents: [],
  };
  return { o: owner, t: target } as Record<string, any>;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5/t308 nextNewApplication (T193 re-statement)", () => {
  it("the bleed's official length is shorter than the re-statement's distance", () => {
    const d = buffFullDurationForCaster(BLEED, undefined, START);
    expect(d).toBeDefined();
    expect(10 + d!).toBeLessThan(18);
  });

  it("a re-statement of a run still ticking past its cap is no new life; the REMOVED after it is this life's", () => {
    const app = row(LogEvent.SPELL_AURA_APPLIED, 10, 1);
    const rows = [
      app,
      row(LogEvent.SPELL_AURA_APPLIED, 18.25, 2),
      row(LogEvent.SPELL_AURA_REMOVED, 23, 3),
    ];
    expect(
      nextNewApplication(units([12, 14, 16, 18]), "o", rows, app, new Set()),
    ).toBeUndefined();
  });

  it("BW57-7 #2: the same re-statement with no REMOVED, ticking on to 21 s, is no new life either", () => {
    const app = row(LogEvent.SPELL_AURA_APPLIED, 10, 1);
    const rows = [app, row(LogEvent.SPELL_AURA_APPLIED, 18.25, 2)];
    expect(
      nextNewApplication(
        units([12, 14, 16, 18, 21]),
        "o",
        rows,
        app,
        new Set(),
      ),
    ).toBeUndefined();
  });

  it("with no tick past the cap the late APPLIED is a new life", () => {
    const app = row(LogEvent.SPELL_AURA_APPLIED, 10, 1);
    const late = row(LogEvent.SPELL_AURA_APPLIED, 18.25, 2);
    const rows = [app, late, row(LogEvent.SPELL_AURA_REMOVED, 23, 3)];
    expect(nextNewApplication(units([12, 14]), "o", rows, app, new Set())).toBe(
      late,
    );
  });

  it("an APPLIED after a REMOVED is always a new life", () => {
    const app = row(LogEvent.SPELL_AURA_APPLIED, 10, 1);
    const again = row(LogEvent.SPELL_AURA_APPLIED, 18.25, 3);
    const rows = [app, row(LogEvent.SPELL_AURA_REMOVED, 18, 2), again];
    expect(
      nextNewApplication(units([12, 14, 16, 18]), "o", rows, app, new Set()),
    ).toBe(again);
  });
});
