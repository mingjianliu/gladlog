import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { cooldownMayReturnEarlyFor, unitCooldownOf } from "@gladlog/analysis/src/utils/cooldowns";
import { isNoPlayerPressRow } from "@gladlog/analysis/src/utils/pressRow";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { type AtomicArenaCombat, CombatUnitPowerType, type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { openingSide } from "./actionOpening";

const id = "1253593";
const carrier = "1253591";

/** A directly paid Void Shield can price the ordinary shield once both
 * its own effect and carrier consumption are in the recorded prefix. */
export function paidVoidShieldTail(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  press: ISpellEvent,
  ms: number,
  prefix: readonly ISpellEvent[],
  compressed: (spend: number, query: number) => boolean,
) {
  const at = press.timestamp;
  const line = press.logLine.lineIndex;
  const side = openingSide(combat, u, ms);
  const [base, swap] = [unitCooldownOf(u, "17"), unitCooldownOf(u, id)];
  if (!side || String(u.spec) !== "256" || press.spellId !== id || press.srcUnitId !== u.id ||
      !/^0+$/.test(press.destUnitId) || press.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      line == null || at !== press.logLine.timestamp || at <= combat.startTime + 1000 ||
      ms <= at + RESYNC_BATCH_SPAN_MS || ms - at > AURA_BEFORE_CAST_ROW_MAX_MS ||
      !base?.talentsKnown || !swap?.talentsKnown || base.charges !== 1 || swap.charges !== 1 ||
      base.cooldownSeconds !== swap.cooldownSeconds || cooldownMayReturnEarlyFor(u, "17") ||
      cooldownMayReturnEarlyFor(u, id) || press.powerCosts?.length !== 1 ||
      press.powerCosts[0]!.type !== CombatUnitPowerType.Mana || press.powerCosts[0]!.cost !== 6500 ||
      compressed(at, ms) || isResyncBatchAt(u, at) || isNoPlayerPressRow(press, prefix)) return;
  const belongs = (e: ISpellEvent) => e.srcUnitId === u.id && e.destUnitId === u.id &&
    e.timestamp === e.logLine.timestamp && e.logLine.lineIndex != null && e.timestamp < ms;
  const current = (e: ISpellEvent) => e.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
    e.logLine.event === LogEvent.SPELL_AURA_REFRESH;
  const self = u.auraEvents.filter(e => e.spellId === id && belongs(e) && current(e) &&
    e.logLine.lineIndex! + 1 === line && e.timestamp <= at && at - e.timestamp <= 1);
  if (self.length > 1 || (self[0] && isResyncBatchAt(u, self[0].timestamp))) return;
  const nearby = u.auraEvents.filter(e => e.spellId === carrier && e.destUnitId === u.id && e.timestamp < ms)
    .sort((a,b) => a.timestamp-b.timestamp || (a.logLine.lineIndex ?? 0)-(b.logLine.lineIndex ?? 0));
  const [grant, remove] = nearby.slice(-2);
  if (!grant || !remove || !belongs(grant) || !belongs(remove) || !current(grant) ||
      grant.timestamp < combat.startTime || grant.timestamp >= at || grant.logLine.lineIndex! >= (self[0]?.logLine.lineIndex ?? line) ||
      remove.logLine.event !== LogEvent.SPELL_AURA_REMOVED || remove.timestamp < at || remove.timestamp > at + 5 ||
      remove.logLine.lineIndex! <= line || remove.logLine.lineIndex! > line + 8) return;
  const duration = buffFullDurationForCaster(carrier, u, grant.timestamp);
  if (!duration || grant.timestamp + duration * 1000 <= at || isResyncBatchAt(u, grant.timestamp)) return;
  const refs = ["roster-relative-line:" + side.row, "shared:17", "L" + grant.logLine.lineIndex];
  const spendRefs = ["L" + line, "L" + remove.logLine.lineIndex];
  if (self[0]) return [...refs, "L" + self[0].logLine.lineIndex, ...spendRefs];

  // A paid team shield can deliver to both teammates without refreshing
  // the caster's own shield. Require two distinct roster allies and the
  // direct effect ID in the same delivery batch, after carrier consumption.
  const allies: string[] = [];
  for (const ally of Object.values(combat.units)) {
    if (ally.id === u.id || !ally.id.startsWith("Player-")) continue;
    const roster = openingSide(combat, ally, ms);
    if (!roster || roster.side !== side.side) continue;
    const effects = ally.auraEvents.filter((e) =>
      e.spellId === id && e.srcUnitId === u.id && e.destUnitId === ally.id &&
      e.auraType === "BUFF" && current(e) && e.timestamp === e.logLine.timestamp &&
      e.timestamp >= remove.timestamp && e.timestamp <= at + 5 &&
      ms > e.timestamp + RESYNC_BATCH_SPAN_MS &&
      e.logLine.lineIndex != null && e.logLine.lineIndex > remove.logLine.lineIndex! &&
      e.logLine.lineIndex <= line + 8 && !isResyncBatchAt(ally, e.timestamp));
    if (effects.length === 1)
      allies.push("L" + effects[0]!.logLine.lineIndex, "teammate-relative-line:" + roster.row + ":" + ally.id);
  }
  if (allies.length === 4) return [...refs, ...spendRefs, ...allies];
}

/** An ordinary shield's selected friendly recipient independently received
 * the new effect before the 150 ms general uncertainty window closed. */
export function paidOrdinaryShieldTail(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  press: ISpellEvent,
  ms: number,
  prefix: readonly ISpellEvent[],
  compressed: (spend: number, query: number) => boolean,
) {
  const ordinary = "17";
  const at = press.timestamp;
  const line = press.logLine.lineIndex;
  const recipient = combat.units[press.destUnitId];
  const side = openingSide(combat, u, ms);
  const friend = recipient && openingSide(combat, recipient, ms);
  const price = unitCooldownOf(u, ordinary);
  const mana = String(u.spec) === "258" ? 25000 : String(u.spec) === "256" ? 6500 : undefined;
  if (!side || !friend || friend.side !== side.side || !recipient || mana === undefined ||
      press.spellId !== ordinary || press.srcUnitId !== u.id ||
      press.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || line == null || at !== press.logLine.timestamp ||
      at <= combat.startTime + 1000 || ms <= at + RESYNC_BATCH_SPAN_MS ||
      ms - at > AURA_BEFORE_CAST_ROW_MAX_MS ||
      !price?.talentsKnown || price.charges !== 1 || cooldownMayReturnEarlyFor(u, ordinary) ||
      press.powerCosts?.length !== 1 || press.powerCosts[0]!.type !== CombatUnitPowerType.Mana ||
      press.powerCosts[0]!.cost !== mana || compressed(at, ms) || isResyncBatchAt(u, at) ||
      isNoPlayerPressRow(press, prefix)) return;
  const matches = recipient.auraEvents.filter(e => e.spellId === ordinary && e.srcUnitId === u.id &&
    e.destUnitId === recipient.id && e.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
    e.logLine.lineIndex != null && e.timestamp === e.logLine.timestamp &&
    ms > e.timestamp + RESYNC_BATCH_SPAN_MS &&
    !isResyncBatchAt(recipient, e.timestamp) &&
    (recipient.id === u.id
      ? e.timestamp <= at && at - e.timestamp <= 1 && e.logLine.lineIndex + 1 === line
      : e.timestamp >= at && e.timestamp <= at + 2 && e.logLine.lineIndex > line &&
        e.logLine.lineIndex <= line + 8));
  if (matches.length !== 1) return;
  const refs = ["roster-relative-line:" + side.row, "L" + line, "L" + matches[0]!.logLine.lineIndex];
  if (recipient.id !== u.id) refs.push(`teammate-relative-line:${friend.row}:${recipient.id}`);
  return refs;
}
