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
      "not its execution",
    );
  });

  it("85-tk-L7-T279-bwb-1 #1: presses 1 ms apart, one pet cast — only the press it answers is executed", () => {
    const { owner, units } = round([156.137, 156.138], [156.138]);
    expect(commandEntryVerdict(owner, units, at(156.138), "119910")).toBe("ok");
    expect(commandEntryVerdict(owner, units, at(156.137), "119910")).toBe(
      "not its execution",
    );
  });

  it("85-tk-L7-T279-bwb-1 #2: the pet's own autocast in a lone command's window is not its execution", () => {
    const { owner, units } = round([100], [99.499]);
    // the autocast's miss, 499 ms before the command: inside its window
    units[1].missesOut.push({
      spellId: "19647",
      srcUnitId: "Creature-pet",
      destUnitId: "enemy",
      missType: "IMMUNE",
      timestamp: at(99.501),
      logLine: { event: "SPELL_MISSED", timestamp: at(99.501) },
    });
    expect(commandEntryVerdict(owner, units, at(100), "119910")).toBe(
      "not its execution",
    );
  });

  it("80-WSL-BWB-2 #6: two commands in one ms at two targets, one pet cast on A — only A's entry is executed", () => {
    const { owner, units } = round([15], []);
    owner.spellCastEvents.push({
      ...cast("Player-o", "119910", 15),
      destUnitId: "enemy-b",
    });
    units[1].spellCastEvents.push(cast("Creature-pet", "19647", 15));
    const pressed = undefined;
    expect(
      commandEntryVerdict(owner, units, at(15), "119910", pressed, "enemy"),
    ).toBe("ok");
    expect(
      commandEntryVerdict(owner, units, at(15), "119910", pressed, "enemy-b"),
    ).toBe("not its execution");
  });

  it("a command whose pet kick a Grounding Totem took: the pet's row names the totem, the entry stays executed", () => {
    const { owner, units } = round([52.224], []);
    units[1].spellCastEvents.push({
      ...cast("Creature-pet", "19647", 52.224),
      destUnitId: "Creature-grounding",
    });
    expect(
      commandEntryVerdict(
        owner,
        units,
        at(52.224),
        "119910",
        undefined,
        "enemy",
      ),
    ).toBe("ok");
  });

  it("codex 85-tk-L6-T418-1 #1: the same two commands in the reverse row order — the pet's own target still decides", () => {
    const { owner, units } = round([], []);
    // B's command logged first, A's second, in one ms; the pet's one Spell
    // Lock names A. The producer pairs the tie by row order (B); the
    // entry that was executed is A's whatever the order.
    owner.spellCastEvents.push(
      { ...cast("Player-o", "119910", 15), destUnitId: "enemy-b" },
      cast("Player-o", "119910", 15),
    );
    units[1].spellCastEvents.push(cast("Creature-pet", "19647", 15));
    expect(
      commandEntryVerdict(owner, units, at(15), "119910", undefined, "enemy"),
    ).toBe("ok");
    expect(
      commandEntryVerdict(owner, units, at(15), "119910", undefined, "enemy-b"),
    ).toBe("not its execution");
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
