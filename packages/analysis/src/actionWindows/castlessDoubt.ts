/**
 * castlessDoubt.ts — evidence of a press with no cast row, to the action
 * stack: a doubt and nothing else (coordinator ruling 2026-12-31).
 *
 * The aura of a `CASTLESS_DOUBTS` button goes up. Its cast row may still come,
 * may be lost, or there was no press (Ascendance gives Doom Winds, a proc puts
 * the queen up). From that row on, and for as long as the press it may have
 * been would keep the button away, the button is unknown. A cast row beside it
 * is the press, and is read as one; the giver's own row beside it says there
 * was none. Nothing here is ever "down" or "ready", and nothing depends on
 * which side of a patch the log is from.
 */
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  CASTLESS_DOUBTS,
  type CastlessDoubt,
} from "../data/auraActivation";
import { effectiveCooldownSeconds } from "../data/spellEffectData";
import { SAVE_CAST_AURA_PAIR_S } from "../utils/auraIntervals";
import { unitCooldownEntry } from "../utils/cooldowns";

const PAIR_MS = SAVE_CAST_AURA_PAIR_S * 1000;

const castsOf = (unit: ICombatUnit, id: string): number[] =>
  unit.spellCastEvents.flatMap((c) =>
    c.spellId === id &&
    c.srcUnitId === unit.id &&
    c.logLine.event === LogEvent.SPELL_CAST_SUCCESS
      ? [c.timestamp]
      : [],
  );
/** The aura going up on the unit; `own`: by its own hand. */
const appliedOn = (unit: ICombatUnit, id: string, own: boolean): number[] =>
  unit.auraEvents.flatMap((a) =>
    a.spellId === id &&
    a.destUnitId === unit.id &&
    (!own || a.srcUnitId === unit.id) &&
    a.logLine.event === LogEvent.SPELL_AURA_APPLIED
      ? [a.timestamp]
      : [],
  );

/** Every row a doubt about one of the unit's buttons opens or closes at: the
 * evidence, the button's own cast rows, the giver's. A reader of a stretch
 * asks at each of them: the instants around them may agree and the button
 * have been unknown between. */
export function castlessTurns(
  unit: ICombatUnit,
): Array<{ ms: number; line: number | undefined }> {
  const doubts = Object.entries(CASTLESS_DOUBTS).filter(
    ([, d]) => d.holder === unit.class,
  );
  const ids = (of: (id: string, d: CastlessDoubt) => string | undefined) =>
    new Set(doubts.flatMap(([id, d]) => of(id, d) ?? []));
  const casts = ids((id) => id);
  const auras = ids((_, d) => d.auraId);
  for (const [, { given }] of doubts)
    if (given) (given.by === "cast" ? casts : auras).add(given.id);
  const turns = [
    ...unit.spellCastEvents.filter((c) => c.spellId && casts.has(c.spellId)),
    ...unit.auraEvents.filter(
      (a) =>
        a.spellId &&
        auras.has(a.spellId) &&
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED,
    ),
  ];
  return turns.map((e) => ({ ms: e.timestamp, line: e.logLine.lineIndex }));
}

/** The instants the button's evidence went up at. */
export function castlessEvidenceMs(unit: ICombatUnit, id: string): number[] {
  const doubt = CASTLESS_DOUBTS[id];
  return doubt && unit.class === doubt.holder
    ? appliedOn(unit, doubt.auraId, true)
    : [];
}

function isExplained(
  unit: ICombatUnit,
  id: string,
  { given }: CastlessDoubt,
  ms: number,
  atMs: number,
): boolean {
  const near = (at: readonly number[], withinMs: number) =>
    at.some((t) => Math.abs(t - ms) <= withinMs);
  return (
    // (a press whose row is late went out with the aura: till then it is a doubt)
    near(
      castsOf(unit, id).filter((t) => t <= atMs),
      PAIR_MS,
    ) ||
    (!!given &&
      near(
        given.by === "cast"
          ? castsOf(unit, given.id)
          : appliedOn(unit, given.id, false),
        given.withinMs,
      ))
  );
}

/** The last instant before `ms` at which evidence of the button went up that
 * nothing in the round explains, while the press it may have been would still
 * be recharging. */
export function castlessDoubtAt(
  combat: AtomicArenaCombat,
  unit: ICombatUnit,
  id: string,
  ms: number,
): { fromMs: number; code: string } | undefined {
  const doubt = CASTLESS_DOUBTS[id];
  const open = castlessEvidenceMs(unit, id).filter(
    (at) =>
      at >= combat.startTime &&
      at < ms &&
      !isExplained(unit, id, doubt!, at, ms),
  );
  if (!open.length) return undefined;
  const entry = unitCooldownEntry(unit, combat, id);
  // at the longest: no talent, and every charge out
  const awayMs =
    Math.max(effectiveCooldownSeconds(id) ?? 0, entry?.cooldownSeconds ?? 0) *
    Math.max(1, entry?.maxChargesDetected ?? 1) *
    1000;
  const fromMs = Math.max(...open);
  return ms < fromMs + awayMs
    ? { fromMs, code: `no-cast-row:${doubt!.auraId}` }
    : undefined;
}
