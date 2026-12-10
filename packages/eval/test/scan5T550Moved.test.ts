/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the checks read it untyped */
/**
 * T550 (codex 85-tk-L11-T550-1 #7): an unseen press dated at its caster's
 * earlier copy on an ally prints at that copy's second, the batch that
 * re-stated the aura seconds later. scan5/unseenPress looked for the batch
 * in the printed second only and skipped the corrected line; it now finds
 * the batch the reading names (`movedPressAnchor`).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { movedPressAnchor } from "../scripts/scan5/t194c";
import { run } from "../scripts/scan5/unseenPress";

const T0 = 1_000_000;
const EVASION = "5277";
const BATCH_MS = T0 + 70_516;
const COPY_MS = BATCH_MS - 3_350;

const row = (
  event: LogEvent,
  id: string,
  ms: number,
  src: string,
  dest: string,
): any => ({
  spellId: id,
  spellName: "Evasion",
  srcUnitId: src,
  destUnitId: dest,
  timestamp: ms,
  logLine: { event, timestamp: ms },
});
const rogue: any = {
  id: "rogue",
  name: "4(SRogue)",
  auraEvents: [
    ...Array.from({ length: 29 }, (_, i) =>
      row(
        LogEvent.SPELL_AURA_APPLIED,
        String(900_000 + i),
        BATCH_MS,
        "x",
        "rogue",
      ),
    ),
    row(LogEvent.SPELL_AURA_APPLIED, EVASION, BATCH_MS, "rogue", "rogue"),
  ],
  actionOut: [
    row(LogEvent.SPELL_AURA_APPLIED, EVASION, COPY_MS, "rogue", "ally"),
  ],
  spellCastEvents: [],
};
const ctx = (lines: string[], bumps: string[]): any => ({
  lines,
  units: [rogue],
  players: [rogue],
  start: T0,
  legacy: { endTime: T0 + 300_000 },
  unitOfPid: (pid: string) => (pid === "4" ? rogue : undefined),
  bump: (c: string) => bumps.push(c),
  violate: () => {},
});

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("a press moved to its caster's earlier copy (T550 codex #7)", () => {
  it("the moved line's second resolves to the batch row", () => {
    const sec = Math.floor((COPY_MS - T0) / 1000);
    const a = movedPressAnchor(ctx([], []), rogue, "Evasion", sec);
    expect(a?.logLine.timestamp).toBe(BATCH_MS);
  });

  it("unseenPressStillUp checks the moved line", () => {
    const bumps: string[] = [];
    run(
      ctx(
        [
          "1:07  [ENEMY DEF]   4(SRogue) (Subtlety Rogue): Evasion (dodge) [pressed while unseen]",
        ],
        bumps,
      ),
    );
    expect(bumps).toEqual(["unseenPressStillUp"]);
  });
});
