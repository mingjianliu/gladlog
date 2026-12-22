import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { CD_INSTANT_SLACK_S, COOLDOWN_ON_DISPEL_IDS, type unitCooldownEntry } from "@gladlog/analysis/src/utils/cooldowns";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { type AtomicArenaCombat, type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";

import { fixedDevastationSpend } from "./actionDevastationRecovery";

const spell = "374251";
const timerMs = 60_000;
// Match the dispel ledger's 50 ms interval. An unrelated nearby
// dispel must not make a later receipt look like the charged spend.
const lag = 50;
type Entry = NonNullable<ReturnType<typeof unitCooldownEntry>>;

export function devastationCauterizingWait(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  ms: number,
  prior: ISpellEvent | undefined,
  read: Parameters<typeof fixedDevastationSpend>[4],
  cleanSince: number | null,
  compressedAt: (spendMs: number, atMs: number) => unknown,
  entry: Entry,
) {
  if (!COOLDOWN_ON_DISPEL_IDS.has(spell)) return;
  const proof = fixedDevastationSpend(
    combat, unit, ms, prior, read, cleanSince, compressedAt, entry, spell, timerMs, { pvp: false, allowEarlierEmpty: true },
  );
  if (!proof) return;
  const { spend, target, rosterRefs, casts } = proof;
  // A previously empty cast must have no contradictory receipt in
  // the same 500 ms interval used by the variable anchor check.
  for (const cast of casts.slice(0, -1)) {
    if (!cast.freeRecast) continue;
    const at = combat.startTime + Math.round(cast.timeSeconds * 1000);
    if (unit.actionOut.some((row) =>
      row.srcUnitId === unit.id && row.spellId === spell &&
      row.logLine.event === LogEvent.SPELL_DISPEL && row.timestamp < ms &&
      Math.abs(row.timestamp - at) <= CD_INSTANT_SLACK_S * 1000,
    )) return;
  }
  // Any other success overlapping the receipt interval makes ownership ambiguous.
  if (unit.spellCastEvents.some((row) =>
    row.srcUnitId === unit.id && row.spellId === spell &&
    row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
    row.logLine.lineIndex !== spend.logLine.lineIndex &&
    row.timestamp < ms && Math.abs(row.timestamp - spend.timestamp) <= 2 * AURA_BEFORE_CAST_ROW_MAX_MS,
  )) return;

  const effects = unit.actionOut.filter((row) =>
    row.srcUnitId === unit.id && row.spellId === spell &&
    row.logLine.event === LogEvent.SPELL_DISPEL && row.timestamp < ms &&
    Math.abs(row.timestamp - spend.timestamp) <= AURA_BEFORE_CAST_ROW_MAX_MS,
  );
  if (!effects.length || effects.some((row) =>
    row.destUnitId !== target.id || !/^[1-9]\d*$/.test(row.extraSpellId ?? "") ||
    row.logLine.lineIndex == null || row.logLine.lineIndex === spend.logLine.lineIndex ||
    row.timestamp !== row.logLine.timestamp || Math.abs(row.timestamp - spend.timestamp) > lag ||
    ms <= row.timestamp + RESYNC_BATCH_SPAN_MS ||
    isResyncBatchAt(unit, row.timestamp) || isResyncBatchAt(target, row.timestamp),
  ) || new Set(effects.map((row) => row.logLine.lineIndex)).size !== effects.length) return;
  const earliest = Math.min(spend.timestamp, ...effects.map((row) => row.timestamp));
  if (ms >= earliest + timerMs - CD_INSTANT_SLACK_S * 1000) return;

  return {
    state: "restricted" as const,
    code: "devastation-cauterizing-dispel-timer",
    reason: "An independently matched Devastation Cauterizing Flame dispel spent the charge and its fixed timer has not elapsed",
    refs: [
      ...rosterRefs, "L" + spend.logLine.lineIndex,
      ...effects.map((row) => "L" + row.logLine.lineIndex), "timer-ms:" + timerMs,
    ],
  };
}
