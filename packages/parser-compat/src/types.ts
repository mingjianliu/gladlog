import type { RecorderSource } from "@gladlog/parser";

import {
  CombatResult,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  LogEvent,
} from "./enums";

/** The two periodic heals whose own critical ticks extend their aura. */
export const REVERSION_AURA_IDS: ReadonlySet<string> = new Set(["366155", "367364"]);

export interface ILogLine {
  event: LogEvent | string;
  timestamp: number;
  parameters: (string | number)[];
  /** Index of the source line within its match's rawLines (the raw.txt written
   * to disk); for shuffle it is the index within the round, and the whole-match
   * offset is the running sum of each round's linesTotal. Absent on old
   * archives (undefined) → deep links degrade by hiding. */
  lineIndex?: number;
}

export interface ICombatEvent {
  /** Raw srcFlags/destFlags (params[2]/params[6], hex-decoded) */
  srcUnitFlags: number;
  destUnitFlags: number;
  spellId: string;
  spellName: string;
  timestamp: number;
  srcUnitId: string;
  srcUnitName: string;
  destUnitId: string;
  destUnitName: string;
  logLine: ILogLine;
}

export interface IHpEvent extends ICombatEvent {
  amount: number;
  effectiveAmount: number;
  spellSchoolId?: string;
  /** The school the damage was dealt in (the hp tail's field, hex like
   * `spellSchoolId`) when the parser kept it — see `GladHpEvent.school`.
   * Read through analysis `hitSchoolId`. */
  damageSchoolId?: string;
  /** See the parser's GladHpEvent. Null excludes the hit from timing replay. */
  mitigationBaseAmount?: number | null;
  /** A damage row's own `absorbed` field (the parser's hp tail), present
   * only when > 0: the part of the hit a shield ate — and the part a
   * Blessing of Sacrifice / Soul Link split moved away, which the log counts
   * as absorbed on the hit (90c01e7f r2: Windstrike Off-Hand 8,245 absorbed
   * 2,061, its DAMAGE_SPLIT 2,061). Absent on documents stored without it. */
  absorbed?: number;
  /** A damage row that was a critical strike (the parser's hp-tail flag);
   * absent on non-crits, heals and documents stored without it. */
  crit?: true;
  /** A witnessed critical periodic heal of either Reversion aura. Older
   * documents without the materialized flag provide no such witness. */
  reversionHealCrit?: true;
  /**
   * Damage past the target's remaining health (positive), present ONLY when
   * > 0 — i.e. this event is a killing blow. Needed as its own field because
   * `effectiveAmount` is zeroed for pet/guardian targets, which erases the
   * `amount − effectiveAmount` difference exactly on the units whose death has
   * no other evidence: 12.x logs write `UNIT_DIED` for 5 of 13,439 summoned
   * totems/guardians (GH #100, docs/log-observability-audit.md direction 4).
   */
  overkill?: number;
  /**
   * The row healed a pet / guardian, whose `effectiveAmount` is zeroed while
   * `amount` stays. Read through analysis `overhealPct`: read together the
   * two make the whole heal look overhealed (fact7 D9).
   */
  petDest?: true;
}

export interface IAbsorbEvent extends ICombatEvent {
  absorbedAmount: number;
  shieldSpellId?: string;
  /** Who threw the punch the shield ate. On `absorbsIn` (victim-keyed) srcUnit
   * is the shield's OWNER, so the attacker needs its own field. */
  attackerId?: string;
  /** The attacker's spell that the shield ate (`spellId` is the SHIELD).
   * Absent on swing absorbs and on documents stored before 2026-09-20. */
  attackSpellId?: string;
  attackSpellName?: string;
}

/**
 * `SPELL_HEAL_ABSORBED` — healing ON this unit that a heal-absorb debuff ate.
 *
 * Not an HPS correction: `SPELL_HEAL.amount` is already net of heal absorption
 * (grounding audit D8). What this carries is the fact HPS cannot express — how
 * much healing was aimed at the unit and swallowed, and by which debuff.
 */
