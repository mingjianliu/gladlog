export type MatchResult = "Win" | "Lose" | "Draw" | "Unknown";
export type UnitKind =
  "Player" | "Pet" | "Guardian" | "NPC" | "Object" | "Unknown";
export type Reaction = "Friendly" | "Hostile" | "Neutral" | "Unknown";

export interface GladCombatantInfo {
  teamId: number;
  specId: number;
  personalRating: number;
  /** COMBATANT_INFO's stat block as logged: the numbers between the team id
   * and the spec id, in log order (primary stats, then the secondary
   * ratings, armor last). Not interpreted here — the field positions are
   * read by `@gladlog/analysis` (`combatantStats`), anchored from the end.
   * Empty when a field of the block is not a number; absent on documents
   * composed before 2026-11-18. */
  statValues?: number[];
  talents: unknown[];
  pvpTalents: unknown[];
  equipment: unknown[];
  interestingAuras: { casterGuid: string; spellId: number }[];
}

export interface GladEventBase {
  timestamp: number;
  eventName: string;
  spellId: number;
  spellName: string;
  srcId: string;
  srcName: string;
  destId: string;
  destName: string;
  params: string[];
  /** Index of this event's source line within its match's rawLines (for a
   * shuffle it is the index within the round; the offset into the whole
   * raw.txt is the sum of each round's linesTotal). The anchor for B2
   * provenance deep links. */
  lineIndex?: number;
}

export interface GladHpEvent extends GladEventBase {
  amount: number;
  effectiveAmount: number;
  absorbed?: number;
  /** Critical hit (materialized by the L1 hp-tail decode; after params
   * slimming the tail is no longer persisted with the doc). */
  crit?: boolean;
  /** The school the DAMAGE was dealt in — the hp tail's own school field,
   * which can differ from the spell's (a reflect logged under Spell
   * Reflection 23920 carries 0x1 in the spell field and the reflected
   * spell's school in the tail; fact2, 2026-10-20). Damage events only;
   * absent on documents stored before it. */
  school?: number;
  /** Pre-reduction damage for an unabsorbed, non-critical hit without
   * resistance or blocking. Null marks an ineligible decoded hit.
   * Absent in documents written before this reading was saved. */
  mitigationBaseAmount?: number | null;
}

export interface GladAbsorbEvent extends GladEventBase {
  absorbedAmount: number;
  attackerId: string;
  /** Who the shield protected. Three units take part in a SPELL_ABSORBED —
   * attacker (`attackerId`, = `destId`), shield owner (`srcId`) and victim —
   * and only the first two are the keys the L3 arrays are grouped by, so the
   * victim has to travel on the event itself. Params slimming clears
   * `params[4]`, so re-deriving it downstream is not possible. */
  victimId: string;
  /** The ATTACKER's spell that was absorbed (the event's own `spellId` is the
   * SHIELD). Present only on spell-form absorbs; absent on swing absorbs and
   * on documents stored before 2026-09-20 — absent means unknown. */
  attackSpellId?: number;
  attackSpellName?: string;
}

export interface GladSpellEvent extends GladEventBase {
  /** What the cast cost, as its `SPELL_CAST_SUCCESS` row states it — one
   * entry per power the row lists (two when the spell is charged in two: 35
   * energy and 5 combo points), `cost` in the log's own unit for that power
   * and 0 when the row says 0. The row states the spell's cost before the
   * caster's percentage reductions (see `decodeCastCosts`). Only on `casts`
   * (and their `petCasts` copies). Absent on a row that does not state it and
   * on documents stored before 2026-10-11 — absent means unknown, not free. */
  powerCosts?: Array<{ powerType: number; cost: number }>;
}

export interface GladAuraEvent extends GladEventBase {
  auraType: "BUFF" | "DEBUFF";
  amount?: number;
}

export interface GladDeathEvent extends GladEventBase {
  unconscious: boolean;
}

