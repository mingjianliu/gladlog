import {
  ROSTER_ROW,
  ROSTER_START,
} from "@gladlog/analysis/src/context/promptCarrierGrammar";
import { specToString } from "@gladlog/analysis/src/utils/cooldowns";
import {
  refusedPressesOnRosterLine,
  refusedPressesRosterAttr,
} from "@gladlog/analysis/src/utils/refusedPressVisibility";
import { CombatUnitReaction, type ICombatUnit } from "@gladlog/parser-compat";

import { malformed, read, scanCarriers } from "./promptCarriers";

type Player = Pick<ICombatUnit, "name" | "spec" | "reaction">;
type Roster<P extends Player> =
  | { kind: "invalid" | "conflict" | "unknown"; reason: string }
  | {
      kind: "ok";
      playerByName: Map<string, P>;
      pidName: Map<string, string>;
      pidByName: Map<string, string>;
    };

/**
 * Called only for a matched round. A text-only walk does not use a roster.
 * Validate the entire bijection before building either index. Names and ids
 * must both be unique: even identical duplicate rows indicate a broken capture.
 * Never put the name itself into an unmapped diagnostic.
 */
export function renderedRoster<P extends Player>(
  lines: readonly string[],
  players: readonly P[],
  ownerName: string,
): Roster<P> {
  const { parsed, rejected } = scanCarriers(lines, "renderedRoster", {
    recognizes: (line) => ROSTER_START.test(line),
    parse(line) {
      // The visibility reader maps unrecognized values to unknown. Require
      // the exact printed suffix too, so it cannot bless a malformed value.
      const row = line.trimEnd();
      // A complete, attribute-free row is valid for all roles. Only the
      // owner can have a visibility suffix, checked against the role below.
      const suffix = ROSTER_ROW.test(row)
        ? ""
        : refusedPressesRosterAttr(refusedPressesOnRosterLine(row));
      if (!row.endsWith(suffix + ">"))
        return malformed("invalid refused_presses");
      const m = ROSTER_ROW.exec(row.slice(0, -suffix.length - 1) + ">");
      if (
        !m ||
        !Number.isSafeInteger(Number(m[1])) ||
        !m[2].trim() ||
        !m[3].trim()
      )
        return malformed("expected id, name, spec and role");
      if (suffix && m[4] !== "log owner")
        return malformed("refused_presses outside owner");
      return read({ id: m[1], name: m[2], spec: m[3], role: m[4] });
    },
  });
  if (rejected.length)
    return {
      kind: "invalid",
      reason: `roster line ${rejected[0].index + 1}: ${rejected[0].reason}`,
    };
  if (!parsed.length) return { kind: "invalid", reason: "missing roster" };
  if (!players.some((p) => p.name === ownerName))
    return { kind: "unknown", reason: "capture owner absent from parse" };
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const { value: row } of parsed) {
    if (ids.has(row.id) || names.has(row.name))
      return {
        kind: "conflict",
        reason: `duplicate roster id or name at unit ${row.id}`,
      };
    ids.add(row.id);
    names.add(row.name);
    const matches = players.filter((p) => p.name === row.name);
    if (matches.length === 0)
      return {
        kind: "unknown",
        reason: `roster unit ${row.id} is not a unit of this parse under that name`,
      };
    if (matches.length > 1)
      return { kind: "conflict", reason: `ambiguous name at unit ${row.id}` };
    const player = matches[0];
    const side = player.reaction;
    if (
      side !== CombatUnitReaction.Friendly &&
      side !== CombatUnitReaction.Hostile
    )
      return { kind: "unknown", reason: `unknown side at unit ${row.id}` };
    const role =
      side === CombatUnitReaction.Hostile
        ? "enemy"
        : row.name === ownerName
          ? "log owner"
          : "teammate";
    const spec = specToString(player.spec);
    if (spec === "Unknown")
      return { kind: "unknown", reason: `unknown spec at unit ${row.id}` };
    if (role !== row.role || spec !== row.spec)
      return {
        kind: "conflict",
        reason: `role or spec differs at unit ${row.id}`,
      };
  }
  if (
    names.size !== players.length ||
    !parsed.some(({ value }) => value.role === "log owner")
  )
    return {
      kind: "invalid",
      reason:
        "incomplete roster or missing log owner (check for enemies sharing a short name)",
    };
  return {
    kind: "ok",
    playerByName: new Map(players.map((p) => [p.name, p])),
    pidName: new Map(parsed.map(({ value }) => [value.id, value.name])),
    pidByName: new Map(parsed.map(({ value }) => [value.name, value.id])),
  };
}
