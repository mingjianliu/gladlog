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
import { getEnglishSpellName } from "../data/spellEffectData";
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

/**
 * May the report say this unit did NOT PRESS the ability in [fromS, toS]
 * (match seconds)? Only when the log can show its refused presses and holds
 * none of the ability there. The caller already knows that no successful cast
 * is logged. Everything else — a teammate, an enemy, a player read from
 * someone else's log, one the game refused — is "no successful cast logged"
 * (user ruling 2026-12-31).
 *
 * A press is matched by id or by English name (a talent's variant has an id of
 * its own), and an interrupted bar's row counts as one: either way a match
 * only makes the wording weaker. `spells` null = any ability at all ("nothing
 * else pressed").
 */
export function provenNotPressed(
  raw: Pick<RawStreams, "available" | "castFailed"> | undefined,
  unitId: string,
  spells: readonly { spellId: string; spellName: string }[] | null,
  fromS: number,
  toS: number,
): boolean {
  if (!raw || refusedPressesVisible(raw, unitId) !== "yes") return false;
  return !raw.castFailed.some(
    (c) =>
      c.unitGuid === unitId &&
      c.tSeconds >= fromS &&
      c.tSeconds <= toS &&
      (spells === null ||
        spells.some(
          (s) =>
            s.spellId === String(c.spellId) ||
            s.spellName === getEnglishSpellName(String(c.spellId), c.spellName),
        )),
  );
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

/** The log owner's opening tag exactly as `buildPlayerLoadout` writes it. */
const OWNER_TAG =
  /^\s*<unit id="[^"]*" name="[^"]*" spec="[^"]*" role="log owner"(.*)>\s*$/;

/** The inverse, for the gate: what the log owner's rendered line states.
 * "yes" only from the complete tag with nothing after the role; a tag cut
 * off, or anything there but the two written attributes — unquoted, spaced,
 * doubled, misspelt, another value — is "unknown". */
export function refusedPressesOnRosterLine(line: string): RefusedPressVisibility {
  const rest = OWNER_TAG.exec(line)?.[1];
  if (rest === "") return "yes";
  return rest === refusedPressesRosterAttr("no") ? "no" : "unknown";
}
