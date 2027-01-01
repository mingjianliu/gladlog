import type {
  GladAbsorbEvent,
  GladCombatantInfo,
  GladMatch,
  GladShuffle,
  GladUnit,
} from "@gladlog/parser";
import {
  collectEvents,
  hasSwingAbsorbShield,
  isRealmFormOf,
  listedAs,
  parseLine,
  parseTimestamp,
  type SettledUnit,
  slimMatchParams,
} from "@gladlog/parser";

import {
  CombatResult,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  LogEvent,
} from "./enums";
import { laggingMaxHpCorrected } from "./maxHpLag";
import type {
  AtomicArenaCombat,
  CombatantInfo,
  IAbsorbEvent,
  IAdvancedAction,
  IArenaMatch,
  IAuraEvent,
  ICombatUnit,
  IEmpowerEvent,
  IHealAbsorbEvent,
  IHpEvent,
  ILogLine,
  IMissEvent,
  IShuffleMatch,
  ISpellEvent,
  IStartInfo,
} from "./types";
import { REVERSION_AURA_IDS } from "./types";

function reversionHealCritField(event: {
  eventName: string;
  spellId: number;
  crit?: boolean;
}): Pick<IHpEvent, "reversionHealCrit"> {
  return event.eventName === LogEvent.SPELL_PERIODIC_HEAL &&
    event.crit === true && REVERSION_AURA_IDS.has(String(event.spellId))
    ? { reversionHealCrit: true }
    : {};
}

export function kindToType(kind: string): CombatUnitType {
  switch (kind) {
    case "Player":
      return CombatUnitType.Player;
    case "NPC":
      return CombatUnitType.NPC;
    case "Pet":
      return CombatUnitType.Pet;
    case "Guardian":
      return CombatUnitType.Guardian;
    case "Object":
      return CombatUnitType.Object;
    default:
      return CombatUnitType.None;
  }
}

export function reactionToLegacy(reaction: string): CombatUnitReaction {
  switch (reaction) {
    case "Friendly":
      return CombatUnitReaction.Friendly;
    case "Hostile":
      return CombatUnitReaction.Hostile;
    case "Neutral":
      return CombatUnitReaction.Neutral;
    default:
      return CombatUnitReaction.Neutral;
  }
}

/**
 * CombatUnitClass values now ARE Blizzard's official ChrClasses.ID (see
 * enumsGenerated.ts) and match the classId in the log, so this only validates
 * "is this a known class" and no longer converts anything.
 * There used to be a Blizzard→private-numbering translation table here; that
 * numbering was invented by an external project and was deleted along with the
 * switch to official enum values (see docs/DATA-COMPLIANCE.md).
 */
const KNOWN_CLASS_IDS = new Set<number>(
  Object.values(CombatUnitClass).filter(
    (v: unknown): v is CombatUnitClass => typeof v === "number",
  ),
);

function classIdToLegacy(classId: number): CombatUnitClass {
  return KNOWN_CLASS_IDS.has(classId)
    ? (classId as CombatUnitClass)
    : CombatUnitClass.None;
}

function resultToLegacy(result: string): CombatResult {
  switch (result) {
    case "Win":
      return CombatResult.Win;
    case "Lose":
      return CombatResult.Lose;
    case "Draw":
      return CombatResult.DrawGame;
    default:
      return CombatResult.Unknown;
  }
}

function convertCombatantInfo(
  info: GladCombatantInfo | undefined,
): CombatantInfo | undefined {
  if (!info) return undefined;
  return {
    teamId: String(info.teamId),
    specId: String(info.specId),
    personalRating: info.personalRating,
    ...(info.statValues ? { statValues: [...info.statValues] } : {}),
    talents: (info.talents as unknown as number[][]).map((arr) => ({
      id1: arr[0] ?? 0,
      id2: arr[1] ?? 0,
      count: arr[2] ?? 0,
    })),
    pvpTalents: (info.pvpTalents as unknown as (number | string)[]).map((t) =>
      String(t),
    ),
    equipment: (info.equipment as unknown as any[]).map((eq) => {
      const [id, ilvl, enchants, bonuses, gems] = eq;
      return {
        id: String(id),
        ilvl: Number(ilvl),
        enchants: Array.isArray(enchants) ? enchants.map(String) : [],
        bonuses: Array.isArray(bonuses) ? bonuses.map(String) : [],
        gems: Array.isArray(gems) ? gems.map(String) : [],
      };
    }),
    interestingAurasJSON: JSON.stringify(
      (info.interestingAuras as any[]).flatMap((a) => [
        a.casterGuid,
        a.spellId,
        1,
      ]),
    ),
  };
}

/** The attacker's spell on an absorb, when the document carries it (spell-form
 * absorbs parsed on or after 2026-09-20). */
function attackSpellFields(event: {
  attackSpellId?: number;
  attackSpellName?: string;
}): { attackSpellId?: string; attackSpellName?: string } {
  return event.attackSpellId !== undefined
    ? {
        attackSpellId: String(event.attackSpellId),
        attackSpellName: event.attackSpellName || undefined,
      }
    : {};
}

/** What a cast cost, when the document carries it (cast rows parsed on or
 * after 2026-10-11 that state it). No key otherwise: unknown, not free. */
function powerCostFields(event: {
  powerCosts?: Array<{ powerType: number; cost: number }>;
}): Pick<ISpellEvent, "powerCosts"> {
  return event.powerCosts
    ? {
        powerCosts: event.powerCosts.map((c) => ({
          type: c.powerType as unknown as CombatUnitPowerType,
          cost: c.cost,
        })),
      }
    : {};
}

/** L3 stores `effectiveAmount = amount − overkill` (l1/decoders decodeDamage),
 * so the difference IS the overkill; carried only on a killing blow. */
function overkillField(event: { amount: number; effectiveAmount: number }): {
  overkill?: number;
} {
  const overkill = event.amount - event.effectiveAmount;
  return overkill > 0 ? { overkill } : {};
}

