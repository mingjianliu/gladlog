import { CombatUnitClass, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { SHARED_CHARGE_CATEGORY } from "../data/sharedChargeGenerated";
import { spellEffectData } from "../data/spellEffectData";
import { EVENT_COOLDOWN_REDUCTIONS, eventReductionSecondsAt } from "../data/talentScriptedCooldowns";
import { CAST_MISS_WINDOW_MS } from "./castMissRows";
import { isPressImpactRow } from "./castPress";
import { isNoPlayerPressRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";
import { firstDeathMs } from "./unitDeath";

const huntRefund = EVENT_COOLDOWN_REDUCTIONS["452409:hunt-refund-1215"]!;
const SOUL = "1241937", HUNT = "1246167", WAKE = "1259431", IMPACT = "1246169";
const FORM = "1217607", STACK = "1225789", ENERGY = "473671";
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
  { key: "452409", spec: "1480", kind: "refund", via: "aura", targets: EVENT_COOLDOWN_REDUCTIONS["452409"]!.targets,
    relatedIds: ["471306", FORM, STACK, ENERGY] },
  { key: "452409", spec: "1480", legacy: "452409:hunt-refund-1215", kind: "refund", via: "cast-impact",
    targets: huntRefund.targets, relatedIds: [huntRefund.requiresTalentId!, HUNT, WAKE, IMPACT] },
  { key: "1270901", spec: "577", kind: "refund", via: "paired-removal", targets: eternalRule.targets,
    relatedIds: [eternalSpend.auraId, ...eternalSpend.byCastIds] },
  { key: "1272422", spec: "1480", kind: "talent", via: "cast-impact", targets: voidrushRule.targets,
    relatedIds: [...voidrushRule.triggerCastIds, STAR_IMPACT] },
] as const;

type Aura = ICombatUnit["auraEvents"][number];
type Cast = ICombatUnit["spellCastEvents"][number];
type Row = Pick<Cast, "logLine" | "timestamp">;
export const VOID_FORM_AURA_ID = FORM;

/** Did this row spend the 1225789 stacks on `form`, a 1217607 APPLIED row?
 * Its press is never logged; the stacks leave in the form's own millisecond,
 * on the line right before it. The one pairing for the refund below and
 * `demonFormBegunBefore`. */
export function isVoidFormSpend(spent: Aura, form: Aura): boolean {
  return spent.spellId === STACK && spent.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
    spent.auraType === "BUFF" && spent.timestamp === form.timestamp &&
    spent.logLine.lineIndex! + 1 === form.logLine.lineIndex;
}

const before = (a: Row, b: Row) =>
  a.timestamp <= b.timestamp && a.logLine.lineIndex! < b.logLine.lineIndex!;

function visible(row: Row, end: number, beforeLine?: number) {
  return row.timestamp === row.logLine.timestamp && row.timestamp <= end &&
    Number.isSafeInteger(row.logLine.lineIndex) &&
    (beforeLine === undefined || row.logLine.lineIndex! < beforeLine);
}

// 12.1.7: SimC reset(false) defaults to one charge, just like the
// explicit reset(false, 1) on the primary Hunt impact. Neither path proves
// full stock. Keep both out of the official clock and press history.
function violentEvidence(
  unit: ICombatUnit, opening: ICombatUnit, casts: readonly Cast[], start: number,
  canonical: (id: string) => string, id: string,
) {
  if (unit.id !== opening.id || talentRankOf(opening, "452409") !== 1 ||
      eventReductionSecondsAt(huntRefund, "1480", start) !== Infinity) return;
  const entry = talentRankOf(opening, "471306") === 1 &&
    (id === SOUL || (id === "1245412" && canonical("1245483") === id && SHARED_CHARGE_CATEGORY[id] === "2426"));
  const hunt = id === SOUL && talentRankOf(opening, huntRefund.requiresTalentId!) === 1 &&
    canonical(WAKE) === HUNT;
  if (!entry && !hunt) return;
  const own = (row: Cast | Aura) => row.srcUnitId === unit.id && row.destUnitId === unit.id;
  const auras = unit.auraEvents.filter(a => a.destUnitId === unit.id && [STACK, FORM].includes(a.spellId));
  const fuel = unit.actionOut.filter(e => own(e) && e.spellId === ENERGY && e.logLine.event === LogEvent.SPELL_ENERGIZE);
  const impacts = unit.damageOut.filter(e => e.srcUnitId === unit.id && e.spellId === IMPACT &&
    e.logLine.event === LogEvent.SPELL_DAMAGE && e.amount < 0);
  return (end: number, beforeLine?: number): RechargeEvidence[] => {
    const seen = (row: Row) => visible(row, end, beforeLine);
    const holder = { id: unit.id, auraEvents: unit.auraEvents.filter(seen) };
    const clear = (row: Row) => row.timestamp > start + 1000 && row.timestamp < firstDeathMs(unit) &&
      !isResyncBatchAt(holder, row.timestamp);
    const buttons = casts.filter(c => c.srcUnitId === unit.id &&
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && seen(c));
    const launches = buttons.filter(c => c.spellId === HUNT || c.spellId === WAKE);
    const strikes = buttons.filter(c => c.spellId === IMPACT);
    const changes = auras.filter(seen).sort((a, b) => a.logLine.lineIndex! - b.logLine.lineIndex!);
    const forms = changes.filter(a => a.spellId === FORM);
    const out: RechargeEvidence[] = [];
    function refund(rows: Row[]) {
      const atMs = rows.at(-1)!.timestamp;
      const visibleAtMs = atMs + RESYNC_BATCH_SPAN_MS + 1;
      if (visibleAtMs > end || !rows.every(clear) ||
          buttons.some(c => canonical(c.spellId) === id && Math.abs(c.timestamp - atMs) <= RESYNC_BATCH_SPAN_MS)) return;
      out.push({ kind: "refund", source: "452409", estimateOnly: true, atMs, visibleAtMs,
        lines: rows.map(r => r.logLine.lineIndex!) });
    }
    // A new form needs an owned stack, the paired energizes and its
    // consumption. A refreshed form or a re-listed aura cannot initiate it.
    if (entry) for (const [i, form] of forms.entries()) {
      if (!own(form) || form.auraType !== "BUFF" || form.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
          (i && forms[i - 1]!.logLine.event !== LogEvent.SPELL_AURA_REMOVED) ||
          // A Hunt in flight or in the same batch conflicts with entry.
          // A later launch or impact cannot revoke the settled refund.
          [...launches, ...strikes].some(c => c.timestamp >= form.timestamp - CAST_MISS_WINDOW_MS &&
            c.timestamp <= form.timestamp + RESYNC_BATCH_SPAN_MS)) continue;
      const prior = changes.filter(a => a.spellId === STACK && before(a, form));
      const stack = prior.at(-2), spent = prior.at(-1);
      if (!stack || !spent || !own(stack) || !own(spent) || stack.auraType !== "BUFF" ||
          (stack.logLine.event !== LogEvent.SPELL_AURA_APPLIED && stack.logLine.event !== LogEvent.SPELL_AURA_APPLIED_DOSE) ||
          stack.timestamp >= form.timestamp || (i && !before(forms[i - 1]!, stack)) ||
          !isVoidFormSpend(spent, form)) continue;
      const [a, b, extra] = fuel.filter(r => seen(r) && r.timestamp === form.timestamp);
      if (!a || !b || extra || !before(stack, a) || a.logLine.lineIndex! + 1 !== b.logLine.lineIndex ||
          b.logLine.lineIndex! + 1 !== spent.logLine.lineIndex) continue;
      refund([stack, a, b, spent, form]);
    }
    if (hunt) for (const strike of strikes) {
      const near = (c: Row) => Math.abs(c.timestamp - strike.timestamp) <= CAST_MISS_WINDOW_MS;
      const [launch, other] = launches.filter(c => before(c, strike) && near(c));
      if (!launch || other || !strike.destUnitId || strike.destUnitId === unit.id ||
          launch.destUnitId !== strike.destUnitId || isNoPlayerPressRow(launch, buttons) ||
          !isPressImpactRow(strike, buttons) || strikes.some(c => c !== strike && near(c) && before(c, strike)) ||
          forms.some(a => a.timestamp >= launch.timestamp - RESYNC_BATCH_SPAN_MS &&
            a.timestamp <= strike.timestamp + RESYNC_BATCH_SPAN_MS)) continue;
      const direct = impacts.find(h => seen(h) && h.destUnitId === strike.destUnitId &&
        h.timestamp === strike.timestamp && h.logLine.lineIndex === strike.logLine.lineIndex! + 1);
      if (direct) refund([launch, strike, direct]);
    }
    return out;
  };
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
  const prior = indexDanceOrStar(unit, opening, casts, start, canonical, id);
  const violent = unit.spec === "1480" && opening.spec === unit.spec &&
    (id === SOUL || id === "1245412") ? violentEvidence(unit, opening, casts, start, canonical, id) : undefined;
  if (!violent) return prior;
  if (!prior) return violent;
  return (end: number, line?: number) => [...prior(end, line), ...violent(end, line)];
}

function indexDanceOrStar(
  unit: ICombatUnit, opening: ICombatUnit, casts: readonly Cast[], start: number,
  canonical: (id: string) => string, id: string,
) {
  const config = demonHunterReceiptRecoveries.find(c =>
    c.key !== "452409" &&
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
