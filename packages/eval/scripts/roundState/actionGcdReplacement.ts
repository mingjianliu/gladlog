import { CHANNELED_SPELL_IDS } from "@gladlog/analysis/src/data/channeledGenerated";
import { ON_GCD_SPELL_IDS } from "@gladlog/analysis/src/data/offGcdGenerated";
import { isAllyCopyWallId } from "@gladlog/analysis/src/utils/allyCopyWall";
import {
  COMPANION_CAST_ROWS,
  LOOSE_IMPACT_IDS,
} from "@gladlog/analysis/src/utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { GAP_CLOSER_SPELL_IDS } from "@gladlog/analysis/src/utils/gapClosers";
import {
  GCD_FLOOR_MS,
  isAutomaticCastRow,
} from "@gladlog/analysis/src/utils/pressRow";
import { isAutomaticRoundEffect } from "@gladlog/analysis/src/utils/rescueState";
import { isInstantCast } from "@gladlog/analysis/src/utils/spellMechanics";
import { LogEvent } from "@gladlog/parser-compat";

import { recoveryCategory } from "./actionGcd";
import categories from "./actionGcdCategories.json";
import type { ActionActor, AlternativeConstraint } from "./alternatives";

function direct(id: string) {
  return (
    recoveryCategory(id) === categories.global &&
    ON_GCD_SPELL_IDS.has(id) &&
    isInstantCast(id) &&
    !CHANNELED_SPELL_IDS.has(id) &&
    !GAP_CLOSER_SPELL_IDS.has(id) &&
    !LOOSE_IMPACT_IDS.has(id) &&
    !COMPANION_CAST_ROWS.has(id) &&
    !isAutomaticCastRow({ spellId: id }) &&
    !isAutomaticRoundEffect(id) &&
    !isAllyCopyWallId(id)
  );
}

/** Retrospective exchange only. The recorded success witnesses one shared
 * slot, never a second cast, the time of key-down, or an available queue.
 * Replace only the GCD constraint in the swap pass. All other checks still
 * use the prefix before the original press, without any of its effects. */
export function replacementGcdGates(
  own: Pick<ActionActor, "presses" | "unit" | "clock" | "gcd">,
  pressed: {
    actorId: string;
    selectedTargetId: string | null;
    spellId: string;
    atMs: number;
    line: number | null;
  },
  candidate: {
    actorId: string;
    targetId: string;
    spellId: string | null;
    kind: string;
  },
  gates: AlternativeConstraint[],
): AlternativeConstraint[] {
  const { actorId, atMs, line, spellId: original } = pressed;
  const id = candidate.spellId;
  const before = gates.find((g) => g.key === "gcd");
  const ms = atMs - 1;
  if (
    !id ||
    id === original ||
    actorId !== own.unit.id ||
    candidate.actorId !== actorId ||
    !pressed.selectedTargetId ||
    pressed.selectedTargetId !== candidate.targetId ||
    !["heal", "defensive"].includes(candidate.kind) ||
    line === null ||
    !Number.isInteger(line) ||
    before?.state !== "unknown" ||
    before.required !== true ||
    before.code !== "gcd-recent-press" ||
    before.refs[0] !== actorId + "@" + ms + "/" + id ||
    !direct(original) ||
    !direct(id)
  )
    return gates;

  const row = own.presses.find((r) => r.logLine.lineIndex === line);
  if (
    !row ||
    !own.unit.spellCastEvents.includes(row) ||
    row.srcUnitId !== actorId ||
    row.destUnitId !== candidate.targetId ||
    row.spellId !== original ||
    row.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
    row.timestamp !== atMs ||
    row.logLine.timestamp !== atMs
  )
    return gates;

  // A clustered or duplicated GCD cannot identify a unique slot. Only
  // consider other evidence visible up to the original raw line.
  const crowded = [...own.presses, ...(own.unit.castStartEvents ?? [])].some(
    (r) =>
      r !== row &&
      r.srcUnitId === actorId &&
      ON_GCD_SPELL_IDS.has(r.spellId) &&
      (r.timestamp < atMs ||
        (r.timestamp === atMs && (r.logLine.lineIndex ?? line) <= line)) &&
      atMs - r.timestamp < GCD_FLOOR_MS - CAST_ROW_LAG_MAX_MS,
  );
  if (crowded) return gates;
  const since = own.clock(ms);
  if (since === null || own.clock(atMs) !== since) return gates;
  // Reuse the strict reader including the original row only. This rejects
  // resync batches, reshifts, stasis replays and ambiguous companion rows.
  const seen = own.gcd(id, atMs, since, line);
  if (
    seen.code !== "gcd-recent-confirmed-press" ||
    !seen.refs.includes("L" + line) ||
    !seen.refs.includes(actorId + "@" + atMs + "/" + original)
  )
    return gates;

  const slot: AlternativeConstraint = {
    key: "gcd",
    code: "gcd-replacement-slot",
    state: "supported",
    required: false,
    reason:
      "The original instant occupied one shared GCD slot. Exchange only, losing the original effect. No additional press or queue state inferred",
    refs: [
      ...before.refs,
      "L" + line,
      "slot:" + actorId + "@" + atMs + "/" + original,
      "instead:" + actorId + "@" + atMs + "/" + id,
      ...[original, id].map(
        (s) => "DB2:StartRecoveryCategory/" + s + "/" + categories.global,
      ),
    ],
  };
  return gates.map((g) => (g === before ? slot : g));
}
