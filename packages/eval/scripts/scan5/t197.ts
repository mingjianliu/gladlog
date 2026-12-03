/**
 * scan5/t197.ts — pipeline T197 (GH #221 group 1): the desktop death card's
 * 更省替代 names a shorter-cooldown save the dying unit could not press.
 *
 * The card puts, beside each immunity a unit died with (`[DEATH]`'s unused
 * immunity, `buildDeathOutcomeSummary`), the cheaper saves of its own ledger
 * (`cheaperDefensivesAtDeath`, the card's own function, called here with what
 * the card hands it: the round, both sides, each side's summary). Once per
 * round, every such immunity with a ledger row:
 *
 *  - `deathCheaperUnpressable`: an alternative the card names had no free
 *    stretch to be pressed in the lethal window — the death block's own
 *    reading of a missed option (`deathOptionLock`: controls, silences, a
 *    kick lockout on its school, a stun the game does not let it through).
 *    Violation per named alternative. Kind = the dying unit's side, and
 *    `immunity locked too` when the card says 当时被控 of the immunity itself.
 *  - `deathCheaperReadyWhileFree` (T464, codex 85-tk-L8-T464-1 #1):
 *    counted — every alternative the card names. The gate above asks for a
 *    free stretch anywhere in the lethal window, the readiness for the
 *    death's instant: a violation when the alternative came off cooldown
 *    inside the lethal window and the unit had no free stretch
 *    (`MIN_FREE_GAP_SECONDS`) from then to the death (`deathWindowFreedom`
 *    over that span). Kinds: whether the ready stretch is one the 3 s grace
 *    trim dropped (`availableWindows` lacks it — offered since T464) or not
 *    (offered before it too). wsl2 scan T464-3, before the gate
 *    (`readyWhileFreeBeforeDeath`): 605 2 of 77 | 1215 0 of 53. The check
 *    re-derives the span and its freedom on its own.
 */
import { enemySourceIds } from "@gladlog/analysis/src/utils/cannotCastIntervals";
import { analyzePlayerCCAndTrinket } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  extractMajorCooldowns,
  unitCooldownEntry,
} from "@gladlog/analysis/src/utils/cooldowns";
import {
  buildDeathOutcomeSummary,
  cheaperAlternativesLedger,
  cheaperDefensivesAtDeath,
  deathOptionLock,
  deathWindowFreedom,
  LETHAL_WINDOW_SECONDS,
  MIN_FREE_GAP_SECONDS,
} from "@gladlog/analysis/src/utils/deathOutcomeAnalysis";
import {
  type AtomicArenaCombat,
  CombatUnitReaction,
  type ICombatUnit,
} from "@gladlog/parser-compat";

import { fmtS, type IRoundCtx } from "./ctx";

