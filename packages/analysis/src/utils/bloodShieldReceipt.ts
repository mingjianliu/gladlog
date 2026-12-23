import {
  CombatUnitSpec,
  type ICombatEvent,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { isResyncBatchAt } from "./resyncBatch";

export const deathStrikeShield = {
  press: "49998",
  heal: "45470",
  aura: "77535",
  spec: CombatUnitSpec.DeathKnight_Blood,
  leadMs: 1,
} as const;

type Row = { ms: number; line: number };
export interface BloodShieldReceipt {
  press: Row;
  heal: Row;
  aura: Row & {
    event: LogEvent.SPELL_AURA_APPLIED | LogEvent.SPELL_AURA_REFRESH;
  };
}

function rawRow(row: ICombatEvent): Row | undefined {
  const { timestamp, lineIndex } = row.logLine;
  if (lineIndex !== undefined && Number.isSafeInteger(lineIndex) && lineIndex >= 0)
    return { ms: timestamp, line: lineIndex };
}

/** Effect receipts for the holder's observed Death Strike. Both effects can
 * be logged before its success. This carries row identity only: a refresh
 * may keep the old pool, and no amount or duration is priced here. */
export function bloodShieldReceipts(holder: ICombatUnit): BloodShieldReceipt[] {
  if (holder.spec !== deathStrikeShield.spec) return [];
  const presses = (holder.spellCastEvents ?? []).filter(
    (row) =>
      row.spellId === deathStrikeShield.press &&
      row.srcUnitId === holder.id &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
  );
  if (!presses.length) return [];

  const self = (row: ICombatEvent) =>
    row.srcUnitId === holder.id && row.destUnitId === holder.id;
  const heals = (holder.healIn ?? []).filter(
    (row) =>
      self(row) &&
      row.spellId === deathStrikeShield.heal &&
      row.logLine.event === LogEvent.SPELL_HEAL,
  );
  const auras = (holder.auraEvents ?? []).filter(
    (row) => row.destUnitId === holder.id && row.spellId === deathStrikeShield.aura,
  );
  const leads = (effect: ICombatEvent, press: ICombatEvent) =>
    effect.timestamp <= press.timestamp &&
    press.timestamp - effect.timestamp <= deathStrikeShield.leadMs;

  const receipts: BloodShieldReceipt[] = [];
  for (const cast of presses) {
    const press = rawRow(cast);
    const nearbyHeals = heals.filter((row) => leads(row, cast));
    const nearbyAuras = auras.filter((row) => self(row) && leads(row, cast));
    if (!press || nearbyHeals.length !== 1 || nearbyAuras.length !== 1) continue;

    const healEvent = nearbyHeals[0]!;
    const auraEvent = nearbyAuras[0]!;
    const heal = rawRow(healEvent);
    const aura = rawRow(auraEvent);
    const event = auraEvent.logLine.event;
    if (
      !heal || !aura ||
      heal.line >= press.line || aura.line >= press.line ||
      (event !== LogEvent.SPELL_AURA_APPLIED && event !== LogEvent.SPELL_AURA_REFRESH) ||
      isResyncBatchAt(holder, aura.ms) ||
      presses.some((other) =>
        other !== cast && (leads(healEvent, other) || leads(auraEvent, other)),
      ) ||
      auras.some((row) =>
        row !== auraEvent && leads(row, cast) &&
        (row.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
          row.logLine.event === LogEvent.SPELL_AURA_BROKEN ||
          row.logLine.event === LogEvent.SPELL_AURA_BROKEN_SPELL),
      )
    ) continue;

    receipts.push({ press, heal, aura: { ...aura, event } });
  }
  return receipts;
}
