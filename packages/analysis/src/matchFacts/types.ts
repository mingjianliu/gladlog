/**
 * The facts of one round as they are kept beside the stored match, so that a
 * question across matches reads them instead of parsing every log again.
 * Plain JSON: no class instance, no undefined inside a row.
 */

/** Raise when a column is added, dropped, or changes meaning. A file written
 * under another version is rebuilt from the raw log. */
export const MATCH_FACTS_SCHEMA_VERSION = 1;

export type FactCell = string | number | null;

/** Rows as arrays under one list of column names. */
export interface FactTable {
  columns: readonly string[];
  rows: FactCell[][];
}

/** "me" = who recorded the log, "ally" = their teammates this round. */
export type FactSide = "me" | "ally" | "enemy";

/** A unit is named in the tables by its index in `RoundFacts.units`. */
export interface FactUnit {
  id: string;
  name: string;
  player: boolean;
  /** A pet, totem or guardian has its owner's side. null = neither side. */
  side: FactSide | null;
  /** Index of the owner of a pet, totem or guardian. */
  owner: number | null;
  /** Players only. */
  spec?: string;
  rating?: number | null;
  /** Highest max HP the log shows, 0 when it shows none. */
  maxHp?: number;
  pvpTalents?: string[];
}

export interface RoundFacts {
  roundId: string;
  /** Log milliseconds, as in the stored match. Every `ms` column counts from
   * `startMs`. */
  startMs: number;
  endMs: number;
  /** Where the analysis stops reading the round (a player left the arena),
   * from `startMs`; the `computed` tables end here, the `log` tables do not. */
  analysedMs: number;
  bracket: string | null;
  zoneId: string | null;
  /** Index of the recorder, null when the log does not say who it was. */
  me: number | null;
  /** For the recorder's team; null when unknown. */
  won: boolean | null;
  units: FactUnit[];
  /** Spell id -> [English name, name in the recorder's client]. */
  spells: Record<string, [string, string]>;
  /** What the product's own analysis concluded, before any selection or
   * wording for the coach. */
  computed: Record<ComputedTable, FactTable>;
  /** The log's rows, decoded. */
  log: Record<LogTable, FactTable>;
  /** Every computation that threw: `table: message` (its table is short or
   * empty for that reason, not because nothing happened), and `name=count`
   * of the failures the analysis recovered from by itself. */
  errors: string[];
}

/** Columns of every table. `*Unit` columns are indexes into `units`; `ms`
 * and `*Ms` are milliseconds (a moment counts from the round's start). */
export const COMPUTED_COLUMNS = {
  /** Player deaths; Feign Death is not one. */
  deaths: ["ms", "unit"],
  /** Hard control ended early by damage. `breakerUnit` is the unit that hit,
   * so a totem's or pet's break names the totem or pet. */
  ccBreaks: [
    "ms",
    "spell",
    "casterUnit",
    "holderUnit",
    "breakerUnit",
    "breakSpell",
    "heldMs",
    "remainingMs",
    "isRoot",
  ],
  /** Every hard control that landed on a player. `dr` is the level it landed
   * at. `castBarMs` = length of the visible cast bar, null = instant.
   * `avoidReady` / `avoidInTime` = tools the holder had off cooldown, and
   * those there was time to press (`ccAvoidanceReader`), joined with "|". */
  ccReceived: [
    "ms",
    "durationMs",
    "holderUnit",
    "spell",
    "casterUnit",
    "dr",
    "drCategory",
    "trinket",
    "damageTaken",
    "castBarMs",
    "avoidReady",
    "avoidInTime",
    "cutByRoundEnd",
  ],
  kicks: [
    "ms",
    "holderUnit",
    "kickerUnit",
    "kickSpell",
    "interruptedSpell",
    "lockoutMs",
  ],
  trinketUses: ["ms", "unit", "trinketType"],
  /** HP just before the press: `ownHpPct` of who pressed, `targetHpPct` of a
   * named target. `alsoOnUnit` = a teammate
   * a talent copied the same press onto, `alsoOnHpPct` their HP then. */
  cooldownCasts: [
    "ms",
    "unit",
    "spell",
    "tag",
    "cooldownMs",
    "ownHpPct",
    "targetUnit",
    "targetHpPct",
    "alsoOnUnit",
    "alsoOnHpPct",
  ],
  /** Every stretch the cooldown was ready, however short. */
  cooldownReady: ["unit", "spell", "tag", "fromMs", "toMs"],
} as const;

export const LOG_COLUMNS = {
  /** One row per hit. `effective` leaves out overkill; `absorbed` is the
   * part of the hit a shield ate or a split moved away. `split` = 1 is that
   * moved part, on the unit that took it. `spell` null = melee. */
  damage: [
    "ms",
    "srcUnit",
    "dstUnit",
    "spell",
    "amount",
    "effective",
    "absorbed",
    "split",
  ],
  /** One row per shield that ate from a hit: `srcUnit` is the attacker. */
  absorbs: [
    "ms",
    "srcUnit",
    "dstUnit",
    "spell",
    "shieldOwnerUnit",
    "shieldSpell",
    "amount",
  ],
  /** `effective` leaves out overheal; null on a pet (not kept). */
  heals: ["ms", "srcUnit", "dstUnit", "spell", "amount", "effective"],
  /** Casts, auras, interrupts, dispels, misses. For an aura row `srcUnit` is
   * who applied it (for `aura_broken_spell`, who broke it, and `extraSpell`
   * is what broke it). `line` = the line within the round's raw log. */
  events: [
    "ms",
    "kind",
    "srcUnit",
    "dstUnit",
    "spell",
    "extraSpell",
    "auraType",
    "line",
  ],
  /** The last reading of each second, per player. */
  samples: ["ms", "unit", "hp", "maxHp", "x", "y"],
  /** Presses the game refused; logged for the recorder only. */
  castFailed: ["ms", "unit", "spell", "reason"],
} as const;

export type ComputedTable = keyof typeof COMPUTED_COLUMNS;
export type LogTable = keyof typeof LOG_COLUMNS;
