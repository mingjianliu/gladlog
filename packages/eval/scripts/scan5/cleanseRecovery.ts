/** A successful curse removal by a mage or a non-healer druid spends
 * its DB2 cooldown. Compare the untalented value before any modifiers. */
import { fmtFactTime } from "@gladlog/analysis/src/analysis/factFormat";
import { effectiveCooldownSeconds, getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  cleanseOpportunitiesForRound,
  cleanseRecoveryOf,
  type IDispelSummary,
  outOfCleanses,
  reconstructDispelSummary,
  removalSpellIdsFor,
} from "@gladlog/analysis/src/utils/dispelAnalysis";
import { CombatUnitSpec } from "@gladlog/parser-compat";

import type { IRoundCtx } from "./ctx";

export const CHECKS = ["curseRemovalBaseCooldown", "spentOwnerCleanseNamed", "spentTeamCleanseNamed", "cleanseLatency", "falseTeamCleanseExemption", "lateCleanseReach"] as const;

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  if (ctx.players.length) {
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
  const friends = ctx.players.filter(p => p.reaction === ctx.owner.reaction);
  const enemies = ctx.players.filter(p => p.reaction !== ctx.owner.reaction);
  const pets = ctx.units.filter(u => u.ownerId && friends.some(p => p.id === u.ownerId));
  const { activeFor, actionableFor } = cleanseOpportunitiesForRound(friends, enemies, ctx.legacy, pets,
    ctx.units.filter(u => u.ownerId && enemies.some(p => p.id === u.ownerId)));
  // Check suppressed windows too. A false exemption can leave no menu line.
  const unavailable = (w: (typeof summary.missedCleanseWindows)[number], target: IRoundCtx["players"][number]) => {
    const at = ctx.start + Math.round(w.timeSeconds * 1000);
    const end = at + Math.round(w.durationSeconds * 1000);
    const { activeDispellers, removalIds, charmed } = activeFor(w.dispelType, target, at, end);
    if (!activeDispellers.length) return undefined;
    return activeDispellers.every(p => outOfCleanses(
      p, w.dispelType, at, end, ctx.start, summary.allyCleanse, pets, removalIds(p), charmed,
    ));
  };
  for (const w of summary.missedCleanseWindows) {
    if (!w.cleanseWasOnCD) continue;
    const target = ctx.byName.get(w.targetName);
    if (!target) continue;
    ctx.bump("falseTeamCleanseExemption");
    if (unavailable(w, target) === false)
      ctx.violate("falseTeamCleanseExemption", w.spellId, ctx.start + w.timeSeconds * 1000,
        `${w.spellId}#${w.timeSeconds}`, "A held removal still leaves time to react", w.spellName);
  }
  for (const line of ctx.menu.split("\n")) {
    const m = / type=missed-cleanse t=([\d.]+)s units=(\S+) facts=\{.*?cc=([^,}]+)/.exec(line);
    if (!m) continue;
    const target = ctx.byName.get(m[2]!) ?? ctx.unitOfPid(m[2]);
    if (!target) continue;
    const windows = line.includes("latencyS=")
      ? summary.lateCleanseWindows : summary.missedCleanseWindows;
    const hits = windows.filter((w) =>
      w.targetName === target.name &&
      fmtFactTime(w.timeSeconds) === m[1] && w.spellName === m[3],
    );
    if (hits.length !== 1) continue;
    const w = hits[0]!;
    const at = ctx.start + Math.round(w.timeSeconds * 1000);
    const latency = /latencyS=([\d.]+)/.exec(line);
    const end = at + Math.round(w.durationSeconds * 1000);
    const { choices, seconds } = actionableFor(w.dispelType, target, at, end, summary.allyCleanse, !!latency);
    if (latency) {
      ctx.bump("lateCleanseReach");
      ctx.bump("cleanseLatency");
      if (!choices.length && !unavailable(w, target))
        ctx.violate("lateCleanseReach", w.spellId, at,
          `${w.spellId}#${w.timeSeconds}`, "No uninterrupted opportunity in reach", line);
      else if (seconds === undefined || Math.round(seconds) !== Number(latency[1]))
        ctx.violate("cleanseLatency", w.spellId, at,
          `${w.spellId}#${w.timeSeconds}`, "Latency differs from the first actionable interval", line);
    } else {
      ctx.bump("spentTeamCleanseNamed");
      if (!choices.length)
        ctx.violate("spentTeamCleanseNamed", w.spellId, at,
          `${w.spellId}#${w.timeSeconds}`, "No actionable removal leaves time to react", line);
    }
    const named = /ownerDispelSpell=([^,}]+)/.exec(line);
    if (!named) continue;
    ctx.bump("spentOwnerCleanseNamed");
    const ready = choices.filter(c => c.unitId === ctx.owner.id);
    for (const name of named[1]!.split("、")) {
      if (ready.some(c => getEnglishSpellName(c.spellId) === name)) continue;
      const id = removalSpellIdsFor(ctx.owner, w.dispelType, w.targetCharmed)
        .find(spellId => getEnglishSpellName(spellId) === name) ?? w.spellId;
      ctx.violate("spentOwnerCleanseNamed", id, at,
        `${id}#${w.timeSeconds}`, "Owner button lacks the claimed opportunity", line);
    }
  }
}
