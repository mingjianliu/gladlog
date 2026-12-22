import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { CD_INSTANT_SLACK_S, type unitCooldownEntry } from "@gladlog/analysis/src/utils/cooldowns";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { type AtomicArenaCombat, type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { fixedDevastationSpend, unmodifiedDevastationLedger } from "./actionDevastationRecovery";

const TIME_STOP = "378441";
const TIME_STOP_MS = 45_000;
type Entry = NonNullable<ReturnType<typeof unitCooldownEntry>>;

export function unmodifiedTimeStopLedger(entry: Parameters<typeof unmodifiedDevastationLedger>[0]) {
  return unmodifiedDevastationLedger(entry, TIME_STOP, TIME_STOP_MS);
}

export function devastationTimeStopWait(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  ms: number,
  prior: ISpellEvent | undefined,
  read: Parameters<typeof fixedDevastationSpend>[4],
  cleanSince: number | null,
  compressedAt: (spendMs: number, atMs: number) => unknown,
  entry: Entry,
) {
  const proof = fixedDevastationSpend(
    combat, unit, ms, prior, read, cleanSince, compressedAt, entry, TIME_STOP, TIME_STOP_MS, { pvp: true },
  );
  if (!proof) return;
  const { spend, target, rosterRefs } = proof;
  const observed = target.auraEvents.filter((row) =>
    row.srcUnitId === unit.id && row.destUnitId === target.id &&
    row.spellId === TIME_STOP && row.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
    row.logLine.lineIndex != null && row.logLine.lineIndex !== spend.logLine.lineIndex &&
    row.timestamp === row.logLine.timestamp && row.timestamp < ms &&
    Math.abs(row.timestamp - spend.timestamp) <= AURA_BEFORE_CAST_ROW_MAX_MS,
  );
  if (observed.some(row => ms <= row.timestamp + RESYNC_BATCH_SPAN_MS)) return;
  const applications = observed.filter(row => !isResyncBatchAt(target, row.timestamp));
  const [effect] = applications;
  if (applications.length !== 1 || !effect) return;
  const earliestSpend = Math.min(spend.timestamp, effect.timestamp);
  if (ms >= earliestSpend + TIME_STOP_MS - CD_INSTANT_SLACK_S * 1000) return;

  return {
    state: "restricted" as const,
    code: "devastation-time-stop-timer",
    reason: "A matched Devastation Time Stop spend has not reached the fixed timer; the roster and recorded effects exclude the known recharge acceleration in this prefix",
    refs: [
      ...rosterRefs,
      "L" + spend.logLine.lineIndex,
      "L" + effect.logLine.lineIndex,
      "timer-ms:" + TIME_STOP_MS,
    ],
  };
}
