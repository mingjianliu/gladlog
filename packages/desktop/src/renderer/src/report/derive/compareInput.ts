import {
  combatUpToRoundOver,
  computeDpsMetrics,
  computeHealerMetrics,
  enemyCompArchetype,
  enemyCompSignature,
  heroBuildGroupOf,
  isHealerSpec,
  specToString,
} from "@gladlog/analysis";
import datagenManifest from "@gladlog/analysis/src/data/datagen-manifest.json";

import { resolveOwner } from "./analysisInput";
import { toLegacySafe } from "./legacySource";
import type { ReportSource } from "./types";

/**
 * What the comparison service (main/compare.ts) is asked with — the one entry
 * point shared by ProComparisonVerified and the batch driver: the log owner's
 * metrics, spec and talents, and the enemy comp. Defensive: any shape mismatch
 * yields null (the page disables its button) rather than crashing.
 *
 * Which of the metrics may be ranked is not decided here: main asks the
 * reference corpus (`incomparableMetrics`).
 */
export function buildCompareInput(source: ReportSource, matchId: string) {
  try {
    // toLegacySafe, not bare toLegacyMatch (desktop-dev rule): a doc with a
    // stripped event array throws inside the conversion, the catch below
    // turns that into null, and the comparison silently becomes impossible
    // for that match. Production docs are complete today (measured 100/100 on
    // the library), so this is hardening plus making the trimmed test fixture
    // usable — not a behavior change.
    const legacy = toLegacySafe(source);
    const players = Object.values(legacy.units).filter((u) => u.info);
    // owner = the player who recorded the log — the SAME predicate as the
    // AI panel (`resolveOwner`: playerId matched against a Friendly unit,
    // falling back to the friendly healer). Used to be an inline copy of
    // that chain (#10 residual, consolidated 2026-09-02); a DPS recorder
    // uses the DPS metric set (pro-comparison P1).
    const owner = resolveOwner(legacy);
    if (!owner) return null;
    const enemies = players.filter((u) => u.reaction !== owner.reaction);
    // Pipeline T507 (user ruling R137): the comparison's per-minute
    // numbers are taken over the analysed span — the round up to its first
    // untraded death or a leave, the round the prompt reads (branch review
    // 85-tk-L3-T490-2 #3: 3 control casts read 1.46 / min over the logged
    // 123.6 s and 1.85 over the analysed 97.4 s; the healer's value
    // differed in 194 | 64 rounds of 605 | 1215)
    const analysed = combatUpToRoundOver(legacy);
    const metrics = isHealerSpec(owner.spec)
      ? computeHealerMetrics(analysed, owner.name)
      : computeDpsMetrics(analysed, owner.name);
    const talents = (owner.info?.talents ?? [])
      .map((t: { id1: number }) => t.id1)
      .filter(Boolean);
    // #37 缺口二: same predicate as the corpus builder. Before the talent
    // map finishes its background load this returns "*" (build-agnostic) —
    // lookupCell then just falls back a tier, never guesses.
    const heroGroup = heroBuildGroupOf(owner.info?.talents);
    return {
      matchId,
      healerMetrics: metrics as unknown as Record<string, number | null>,
      enemyComp: enemyCompSignature(enemies.map((e) => specToString(e.spec))),
      spec: specToString(owner.spec),
      talents,
      heroGroup,
      bracket: legacy.startInfo?.bracket ?? "unknown",
      archetype: enemyCompArchetype(enemies),
      wowBuild: (datagenManifest as { build?: string }).build ?? "0.0.0.0",
    };
  } catch {
    return null;
  }
}
