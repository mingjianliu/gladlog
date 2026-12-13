import {
  combatUpToRoundOver,
  createRoundDefense,
  ensureAnalysisData,
  roundState,
} from "@gladlog/analysis";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { toLegacySafe } from "./legacySource";
import { pendingRoundStreams } from "./rawStreamsCache";
import { sourceMemo } from "./sourceMemo";
import type { ReportSource } from "./types";

export async function inspectRound(source: ReportSource) {
  await ensureAnalysisData();
  const streams = await pendingRoundStreams(source.id);
  return sourceMemo(
    source,
    streams?.available ? "round-inspector:raw" : "round-inspector",
    () => {
      const combat = combatUpToRoundOver(toLegacySafe(source));
      const players = Object.values(combat.units).filter((u) => u.info);
      const allies = players.filter(
        (u) => u.reaction === CombatUnitReaction.Friendly,
      );
      const enemies = players.filter(
        (u) => u.reaction === CombatUnitReaction.Hostile,
      );
      if (!allies.length || !enemies.length) throw Error("missing roster");
      const defense = createRoundDefense(combat, allies, enemies);
      return {
        ...roundState(combat, allies, enemies, defense, streams),
        ownerIndex: Math.max(
          0,
          allies.findIndex((u) => u.id === combat.playerId),
        ),
        hasRaw: !!streams?.available,
        shields: defense.lives,
        start: combat.startTime,
      };
    },
  );
}
