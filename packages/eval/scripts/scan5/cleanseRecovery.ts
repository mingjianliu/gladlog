/** A successful curse removal by a mage or a non-healer druid spends
 * its DB2 cooldown. Compare the untalented value before any modifiers. */
import { fmtFactTime } from "@gladlog/analysis/src/analysis/factFormat";
import { effectiveCooldownSeconds, getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  cleanseRecoveryOf,
  type IDispelSummary,
  reconstructDispelSummary,
  removalSpellIdsFor,
  spentOrdinaryRemovals,
} from "@gladlog/analysis/src/utils/dispelAnalysis";
import { CombatUnitSpec } from "@gladlog/parser-compat";

import type { IRoundCtx } from "./ctx";

export const CHECKS = ["curseRemovalBaseCooldown", "spentOwnerCleanseNamed"] as const;

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  if (ctx.menu.includes("ownerDispelSpell=")) {
    const friends = ctx.players.filter((p) => p.reaction === owner.reaction);
    const enemies = ctx.players.filter((p) => p.reaction !== owner.reaction);
    checkNamedRemoval(ctx, reconstructDispelSummary(
      friends, enemies, ctx.legacy,
      ctx.units.filter((u) => u.ownerId && friends.some((p) => p.id === u.ownerId)),
      ctx.units.filter((u) => u.ownerId && enemies.some((p) => p.id === u.ownerId)),
    ));
  }
  switch (owner.spec) {
    case CombatUnitSpec.Mage_Arcane:
    case CombatUnitSpec.Mage_Fire:
    case CombatUnitSpec.Mage_Frost:
    case CombatUnitSpec.Druid_Balance:
    case CombatUnitSpec.Druid_Feral:
    case CombatUnitSpec.Druid_Guardian:
      for (const id of removalSpellIdsFor(owner, "Curse")) {
        ctx.bump("curseRemovalBaseCooldown");
        const base = effectiveCooldownSeconds(id);
        const actual = cleanseRecoveryOf(id).cooldownSeconds;
        if (!base || actual !== base)
          ctx.violate("curseRemovalBaseCooldown", id, ctx.start, id,
            `base cooldown ${actual}s, expected ${base}s from DB2`);
      }
  }
}

// Match the rendered tenth, then use the underlying window for the recharge.
export function checkNamedRemoval(
  ctx: IRoundCtx,
  summary: Pick<IDispelSummary, "allyCleanse" | "missedCleanseWindows" | "lateCleanseWindows">,
): void {
  for (const line of ctx.menu.split("\n")) {
    const m = / type=missed-cleanse t=([\d.]+)s units=(\S+) facts=\{.*?cc=([^,}]+),.*?ownerDispelSpell=([^,}]+)/.exec(line);
    if (!m) continue;
    const target = ctx.byName.get(m[2]!) ?? ctx.unitOfPid(m[2]);
    if (!target) continue;
    const windows = line.includes("latencyS=")
      ? summary.lateCleanseWindows : summary.missedCleanseWindows;
    const hits = windows.filter((w) =>
      !w.targetCharmed && w.targetName === target.name &&
      fmtFactTime(w.timeSeconds) === m[1] && w.spellName === m[3],
    );
    if (hits.length !== 1) continue;
    const w = hits[0]!;
    ctx.bump("spentOwnerCleanseNamed");
    const spent = spentOrdinaryRemovals(
      [ctx.owner], summary.allyCleanse, w.dispelType,
      w.timeSeconds, w.timeSeconds + w.durationSeconds,
    );
    for (const { spellId } of spent) {
      if (m[4]!.split("、").includes(getEnglishSpellName(spellId)))
        ctx.violate("spentOwnerCleanseNamed", spellId, ctx.start + w.timeSeconds * 1000,
          `${spellId}#${w.timeSeconds}`, "Owner removal spent throughout the window", line);
    }
  }
}
