import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import {
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionOwner,
  eventTriggersFor,
  selfAuraUpAt,
} from "../data/talentScriptedCooldowns";
import { foldSamePressRows, isAutomaticCastRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";

export const serenityCastReductionKeys = ["63733:2050", "390994:2050"] as const;

type Cast = ICombatUnit["spellCastEvents"][number];
type Aura = ICombatUnit["auraEvents"][number];
type SerenityEvidence = RechargeEvidence & { visibleAtMs: number };

export function indexSerenityRecharge(
  unit: ICombatUnit,
  opening: ICombatUnit,
  casts: readonly Cast[],
  start: number,
) {
  if (opening.spec !== "257") return;
  const sources = serenityCastReductionKeys.flatMap((source) => {
    const rule = EVENT_COOLDOWN_REDUCTIONS[source]!;
    if (
      !rule.ownedBySpecIds?.includes(opening.spec) &&
      talentRankOf(opening, eventReductionOwner(source, rule)) <= 0
    )
      return [];
    const rankTalent = rule.creditBonus?.perRank?.talentId;
    return [
      {
        source,
        rule,
        rank: rankTalent ? talentRankOf(opening, rankTalent) : 0,
      },
    ];
  });
  const successes = casts.filter(
    (row) =>
      row.srcUnitId === unit.id &&
      row.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      row.timestamp === row.logLine.timestamp &&
      Number.isSafeInteger(row.logLine.lineIndex) &&
      row.timestamp > start + 1000 &&
      !isAutomaticCastRow(row) &&
      sources.some(({ rule }) => rule.triggerCastIds.includes(row.spellId)),
  );
  if (!successes.length) return;

  function collect(
    visibleCasts: readonly Cast[],
    auraEvents: Aura[],
  ): SerenityEvidence[] {
    const holder = { id: unit.id, auraEvents };
    const epiphany = auraEvents.filter(
      (row) =>
        row.spellId === "414556" &&
        row.srcUnitId === unit.id &&
        row.destUnitId === unit.id &&
        row.auraType === "BUFF",
    );
    return sources.flatMap(({ source, rule, rank }) => {
      // Flash Heal and Benediction are forms of one button. Fold repeat
      // rows before the resync check so a duplicate cannot earn credit
      // when the original fell inside a re-stating batch.
      const candidates = visibleCasts.filter((row) =>
        rule.triggerCastIds.includes(row.spellId),
      );
      const unique = foldSamePressRows(
        candidates.map((row) => ({ ...row, spellId: source, row })),
      );
      const lines = new Set<number>();
      return unique.flatMap(({ row }) => {
        const line = row.logLine.lineIndex!;
        const t = row.timestamp;
        if (lines.has(line)) return [];
        lines.add(line);
        if (isResyncBatchAt(holder, t)) return [];

        // Epiphany bypasses Prayer of Mending's own cooldown. Its extra
        // cast does not establish a reduction for Serenity on its own.
        if (
          source === "390994:2050" &&
          selfAuraUpAt(
            {
              id: unit.id,
              auraEvents: epiphany.filter(
                (a) =>
                  a.logLine.timestamp <= t &&
                  (a.logLine.lineIndex == null || a.logLine.lineIndex < line),
              ),
            },
            "414556",
            t,
          )
        )
          return [];

        // Apply the shared cast trigger and purchased-rank amount. The
        // retrospective Apotheosis lifetime is outside this estimate.
        const [credit] = eventTriggersFor(
          {
            spec: opening.spec,
            spellCastEvents: [row],
            damageOut: [],
            missesOut: [],
          },
          [rule],
          undefined,
          () => rank,
        );
        if (!credit) return [];
        return [
          {
            kind: "talent" as const,
            source,
            atMs: credit.atMs,
            seconds: credit.seconds,
            visibleAtMs: t + RESYNC_BATCH_SPAN_MS + 1,
            lines: [line],
          },
        ];
      });
    });
  }

  const events = collect(successes, unit.auraEvents);
  return (end: number, beforeLine?: number) => {
    // A raw cutoff can split a re-stating batch or omit a later line
    // stamped earlier after a clock break. Filter before folding casts
    // and before checking for a batch.
    const complete = (e: SerenityEvidence) => e.visibleAtMs <= end;
    if (beforeLine === undefined) return events.filter(complete);
    const visible = ({ logLine }: Aura | Cast) =>
      logLine.timestamp <= end &&
      logLine.lineIndex != null &&
      logLine.lineIndex < beforeLine;
    return collect(
      successes.filter(visible),
      unit.auraEvents.filter(visible),
    ).filter(complete);
  };
}
