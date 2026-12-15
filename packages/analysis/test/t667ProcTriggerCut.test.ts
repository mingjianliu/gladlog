/**
 * T667 bundle review (B295-2 #2): a proc activation's `[channel cut by …]`
 * is the logged trigger cast's — Eye Beam folded into a Demonic
 * Metamorphosis [ENEMY CD] line is looked up under Eye Beam's cast, not under
 * the activation's id. A pressed cooldown still looks up its own id.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  emitEnemyCdEntries,
  procTriggerCastAt,
} from "../src/context/timelineSections/enemyCd";
import { PATCH_1215_GOLIVE_EPOCH_MS } from "../src/utils/talents";

const T0 = PATCH_1215_GOLIVE_EPOCH_MS + 86_400_000;
const cast = (spellId: string, spellName: string, atS: number) =>
  ({
    spellId,
    spellName,
    logLine: {
      event: LogEvent.SPELL_CAST_SUCCESS,
      timestamp: T0 + atS * 1000,
      parameters: [],
    },
  }) as never;
const cd = (
  spellId: string,
  spellName: string,
  atS: number,
  activation: boolean,
) =>
  ({
    spellId,
    spellName,
    castTimeSeconds: atS,
    cooldownSeconds: activation ? 0 : 90,
    availableAgainAtSeconds: activation ? null : atS + 90,
    dangerWeight: 2,
    buffEndSeconds: atS + 8,
  }) as never;

function render(cutFor: (spellId: string, atS: number) => string) {
  const lines: string[] = [];
  const asked: Array<[string, number]> = [];
  emitEnemyCdEntries({
    enemyCDTimeline: {
      players: [
        {
          playerName: "Ret",
          specName: "Retribution Paladin",
          offensiveCDs: [
            cd("454351", "Avenging Wrath", 6, true),
            cd("19574", "Bestial Wrath", 11, false),
            cd("454351", "Avenging Wrath", 36, true),
          ],
        },
      ],
    },
    cdPurgeAnnotations: new Map(),
    addEntry: (_t: number, l: string) => lines.push(l),
    enemyPid: (n: string) => `4(${n})`,
    enemies: [
      {
        name: "Ret",
        spellCastEvents: [
          // the round-level trigger needs two activations (procTriggerOf)
          cast("255937", "Wake of Ashes", 6),
          cast("454351", "Avenging Wrath", 6),
          cast("255937", "Wake of Ashes", 36),
          cast("454351", "Avenging Wrath", 36),
        ],
      },
    ],
    matchStartMs: T0,
    channelCutTagFor: (_u: unknown, spellId: string, atS: number) => {
      asked.push([spellId, atS]);
      return cutFor(spellId, atS);
    },
  } as never);
  return { lines, asked };
}

describe("T667 B295-2 #2 — proc line carries the trigger cast's channel cut", () => {
  it("the activation line asks for the trigger cast (Wake of Ashes) at its own time", () => {
    const { lines, asked } = render((id) =>
      id === "255937" ? " [channel cut by Divine Shield at 0:07]" : "",
    );
    expect(asked).toContainEqual(["255937", 6]);
    expect(asked).toContainEqual(["255937", 36]);
    expect(asked.some(([id]) => id === "454351")).toBe(false);
    expect(lines[0]).toBe(
      "0:06  [ENEMY CD]   4(Ret) (Retribution Paladin): Avenging Wrath (proc 1 of 2, with Wake of Ashes) [channel cut by Divine Shield at 0:07]",
    );
  });

  it("a pressed cooldown still asks under its own id", () => {
    const { asked } = render(() => "");
    expect(asked).toContainEqual(["19574", 11]);
  });

  it("procTriggerCastAt returns the logged trigger cast, or undefined without one", () => {
    const unit = {
      spellCastEvents: [
        cast("255937", "Wake of Ashes", 6),
        cast("454351", "Avenging Wrath", 6),
      ],
    } as never;
    expect(
      procTriggerCastAt(unit, "454351", T0 + 6000, "Wake of Ashes"),
    ).toEqual({ spellId: "255937", timestampMs: T0 + 6000 });
    expect(
      procTriggerCastAt(unit, "454351", T0 + 6000, undefined),
    ).toBeUndefined();
  });
});