export const CHECKS = [
  "deathCheaperUnpressable",
  "deathCheaperReadyWhileFree",
] as const;

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const legacy = ctx.legacy as AtomicArenaCombat;
  const players = ctx.players as ICombatUnit[];
  if (!players.some((p) => (p.deathRecords ?? []).length > 0)) return;
  const allUnits = ctx.units as ICombatUnit[];
  // the card's inputs (desktop `derive/deathRecap.ts`)
  const ccSummaries = players.map((p) => {
    const opponents = players.filter((o) => o.reaction !== p.reaction);
    const oppIds = new Set(opponents.map((o) => o.id));
    return analyzePlayerCCAndTrinket(
      p,
      opponents,
      legacy,
      allUnits.filter((u) => u.ownerId && oppIds.has(u.ownerId)),
    );
  });
  const cdsByUnit = new Map(
    players.map((p) => [p.id, extractMajorCooldowns(p, legacy)]),
  );
  const resolved = (unit: { id: string }, spellId: string) =>
    cdsByUnit.get(unit.id)?.find((c) => c.spellId === spellId) ??
    unitCooldownEntry(unit as ICombatUnit, legacy, spellId);
  const outcomeCombat = {
    startTime: legacy.startTime,
    endTime: legacy.endTime,
    zoneId: legacy.startInfo.zoneId,
  };
  const sides = [
    CombatUnitReaction.Friendly,
    CombatUnitReaction.Hostile,
  ] as const;
  for (const side of sides) {
    const own = players.filter((p) => p.reaction === side);
    const other = players.filter((p) => p.reaction !== side);
    if (own.length === 0) continue;
    const cannotCastSourceIds = enemySourceIds(other, allUnits);
    const { events } = buildDeathOutcomeSummary(
      outcomeCombat,
      own,
      ccSummaries,
      resolved,
      cannotCastSourceIds,
      allUnits,
    );
    for (const ev of events) {
      const unit = own.find((p) => p.name === ev.deadPlayer);
      if (!unit) continue;
      // the card's own ledger, for the listed immunity's row and for the
      // alternatives (T440)
      const altCds = cheaperAlternativesLedger(unit as ICombatUnit, legacy);
      for (const imm of ev.availableImmunities) {
        const cd = altCds.find((c) => c.spellId === imm.spellId);
        if (!cd) continue;
        ctx.bump("deathCheaperUnpressable");
        const at = {
          unit,
          atSeconds: ev.atSeconds,
          cannotCastSourceIds,
          combat: outcomeCombat,
          roundUnits: allUnits,
          enemies: other,
        };
        const offered = cheaperDefensivesAtDeath({
          ...at,
          unpressed: cd,
          victimCds: altCds,
        });
        for (const name of offered) {
          const alt = altCds.find(
            (c) => c.spellName === name && c.spellId !== cd.spellId,
          );
          if (!alt) continue;
          {
            const F = "deathCheaperReadyWhileFree";
            ctx.bump(F);
            const holds = (w: { fromSeconds: number; toSeconds: number }) =>
              ev.atSeconds >= w.fromSeconds && ev.atSeconds <= w.toSeconds;
            const w = (alt.readyWindows ?? alt.availableWindows).find(holds);
            const readyS = w ? ev.atSeconds - w.fromSeconds : 0;
            if (w && readyS < LETHAL_WINDOW_SECONDS) {
              const free =
                readyS > 0
                  ? deathWindowFreedom(
                      unit as ICombatUnit,
                      cannotCastSourceIds,
                      legacy.startTime,
                      ev.atSeconds,
                      readyS,
                      alt.spellId,
                      allUnits,
                      { startTime: legacy.startTime, endTime: legacy.endTime },
                      true,
                    )
                  : null;
              if (!free || free.longestFreeS < MIN_FREE_GAP_SECONDS)
                ctx.violate(
                  F,
                  alt.availableWindows.some(holds)
                    ? "ready stretch over the grace (offered before T464 too)"
                    : "ready stretch under the grace (offered since T464)",
                  ctx.start + ev.atSeconds * 1000,
                  `${unit.id}#${Math.floor(ev.atSeconds)}#${alt.spellId}`,
                  `died ${fmtS(ev.atSeconds)} with ${imm.spellName} unused — the card offers ${name} (${alt.spellId}), ready for the last ${readyS.toFixed(1)}s, of which ${free?.longestFreeS.toFixed(1) ?? "0"}s free`,
                );
            }
          }
          const lock = deathOptionLock({
            ...at,
            optionSpellId: alt.spellId,
            optionOnSelf: true,
          });
          if (!lock.locked) continue;
          ctx.violate(
            "deathCheaperUnpressable",
            `${side === CombatUnitReaction.Friendly ? "friendly" : "enemy"}${imm.wasInCC ? " immunity locked too" : ""}`,
            ctx.start + ev.atSeconds * 1000,
            `${unit.id}#${Math.floor(ev.atSeconds)}#${alt.spellId}`,
            `died ${fmtS(ev.atSeconds)} with ${imm.spellName} unused — the card offers ${name} (${alt.spellId}), which had ${lock.freedom?.longestFreeS.toFixed(1) ?? "?"}s free in the lethal window`,
          );
        }
      }
    }
  }
}