export interface GladAdvancedSample {
  timestamp: number;
  /** the log line the reading came from — the order of a millisecond's
   * rows (fact4 D31: a reading logged before a press's own cast row is the
   * HP at the press; the row itself carries its cost). Absent on documents
   * stored before 2026-10-24. */
  lineIndex?: number;
  hp: number;
  maxHp: number;
  x: number;
  y: number;
  /** Resource readings carried by the same advanced block (mana, essence,
   * insanity, …). A unit can report more than one at a time. Empty when the
   * line carried no readable power fields. */
  powers?: Array<{ powerType: number; current: number; max: number }>;
}

/** `SPELL_HEAL_ABSORBED` — healing on this unit that a heal-absorb debuff ate.
 * Stored on the unit that was being healed (the log's base dest). */
export interface GladHealAbsorbEvent {
  timestamp: number;
  /** The heal-absorb debuff (Necrotic Wound and friends). */
  absorbSpellId: number;
  absorbSpellName: string;
  /** Who applied that debuff. */
  absorbCasterId: string;
  /** Whose healing got eaten. */
  healerId: string;
  healSpellId: number;
  healSpellName: string;
  /** How much of the heal was eaten, and how big the heal would have been. */
  absorbedAmount: number;
  totalAmount: number;
  lineIndex?: number;
}

/** `SPELL_EMPOWER_END` — an Evoker empowered cast and the charge level it was
 * released at. Kept out of `casts` on purpose: folding it in would double-count
 * every empowered cast, which already appears as its own SPELL_CAST_SUCCESS.
 * `SPELL_EMPOWER_INTERRUPT` has the same shape; there `level` is the level
 * reached when the empower was cut short (nothing was released). */
export interface GladEmpowerEvent extends GladEventBase {
  level: number;
}

/** A `*_MISSED` outcome. Only IMMUNE/REFLECT are unique to this event —
 * `missType === "ABSORB"` restates the line's own SPELL_ABSORBED. */
export interface GladMissEvent extends GladEventBase {
  missType: string;
  /** An ABSORB miss's absorbed amount. 0 when the line gives no amount
   * (`IMMUNE,nil,ST`), so 0 can also mean "not given" (ruling R171). */
  amount: number;
  /** An ABSORB miss that was a critical strike; absent otherwise (and on
   * documents stored before 2026-11-03). */
  crit?: true;
}

export interface GladUnit {
  id: string; // GUID
  name: string;
  ownerId?: string; // pet -> owner
  kind: UnitKind;
  reaction: Reaction;
  classId: number; // Blizzard class ID; 0 = unknown
  specId: number; // Blizzard spec ID; 0 = unknown
  info?: GladCombatantInfo; // Players only
  damageOut: GladHpEvent[];
  damageIn: GladHpEvent[];
  healOut: GladHpEvent[];
  healIn: GladHpEvent[];
  absorbsOut: GladAbsorbEvent[];
  absorbsIn: GladAbsorbEvent[];
  casts: GladSpellEvent[];
  /** SPELL_CAST_START (start of a cast bar; instant casts have no such
   * event). Consumed by the replay cast bars. */
  castStarts: GladSpellEvent[];
  petCasts: GladSpellEvent[];
  auraEvents: GladAuraEvent[];
  actionsOut: GladSpellEvent[];
  actionsIn: GladSpellEvent[];
  deaths: GladDeathEvent[];
  unconsciousEvents: GladDeathEvent[];
  advancedSamples: GladAdvancedSample[];
  /** Healing ON this unit that a heal-absorb debuff ate (victim-keyed). */
  healAbsorbsIn: GladHealAbsorbEvent[];
  /** Empowered casts BY this unit, with their release level. */
  empowerEnds: GladEmpowerEvent[];
  /** `SPELL_EMPOWER_START` — the instant this unit began holding an empowered
   * cast. The cast's own SPELL_CAST_SUCCESS is logged at this instant too (not
   * at the release), so START → END / INTERRUPT is the only record of how long
   * the unit was committed to it. Absent on documents stored before
   * 2026-10-01 — absent means unknown. */
  empowerStarts?: GladSpellEvent[];
  /** Empowered casts BY this unit that were cut short (CC, kick, movement)
   * instead of released. Same absent-on-older-documents caveat. */
  empowerInterrupts?: GladEmpowerEvent[];
  /** Attacks BY this unit that missed, with the reason (IMMUNE, REFLECT, …). */
  missesOut: GladMissEvent[];
  /** Attacks ON this unit that missed — "I was immune to that". */
  missesIn: GladMissEvent[];
}