export interface IHealAbsorbEvent {
  timestamp: number;
  /** The heal-absorb debuff (Necrotic Wound and friends). */
  absorbSpellId: string;
  absorbSpellName: string;
  /** Who applied that debuff. */
  absorbCasterId: string;
  /** Whose healing was eaten. */
  healerId: string;
  healSpellId: string;
  healSpellName: string;
  absorbedAmount: number;
  /** What the heal would have been. */
  totalAmount: number;
  logLine: ILogLine;
}

/**
 * A `*_MISSED` outcome (SPELL_MISSED / SPELL_PERIODIC_MISSED / RANGE_MISSED /
 * SWING_MISSED). Only IMMUNE and REFLECT are unique to this event class —
 * `missType === "ABSORB"` restates the same hit's own SPELL_ABSORBED line
 * (same instant, same numbers), so consumers must never add ABSORB rows on
 * top of absorb events.
 */
export interface IMissEvent extends ICombatEvent {
  missType: string;
  /** For ABSORB misses, the absorbed amount. 0 when the line gives none
   * (`IMMUNE,nil,ST`), so 0 can also mean "not given" (ruling R171). */
  amount: number;
  /** A fully absorbed critical strike (ABSORB misses only). */
  crit?: true;
}

export interface ISpellEvent extends ICombatEvent {
  /** The targeted spell of SPELL_DISPEL/_INTERRUPT/_STOLEN style events
   * (params[11..12]); undefined for all other events */
  extraSpellId?: string;
  extraSpellName?: string;
  /** What the cast cost, as its `SPELL_CAST_SUCCESS` row states it: one entry
   * per power the row lists (two when the spell is charged in two), `cost` in
   * the log's own unit for that power — the unit of `advancedActorPowers` —
   * and 0 when the row says 0. It is the spell's cost before the caster's
   * percentage reductions, not always what was taken (parser
   * `decodeCastCosts`). Only on `spellCastEvents` / `petSpellCastEvents`.
   * Undefined on a row that does not state it and on documents stored before
   * 2026-10-11: unknown, not free. */
  powerCosts?: { type: CombatUnitPowerType; cost: number }[];
}

/** `SPELL_EMPOWER_END` — an Evoker empowered cast and the charge level it was
 * released at. Deliberately NOT folded into spellCastEvents: the same cast
 * already appears there as its own SPELL_CAST_SUCCESS, so folding would
 * double-count every empowered cast. `SPELL_EMPOWER_INTERRUPT` has the same
 * shape: `level` is then the level reached when the hold was cut short. */
export interface IEmpowerEvent extends ICombatEvent {
  /** Release level (1-based; Font of Magic raises the cap, the log only
   * carries the level actually reached). */
  level: number;
}

/** Legacy interface alias: absorb event */
export interface CombatAbsorbAction extends IAbsorbEvent {}

/** Legacy interface alias: an action event carrying the extra-spell fields */
export interface CombatExtraSpellAction extends ISpellEvent {
  extraSpellId: string;
  extraSpellName: string;
}

export interface IAuraEvent extends ICombatEvent {
  auraType: "BUFF" | "DEBUFF";
  amount?: number;
}

export interface CombatantInfo {
  teamId: string;
  specId: string;
  personalRating: number;
  /** COMBATANT_INFO's stat block as logged (`GladCombatantInfo.statValues`);
   * undefined on a document parsed before 2026-11-18. */
  statValues?: number[];
  talents: { id1: number; id2: number; count: number }[];
  pvpTalents: string[];
  equipment: {
    id: string;
    ilvl: number;
    enchants: string[];
    bonuses: string[];
    gems: string[];
  }[];
  interestingAurasJSON: string;
}

