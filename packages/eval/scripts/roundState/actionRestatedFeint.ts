import { shortSpellRecoveryMs } from "@gladlog/analysis/src/data/spellEffectData";
import { AURA_EXPIRY_LOG_SLACK_MS } from "@gladlog/analysis/src/data/talentScriptedCooldowns";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import { AURA_BEFORE_CAST_ROW_MAX_MS as auraLag } from "@gladlog/analysis/src/utils/castRowLag";
import { chargeStateAt, unitCooldownOf } from "@gladlog/analysis/src/utils/cooldowns";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

// A late opening batch can move the first spend without moving later
// presses. Test the sensitivity of the shared bank, never grant a charge.
export function restatedFeint(
  combat: AtomicArenaCombat, u: ICombatUnit, past: ISpellEvent, ms: number, ready: number,
) {
  const start = combat.startTime;
  const id = "1966";
  const recovery = shortSpellRecoveryMs(id);
  if (!recovery || ms - past.timestamp <= recovery) return;
  const own = u.spellCastEvents.filter((r) =>
    r.srcUnitId === u.id && r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    r.timestamp === r.logLine.timestamp && r.timestamp >= start && r.timestamp < ms,
  );
  const spends = own.filter((r) => r.spellId === id).sort((a, b) => a.timestamp - b.timestamp);
  const first = spends[0];
  if (!first || spends.at(-1) !== past || spends.length < 2 ||
      !isResyncBatchAt(u, first.timestamp)) return;
  const at = first.timestamp;
  const near = (t: number) => Math.abs(t - at) <= RESYNC_BATCH_SPAN_MS;
  const self = u.auraEvents.filter((r) =>
    r.srcUnitId === u.id && r.destUnitId === u.id &&
    r.timestamp === r.logLine.timestamp && r.timestamp >= start && r.timestamp < ms,
  );
  const prep = self.find((r) =>
    r.spellId === "32727" && r.logLine.event === LogEvent.SPELL_AURA_REMOVED);
  const blind = own.filter((r) => r.spellId === "2094" && r.timestamp <= at + RESYNC_BATCH_SPAN_MS);
  const cast = blind[0];
  if (!prep || !near(prep.timestamp) || blind.length !== 1 || !cast || !near(cast.timestamp) ||
      !cast.destUnitId || cast.destUnitId === u.id) return;

  // A prior application on the exact target independently witnesses
  // a delayed cast row in this batch. Ignore a new or ambiguous copy.
  const matches = combat.units[cast.destUnitId]?.auraEvents.filter((r) =>
    r.destUnitId === cast.destUnitId && r.srcUnitId === u.id && r.spellId === cast.spellId &&
    r.timestamp === r.logLine.timestamp && r.timestamp >= start && r.timestamp < ms &&
    r.timestamp <= cast.timestamp + auraLag,
  );
  const applied = matches?.[0];
  if (matches?.length !== 1 || !applied || applied.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      cast.timestamp - applied.timestamp <= auraLag) return;
  const effects = self.filter((r) => r.spellId === id).sort((a, b) => a.timestamp - b.timestamp);
  const on = effects[0];
  const off = effects.find((r) => !near(r.timestamp) || r.logLine.event !== LogEvent.SPELL_AURA_APPLIED);
  if (!on || !near(on.timestamp) || on.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
      !off || off.logLine.event !== LogEvent.SPELL_AURA_REMOVED || near(off.timestamp) ||
      off.timestamp >= spends[1]!.timestamp ||
      (u.deathRecords ?? []).some((r) => r.timestamp >= at && r.timestamp <= off.timestamp) ||
      u.actionIn.some((r) => r.destUnitId === u.id && r.extraSpellId === id &&
        r.logLine.timestamp >= at && r.logLine.timestamp <= off.timestamp &&
        (r.logLine.event === LogEvent.SPELL_DISPEL || r.logLine.event === LogEvent.SPELL_STOLEN))) return;
  const price = unitCooldownOf(u, id);
  const duration = buffFullDurationForCaster(id, u, at);
  if (!duration || price?.charges !== 2 || price.cooldownSeconds !== 15) return;
  const earlier = off.timestamp - duration * 1000;
  if (earlier < applied.timestamp || earlier >= at - AURA_EXPIRY_LOG_SLACK_MS) return;
  const evidence = [applied, prep, cast, on, off, ...spends];
  if (evidence.some((r) => r.logLine.lineIndex == null) ||
      applied.logLine.lineIndex! >= cast.logLine.lineIndex! ||
      prep.logLine.lineIndex! >= first.logLine.lineIndex!) return;
  const stock = (opening: number) => chargeStateAt(
    spends.map((r, i) => ((i ? r.timestamp : opening) - start) / 1000),
    price.cooldownSeconds, price.charges, (ms - start) / 1000,
  );
  const ordinary = stock(at);
  if (ordinary.charges || start + Math.round(ordinary.nextRecharge * 1000) !== ready ||
      !stock(earlier).charges) return;
  return [
    ...evidence.map((r) => "L" + r.logLine.lineIndex),
    "possible-first-spend:" + earlier, "full-duration-ms:" + duration * 1000,
  ];
}
