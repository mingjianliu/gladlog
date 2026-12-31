/**
 * Whether this log can show a player's REFUSED presses at all.
 *
 * The client writes SPELL_CAST_FAILED for its own player and for nobody else,
 * so a log recorded by someone else holds no refusal row of the analysed
 * player however often they pressed. `RawStreams.available` does not say so:
 * it means the raw text was read, not that the unit's rows could be in it.
 * Reading that empty list as "pressed nothing" turned eight refused presses
 * into "waited out the lockout" when the same round was read from an
 * opponent's log.
 *
 * Three answers, by the evidence in the round itself:
 *  - `"yes"`: the log has a refusal row of this unit — it is the recorder's;
 *  - `"no"`: it has refusal rows, all of them of other units — someone else
 *    recorded it;
 *  - `"unknown"`: no raw text, or no refusal row of anyone. Not a "no".
 *
 * One predicate for the producers (the kick-eaten `postKick` text, the
 * roster line) and the gate, which reads it back from the roster line
 * (`refusedPressesOnRosterLine`).
 */
import type { RawStreams } from "./rawStreams";

export type RefusedPressVisibility = "yes" | "no" | "unknown";

export function refusedPressesVisible(
  raw:
    | {
        available: boolean;
        castFailed: readonly Pick<
          RawStreams["castFailed"][number],
          "unitGuid"
        >[];
      }
    | undefined,
  unitId: string,
): RefusedPressVisibility {
  if (!raw?.available || raw.castFailed.length === 0) return "unknown";
  return raw.castFailed.some((c) => c.unitGuid === unitId) ? "yes" : "no";
}

const ROSTER_VALUE = {
  no: "not in this log",
  unknown: "unknown",
} as const;

/** The log owner's roster line says when their refused presses cannot be
 * read; it is unchanged (empty string) when they can. */
export function refusedPressesRosterAttr(v: RefusedPressVisibility): string {
  return v === "yes" ? "" : ` refused_presses="${ROSTER_VALUE[v]}"`;
}

/** Printed once in `<player_loadout>`, only when the attribute is. */
export const REFUSED_PRESSES_LEGEND =
  "  NOTE: `refused_presses` on a unit = the presses the game refused that player are not in this log (`unknown` = it cannot be told whether they are). Never infer that they did not press or try something. Report successful casts as logged. If none is logged in a stated window, say only that no successful cast is logged in that window.";

/** The inverse, for the gate: what a rendered `<unit …>` line states. An
 * unrecognised value is "unknown", never "yes". */
export function refusedPressesOnRosterLine(line: string): RefusedPressVisibility {
  const v = / refused_presses="([^"]*)"/.exec(line)?.[1];
  if (v === undefined) return "yes";
  return v === ROSTER_VALUE.no ? "no" : "unknown";
}
