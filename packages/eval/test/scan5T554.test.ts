/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t554 `castFoldSpan` (T554): a fold's casts are the ones the renderer
 * keeps — a same-name cast at the same target within
 * `CAST_DEDUP_WINDOW_SECONDS` of a kept one is that one (codex
 * 85-tk-L11-T554-1 #1: 605 90c01e7f 3:09, a Flash Heal re-logged 62 ms later
 * was read as the fold's second cast and its 2.3 s span went unseen).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t554";

const START = 1_000_000;
const FLASH_HEAL = "2061";
const cast = (s: number, dest = "Ally-R") => ({
  spellId: FLASH_HEAL,
  spellName: "Flash Heal",
  destUnitName: dest,
  timestamp: START + s * 1000,
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: START + s * 1000,
  },
});

function scan(line: string, casts: any[]): string[] {
  const kinds: string[] = [];
  run({
    lines: [line],
    owner: { id: "me", spellCastEvents: casts },
    start: START,
    bump: () => {},
    violate: (_c: string, kind: string) => kinds.push(kind),
  } as any);
  return kinds;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 castFoldSpan (T554)", () => {
  it("a row re-logged 62 ms later is not the fold's second cast", () => {
    expect(
      scan("3:09  [YOU] [CAST]   Flash Heal (x2) → 2", [
        cast(189),
        cast(189.062),
        cast(191.279),
      ]),
    ).toEqual(["no span"]);
  });
  it("the same 62 ms at another target is a cast of its own", () => {
    expect(
      scan("3:09  [YOU] [CAST]   Flash Heal (x2) → various", [
        cast(189),
        cast(189.062, "Other-R"),
        cast(191.279),
      ]),
    ).toEqual([]);
  });
  it("a printed span past the gap ceiling is read with no casts (codex -1 #4)", () => {
    expect(scan("0:02  [YOU] [CAST]   Riptide (x3 over 70s)", [])).toEqual([
      "gap",
    ]);
  });
});
