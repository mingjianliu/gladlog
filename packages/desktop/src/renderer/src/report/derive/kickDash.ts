import { analyzeKickAudit, type IKickAuditEntry } from "@gladlog/analysis";
import {
  CombatUnitReaction,
  type IArenaMatch,
  type ICombatUnit,
} from "@gladlog/parser-compat";

import { analysedEndSeconds } from "./analysedSpan";
import { MISSED_KICK_TEXT, missedKickLabel } from "./kickText";
import { toLegacySafe } from "./legacySource";
import { sourceMemo } from "./sourceMemo";
import { type TimeRange, tInRange } from "./timeRange";
import type { ReportSource } from "./types";

export interface KickDashRow {
  unitId: string;
  name: string;
  classId: number;
  reaction: "Friendly" | "Hostile";
  /** Opposing-team SPELL_INTERRUPT events, including those from owned pets. */
  loggedInterrupts: number;
  hasLoggedInterruptsAfterEnd: boolean;
  landed: number;
  juked: number;
  missed: number;
  /** Of `missed`: the kicks the log refused at a live cast (target immune
   *  to it, or reflecting it) — listed, not called missed (user ruling A12,
   *  `missedKickLabel`). Still inside `missed` and the rate's denominator:
   *  nothing was stopped. */
  refused: number;
  /** The kick's own silence went onto a target that was not casting
   *  (Silence, Strangulate): no cast stopped, but not a miss either. */
  silenced: number;
  unknown: number;
  total: number;
  /** landed / (landed+juked+missed+silenced); unknown (old archives with no
   *  cast-bar data) is excluded from the denominator. null = no decidable
   *  kick. A silenced kick stays in the denominator, as it did while the
   *  audit still called it "missed" or "juked" — the rate is unchanged by
   *  the label (the audit says "silenced" only where cast-bar data exists). */
  landedRate: number | null;
  entries: IKickAuditEntry[];
  /** the analysed end of the round, seconds, when it is before the log's
   * (T507 / R137): an entry after it is listed and marked by the panel */
  analysedEndS?: number;
}

function loggedInterruptsByPlayer(
  combat: IArenaMatch,
  players: ICombatUnit[],
  analysedEndS: number | undefined,
  range?: TimeRange | null,
) {
  const playerById = new Map(players.map((p) => [p.id, p]));
  const playerOf = (id: string) =>
    playerById.get(id) ?? playerById.get(combat.units[id]?.ownerId ?? "");
  const counts = new Map<string, { count: number; afterEnd: boolean }>();
  const seen = new Set<string>();
  for (const unit of Object.values(combat.units)) {
    for (const events of [unit.actionOut, unit.actionIn]) {
      for (const event of events) {
        if (event.logLine.event !== "SPELL_INTERRUPT") continue;
        const tS = (event.timestamp - combat.startTime) / 1000;
        if (!tInRange(tS, range)) continue;
        const owner = playerOf(event.srcUnitId);
        const target = playerOf(event.destUnitId);
        if (
          !owner?.info || !target?.info || owner.info.teamId === target.info.teamId
        )
          continue;
        // The parser mirrors each raw event on the source and destination.
        // Older logs lack source line indices, so use the exact event fields.
        const line = event.logLine.lineIndex;
        const key =
          line === undefined
            ? `${event.timestamp}|${event.srcUnitId}|${event.destUnitId}|${event.spellId}|${event.extraSpellId ?? ""}`
            : `line:${line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const count = counts.get(owner.id) ?? { count: 0, afterEnd: false };
        count.count++;
        if (analysedEndS !== undefined && tS > analysedEndS)
          count.afterEnd = true;
        counts.set(owner.id, count);
      }
    }
  }
  return counts;
}

/**
 * Interrupt dashboard (backlog #2): the kick audit aggregated per player on both
 * teams. Every judgement is consumed from analysis's analyzeKickAudit (the same
 * predicate as the burst ledger's "interrupt audit") — the ledger only looks at
 * the friendly side and paginates per player, so this adds the enemy side and a
 * whole-match comparison. The logged outcomes count comes from parser events.
 */
/** range (time-window linkage ①): the judgements are computed on the full
 * stream (so landed pairings are unaffected by window boundaries), and only
 * afterwards are the entries filtered by atSeconds — filtering at the fact
 * layer, see derive/timeRange.ts. */
function deriveKickDashUncached(
  source: ReportSource,
  range?: TimeRange | null,
): KickDashRow[] {
  try {
    const legacy = toLegacySafe(source);
    const analysedEndS = analysedEndSeconds(source);
    const players = Object.values(legacy.units).filter((u) => u.info);
    const friends = players.filter(
      (u) => u.reaction === CombatUnitReaction.Friendly,
    );
    const enemies = players.filter(
      (u) => u.reaction === CombatUnitReaction.Hostile,
    );
    if (friends.length === 0 || enemies.length === 0) return [];
    const logged = loggedInterruptsByPlayer(
      legacy,
      [...friends, ...enemies],
      analysedEndS,
      range,
    );

    const rows: KickDashRow[] = [];
    for (const p of players) {
      const opponents =
        p.reaction === CombatUnitReaction.Friendly ? enemies : friends;
      const entries = analyzeKickAudit(p, opponents, legacy).filter((e) =>
        tInRange(e.atSeconds, range),
      );
      const loggedInterrupts = logged.get(p.id);
      if (entries.length === 0 && !loggedInterrupts) continue;
      const count = (r: IKickAuditEntry["result"]) =>
        entries.filter((e) => e.result === r).length;
      const landed = count("landed");
      const juked = count("juked");
      const missed = count("missed");
      const silenced = count("silenced");
      const decided = landed + juked + missed + silenced;
      rows.push({
        unitId: p.id,
        name: p.name,
        classId: Number(p.class),
        reaction:
          p.reaction === CombatUnitReaction.Friendly ? "Friendly" : "Hostile",
        loggedInterrupts: loggedInterrupts?.count ?? 0,
        hasLoggedInterruptsAfterEnd: loggedInterrupts?.afterEnd ?? false,
        landed,
        juked,
        missed,
        refused: entries.filter(
          (e) =>
            e.result === "missed" && missedKickLabel(e) !== MISSED_KICK_TEXT,
        ).length,
        silenced,
        unknown: count("unknown"),
        total: entries.length,
        landedRate: decided > 0 ? landed / decided : null,
        entries,
        ...(analysedEndS !== undefined ? { analysedEndS } : {}),
      });
    }
    // Our side first, and within each group sorted by cast count descending
    // (the main interrupter on top)
    return rows.sort(
      (a, b) =>
        (a.reaction === "Friendly" ? 0 : 1) -
          (b.reaction === "Friendly" ? 0 : 1) || b.total - a.total,
    );
  } catch {
    return [];
  }
}

/** deriveKickDashUncached; the whole-match call (no range) is kept per source object
 * across mounts (see sourceMemo.ts). */
export function deriveKickDash(
  source: ReportSource,
  range?: TimeRange | null,
): ReturnType<typeof deriveKickDashUncached> {
  if (range != null) return deriveKickDashUncached(source, range);
  return sourceMemo(source, "deriveKickDash", () =>
    deriveKickDashUncached(source, range),
  );
}