export interface ICombatUnit {
  id: string;
  name: string;
  ownerId: string;
  /** The match's `logClockOffsetMs`, on each of its units — a reader that
   * dates a rule from a unit's rows alone has no match in hand. */
  logClockOffsetMs?: number | null;
  /** The match's `logRegion`, on each of its units. */
  logRegion?: string;
  /** The match's `logLobbyStatedMs`, on each of its units. */
  logLobbyStatedMs?: number;
  /** The instant the unit's match (a shuffle round) opened, as its line
   * states it (the parser's `statedStartTime`), on each of its units: the
   * date of a unit that logged no row of its own (analysis
   * `unitLogInstant`). Absent when the match states no offset. */
  logStatedStartMs?: number;
  /** Converted units are always well-formed (the parser already filtered out
   * malformed ones) */
  isWellFormed: boolean;
  /** Legacy interface field (the affiliation bits of the flags); the converter
   * does not populate it, hence optional */
  affiliation?: number;
  type: CombatUnitType;
  class: CombatUnitClass;
  spec: CombatUnitSpec;
  reaction: CombatUnitReaction;
  info?: CombatantInfo;
  damageIn: IHpEvent[];
  damageOut: IHpEvent[];
  healIn: IHpEvent[];
  healOut: IHpEvent[];
  absorbsIn: IAbsorbEvent[];
  absorbsOut: IAbsorbEvent[];
  /** Legacy interface field: shield absorption chewed through as the attacker;
   * not populated by the converter yet (optional) */
  absorbsDamaged?: IAbsorbEvent[];
  /** Legacy interface field group: _SUPPORT events (augmentation
   * contributions); not populated by the converter yet (optional) */
  supportDamageIn?: IHpEvent[];
  supportDamageOut?: IHpEvent[];
  supportHealIn?: IHpEvent[];
  supportHealOut?: IHpEvent[];
  /** Legacy interface field: death records excluding feign death; not
   * populated by the converter yet (optional; consumers fall back to
   * deathRecords) */
  consciousDeathRecords?: ILogLine[];
  auraEvents: IAuraEvent[];
  spellCastEvents: ISpellEvent[];
  /** SPELL_CAST_START (start of a cast bar; instants have no such event). Old
   * archived docs have no castStarts field → [] (optional; consumers must
   * tolerate its absence). */
  castStartEvents?: ISpellEvent[];
  petSpellCastEvents: ISpellEvent[];
  actionIn: ISpellEvent[];
  actionOut: ISpellEvent[];
  deathRecords: ILogLine[];
  /** UNIT_DIED rows with unconscious = 1: every Feign Death writes one, with
   * or without its Survival Tactics aura, and no other corpus unit has any
   * (fact7 D31: 456 rows on 91 files, 39 units, all hunters). Not deaths.
   * Absent on a document the converter did not write. */
  unconsciousRecords?: ILogLine[];
  advancedActions: IAdvancedAction[];
  /** Healing on this unit that a heal-absorb debuff ate. Absent on archived
   * docs written before 2026-08-23 (the event was discarded by the parser), so
   * consumers must tolerate undefined rather than assume []. */
  healAbsorbsIn?: IHealAbsorbEvent[];
  /** Attacks BY this unit that missed (immune/reflect/dodge/...). Same
   * absent-on-old-archives caveat as healAbsorbsIn. */
  missesOut?: IMissEvent[];
  /** Attacks ON this unit that missed — "I was immune to that". Same caveat. */
  missesIn?: IMissEvent[];
  /** Empowered casts BY this unit with their release level. Same
   * absent-on-old-archives caveat as healAbsorbsIn. */
  empowerEnds?: IEmpowerEvent[];
  /** `SPELL_EMPOWER_START` — when this unit began holding an empowered cast
   * (the cast's SPELL_CAST_SUCCESS is logged at this instant, not at the
   * release). Undefined on documents stored before 2026-10-01: unknown, not
   * "held none". Read through analysis `empowerSpans`, not directly. */
  empowerStarts?: ISpellEvent[];
  /** `SPELL_EMPOWER_INTERRUPT` — empowered casts BY this unit that were cut
   * short instead of released; `level` is the level reached. Same caveat. */
  empowerInterrupts?: IEmpowerEvent[];
}

