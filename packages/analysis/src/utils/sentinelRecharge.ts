import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { isAutomaticCastRow } from "./pressRow";
import type { RechargeEvidence } from "./replayRecharge";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "./resyncBatch";
import { talentRankOf } from "./talentOwnership";

// Build 71319, Moon's Blessing effect 1259885. The Marksmanship
// coefficient is disputed, so this only prices the Survival pool.
export const sentinelRecovery = {
  spec: CombatUnitSpec.Hunter_Survival,
  source: "1253825",
  sentinel: "1253599",
  mark: "1253601",
  target: "259495",
  lunar: "1253852",
  takedown: "1250646",
  boomstick: "1261193",
  tip: "260286",
  seconds: 6,
  pairMs: 50,
} as const;
export const sentinelIds = () => {
  const r = sentinelRecovery;
  return [r.source, r.sentinel, r.mark, r.lunar, r.takedown, r.boomstick, r.tip];
};

type Cast = ICombatUnit["spellCastEvents"][number];
type Aura = ICombatUnit["auraEvents"][number];

export function indexSentinelRecharge(
  unit: ICombatUnit,
  opening: ICombatUnit,
  casts: readonly Cast[],
  units: Record<string, ICombatUnit> | undefined,
  start: number,
) {
  const r = sentinelRecovery;
  const side = opening.info?.teamId;
  if (
    !units ||
    unit.id !== opening.id ||
    unit.spec !== r.spec ||
    opening.spec !== r.spec ||
    (side !== "0" && side !== "1") ||
    talentRankOf(opening, r.source) !== 1 ||
    talentRankOf(opening, r.sentinel) !== 1
  )
    return;
  const force = talentRankOf(opening, r.lunar) === 1;
  const presses = casts.filter(
    (c) =>
      c.srcUnitId === unit.id &&
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      (c.spellId === r.takedown || c.spellId === r.boomstick),
  );
  if (!presses.length) return;
  const targets = Object.values(units).filter(
    (t) => t.id.startsWith("Player-") && t.id !== unit.id && t.info?.teamId === (side === "0" ? "1" : "0"),
  );
  const marks = targets
    .flatMap((t) =>
      t.auraEvents.filter(
        (a) =>
          a.spellId === r.mark && a.srcUnitId === unit.id && a.destUnitId === t.id && a.auraType === "DEBUFF",
      ),
    )
    .sort((a, b) => (a.logLine.lineIndex ?? Infinity) - (b.logLine.lineIndex ?? Infinity));
  if (!marks.length) return;
  return (end: number, beforeLine?: number): RechargeEvidence[] => {
    const visible = (e: Cast | Aura) =>
      e.timestamp <= end &&
      e.timestamp === e.logLine.timestamp &&
      Number.isSafeInteger(e.logLine.lineIndex) &&
      (beforeLine === undefined || e.logLine.lineIndex! < beforeLine);
    const holder = (t: ICombatUnit) =>
      beforeLine === undefined ? t : { id: t.id, auraEvents: t.auraEvents.filter(visible) };
    const actor = holder(unit);
    const rows = marks.filter(visible);
    const active = new Set<string>();
    const used = new Set<number>();
    const evidence: RechargeEvidence[] = [];
    for (const a of rows) {
      const ms = a.timestamp,
        line = a.logLine.lineIndex!;
      const target = units[a.destUnitId];
      if (!target) continue;
      if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
        active.delete(target.id);
        continue;
      }
      const fresh = !active.has(target.id) && a.logLine.event === LogEvent.SPELL_AURA_APPLIED;
      active.add(target.id);
      if (
        !fresh ||
        ms + RESYNC_BATCH_SPAN_MS >= end ||
        isResyncBatchAt(holder(target), ms) ||
        isResyncBatchAt(actor, ms) ||
        rows.some((b) => a !== b && Math.abs(b.timestamp - ms) <= RESYNC_BATCH_SPAN_MS)
      )
        continue;
      const [press, other] = presses.filter(
        (c) => visible(c) && c.timestamp <= ms && ms - c.timestamp <= r.pairMs,
      );
      if (
        !press ||
        other ||
        press.destUnitId !== target.id ||
        isAutomaticCastRow(press) ||
        press.timestamp <= start + 1000 ||
        isResyncBatchAt(actor, press.timestamp) ||
        press.logLine.lineIndex! >= line ||
        used.has(press.logLine.lineIndex!)
      )
        continue;
      const lines = [press.logLine.lineIndex!];
      if (press.spellId === r.takedown) {
        if (!force) continue;
      } else {
        // A Boomstick cast alone does not prove consumption of Tip of the Spear.
        const [drop, duplicate] = actor.auraEvents.filter(
          (b) =>
            b.spellId === r.tip &&
            b.timestamp === ms &&
            b.destUnitId === unit.id &&
            (b.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
              b.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE),
        );
        if (
          !drop ||
          duplicate ||
          !visible(drop) ||
          drop.srcUnitId !== unit.id ||
          drop.auraType !== "BUFF" ||
          drop.logLine.lineIndex! <= press.logLine.lineIndex! ||
          drop.logLine.lineIndex! >= line
        )
          continue;
        lines.push(drop.logLine.lineIndex!);
      }
      used.add(press.logLine.lineIndex!);
      evidence.push({
        source: r.source,
        kind: "talent",
        seconds: r.seconds,
        atMs: ms,
        visibleAtMs: ms + RESYNC_BATCH_SPAN_MS + 1,
        lines: [...lines, line],
        rawPrefix: true,
      });
    }
    return evidence;
  };
}
