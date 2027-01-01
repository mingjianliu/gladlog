/**
 * creatureType.ts — which creature type a player is at an instant, and
 * whether a control with a creature-type restriction lands on that type
 * (pipeline T312, codex 85-tk-L3-T305-1c #2).
 *
 * `[HEALER EXPOSURE]` listed Wake of Ashes against a Holy Priest (7686e97d
 * r5 1:33). Its stun 255941 has no `SpellTargetRestrictions` row
 * (TargetCreatureType 0): the restriction is in the press's description, DB2
 * Spell.Description_lang of 255937 on 12.1.5 — "Demon and Undead enemies are
 * also stunned for $255941d." — hence a hand table,
 * `CONTROL_TARGET_CREATURE_TYPES`, registered in `data/curatedIdRegistry.ts`
 * and pinned in test/creatureType.test.ts.
 *
 * A player is a Humanoid unless a shapeshift aura on it says otherwise
 * (`SHAPESHIFT_CREATURE_TYPE_BY_AURA`, DB2 SpellEffect aura 36 →
 * SpellShapeshiftForm.CreatureType: Lichborne 49039 → Undead, the Druid's
 * animal forms → Beast). Demon Hunter Metamorphosis 162264 / 187827 carries
 * no shapeshift effect and is not encoded as a Demon here (foreman ruling
 * 2026-11-28, option 1); scan5/t312 `controlLandedCreatureType` is the
 * forward check — a landing on a type this reading excludes.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { SHAPESHIFT_CREATURE_TYPE_BY_AURA } from "../data/shapeshiftCreatureTypeGenerated";
import { spellEffectData } from "../data/spellEffectData";
import { recordProductionFailure } from "./productionDiagnostics";

/** DB2 CreatureType ids (the ones read here) */
export const CREATURE_TYPE = {
  Beast: 1,
  Demon: 3,
  Undead: 6,
  Humanoid: 7,
} as const;

const CREATURE_TYPE_NAME: Readonly<Record<number, string>> = {
  1: "Beast",
  2: "Dragonkin",
  3: "Demon",
  4: "Elemental",
  5: "Giant",
  6: "Undead",
  7: "Humanoid",
};
export const creatureTypeName = (type: number): string =>
  CREATURE_TYPE_NAME[type] ?? `creature type ${type}`;

/** control effect aura → the only creature types it lands on */
export const CONTROL_TARGET_CREATURE_TYPES: ReadonlyMap<
  string,
  readonly number[]
> = new Map([
  // Wake of Ashes' stun (the 255937 press's description, above)
  ["255941", [CREATURE_TYPE.Demon, CREATURE_TYPE.Undead]],
]);

/** Does the control land on a unit of that creature type? Yes for a control
 * with no restriction row. */
export function controlLandsOnCreatureType(
  spellId: string,
  creatureType: number,
): boolean {
  const only = CONTROL_TARGET_CREATURE_TYPES.get(spellId);
  return !only || only.includes(creatureType);
}

/** Is the shapeshift aura up on the unit at `ms`, and since when: its
 * latest APPLIED / REFRESH / REMOVED row at or before the instant (a REMOVED
 * in the instant's own millisecond leaves it up), else the log's start list
 * (a form the round opened in writes no APPLIED — codex 85-tk-L8-T312-1 #1:
 * a druid listed in Cat Form at the round's start). An application runs to
 * its own REMOVED however long that is (job T312-2: two Wake of Ashes stuns
 * on a Death Knight 11.6 s into a Lichborne that ran 12 s, 10 s in DB2); only one
 * whose REMOVED the log never shows is over at that length. */
function shapeshiftUpSince(
  unit: Pick<ICombatUnit, "auraEvents"> & Partial<Pick<ICombatUnit, "info">>,
  auraId: string,
  ms: number,
): number | undefined {
  let since: number | undefined;
  try {
    const initial: unknown = JSON.parse(
      unit.info?.interestingAurasJSON ?? "[]",
    );
    if (Array.isArray(initial) && initial.some((x) => String(x) === auraId))
      since = -Infinity;
  } catch {
    recordProductionFailure("creatureType.startList");
    // unreadable start list: nothing up at the start
  }
  let lastMs = -Infinity;
  let removedLater = false;
  for (const a of unit.auraEvents ?? []) {
    if (a.spellId !== auraId) continue;
    const t = a.logLine.timestamp;
    const ev = a.logLine.event;
    if (t > ms || (t === ms && ev === LogEvent.SPELL_AURA_REMOVED)) {
      if (ev === LogEvent.SPELL_AURA_REMOVED) removedLater = true;
      continue;
    }
    if (t < lastMs) continue;
    if (
      ev === LogEvent.SPELL_AURA_APPLIED ||
      ev === LogEvent.SPELL_AURA_REFRESH
    ) {
      if (since === undefined || since === -Infinity) since = t;
      lastMs = t;
    } else if (ev === LogEvent.SPELL_AURA_REMOVED) {
      since = undefined;
      lastMs = t;
    }
  }
  if (since === undefined) return undefined;
  if (since !== -Infinity && !removedLater) {
    const dur = spellEffectData[auraId]?.durationSeconds;
    if (dur !== undefined && dur > 0 && ms > lastMs + dur * 1000)
      return undefined;
  }
  return since;
}

/** The player's creature type at `ms`: the type of the shapeshift aura up
 * then (`shapeshiftUpSince`), else Humanoid. With two up, the one applied
 * last. */
export function playerCreatureTypeAt(
  unit: Pick<ICombatUnit, "auraEvents"> & Partial<Pick<ICombatUnit, "info">>,
  ms: number,
): number {
  let type: number = CREATURE_TYPE.Humanoid;
  let from: number | undefined;
  for (const [auraId, t] of SHAPESHIFT_CREATURE_TYPE_BY_AURA) {
    const since = shapeshiftUpSince(unit, auraId, ms);
    if (since === undefined) continue;
    if (from === undefined || since > from) {
      from = since;
      type = t;
    }
  }
  return type;
}