export type RecorderSource = "flag" | "carried" | "fallback" | "none";

export interface GladMatchBase {
  id: string; // Content hash
  bracket: string;
  zoneId: string;
  startTime: number;
  endTime: number;
  units: Record<string, GladUnit>;
  playerId: string; // GUID of the log's owner
  /** What `playerId` rests on:
   *  - "flag": this round has a row that marks them as the recorder (Mine +
   *    the player type);
   *  - "carried": another round of the same Solo Shuffle does, this one not;
   *  - "fallback": no round does — the first name listed, or a charmed player
   *    (Mine + the pet type) whose row came first;
   *  - "none": `playerId` is empty.
   * Absent on documents stored before 2026-12-30 — absent means not recorded,
   * never "fallback". */
  recorderSource?: RecorderSource;
  /** Some round of the match or lobby marks a player other than `playerId` as
   * its recorder. Absent = none does, or not recorded (`recorderSource`). */
  recorderConflict?: true;
  playerTeamId: number | null;
  winningTeamId: number | null;
  /** The lobby's matchmaking rating per team id, as the closing
   * ARENA_MATCH_END line carries it (params 2 and 3) — NOT a player's
   * personal rating (COMBATANT_INFO `personalRating`). null when the segment
   * closed without that line or either value is not a positive number. A
   * Solo Shuffle round carries its SHUFFLE's closing line: teams re-form
   * every round, so the two numbers are not "this round's two teams".
   * Absent on documents stored before 2026-10-07 — absent means unknown. */
  teamMmr?: { team0: number; team1: number } | null;
  result: MatchResult;
  linesTotal: number;
  linesDropped: number;
  rawLines: string[];
  hasAdvancedLogging: boolean;
  /** The zone the parse read lines with an unsigned offset in: the
   * `GladLogParser` `timezone` option, or `LOCAL_TIMEZONE` ("local", the
   * host's zone) when none was given. A re-read of a raw line must use it
   * (`parseOptionsOf`; invariants.ts line-resolves, pipeline T567). */
  timezone: string;
  /** The instant the segment's opening line states for itself
   * (`logLineInstantMs`, l1/statedInstant.ts: the line's wall clock by the
   * UTC offset written on the line) — the same line `startTime` is the
   * parsed reading of. `startTime` and every other timestamp stay the parsed
   * reading (the parsing machine's zone for a line with an unsigned offset);
   * this is the one number that says how far that clock is from the stated
   * one, for the question the machine's zone must not answer: on which side
   * of a dated game change the match was played (analysis `utils/logEra.ts`).
   * One offset per file, so `statedStartTime - startTime` holds for every
   * line of the match. null = the line states no offset. Absent on documents
   * stored before 2026-11-11 — absent means unknown. */
  statedStartTime?: number | null;
}

export interface GladMatch extends GladMatchBase {
  kind: "match";
}

export interface GladShuffleRound extends GladMatchBase {
  kind: "shuffleRound";
  sequenceNumber: number;
  /** The first round's `statedStartTime`: the instant the lobby opened, the
   * same on every round of it (a dated rule decided once per lobby, analysis
   * `utils/logEra.ts` — pipeline T268). Absent on documents stored before
   * it. */
  lobbyStatedStartTime?: number | null;
}

export interface GladShuffle {
  kind: "shuffle";
  rounds: GladShuffleRound[];
  startTime: number;
  endTime: number;
  rawLines: string[];
  result: MatchResult;
}
