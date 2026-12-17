import type { ICombatUnit } from "@gladlog/parser-compat";

import { refusedCooldownRows } from "../context/kitUnusedNote";
import {
  type IMajorCooldownInfo,
  isPressOfCooldown,
  talentReplacementsOf,
} from "../utils/cooldowns";
import type { RawStreams } from "../utils/rawStreams";
import {
  CD_HOARD_RESPONSE_S,
  isDefensiveCdResponse,
} from "./candidates/cooldownTiming";
import { ownerPressEvents } from "./candidates/shared";
import type { CandidateEvent, DefensiveAttempt } from "./types";

/** A bounded observation, not a retry or reachability judgment. Preserve the
 * order of distinct milliseconds, without ordering rows at the same instant. */
export function defensiveAttemptsBefore(
  owner: ICombatUnit,
  cds: readonly IMajorCooldownInfo[],
  raw: RawStreams,
  startMs: number,
  endS: number,
): DefensiveAttempt[] {
  if (!raw.available) return [];
  const to = Math.round(endS * 1000);
  const from = Math.max(0, to - CD_HOARD_RESPONSE_S * 1000);
  const failures = raw.castFailed.filter(
    (h) =>
      h.unitGuid === owner.id &&
      Math.round(h.tSeconds * 1000) >= from &&
      Math.round(h.tSeconds * 1000) <= to,
  );
  if (!failures.length) return [];
  const replacements = talentReplacementsOf(owner);
  const successes = ownerPressEvents(owner).filter(
    (e) =>
      e.logLine.timestamp - startMs >= from &&
      e.logLine.timestamp - startMs <= to,
  );
  const rows: DefensiveAttempt[] = [];
  for (const cd of cds) {
    if (!isDefensiveCdResponse(cd)) continue;
    const refused = refusedCooldownRows(failures, owner, cd, endS);
    if (!refused.length) continue;
    const successesMs = successes
      .filter((e) =>
        isPressOfCooldown(e, cd.spellId, cd.spellName, replacements, owner),
      )
      .map((e) => e.logLine.timestamp - startMs)
      .sort((a, b) => a - b);
    rows.push({
      spellId: cd.spellId,
      spell: cd.spellName,
      refused,
      successesMs,
    });
  }
  return rows;
}

export function isAttemptWindow(e: Readonly<CandidateEvent>): boolean {
  return e.type === "death" && e.facts.side === "friendly";
}
