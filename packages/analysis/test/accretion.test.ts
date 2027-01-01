import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  EVENT_COOLDOWN_REDUCTIONS,
  eventReducedCooldownSeconds,
  eventTriggerTimesMs,
} from "../src/data/talentScriptedCooldowns";

const T = 1_000_000;
const row = EVENT_COOLDOWN_REDUCTIONS["407876"]!;
const hit = (spellId: string, s: number, dest: string, src = "me") => ({
  spellId,
  srcUnitId: src,
  destUnitId: dest,
  logLine: {
    event: LogEvent.SPELL_DAMAGE,
    timestamp: T + s * 1000,
    parameters: [],
  },
});
const evoker = (damageOut: unknown[]) =>
  ({
    id: "me",
    spellCastEvents: [],
    auraEvents: [],
    damageOut,
    missesOut: [],
  }) as never;

describe("Accretion: Eruption takes 1 s off Upheaval per target struck", () => {
  it("keys both Upheaval ids (Font of Magic presses 408092)", () => {
    expect(row.targets).toEqual(["396286", "408092"]);
    expect(row.seconds).toBe(1);
  });

  it("a plain Eruption is one credit, a Mass Eruption one per unit, its extra targets' row included", () => {
    const at = eventTriggerTimesMs(
      evoker([
        hit("395160", 10, "a"),
        hit("395160", 20, "a"),
        hit("438653", 20, "b"),
        hit("438653", 20, "c"),
      ]),
      row,
    );
    expect(at).toEqual([T + 10_000, T + 20_000, T + 20_000, T + 20_000]);
    // pressed at 5 s: 40 s less those 4
    expect(
      eventReducedCooldownSeconds(
        5,
        40,
        at.map((ms) => ({ atSeconds: (ms - T) / 1000, seconds: 1 })),
      ),
    ).toBeCloseTo(36);
  });

  it("another spell's hits credit nothing", () => {
    expect(eventTriggerTimesMs(evoker([hit("361500", 10, "a")]), row)).toEqual(
      [],
    );
  });
});
