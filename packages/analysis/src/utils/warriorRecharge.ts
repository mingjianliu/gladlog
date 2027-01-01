import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { OVERRIDE_VARIANTS_GENERATED } from "../data/overrideVariantsGenerated";
import { landedHitRows } from "../data/talentScriptedCooldowns";
import { PRESS_EFFECT_LEAD_MS } from "./cooldowns";
import { isAutomaticCastRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { recordedPassiveRank } from "./talentOwnership";

export const strategistCasts = new Set(["6572", "6343", "435222", "281000"]);
export const warriorRecoveries = [
  { target: "23922", spec: "73", key: "224324", via: "cast-aura", effect: "reset",
    relatedIds: ["384041", "236279", "236282", ...strategistCasts, "437121"] },
  { target: "23881", spec: "72", key: "437121", via: "paired-removal", effect: "reset",
    relatedIds: ["437118", "335096"] },
] as const;
const [slamRule, burstRule] = warriorRecoveries;

type Cast = ICombatUnit["spellCastEvents"][number];
type Aura = ICombatUnit["auraEvents"][number];
type Row = Pick<Cast, "timestamp" | "logLine">;
const valid = (r: Row) => r.timestamp === r.logLine.timestamp && Number.isSafeInteger(r.logLine.lineIndex);
const before = (a: Row, b: Row) => a.timestamp <= b.timestamp && a.logLine.lineIndex! < b.logLine.lineIndex!;
const prefix = (end: number, cut?: number) => (r: Row) =>
  r.logLine.timestamp <= end && (cut === undefined || r.logLine.lineIndex == null || r.logLine.lineIndex < cut);

function interrupted(
  unit: ICombatUnit, actor: Pick<ICombatUnit, "id" | "auraEvents">, from: number, to: number, cut?: number,
) {
  return unit.deathRecords?.some(d => d.timestamp >= from && d.timestamp <= to &&
    (cut === undefined || d.lineIndex == null || d.lineIndex < cut)) ||
    actor.auraEvents.some(a => a.destUnitId === actor.id && a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      a.timestamp >= from && a.timestamp <= to && isResyncBatchAt(actor, a.timestamp));
}

export function indexWarriorRecharge(
  unit: ICombatUnit, opening: ICombatUnit, casts: readonly Cast[], start: number, id: string,
) {
  if (opening.id !== unit.id || opening.spec !== unit.spec) return;
  if (id === slamRule.target && String(opening.spec) === slamRule.spec) return shieldSlam(unit, opening, casts, start);
  if (id === burstRule.target && String(opening.spec) === burstRule.spec &&
    OVERRIDE_VARIANTS_GENERATED["335096"] === id && recordedPassiveRank(opening, "437118")?.count === 1)
    return burstOfPower(unit, casts, start);
}

// 71319: Devastator and Strategist roll a reset, not one per hit. 224324
// ("Shield Slam!") is the separate self marker. 23922's own buff, the
// next successful slam and the eventual removal are not reset evidence.
function shieldSlam(
  unit: ICombatUnit, opening: ICombatUnit, casts: readonly Cast[], start: number,
) {
  const strategist = recordedPassiveRank(opening, "384041")?.count === 1;
  const devastator = recordedPassiveRank(opening, "236279")?.count === 1;
  if (!strategist && !devastator) return;
  const own = casts.filter(c => c.srcUnitId === unit.id && c.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
  const slams = own.filter(c => c.spellId === slamRule.target);
  if (!slams.length) return;
  const triggers = [
    ...own.filter(c => strategistCasts.has(c.spellId)),
    ...landedHitRows(unit, ["236282"]).filter(h => h.srcUnitId === unit.id),
    // Other outcomes can compete with the Strategist cast but cannot prove a landed Devastator.
    ...(unit.missesOut ?? []).filter(m => m.srcUnitId === unit.id && m.spellId === "236282" &&
      m.logLine.event === LogEvent.SPELL_MISSED && m.missType !== "ABSORB"),
  ];
  return (end: number, beforeLine?: number): RechargeEvidence[] => {
    const visible = prefix(end, beforeLine);
    const actor = { id: unit.id, auraEvents: unit.auraEvents.filter(visible) };
    const marks = actor.auraEvents.filter(a => a.destUnitId === unit.id && a.spellId === slamRule.key);
    const burst = actor.auraEvents.filter(a => a.destUnitId === unit.id && a.spellId === burstRule.key);
    const presses = slams.filter(visible);
    const evidence: RechargeEvidence[] = [];
    for (const [i, mark] of marks.entries()) {
      const at = mark.timestamp, line = mark.logLine.lineIndex!;
      const visibleAtMs = at + PRESS_EFFECT_LEAD_MS + RESYNC_BATCH_SPAN_MS + 1;
      if (end < visibleAtMs || !valid(mark) || mark.logLine.event !== LogEvent.SPELL_AURA_APPLIED ||
        mark.srcUnitId !== unit.id || mark.auraType !== "BUFF" || isResyncBatchAt(actor, at) ||
        marks.some(a => a !== mark && Math.abs(a.timestamp - at) <= PRESS_EFFECT_LEAD_MS)) continue;
      const old = marks[i - 1];
      if (old && (!valid(old) || old.srcUnitId !== unit.id || old.logLine.event !== LogEvent.SPELL_AURA_REMOVED ||
        old.logLine.lineIndex! >= line || old.timestamp >= at)) continue;
      const press = presses.filter(c => c.timestamp < at).at(-1);
      if (!press || !valid(press) || press.timestamp <= start + 1000 || press.logLine.lineIndex! >= line ||
        isAutomaticCastRow(press) || isResyncBatchAt(actor, press.timestamp) ||
        presses.some(c => Math.abs(c.timestamp - at) <= PRESS_EFFECT_LEAD_MS ||
          (c !== press && Math.abs(c.timestamp - press.timestamp) <= PRESS_EFFECT_LEAD_MS))) continue;
      // A prior Burst of Power may already have reset this very spend.
      const held = burst.filter(a => a.timestamp <= press.timestamp).at(-1);
      if ((held && held.logLine.event !== LogEvent.SPELL_AURA_REMOVED) ||
        burst.some(a => a.timestamp >= press.timestamp - PRESS_EFFECT_LEAD_MS && a.timestamp <= visibleAtMs)) continue;
      const [trigger, other] = triggers.filter(t => visible(t) && Math.abs(t.timestamp - at) <= PRESS_EFFECT_LEAD_MS);
      if (!trigger || other || !valid(trigger) || trigger.logLine.lineIndex! <= line || trigger.timestamp < at ||
        isResyncBatchAt(actor, trigger.timestamp) ||
        interrupted(unit, actor, press.timestamp, trigger.timestamp, beforeLine)) continue;
      if (trigger.spellId === "236282") {
        if (!devastator || !trigger.destUnitId || trigger.destUnitId === unit.id ||
          trigger.destUnitId === "0000000000000000" ||
          (trigger.logLine.event === LogEvent.SPELL_MISSED && !("missType" in trigger && trigger.missType === "ABSORB"))) continue;
      } else if (!strategist || trigger.timestamp - at > RESYNC_BATCH_SPAN_MS || isAutomaticCastRow(trigger)) continue;
      evidence.push({ kind: slamRule.effect, source: slamRule.key, atMs: trigger.timestamp, visibleAtMs,
        estimateOnly: true, rawPrefix: true, lines: [press.logLine.lineIndex!, line, trigger.logLine.lineIndex!] });
    }
    return evidence;
  };
}

// 71319: Burst of Power (437118) grants two stacks for 15s. Bloodthirst
// and Bloodbath reset the same single-use pool *after* the spender. A
// loss of the last stack needs its own receipt, not just a missing aura.
function burstOfPower(unit: ICombatUnit, casts: readonly Cast[], start: number) {
  const family: string[] = [burstRule.target, "335096"];
  const uses = casts.filter(c => c.srcUnitId === unit.id && family.includes(c.spellId) &&
    c.logLine.event === LogEvent.SPELL_CAST_SUCCESS);
  if (!uses.length) return;
  const hits = landedHitRows(unit, family).filter(h => h.srcUnitId === unit.id);
  return (end: number, beforeLine?: number): RechargeEvidence[] => {
    const visible = prefix(end, beforeLine);
    const actor = { id: unit.id, auraEvents: unit.auraEvents.filter(visible) };
    const marks = actor.auraEvents.filter(a => a.destUnitId === unit.id && a.spellId === burstRule.key);
    const presses = uses.filter(visible);
    const evidence: RechargeEvidence[] = [];
    let gain: Aura | undefined, first: RechargeEvidence | undefined;
    for (const [i, row] of marks.entries()) {
      const prior = marks[i - 1], at = row.timestamp;
      const event = row.logLine.event;
      const clean = valid(row) && row.srcUnitId === unit.id && row.auraType === "BUFF" &&
        at > start + 1000 && !isResyncBatchAt(actor, at) &&
        !marks.some(a => a !== row && Math.abs(a.timestamp - at) <= RESYNC_BATCH_SPAN_MS);
      if (event === LogEvent.SPELL_AURA_APPLIED) {
        gain = clean && (!prior || (prior.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
          valid(prior) && prior.srcUnitId === unit.id && before(prior, row))) ? row : undefined;
        first = undefined;
        continue;
      }
      const open = gain;
      const final = !!first;
      gain = undefined;
      const visibleAtMs = at + RESYNC_BATCH_SPAN_MS + 1;
      if (!clean || !open || !prior || visibleAtMs > end || at - open.timestamp >= 14900 ||
        (final ? event !== LogEvent.SPELL_AURA_REMOVED :
          event !== LogEvent.SPELL_AURA_REMOVED_DOSE || row.amount !== 1)) continue;
      const [press, duplicate] = presses.filter(c => c.timestamp >= prior.timestamp && c.timestamp <= visibleAtMs);
      if (duplicate || !press || !valid(press) || isAutomaticCastRow(press) ||
        !before(prior, press) || !before(press, row) || press.timestamp - prior.timestamp <= (final ? 250 : RESYNC_BATCH_SPAN_MS) ||
        press.timestamp >= at || at - press.timestamp > PRESS_EFFECT_LEAD_MS || isResyncBatchAt(actor, press.timestamp) ||
        !press.destUnitId || press.destUnitId === unit.id || press.destUnitId === "0000000000000000") continue;
      const [hit, other] = hits.filter(h => visible(h) && h.spellId === press.spellId &&
        h.destUnitId === press.destUnitId && h.timestamp >= press.timestamp && h.timestamp <= at);
      if (!hit || other || !valid(hit) || !before(press, hit) || !before(hit, row) ||
        interrupted(unit, actor, open.timestamp, at, beforeLine) ||
        unit.actionIn?.some(e => e.extraSpellId === burstRule.key && visible(e) && e.timestamp >= open.timestamp &&
          e.timestamp <= at && (e.logLine.event === LogEvent.SPELL_DISPEL || e.logLine.event === LogEvent.SPELL_STOLEN))) continue;
      const lines = [...(first?.lines ?? [open.logLine.lineIndex!]), press.logLine.lineIndex!,
        hit.logLine.lineIndex!, row.logLine.lineIndex!];
      const reset: RechargeEvidence = { kind: burstRule.effect, source: burstRule.key, atMs: at, visibleAtMs,
        estimateOnly: true, rawPrefix: true, lines };
      evidence.push(reset);
      if (!final) {
        gain = open;
        first = reset;
      }
    }
    return evidence;
  };
}
