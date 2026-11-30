/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5/t279 kickCommandNoPetRow reads a command's execution through the
 * producer's one-to-one pairing (`kickPressRows`' `petExecIdOf`): bundle B
 * review 80-WSL-BWB-1 #5 — d86164f1 r2, Command Demon's Spell Lock pressed
 * at 155.795 and 156.138 s, one Felhunter Spell Lock at 156.138 s. The cast
 * answers the later press; the gate's own `rows.some(...)` let it validate
 * both entries.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { commandEntryVerdict } from "../scripts/scan5/t279";

const START = 1_000_000;
const at = (s: number) => START + Math.round(s * 1000);
const cast = (src: string, spellId: string, s: number) => ({
  spellId,
  spellName: "Spell Lock",
  srcUnitId: src,
  destUnitId: "enemy",
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: at(s) },
});

function round(presses: number[], petCasts: number[]) {
  const owner = {
    id: "Player-o",
    spellCastEvents: presses.map((s) => cast("Player-o", "119910", s)),
    actionOut: [],
    missesOut: [],
  };
  const pet = {
    id: "Creature-pet",
    ownerId: "Player-o",
    spellCastEvents: petCasts.map((s) => cast("Creature-pet", "19647", s)),
    actionOut: [],
    missesOut: [],
  };
  return { owner, units: [owner, pet] as any[] };
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5/t279 commandEntryVerdict", () => {
  it("d86164f1 r2: one pet cast answers one press — the earlier command's entry is flagged", () => {
    const { owner, units } = round([155.795, 156.138], [156.138]);
    expect(commandEntryVerdict(owner, units, at(156.138), "119910")).toBe("ok");
    expect(commandEntryVerdict(owner, units, at(155.795), "119910")).toBe(
      "another command",
    );
  });

  it("a command with no pet row in its window, and a round with no pet cast at all", () => {
    const { owner, units } = round([150, 160], [160]);
    expect(commandEntryVerdict(owner, units, at(150), "119910")).toBe("no row");
    const none = round([150], []);
    expect(
      commandEntryVerdict(none.owner, none.units, at(150), "119910"),
    ).toBeUndefined();
  });
});