export interface IAdvancedAction {
  /** Resource readings from the same advanced block. Empty until 2026-08-23 —
   * the parser did not decode the power fields at all — and still empty for a
   * line that carried none, so mana-based checks must keep degrading
   * gracefully rather than assuming a reading exists. */
  advancedActorPowers: {
    type: CombatUnitPowerType;
    current: number;
    max: number;
  }[];
  advancedActorCurrentHp: number;
  advancedActorMaxHp: number;
  /** The original max when the retrospective scale correction changed it. */
  advancedActorLoggedMaxHp?: number;
  advancedActorPositionX: number;
  advancedActorPositionY: number;
  advanced: true;
  timestamp: number;
  advancedActorId: string;
  logLine: {
    event: "ADVANCED_SAMPLE";
    timestamp: number;
    /** the source line (`GladAdvancedSample.lineIndex`), when the document
     * carries it */
    lineIndex?: number;
  };
}

export interface IStartInfo {
  bracket: string;
  zoneId: string;
  isRanked: boolean;
}

export interface IArenaCombatBase {
  startTime: number;
  endTime: number;
  units: Record<string, ICombatUnit>;
  startInfo: IStartInfo;
  playerId: string;
  /** What `playerId` rests on — the parser's `recorderSource`, passed
   * through. Absent = a document stored before the parser kept it: not
   * recorded, never "fallback". */
  recorderSource?: RecorderSource;
  /** Some round of the match or lobby marks another player as its recorder
   * (parser `recorderConflict`). */
  recorderConflict?: true;
  playerTeamId: string | null;
  result: CombatResult;
  winningTeamId: string | null;
  /** The lobby's matchmaking rating per team id (ARENA_MATCH_END) — the
   * parser's `teamMmr`, passed through. Not a personal rating. null = the
   * log did not say; absent = a document stored before the parser kept it. */
  teamMmr?: { team0: number; team1: number } | null;
  /** How far the instant this match's log lines state for themselves is from
   * the parsed timestamps consumers read (`statedStartTime - startTime` of
   * the parser's document; one UTC offset per file, so one number per
   * match): stated instant = any parsed timestamp of this match + this.
   * 0 for a log whose offset is signed, or parsed in the zone that recorded
   * it. null = the log states no offset; absent = a document stored before
   * the parser kept it. Read through analysis `utils/logEra.ts` only. */
  logClockOffsetMs?: number | null;
  /** The game region the match was played in — the suffix every player's
   * logged name carries (`Name-Realm-EU`); absent when no player names one
   * (or two name different ones), and on a document stored before the
   * field. A patch goes live region by region (12.1.5: NA 10-13, EU 10-14),
   * so a dated rule reads it (analysis `utils/logEra.ts`, `logInstantOf`). */
  logRegion?: string;
  /** The instant the lobby opened, as its lines state it: a match's own
   * opening, a Solo Shuffle round's first round's (parser
   * `lobbyStatedStartTime`) — so a dated rule a region reached later is
   * decided once per lobby. Absent when unknown. */
  logLobbyStatedMs?: number;
  rawLines: string[];
  durationInSeconds: number;
  hasAdvancedLogging: boolean;
  timezone: string;
  wowVersion: "retail";
}

export interface IArenaMatch extends IArenaCombatBase {
  dataType: "ArenaMatch";
}

export interface IShuffleRound extends IArenaCombatBase {
  dataType: "ShuffleRound";
  sequenceNumber: number;
}

export interface IShuffleMatch {
  dataType: "ShuffleMatch";
  rounds: IShuffleRound[];
  startTime: number;
  endTime: number;
  rawLines: string[];
  result: CombatResult;
}

export type AtomicArenaCombat = IArenaMatch | IShuffleRound;
