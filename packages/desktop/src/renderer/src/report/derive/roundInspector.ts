import {
  analyzeMitigationTiming,
  buildRescueState,
  combatUpToRoundOver,
  createRoundDefense,
  peerMedallionWindows,
  roundEvidence,
  roundState,
} from "@gladlog/analysis";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { loadAnalysisData } from "../../analysisData";
import { toLegacySafe } from "./legacySource";
import { pendingRoundStreams } from "./rawStreamsCache";
import { sourceMemo } from "./sourceMemo";
import type { ReportSource } from "./types";

function lazy<T>(read: () => T) {
  let value: T | undefined;
  return () => (value ??= read());
}

// All panels use the same round boundary. Opening one does not build the others.
async function roundSession(source: ReportSource) {
  await loadAnalysisData();
  const streams = await pendingRoundStreams(source);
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
      const owner = allies.find((u) => u.id === combat.playerId);
      const replay = lazy(() => {
        if (!allies.length || !enemies.length) throw Error("missing roster");
        const defense = createRoundDefense(combat, allies, enemies);
        return {
          ...roundState(combat, allies, enemies, defense, streams, "round-display"),
          ownerIndex: owner ? allies.indexOf(owner) : 0,
          hasRaw: !!streams?.available,
          shields: defense.lives,
          start: combat.startTime,
        };
      });
      const rescue = lazy(() => buildRescueState(combat, replay()));
      return {
        replay,
        rescue,
        evidence: lazy(() => roundEvidence(combat, replay(), rescue())),
        timing: lazy(() => ({
          start: combat.startTime,
          report: analyzeMitigationTiming(combat),
        })),
        peers: lazy(() => ({
          ownerId: owner?.id,
          windows: owner
            ? peerMedallionWindows(combat, allies, enemies, owner)
            : [],
        })),
      };
    },
  );
}
export async function inspectRound(source: ReportSource) {
  return (await roundSession(source)).replay();
}
export async function inspectEvidence(source: ReportSource) {
  return (await roundSession(source)).evidence();
}
export async function inspectRescue(source: ReportSource) {
  return (await roundSession(source)).rescue();
}
export async function inspectTiming(source: ReportSource) {
  return (await roundSession(source)).timing();
}
export async function inspectPeers(source: ReportSource) {
  return (await roundSession(source)).peers();
}