/**
 * The health a damage event actually removed: `amount − overkill`.
 *
 * The log's `amount` is ALREADY net of what a shield absorbed — the absorbed
 * part travels separately, as the line's `absorbed` field and as its own
 * SPELL_ABSORBED event. Until 2026-10-01 this subtracted `absorbed` a second
 * time (adjudication #13, inherited from the old parser), so every partly
 * absorbed hit read as less damage than the health bar lost: on 4 logs the
 * victim's HP drop equalled `amount` in 455 of 455 hits and `amount −
 * absorbed` in 0. Reversed by user ruling A38 (triage missed-cleanse F-C2).
 *
 * Consequence for sums: damage rows + absorb rows now add up to the whole
 * hit (health lost + shield eaten); before, they added up to `amount` alone.
 */
function hpLost(event: { effectiveAmount: number }): number {
  return event.effectiveAmount;
}

function isPetOrGuardian(
  destId: string | undefined,
  allUnits: Record<string, GladUnit> | undefined,
): boolean {
  if (!destId) return false;
  if (allUnits && destId in allUnits) {
    const unit = allUnits[destId];
    if (unit) {
      const kind = unit.kind;
      return kind === "Pet" || kind === "Guardian";
    }
  }
  return destId.startsWith("Pet-");
}

/**
 * A row's unit name as the roster names that unit: a player's first rows of
 * a round can carry the bare character name while the roster (and every
 * later row) has `Name-Realm-Region` (parser `isRealmFormOf`). Analysis
 * compares row names with unit names in dozens of places; one name per
 * player keeps them all on the same string.
 */
function rowName<T extends string | null | undefined>(
  id: string | undefined,
  name: T,
  allUnits: Record<string, GladUnit> | undefined,
): T | string {
  if (!id || !name || !allUnits) return name;
  const canonical = allUnits[id]?.name;
  return canonical && isRealmFormOf(id, name, canonical) ? canonical : name;
}

/** `IHpEvent.absorbed` from the L3 damage event's own `absorbed` field. */
function absorbedField(event: { absorbed?: number }): { absorbed?: number } {
  return event.absorbed !== undefined && event.absorbed > 0
    ? { absorbed: event.absorbed }
    : {};
}

/** `IHpEvent.damageSchoolId` from the L3 damage event's tail school. */
function damageSchoolField(event: { school?: number }): {
  damageSchoolId?: string;
} {
  return event.school !== undefined && event.school > 0
    ? { damageSchoolId: `0x${event.school.toString(16)}` }
    : {};
}

function getSpellSchoolId(
  eventName: string,
  params: string[] | undefined,
): string {
  // SWING events use '0x1'
  if (eventName.startsWith("SWING")) {
    return "0x1";
  }
  // For SPELL_* events, spell school is at params[10]
  if (!params || params.length < 11) {
    return "0x0";
  }
  const schoolStr = params[10];
  if (schoolStr && (schoolStr.startsWith("0x") || schoolStr.startsWith("0X"))) {
    return schoolStr;
  }
  return "0x0";
}

function convertParams(params: string[] | undefined): (string | number)[] {
  if (!params) return [];
  return params.map((p) => {
    if (typeof p !== "string") return p;
    if (p === "nil" || p === "BUFF" || p === "DEBUFF") {
      return p;
    }
    if (p.startsWith("0x") || p.startsWith("0X")) {
      return p;
    }
    if (p.length >= 15) {
      return p;
    }
    if (/^-?\d+(\.\d+)?$/.test(p)) {
      const num = Number(p);
      if (!isNaN(num)) {
        return num;
      }
    }
    return p;
  });
}

/**
 * SPELL_ABSORBED events grouped by the unit the shield actually protected.
 *
 * Three units take part in an absorb — attacker, shield owner, victim — but L3
 * only groups by the first two (`GladUnit.absorbsIn` is keyed by the ATTACKER:
 * "damage I dealt that a shield soaked"; `absorbsOut` by the shield owner).
 * The victim's own view had no array at all, so `ICombatUnit.absorbsIn` used to
 * hand consumers the attacker-keyed list under a name every one of them read as
 * "absorbs I received". Rebuilding it here keys it to the victim; the attacker
 * view stays available to `damageOut`, which reads the L3 array directly.
 *
 * An event is reachable whenever either the attacker or the shield owner is a
 * tracked unit, so both arrays are scanned and `lineIndex` (unique per line
 * within a match, and untouched by params slimming) removes the overlap.
 *
 * Exported for the desktop report's 受疗 (healed) curve, which reads the L3
 * document directly (pipeline T327: it summed the attacker-keyed array, a
 * hunter's 675 healing taken shown as 1.28M) — one grouping for both readers.
 * A trimmed document may lack either array; it reads as empty.
 */
