import { type AtomicArenaCombat, CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { EVENT_COOLDOWN_REDUCTIONS } from "../data/talentScriptedCooldowns";
import { CD_INSTANT_SLACK_S, conditionalCooldownsOf, type IMajorCooldownInfo } from "../utils/cooldowns";
import { hasLiveRelist, RESYNC_BATCH_SPAN_MS } from "../utils/resyncBatch";
import { recordedPassiveRank, talentOwnershipFromTables } from "../utils/talentOwnership";
import { verifiedOpeningTalents } from "./actionOpening";

const button = "471195", unbreakable = "114154", tirion = "414720", arms = "432866";
export const armamentOpportunityIds = () => [button, unbreakable, tirion, arms];
export const isArmamentButton = (id: string) => id === button;

// Holy only. The two static masks (127297, 1084066) price 600 × .70
// and optionally × .60. Prepay both possible opening Armaments, then
// every new application or refresh, even if it has not expired yet.
// An unmatched loss is another possible refund. Never transfer credits
// into the legacy ledger or infer that a reset actually occurred.
export function armamentOpportunities(
  combat: AtomicArenaCombat, actor: ICombatUnit, entry: IMajorCooldownInfo,
  ms: number, remaining: number, allowance: number,
) {
  const spend = entry.casts.at(-1);
  const rule = EVENT_COOLDOWN_REDUCTIONS[arms];
  const ids = rule?.triggerOwnAuraEndIds;
  if (actor.spec !== CombatUnitSpec.Paladin_Holy || entry.spellId !== button ||
      !spend || spend.freeRecast || spend.timedAtLatest || spend.unreleased ||
      spend.bonusChargeSpent || spend.bonusChargeHeld || spend.freeRecastUntil != null ||
      entry.charges !== 1 || entry.sharedCasts?.length || entry.rateWindows?.length ||
      entry.chargeEffects || conditionalCooldownsOf(button).length ||
      !rule?.targets.includes(button) || rule.seconds !== 15 || ids?.length !== 2 ||
      recordedPassiveRank(actor, arms)?.count !== 1 ||
      recordedPassiveRank(actor, unbreakable)?.count !== 1) return;
  const shorter = recordedPassiveRank(actor, tirion)?.count === 1;
  if (!shorter && talentOwnershipFromTables(actor, tirion) !== "no") return;
  const base = shorter ? 252 : 420;
  const roster = verifiedOpeningTalents(combat, actor, ms);
  const from = combat.startTime + Math.round(spend.timeSeconds * 1000);
  if (!roster || entry.cooldownSeconds !== base || from <= combat.startTime ||
      hasLiveRelist(actor, from) || !(allowance > 0 && allowance < 1)) return;
  const heals = actor.healOut.filter(h => h.srcUnitId === actor.id && h.spellId === button &&
    h.logLine.event === LogEvent.SPELL_HEAL && h.amount > 0 && h.timestamp === from &&
    h.logLine.timestamp === from && h.logLine.lineIndex != null);
  const presses = actor.spellCastEvents.filter(p => p.srcUnitId === actor.id &&
    p.logLine.event === LogEvent.SPELL_CAST_SUCCESS && rule.targets.includes(p.spellId) &&
    p.timestamp >= from && p.timestamp < ms);
  const [press] = presses, [heal] = heals;
  if (presses.length !== 1 || !press || press.spellId !== button || press.timestamp !== from ||
      press.logLine.timestamp !== from || press.logLine.lineIndex == null ||
      heals.length !== 1 || !heal || !heal.destUnitId || heal.destUnitId !== press.destUnitId ||
      heal.logLine.lineIndex === press.logLine.lineIndex || ms - from <= RESYNC_BATCH_SPAN_MS) return;

  const refs = ["roster-relative-line:" + roster.row, "L" + heal.logLine.lineIndex, "L" + press.logLine.lineIndex];
  const open = new Set(ids);
  let opportunities = open.size;
  for (const a of actor.auraEvents) {
    if (a.destUnitId !== actor.id || !ids.includes(a.spellId) || a.timestamp < from || a.timestamp >= ms) continue;
    if (a.logLine.timestamp !== a.timestamp || a.logLine.lineIndex == null || a.srcUnitId !== actor.id) return;
    if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      if (!open.delete(a.spellId)) opportunities++;
    } else if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED || a.logLine.event === LogEvent.SPELL_AURA_REFRESH) {
      if (a.logLine.event === LogEvent.SPELL_AURA_REFRESH && !open.has(a.spellId)) opportunities++;
      opportunities++;
      open.add(a.spellId);
    } else return;
    refs.push("L" + a.logLine.lineIndex);
  }
  // The 20% allowance is a safety margin, not a game mechanic.
  const earliest = (base - opportunities * rule.seconds) * (1 - allowance);
  if (!(remaining > CD_INSTANT_SLACK_S && Math.floor(earliest * 1000) > ms - from + CD_INSTANT_SLACK_S * 1000)) return;
  return {
    state: "restricted" as const, code: "armament-opportunities",
    reason: "Even prepaying both opening Armaments and all visible grants leaves the matched Holy Lay on Hands recovering",
    refs: [...refs, "base:" + base, "prepaid:" + opportunities, "shortenedSeconds:" + earliest],
  };
}
