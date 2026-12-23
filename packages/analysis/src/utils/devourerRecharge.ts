import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { SHARED_CHARGE_CATEGORY } from "../data/sharedChargeGenerated";
import { foldSamePressRows } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";

const REAP = "1226019";
const CULL = "1245453";
const DEVOUR = "1217610";
const DEVOUR_ENERGIZE = "1288123";
const VOID_METAMORPHOSIS = "1217607";
const CRAVING = "1238495";

type Cast = ICombatUnit["spellCastEvents"][number];
type Aura = ICombatUnit["auraEvents"][number];
type Row = Pick<Cast, "logLine" | "timestamp">;
type DevourEvidence = RechargeEvidence & { visibleAtMs: number };

export const devourerRecovery = {
  spec: "1480",
  target: REAP,
  key: DEVOUR,
  relatedIds: [DEVOUR, DEVOUR_ENERGIZE, VOID_METAMORPHOSIS, "471306", CULL],
} as const;

function valid(row: Row) {
  return (
    row.logLine.timestamp === row.timestamp &&
    Number.isSafeInteger(row.logLine.lineIndex)
  );
}

export function indexDevourerRecharge(
  unit: ICombatUnit,
  opening: ICombatUnit,
  casts: readonly Cast[],
  start: number,
  canonical: (id: string) => string,
) {
  if (
    opening.spec !== devourerRecovery.spec ||
    canonical(CULL) !== REAP ||
    SHARED_CHARGE_CATEGORY[CULL] !== "2409" ||
    SHARED_CHARGE_CATEGORY[REAP] !== "2409" ||
    talentRankOf(opening, "471306") <= 0
  )
    return;
  const devours = casts.filter(
    (row) =>
      row.spellId === DEVOUR &&
      row.srcUnitId === unit.id &&
      row.destUnitId &&
      row.destUnitId !== unit.id &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      valid(row) &&
      row.timestamp > start + 1000,
  );
  if (!devours.length) return;
  const self = (row: Cast | Aura) =>
    row.srcUnitId === unit.id && row.destUnitId === unit.id;
  const energy = unit.actionOut.filter(
    (row) =>
      self(row) &&
      row.spellId === DEVOUR_ENERGIZE &&
      row.logLine.event === LogEvent.SPELL_ENERGIZE,
  );

  function collect(
    presses: readonly Cast[],
    auras: Aura[],
    receipts: readonly Cast[],
  ) {
    const forms = auras.filter(
      (row) => self(row) && row.spellId === VOID_METAMORPHOSIS,
    );
    const craving = auras.filter(
      (row) =>
        self(row) &&
        row.spellId === CRAVING &&
        (row.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          row.logLine.event === LogEvent.SPELL_AURA_REFRESH),
    );
    const holder = { id: unit.id, auraEvents: auras };
    const spent = new Set<number>();
    return foldSamePressRows(presses).flatMap((cast): DevourEvidence[] => {
      const at = cast.timestamp;
      if (spent.has(cast.logLine.lineIndex!) || isResyncBatchAt(holder, at))
        return [];
      const prior = forms.filter(
        (row) =>
          row.logLine.timestamp <= at &&
          (row.logLine.lineIndex == null ||
            row.logLine.lineIndex < cast.logLine.lineIndex!),
      );
      const form = prior.at(-1);
      const previous = prior.at(-2);
      const sameMs = receipts.filter((row) => row.logLine.timestamp === at);
      const receipt = sameMs[0];
      if (
        !form ||
        !valid(form) ||
        form.auraType !== "BUFF" ||
        form.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
        form.timestamp <= start + 1000 ||
        at - form.timestamp <= RESYNC_BATCH_SPAN_MS ||
        (previous &&
          (!valid(previous) ||
            previous.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
            previous.logLine.lineIndex! >= form.logLine.lineIndex!)) ||
        isResyncBatchAt(holder, form.timestamp) ||
        sameMs.length !== 1 ||
        !receipt ||
        !valid(receipt) ||
        !(
          form.logLine.lineIndex! < receipt.logLine.lineIndex! &&
          receipt.logLine.lineIndex! < cast.logLine.lineIndex!
        )
      )
        return [];
      // A Craving receipt near the same action can be the set's refund.
      // Keep its existing single reader and leave the joint order unresolved.
      if (
        craving.some(
          (row) => Math.abs(row.logLine.timestamp - at) <= RESYNC_BATCH_SPAN_MS,
        )
      )
        return [];
      spent.add(cast.logLine.lineIndex!);
      return [
        {
          kind: "talent",
          source: DEVOUR,
          atMs: at,
          visibleAtMs: at + RESYNC_BATCH_SPAN_MS + 1,
          // 71319 Void Metamorphosis effect 14 (1242727), in milliseconds.
          seconds: 1,
          lines: [
            form.logLine.lineIndex!,
            receipt.logLine.lineIndex!,
            cast.logLine.lineIndex!,
          ],
        },
      ];
    });
  }

  const indexed = collect(devours, unit.auraEvents, energy);
  return (end: number, beforeLine?: number) => {
    const complete = (event: DevourEvidence) => event.visibleAtMs <= end;
    if (beforeLine === undefined) return indexed.filter(complete);
    const seen = ({ logLine }: Row) =>
      logLine.timestamp <= end &&
      (logLine.lineIndex == null || logLine.lineIndex < beforeLine);
    return collect(
      devours.filter(seen),
      unit.auraEvents.filter(seen),
      energy.filter(seen),
    ).filter(complete);
  };
}
