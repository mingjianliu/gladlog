import { CombatUnitClass, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { SHARED_CHARGE_CATEGORY } from "../data/sharedChargeGenerated";
import { spellEffectData } from "../data/spellEffectData";
import { EVENT_COOLDOWN_REDUCTIONS, eventReductionSecondsAt } from "../data/talentScriptedCooldowns";
import { isNoPlayerPressRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";

const eternalRule = EVENT_COOLDOWN_REDUCTIONS["1270901"]!;
const voidrushRule = EVENT_COOLDOWN_REDUCTIONS["1272422"]!;
const eternalSpend = eternalRule.triggerSelfBuffSpentByCast!;
const STAR_IMPACT = "1221162";
// The removal normally arrives about 500 ms after the activating dance.
const ETERNAL_MIN_MS = 400;
const ETERNAL_MAX_MS = 700;
// 79 of 80 recorded same-target Star hits arrived within 700 ms.
const STAR_IMPACT_MAX_MS = 700;

export const demonHunterReceiptRecoveries = [
  { key: "1270901", spec: "577", kind: "refund", via: "paired-removal", targets: eternalRule.targets,
    relatedIds: [eternalSpend.auraId, ...eternalSpend.byCastIds] },
  { key: "1272422", spec: "1480", kind: "talent", via: "cast-impact", targets: voidrushRule.targets,
    relatedIds: [...voidrushRule.triggerCastIds, STAR_IMPACT] },
] as const;

type Aura = ICombatUnit["auraEvents"][number];
type Cast = ICombatUnit["spellCastEvents"][number];
type Row = Pick<Cast, "logLine" | "timestamp">;
const before = (a: Row, b: Row) =>
  a.timestamp <= b.timestamp && a.logLine.lineIndex! < b.logLine.lineIndex!;

function visible(row: Row, end: number, beforeLine?: number) {
  return row.timestamp === row.logLine.timestamp && row.timestamp <= end &&
    Number.isSafeInteger(row.logLine.lineIndex) &&
    (beforeLine === undefined || row.logLine.lineIndex! < beforeLine);
}

export function indexDemonHunterReceiptRecharge(
  unit: ICombatUnit,
  opening: ICombatUnit,
  casts: readonly Cast[],
  start: number,
  canonical: (id: string) => string,
  id: string,
) {
  if (unit.class !== CombatUnitClass.DemonHunter || id !== canonical(id)) return;
  const config = demonHunterReceiptRecoveries.find(c =>
    c.spec === String(opening.spec) && c.spec === String(unit.spec) &&
    c.targets.some(target => canonical(target) === id) &&
    talentRankOf(opening, c.key) > 0,
  );
  if (!config) return;
  const eternal = config.key === "1270901";
  if (!eternal && (canonical("1245483") !== "1245412" || SHARED_CHARGE_CATEGORY[id] !== "2426"))
    return;
  const triggers = eternal ? eternalSpend.byCastIds : voidrushRule.triggerCastIds;
  const presses = casts.filter(row => row.srcUnitId === unit.id && row.timestamp > start + 1000 &&
    triggers.includes(row.spellId) && row.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
  if (!presses.length) return;
  const impacts = eternal ? [] : unit.damageOut.filter(row => row.srcUnitId === unit.id &&
    row.spellId === STAR_IMPACT && row.logLine.event === LogEvent.SPELL_DAMAGE)
    .sort((a, b) => (a.logLine.lineIndex ?? Infinity) - (b.logLine.lineIndex ?? Infinity));
  const eternalAuras = eternal ? unit.auraEvents.filter(row =>
    row.spellId === eternalSpend.auraId && row.destUnitId === unit.id,
  ).sort((a, b) => (a.logLine.lineIndex ?? Infinity) - (b.logLine.lineIndex ?? Infinity)) : [];
  return (end: number, beforeLine?: number): RechargeEvidence[] => {
    const witness = (row: Row) => visible(row, end, beforeLine);
    const settled = (row: Row) => witness(row) && row.timestamp + RESYNC_BATCH_SPAN_MS < end;
    const holder = beforeLine === undefined ? unit : { id: unit.id, auraEvents: unit.auraEvents.filter(witness) };
    const ownCasts = casts.filter(witness);
    const clean = (row: Row) => !isResyncBatchAt(holder, row.timestamp);
    const active = presses.filter(row =>
      witness(row) && clean(row) && !isNoPlayerPressRow(row, ownCasts),
    );
    if (eternal) {
      const duration = (spellEffectData[eternalSpend.auraId]?.durationSeconds ?? 0) * 1000;
      const changes = eternalAuras.filter(witness);
      let gain: Aura | undefined;
      let ambiguous = false;
      const out: RechargeEvidence[] = [];
      for (const row of changes) {
        if (row.logLine.event !== LogEvent.SPELL_AURA_REMOVED) {
          if (!gain && !ambiguous && row.srcUnitId === unit.id && row.auraType === "BUFF" &&
              row.logLine.event === LogEvent.SPELL_AURA_APPLIED && row.timestamp > start + 1000 && clean(row))
            gain = row;
          else ambiguous = true;
          continue;
        }
        const applied = gain;
        const uncertain = ambiguous;
        gain = undefined;
        ambiguous = false;
        if (!applied || uncertain || row.srcUnitId !== unit.id || row.auraType !== "BUFF" ||
            !settled(row) || !clean(row) || !before(applied, row) ||
            row.timestamp - applied.timestamp >= duration - 500 ||
            unit.deathRecords?.some(death => {
              const event = { timestamp: death.timestamp, logLine: death };
              return witness(event) && before(applied, event) && before(event, row);
            }))
          continue;
        const [paid, other] = active.filter(press => before(applied, press) && before(press, row));
        if (!paid || other || canonical(paid.spellId) !== id ||
            row.timestamp - paid.timestamp < ETERNAL_MIN_MS || row.timestamp - paid.timestamp > ETERNAL_MAX_MS)
          continue;
        out.push({
          kind: "refund", source: config.key, atMs: row.timestamp,
          visibleAtMs: row.timestamp + RESYNC_BATCH_SPAN_MS + 1,
          pressAtMs: paid.timestamp, spender: paid.spellId,
          lines: [applied.logLine.lineIndex!, paid.logLine.lineIndex!, row.logLine.lineIndex!],
        });
      }
      return out;
    }
    const credited = new Set<number>();
    return impacts.filter(row => settled(row) && clean(row))
      .flatMap((hit): RechargeEvidence[] => {
        if (!hit.destUnitId || hit.destUnitId === unit.id) return [];
        const [cast, other] = active.filter(press =>
          before(press, hit) && hit.timestamp - press.timestamp <= STAR_IMPACT_MAX_MS,
        );
        if (!cast || other || cast.destUnitId !== hit.destUnitId || credited.has(cast.logLine.lineIndex!)) return [];
        credited.add(cast.logLine.lineIndex!);
        return [{
          kind: "talent", source: config.key, atMs: hit.timestamp,
          visibleAtMs: hit.timestamp + RESYNC_BATCH_SPAN_MS + 1,
          seconds: eventReductionSecondsAt(voidrushRule, config.spec, hit.timestamp),
          lines: [cast.logLine.lineIndex!, hit.logLine.lineIndex!],
        }];
      });
  };
}