export function buildAbsorbsByVictim(
  allUnits: Record<string, GladUnit> | undefined,
): Map<string, GladAbsorbEvent[]> {
  const byVictim = new Map<string, GladAbsorbEvent[]>();
  if (!allUnits) return byVictim;
  const seen = new Set<string>();
  for (const unit of Object.values(allUnits)) {
    for (const event of [
      ...(unit.absorbsIn ?? []),
      ...(unit.absorbsOut ?? []),
    ]) {
      const victimId = event.victimId;
      if (!victimId || victimId === "0000000000000000") continue;
      const key =
        typeof event.lineIndex === "number"
          ? String(event.lineIndex)
          : `${event.timestamp}|${event.attackerId}|${victimId}|${event.spellId}|${event.absorbedAmount}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const list = byVictim.get(victimId);
      if (list) list.push(event);
      else byVictim.set(victimId, [event]);
    }
  }
  for (const list of byVictim.values()) {
    list.sort((a, b) => a.timestamp - b.timestamp);
  }
  return byVictim;
}

/**
 * A unit's advanced samples sorted by time, each read with the max HP
 * `laggingMaxHpCorrected` gives it (fact4 D13 / D14 / D50) — every HP reader:
 * the analysis (through `advancedActions`) and the report's HP timeline and
 * replay (codex 20-F17-03 #3: those two read the raw `maxHp`, 90.9 % where
 * the prompt read 100 %). A heal or hit that moves current HP by the max's
 * ratio is no lag (codex 20-F17-03 #1), so the unit's own heals and hits go
 * along.
 */
export function correctedAdvancedSamples<
  S extends { timestamp: number; hp: number; maxHp: number },
>(
  unit: Pick<GladUnit, "id" | "healIn" | "damageIn"> & {
    advancedSamples: readonly S[];
  },
  allUnits?: Record<string, GladUnit>,
): S[] {
  const { sorted, maxHpOf } = readAdvancedSampleCaps(unit, allUnits);
  return sorted.map((sample, i) =>
    maxHpOf[i] === sample.maxHp ? sample : { ...sample, maxHp: maxHpOf[i]! },
  );
}

function readAdvancedSampleCaps<S extends { timestamp: number; hp: number; maxHp: number }>(
  unit: Pick<GladUnit, "id" | "healIn" | "damageIn"> & {
    advancedSamples: readonly S[];
  },
  allUnits?: Record<string, GladUnit>,
) {
  const sorted = [...unit.advancedSamples].sort(
    (a, b) => a.timestamp - b.timestamp,
  );
  const maxHpOf = laggingMaxHpCorrected(sorted, hpEventsOf(unit, allUnits));
  return { sorted, maxHpOf };
}

/** A unit's heals (+) and hits (−) by effective amount, sorted by time —
 * what `laggingMaxHpCorrected` reconciles a current-HP jump against. */
function hpEventsOf(
  unit: Pick<GladUnit, "id" | "healIn" | "damageIn">,
  allUnits?: Record<string, GladUnit>,
): Array<{ timestamp: number; amount: number; lineIndex?: number }> {
  if (isPetOrGuardian(unit.id, allUnits)) return [];
  const line = (e: { lineIndex?: number }) =>
    e.lineIndex !== undefined ? { lineIndex: e.lineIndex } : {};
  return [
    // (a hand-built report fixture can carry samples without the streams)
    ...(unit.healIn ?? []).map((e) => ({
      timestamp: e.timestamp,
      amount: Math.abs(e.effectiveAmount),
      ...line(e),
    })),
    ...(unit.damageIn ?? []).map((e) => ({
      timestamp: e.timestamp,
      amount: -Math.abs(hpLost(e)),
      ...line(e),
    })),
  ].sort(
    (a, b) =>
      a.timestamp - b.timestamp || (a.lineIndex ?? 0) - (b.lineIndex ?? 0),
  );
}

function convertUnit(
  unit: GladUnit,
  allUnits?: Record<string, GladUnit>,
  absorbsByVictim?: Map<string, GladAbsorbEvent[]>,
): ICombatUnit {
  const deathRecords: ILogLine[] = unit.deaths.map((death) => ({
    event: LogEvent.UNIT_DIED,
    timestamp: death.timestamp,
    parameters: convertParams(death.params),
    lineIndex: death.lineIndex,
  }));
  const unconsciousRecords: ILogLine[] = (unit.unconsciousEvents ?? []).map(
    (row) => ({
      event: LogEvent.UNIT_DIED,
      timestamp: row.timestamp,
      parameters: convertParams(row.params),
      lineIndex: row.lineIndex,
    }),
  );

  // a max HP the log writes late after a max-HP change (fact4 D13 / D14 /
  // D50: a bear form exit read 75 % for a druid at 98 %) — the one reading
  // the report's timeline and replay take too
  const { sorted, maxHpOf } = readAdvancedSampleCaps(unit, allUnits);
  const advancedActions: IAdvancedAction[] = sorted.map((sample, i) => ({
    advancedActorCurrentHp: sample.hp,
    advancedActorMaxHp: maxHpOf[i]!,
    ...(sample.maxHp === maxHpOf[i] ? {} : { advancedActorLoggedMaxHp: sample.maxHp }),
    advancedActorPositionX: sample.x,
    advancedActorPositionY: sample.y,
    advanced: true,
    timestamp: sample.timestamp,
    advancedActorId: unit.id,
    advancedActorPowers: (sample.powers ?? []).map((p) => ({
      type: p.powerType as unknown as CombatUnitPowerType,
      current: p.current,
      max: p.max,
    })),
    logLine: {
      event: "ADVANCED_SAMPLE" as const,
      timestamp: sample.timestamp,
      ...(sample.lineIndex !== undefined
        ? { lineIndex: sample.lineIndex }
        : {}),
      parameters: [],
    },
  }));

  const damageOut: IHpEvent[] = [
    ...unit.damageOut.map((event) => {
      const isPetDest = isPetOrGuardian(event.destId, allUnits);
      return {
        spellId: String(event.spellId),
        spellName: event.spellName,
        timestamp: event.timestamp,
        ...unitFlagFields(event.params),
        srcUnitId: event.srcId,
        srcUnitName: rowName(event.srcId, event.srcName, allUnits),
        destUnitId: event.destId,
        destUnitName: rowName(event.destId, event.destName, allUnits),
        amount: -event.amount,
        effectiveAmount: isPetDest ? -0 : -hpLost(event),
        ...overkillField(event),
        spellSchoolId: getSpellSchoolId(event.eventName, event.params),
        ...damageSchoolField(event),
        ...(event.mitigationBaseAmount !== undefined
          ? { mitigationBaseAmount: event.mitigationBaseAmount }
          : {}),
        ...absorbedField(event),
        ...(event.crit ? { crit: true as const } : {}),
        logLine: {
          event: event.eventName as LogEvent,
          timestamp: event.timestamp,
          parameters: convertParams(event.params),
          lineIndex: event.lineIndex,
        },
      };
    }),
    ...unit.absorbsIn.map((event) => {
      // The row's dest is the unit that was HIT, not the unit whose shield ate
      // the hit: with the shield owner there, a healer's Power Word: Shield on
      // a teammate turned the healer into the target of every hit it absorbed
      // (kill-attempt focus, burst-ledger target, off-target damage). An event
      // stored before `victimId` existed has only the shield owner to offer.
      const victimId =
        event.victimId && event.victimId !== "0000000000000000"
          ? event.victimId
          : event.srcId;
      const isPetDest = isPetOrGuardian(victimId, allUnits);
      return {
        spellId: String(event.spellId),
        spellName: event.spellName,
        timestamp: event.timestamp,
        srcUnitId: event.attackerId,
        srcUnitName: rowName(event.attackerId, event.destName, allUnits),
        destUnitId: victimId,
        // GladAbsorbEvent carries no victim name (srcName is the shield
        // owner, destName the attacker), so it comes from the roster.
        destUnitName:
          victimId === event.srcId
            ? rowName(event.srcId, event.srcName, allUnits)
            : (allUnits?.[victimId]?.name ?? ""),
        amount: event.absorbedAmount,
        effectiveAmount: isPetDest ? 0 : event.absorbedAmount,
        absorbedAmount: event.absorbedAmount,
        // the hit's own spell (`spellId` is the shield) — a DoT tick a
        // shield ate is still a tick (`holderFirstOwnActionAfterMs`)
        ...attackSpellFields(event),
        // Both formats shrink to 13 params. On a swing [10] is the
        // shield owner's flags. Missing attackSpellId alone is ambiguous
        // for old documents, so require the retained swing shield ID too.
        spellSchoolId:
          event.attackSpellId === undefined &&
          event.params &&
          hasSwingAbsorbShield(event.params, event.spellId)
            ? "0x1"
            : getSpellSchoolId(event.eventName, event.params),
        logLine: {
          event: event.eventName as LogEvent,
          timestamp: event.timestamp,
          parameters: convertParams(event.params),
          lineIndex: event.lineIndex,
        },
      } as unknown as IHpEvent;
    }),
  ].sort((a, b) => a.timestamp - b.timestamp);

  const damageIn: IHpEvent[] = unit.damageIn
    .map((event) => {
      const isPetDest = isPetOrGuardian(event.destId, allUnits);
      return {
        spellId: String(event.spellId),
        spellName: event.spellName,
        timestamp: event.timestamp,
        ...unitFlagFields(event.params),
        srcUnitId: event.srcId,
        srcUnitName: rowName(event.srcId, event.srcName, allUnits),
        destUnitId: event.destId,
        destUnitName: rowName(event.destId, event.destName, allUnits),
        amount: -event.amount,
        effectiveAmount: isPetDest ? -0 : -hpLost(event),
        ...overkillField(event),
        spellSchoolId: getSpellSchoolId(event.eventName, event.params),
        ...damageSchoolField(event),
        ...(event.mitigationBaseAmount !== undefined
          ? { mitigationBaseAmount: event.mitigationBaseAmount }
          : {}),
        ...absorbedField(event),
        ...(event.crit ? { crit: true as const } : {}),
        logLine: {
          event: event.eventName as LogEvent,
          timestamp: event.timestamp,
          parameters: convertParams(event.params),
          lineIndex: event.lineIndex,
        },
      };
    })
    .sort((a, b) => a.timestamp - b.timestamp);

  const healOut: IHpEvent[] = unit.healOut.map((event) => {
    const isPetDest = isPetOrGuardian(event.destId, allUnits);
    return {
      spellId: String(event.spellId),
      spellName: event.spellName,
      timestamp: event.timestamp,
      ...unitFlagFields(event.params),
      srcUnitId: event.srcId,
      srcUnitName: rowName(event.srcId, event.srcName, allUnits),
      destUnitId: event.destId,
      destUnitName: rowName(event.destId, event.destName, allUnits),
      amount: event.amount,
      effectiveAmount: isPetDest ? 0 : event.effectiveAmount,
      ...reversionHealCritField(event),
      ...(isPetDest ? { petDest: true as const } : {}),
      logLine: {
        event: event.eventName as LogEvent,
        timestamp: event.timestamp,
        parameters: convertParams(event.params),
        lineIndex: event.lineIndex,
      },
    };
  });

  const healIn: IHpEvent[] = unit.healIn.map((event) => {
    const isPetDest = isPetOrGuardian(event.destId, allUnits);
    return {
      spellId: String(event.spellId),
      spellName: event.spellName,
      timestamp: event.timestamp,
      ...unitFlagFields(event.params),
      srcUnitId: event.srcId,
      srcUnitName: rowName(event.srcId, event.srcName, allUnits),
      destUnitId: event.destId,
      destUnitName: rowName(event.destId, event.destName, allUnits),
      amount: event.amount,
      effectiveAmount: isPetDest ? 0 : event.effectiveAmount,
      ...reversionHealCritField(event),
      logLine: {
        event: event.eventName as LogEvent,
        timestamp: event.timestamp,
        parameters: convertParams(event.params),
        lineIndex: event.lineIndex,
      },
    };
  });

  const absorbsOut: IAbsorbEvent[] = unit.absorbsOut.map((event) => ({
    spellId: String(event.spellId),
    spellName: event.spellName,
    timestamp: event.timestamp,
    ...unitFlagFields(event.params),
    srcUnitId: event.srcId,
    srcUnitName: rowName(event.srcId, event.srcName, allUnits),
    destUnitId: event.destId,
    destUnitName: rowName(event.destId, event.destName, allUnits),
    absorbedAmount: event.absorbedAmount,
    ...attackSpellFields(event),
    logLine: {
      event: event.eventName as LogEvent,
      timestamp: event.timestamp,
      parameters: convertParams(event.params),
      lineIndex: event.lineIndex,
    },
  }));

  const convertMiss = (event: {
    spellId: number;
    spellName: string;
    timestamp: number;
    srcId: string;
    srcName: string;
    destId: string;
    destName: string;
    missType: string;
    amount: number;
    crit?: true;
    eventName: string;
    params: string[];
    lineIndex?: number;
  }): IMissEvent => ({
    spellId: String(event.spellId),
    spellName: event.spellName,
    timestamp: event.timestamp,
    ...unitFlagFields(event.params),
    srcUnitId: event.srcId,
    srcUnitName: rowName(event.srcId, event.srcName, allUnits),
    destUnitId: event.destId,
    destUnitName: rowName(event.destId, event.destName, allUnits),
    missType: event.missType,
    amount: event.amount,
    ...(event.crit ? { crit: true as const } : {}),
    logLine: {
      event: event.eventName as LogEvent,
      timestamp: event.timestamp,
      parameters: convertParams(event.params),
      lineIndex: event.lineIndex,
    },
  });
  const missesOut: IMissEvent[] = (unit.missesOut ?? []).map(convertMiss);
  const missesIn: IMissEvent[] = (unit.missesIn ?? []).map(convertMiss);

  const convertEmpower = (
    event: NonNullable<GladUnit["empowerEnds"]>[number],
  ): IEmpowerEvent => ({
    spellId: String(event.spellId),
    spellName: event.spellName,
    timestamp: event.timestamp,
    ...unitFlagFields(event.params),
    srcUnitId: event.srcId,
    srcUnitName: rowName(event.srcId, event.srcName, allUnits),
    destUnitId: event.destId,
    destUnitName: rowName(event.destId, event.destName, allUnits),
    level: event.level,
    logLine: {
      event: event.eventName as LogEvent,
      timestamp: event.timestamp,
      parameters: convertParams(event.params),
      lineIndex: event.lineIndex,
    },
  });
  const empowerEnds: IEmpowerEvent[] = (unit.empowerEnds ?? []).map(
    convertEmpower,
  );
  // Absent on documents stored before the parser kept them: stay undefined
  // ("unknown"), never [] ("this unit held no empower").
  const empowerInterrupts: IEmpowerEvent[] | undefined =
    unit.empowerInterrupts?.map(convertEmpower);
  const empowerStarts: ISpellEvent[] | undefined = unit.empowerStarts?.map(
    (event) => ({
      spellId: String(event.spellId),
      spellName: event.spellName,
      timestamp: event.timestamp,
      ...unitFlagFields(event.params),
      srcUnitId: event.srcId,
      srcUnitName: rowName(event.srcId, event.srcName, allUnits),
      destUnitId: event.destId,
      destUnitName: rowName(event.destId, event.destName, allUnits),
      logLine: {
        event: event.eventName as LogEvent,
        timestamp: event.timestamp,
        parameters: convertParams(event.params),
        lineIndex: event.lineIndex,
      },
    }),
  );

  // Already victim-keyed in L3 (the log's base dest is the unit being healed),
  // so this is a straight field mapping — no regrouping needed.
  const healAbsorbsIn: IHealAbsorbEvent[] = (unit.healAbsorbsIn ?? []).map(
    (event) => ({
      timestamp: event.timestamp,
      absorbSpellId: String(event.absorbSpellId),
      absorbSpellName: event.absorbSpellName,
      absorbCasterId: event.absorbCasterId,
      healerId: event.healerId,
      healSpellId: String(event.healSpellId),
      healSpellName: event.healSpellName,
      absorbedAmount: event.absorbedAmount,
      totalAmount: event.totalAmount,
      logLine: {
        event: "SPELL_HEAL_ABSORBED" as LogEvent,
        timestamp: event.timestamp,
        parameters: [],
        lineIndex: event.lineIndex,
      },
    }),
  );

  // Victim-keyed: the absorbs that protected THIS unit. See buildAbsorbsByVictim
  // for why the L3 array cannot be used directly. srcUnit = the shield's owner
  // (who to credit), destUnit = this unit (who was protected).
  // Caveat on the spread flags: params[2]/[6] are the raw line's own src/dest,
  // i.e. ATTACKER and victim. So `destUnitFlags` lines up with `destUnitId`, but
  // `srcUnitFlags` describes `attackerId`, not `srcUnitId`. No consumer reads
  // them off an absorb today; anyone who starts must pick the field deliberately.
  const absorbsIn: IAbsorbEvent[] = (absorbsByVictim?.get(unit.id) ?? []).map(
    (event) => ({
      spellId: String(event.spellId),
      spellName: event.spellName,
      timestamp: event.timestamp,
      ...unitFlagFields(event.params),
      srcUnitId: event.srcId,
      srcUnitName: rowName(event.srcId, event.srcName, allUnits),
      destUnitId: event.victimId,
      destUnitName: unit.name,
      absorbedAmount: event.absorbedAmount,
      attackerId: event.attackerId,
      ...attackSpellFields(event),
      logLine: {
        event: event.eventName as LogEvent,
        timestamp: event.timestamp,
        parameters: convertParams(event.params),
        lineIndex: event.lineIndex,
      },
    }),
  );

  const auraEvents: IAuraEvent[] = unit.auraEvents.map((event) => ({
    spellId: String(event.spellId),
    spellName: event.spellName,
    timestamp: event.timestamp,
    ...unitFlagFields(event.params),
    srcUnitId: event.srcId,
    srcUnitName: rowName(event.srcId, event.srcName, allUnits),
    destUnitId: event.destId,
    destUnitName: rowName(event.destId, event.destName, allUnits),
    auraType: event.auraType,
    amount: event.amount,
    logLine: {
      event: event.eventName as LogEvent,
      timestamp: event.timestamp,
      parameters: convertParams(event.params),
      lineIndex: event.lineIndex,
    },
  }));

  const spellCastEvents: ISpellEvent[] = unit.casts.map((event) => ({
    spellId: String(event.spellId),
    spellName: event.spellName,
    timestamp: event.timestamp,
    ...unitFlagFields(event.params),
    srcUnitId: event.srcId,
    srcUnitName: rowName(event.srcId, event.srcName, allUnits),
    destUnitId: event.destId,
    destUnitName: rowName(event.destId, event.destName, allUnits),
    ...powerCostFields(event),
    logLine: {
      event: event.eventName as LogEvent,
      timestamp: event.timestamp,
      parameters: convertParams(event.params),
      lineIndex: event.lineIndex,
    },
  }));

  // Older stored docs have no castStarts field → [] (the castBars/kickAudit
  // consumers treat it as optional)
  const castStartEvents: ISpellEvent[] = (
    (unit as { castStarts?: typeof unit.casts }).castStarts ?? []
  ).map((event) => ({
    spellId: String(event.spellId),
    spellName: event.spellName,
    timestamp: event.timestamp,
    ...unitFlagFields(event.params),
    srcUnitId: event.srcId,
    srcUnitName: rowName(event.srcId, event.srcName, allUnits),
    destUnitId: event.destId,
    destUnitName: rowName(event.destId, event.destName, allUnits),
    logLine: {
      event: event.eventName as LogEvent,
      timestamp: event.timestamp,
      parameters: convertParams(event.params),
      lineIndex: event.lineIndex,
    },
  }));

  const petSpellCastEvents: ISpellEvent[] = unit.petCasts.map((event) => ({
    spellId: String(event.spellId),
    spellName: event.spellName,
    timestamp: event.timestamp,
    ...unitFlagFields(event.params),
    srcUnitId: event.srcId,
    srcUnitName: rowName(event.srcId, event.srcName, allUnits),
    destUnitId: event.destId,
    destUnitName: rowName(event.destId, event.destName, allUnits),
    ...powerCostFields(event),
    logLine: {
      event: event.eventName as LogEvent,
      timestamp: event.timestamp,
      parameters: convertParams(event.params),
      lineIndex: event.lineIndex,
    },
  }));

  const actionOut: ISpellEvent[] = unit.actionsOut.map((event) => ({
    ...extraSpellFields(event.eventName, event.params),
    spellId: String(event.spellId),
    spellName: event.spellName,
    timestamp: event.timestamp,
    ...unitFlagFields(event.params),
    srcUnitId: event.srcId,
    srcUnitName: rowName(event.srcId, event.srcName, allUnits),
    destUnitId: event.destId,
    destUnitName: rowName(event.destId, event.destName, allUnits),
    logLine: {
      event: event.eventName as LogEvent,
      timestamp: event.timestamp,
      parameters: convertParams(event.params),
      lineIndex: event.lineIndex,
    },
  }));

  const actionIn: ISpellEvent[] = unit.actionsIn.map((event) => ({
    ...extraSpellFields(event.eventName, event.params),
    spellId: String(event.spellId),
    spellName: event.spellName,
    timestamp: event.timestamp,
    ...unitFlagFields(event.params),
    srcUnitId: event.srcId,
    srcUnitName: rowName(event.srcId, event.srcName, allUnits),
    destUnitId: event.destId,
    destUnitName: rowName(event.destId, event.destName, allUnits),
    logLine: {
      event: event.eventName as LogEvent,
      timestamp: event.timestamp,
      parameters: convertParams(event.params),
      lineIndex: event.lineIndex,
    },
  }));

  return {
    id: unit.id,
    name: unit.name,
    ownerId: unit.ownerId ?? "",
    isWellFormed: true,
    type: kindToType(unit.kind),
    class: classIdToLegacy(unit.classId),
    spec: String(unit.specId) as CombatUnitSpec,
    reaction: reactionToLegacy(unit.reaction),
    info: convertCombatantInfo(unit.info),
    damageIn,
    damageOut,
    healIn,
    healOut,
    absorbsIn,
    absorbsOut,
    auraEvents,
    spellCastEvents,
    castStartEvents,
    petSpellCastEvents,
    actionIn,
    actionOut,
    deathRecords,
    unconsciousRecords,
    advancedActions,
    healAbsorbsIn,
    missesOut,
    missesIn,
    empowerEnds,
    ...(empowerStarts ? { empowerStarts } : {}),
    ...(empowerInterrupts ? { empowerInterrupts } : {}),
  };
}

/**
 * Whether `unit`'s damage / heal / absorb rows are folded into `owner`'s
 * (`mergePetEvents`): a non-player unit a player summoned. Its miss rows
 * (`missesOut`) are NOT folded — a reader that counts an owner's attacks
 * beside its merged damage adds the misses of the units this admits.
 */
export function foldsIntoOwner(
  unit: Pick<ICombatUnit, "type" | "ownerId">,
  owner: Pick<ICombatUnit, "id" | "type">,
): boolean {
  return (
    unit.type !== CombatUnitType.Player &&
    !!unit.ownerId &&
    unit.ownerId === owner.id &&
    owner.type === CombatUnitType.Player
  );
}

function mergePetEvents(units: Record<string, ICombatUnit>): void {
  for (const unit of Object.values(units)) {
    // GH #57 (user ruling 2026-08-29): merge by SUMMON relationship, not by
    // unit kind. Army of the Dead ghouls are flagged NPC by the game
    // (0xa28: NPC type, NPC-controlled) yet carry the DK as ownerId from
    // SPELL_SUMMON; Details-style attribution — and the old parser — credit
    // them to the summoner. Any non-player unit whose owner is a player unit
    // in this combat folds in. Measured before the ruling: 1,585 ghouls /
    // 19.6M damage per 300 matches left on the ghouls.
    if (
      unit.ownerId &&
      units[unit.ownerId] &&
      foldsIntoOwner(unit, units[unit.ownerId]!)
    ) {
      const owner = units[unit.ownerId]!;
      owner.damageOut = [...owner.damageOut, ...unit.damageOut].sort(
        (a, b) => a.timestamp - b.timestamp,
      );
      owner.healOut = [...owner.healOut, ...unit.healOut].sort(
        (a, b) => a.timestamp - b.timestamp,
      );
      owner.absorbsOut = [...owner.absorbsOut, ...unit.absorbsOut].sort(
        (a, b) => a.timestamp - b.timestamp,
      );
    }
  }
}

function parseFlags(v: string | undefined): number {
  if (!v) return 0;
  const n =
    v.startsWith("0x") || v.startsWith("0X")
      ? parseInt(v, 16)
      : parseInt(v, 10);
  return Number.isFinite(n) ? n : 0;
}
function unitFlagFields(params: string[] | undefined): {
  srcUnitFlags: number;
  destUnitFlags: number;
} {
  return {
    srcUnitFlags: parseFlags(params?.[2]),
    destUnitFlags: parseFlags(params?.[6]),
  };
}

const EXTRA_SPELL_EVENTS = /DISPEL|INTERRUPT|STOLEN/;
function extraSpellFields(
  eventName: string,
  params: string[] | undefined,
): { extraSpellId?: string; extraSpellName?: string } {
  if (!EXTRA_SPELL_EVENTS.test(eventName)) return {};
  return {
    extraSpellId: String(params?.[11] ?? ""),
    extraSpellName: String(params?.[12] ?? ""),
  };
}

/** `logClockOffsetMs` of a parsed document (types.ts), written onto each of
 * its converted units as well; nothing at all for a document stored before
 * the parser kept `statedStartTime` — absent stays absent. */
function logClockOffsetOf(
  m: { startTime: number; statedStartTime?: number | null },
  units: Record<string, ICombatUnit>,
): { logClockOffsetMs?: number | null } {
  if (m.statedStartTime === undefined) return {};
  const logClockOffsetMs =
    m.statedStartTime === null ? null : m.statedStartTime - m.startTime;
  for (const unit of Object.values(units)) {
    unit.logClockOffsetMs = logClockOffsetMs;
    // the match's own stated opening: a unit with no row is dated by it
    // (codex 85-tk-L2-T438-1 #3)
    if (m.statedStartTime !== null) unit.logStatedStartMs = m.statedStartTime;
  }
  return { logClockOffsetMs };
}

/** `logLobbyStatedMs` of a parsed document (types.ts): the instant its
 * lobby opened, as its lines state it — a shuffle round's
 * `lobbyStatedStartTime`, a match's own `statedStartTime` — written onto
 * each of its converted units as well; nothing when unknown. */
function logLobbyOf(
  m: { statedStartTime?: number | null; lobbyStatedStartTime?: number | null },
  units: Record<string, ICombatUnit>,
): { logLobbyStatedMs?: number } {
  const lobby = m.lobbyStatedStartTime ?? m.statedStartTime;
  if (typeof lobby !== "number") return {};
  for (const unit of Object.values(units)) unit.logLobbyStatedMs = lobby;
  return { logLobbyStatedMs: lobby };
}

/** The game regions a player's logged name ends with (`Name-Realm-EU`). */
const LOG_REGIONS = new Set(["US", "EU", "KR", "TW", "CN"]);

/** `logRegion` of a converted match (types.ts): the region every player's
 * name ends with, written onto each of its units as well; nothing when no
 * player names one or two players name different ones. */
function logRegionOf(units: Record<string, ICombatUnit>): {
  logRegion?: string;
} {
  const logRegion = regionOfNames(
    Object.entries(units).map(([id, unit]) => [id, unit.name] as const),
  );
  if (!logRegion) return {};
  for (const unit of Object.values(units)) unit.logRegion = logRegion;
  return { logRegion };
}

/** The two recorder fields as the document has them — a document stored
 * before the parser kept them gets neither key. */
function recorderOf(
  m: Pick<GladMatch, "recorderSource" | "recorderConflict">,
): Pick<IArenaMatch, "recorderSource" | "recorderConflict"> {
  return {
    ...(m.recorderSource !== undefined
      ? { recorderSource: m.recorderSource }
      : {}),
    ...(m.recorderConflict !== undefined
      ? { recorderConflict: m.recorderConflict }
      : {}),
  };
}

export function toLegacyMatch(m: GladMatch): IArenaMatch {
  const units: Record<string, ICombatUnit> = {};
  const absorbsByVictim = buildAbsorbsByVictim(m.units);
  for (const [id, unit] of Object.entries(m.units)) {
    // Filter: exclude Player units without CombatantInfo (outsider filter)
    if (unit.kind === "Player" && !unit.info) {
      continue;
    }
    units[id] = convertUnit(unit, m.units, absorbsByVictim);
  }
  mergePetEvents(units);
  const clock = {
    ...logClockOffsetOf(m, units),
    ...logRegionOf(units),
    ...logLobbyOf(m, units),
  };

  const startInfo: IStartInfo = {
    bracket: m.bracket,
    zoneId: m.zoneId,
    isRanked: true,
  };

  return {
    dataType: "ArenaMatch",
    startTime: m.startTime,
    endTime: m.endTime,
    units,
    startInfo,
    playerId: m.playerId,
    ...recorderOf(m),
    playerTeamId: m.playerTeamId != null ? String(m.playerTeamId) : null,
    result: resultToLegacy(m.result),
    winningTeamId: m.winningTeamId != null ? String(m.winningTeamId) : null,
    ...(m.teamMmr !== undefined ? { teamMmr: m.teamMmr } : {}),
    rawLines: m.rawLines,
    durationInSeconds: (m.endTime - m.startTime) / 1000,
    hasAdvancedLogging: m.hasAdvancedLogging,
    timezone: m.timezone,
    ...clock,
    wowVersion: "retail",
  };
}

export function toLegacyShuffle(s: GladShuffle): IShuffleMatch {
  // a document stored before the parser kept `lobbyStatedStartTime` still
  // states its first round's opening — the lobby's (compose.ts: round 0's),
  // so every
  // round reads one side of a dated rule decided per lobby (codex
  // 85-tk-L10-T405-1 #2: a six-round EU lobby that opened 09:48 read the
  // 08-18 hotfix's old side in round one and the new one after 09:49)
  // …the round the parser cut first, by its number: a stored document's
  // rounds need not be in that order (codex 85-tk-L2-T438-1 #2;
  // desktop statedStartBackfill reads them by `sequenceNumber` too)
  const firstOpening = s.rounds.find(
    (r) => r.sequenceNumber === 0,
  )?.statedStartTime;
  const rounds = s.rounds.map((round) => {
    const units: Record<string, ICombatUnit> = {};
    const absorbsByVictim = buildAbsorbsByVictim(round.units);
    for (const [id, unit] of Object.entries(round.units)) {
      // Filter: exclude Player units without CombatantInfo (outsider filter)
      if (unit.kind === "Player" && !unit.info) {
        continue;
      }
      units[id] = convertUnit(unit, round.units, absorbsByVictim);
    }
    mergePetEvents(units);
    const clock = {
      ...logClockOffsetOf(round, units),
      ...logRegionOf(units),
      ...logLobbyOf(
        {
          statedStartTime: round.statedStartTime,
          lobbyStatedStartTime: round.lobbyStatedStartTime ?? firstOpening,
        },
        units,
      ),
    };

    const startInfo: IStartInfo = {
      bracket: round.bracket,
      zoneId: round.zoneId,
      isRanked: true,
    };

    return {
      dataType: "ShuffleRound" as const,
      sequenceNumber: round.sequenceNumber,
      startTime: round.startTime,
      endTime: round.endTime,
      units,
      startInfo,
      playerId: round.playerId,
      ...recorderOf(round),
      playerTeamId:
        round.playerTeamId != null ? String(round.playerTeamId) : null,
      result: resultToLegacy(round.result),
      winningTeamId:
        round.winningTeamId != null ? String(round.winningTeamId) : null,
      ...(round.teamMmr !== undefined ? { teamMmr: round.teamMmr } : {}),
      rawLines: round.rawLines,
      durationInSeconds: (round.endTime - round.startTime) / 1000,
      hasAdvancedLogging: round.hasAdvancedLogging,
      timezone: round.timezone,
      ...clock,
      wowVersion: "retail" as const,
    };
  });

  return {
    dataType: "ShuffleMatch",
    rounds,
    startTime: s.startTime,
    endTime: s.endTime,
    rawLines: s.rawLines,
    result: resultToLegacy(s.result),
  };
}

/** A COMBATANT_INFO line, as a converted unit carries it. */
export function listedPlayer(
  line: string,
):
  | (Pick<ICombatUnit, "id" | "spec" | "class"> & { info: CombatantInfo })
  | undefined {
  const ci = parseLine(line)?.combatantInfo;
  if (!ci?.playerGuid) return undefined;
  const { info, specId, classId } = listedAs(ci);
  return {
    id: ci.playerGuid,
    spec: String(specId) as CombatUnitSpec,
    class: classIdToLegacy(classId),
    info: convertCombatantInfo(info)!,
  };
}

/** The rows one line of a round makes when no other line is read with it, by
 * unit and list: `roster` names the units there are. */
export function rowsOfLineAlone(
  line: string,
  lineIndex: number,
  roster: ReadonlyMap<string, SettledUnit>,
): Record<string, ICombatUnit> {
  const record = parseLine(line);
  if (!record) return {};
  record.lineIndex = lineIndex;
  const units = Object.fromEntries(
    collectEvents([record], {
      ownerId: null,
      units: new Map(
        [...roster].map(([id, unit]) => [
          id,
          { id, ...unit, flagsSeen: [], flagCounts: new Map() },
        ]),
      ),
    }),
  );
  slimMatchParams({ units });
  const absorbs = buildAbsorbsByVictim(units);
  return Object.fromEntries(
    Object.entries(units).map(([id, unit]) => [
      id,
      convertUnit(unit, units, absorbs),
    ]),
  );
}

/** The region a round's players name themselves from, by the names alone. */
export function regionOfNames(
  names: Iterable<readonly [id: string, name: string]>,
): string | undefined {
  const seen = new Set<string>();
  for (const [id, name] of names) {
    if (!id.startsWith("Player-")) continue;
    // `Name-Realm-Region`: a name of two parts states no realm, so its tail
    // is no region (codex 85-tk-L6-T268-1 #4: `Name-EU`)
    const parts = name.split("-");
    const tail = parts[parts.length - 1]!;
    if (parts.length >= 3 && parts.every(Boolean) && LOG_REGIONS.has(tail))
      seen.add(tail);
  }
  return seen.size === 1 ? [...seen][0] : undefined;
}

/** Timing evidence in file order. Prefer the raw lines when present. Old
 * replay documents expose only a subset through their indexed event views.
 * Equal timestamps on distinct lines are distinct observations. */
export function* combatLineTimes(
  combat: Pick<AtomicArenaCombat, "rawLines" | "units">,
): Generator<number> {
  if (combat.rawLines?.length) {
    for (const line of combat.rawLines) {
      const separator = line.indexOf("  ");
      if (separator < 0) continue;
      const atMs = parseTimestamp(line.slice(0, separator));
      if (atMs !== null) yield atMs;
    }
  } else {
    // Stored replay documents may lack raw.txt. The parser retains the
    // original line index across views of an event. Count each line once.
    const byIndex = new Map<number, number>();
    for (const unit of Object.values(combat.units)) {
      for (const events of [
        unit.auraEvents,
        unit.spellCastEvents,
        unit.petSpellCastEvents,
        unit.actionIn,
        unit.actionOut,
        unit.advancedActions,
        unit.damageIn,
        unit.damageOut,
        unit.healIn,
        unit.healOut,
        unit.missesIn,
        unit.missesOut,
        unit.absorbsIn,
        unit.absorbsOut,
      ])
        for (const { logLine } of events ?? []) {
          if (logLine.lineIndex !== undefined)
            byIndex.set(logLine.lineIndex, logLine.timestamp);
        }
    }
    for (const [, atMs] of [...byIndex].sort(([a], [b]) => a - b))
      yield atMs;
  }
}
