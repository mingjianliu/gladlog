/**
 * GH #176 (user ruling 2026-11-02): a major press no hand list names gets a
 * `[PRESS]` line of its own. "Major" = an official cooldown (DB2,
 * `effectiveCooldownSeconds`) of at least `PRESS_LINE_MIN_CD_SECONDS`, or a
 * button under it the user picked (`PRESS_LINE_WHITELIST_IDS`, GH #183).
 *
 * The rosters a press has to pass to be printed by another family
 * (`classMetadata`, `OFFENSIVE_CD_SPELL_IDS`, `SPELL_EFFECT_OVERRIDES`) are
 * `isRosterPressId`; the press families that print a press under a tag of
 * their own (a CC, a kick, a purge…) are `PRESS_LINE_TAG`. Both are shared
 * with the Curated-List forward check `listGapPress`
 * (`packages/eval/scripts/scan5/listGap.ts`): the check counts a press with no
 * line by the same two predicates the renderer uses to decide to print one.
 *
 * The numbers on the line are the shared cooldown model's
 * (`unitCooldownEntry`: this unit's talents, its per-press reductions and
 * resets), never the static DB2 value, and the duration is the caster's
 * talented one (`buffFullDurationForCaster`) for an aura its press put up.
 */
import {
  AtomicArenaCombat,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { BUFF_FADE_EARLY_TOLERANCE_S } from "../context/timelineHelpers";
import { NO_CAST_LOG_PRESS_IDS } from "../data/auraActivation";
import { castAndEffectIds, effectAurasOfCast } from "../data/castEffectAuras";
import { PRESS_APPLICATIONS_OVERLAP } from "../data/castParamDurations";
import { classMetadata } from "../data/classSpells";
import { healerSaveCdStripDefensive } from "../data/healerSaveCd";
import {
  PRESS_CHAIN_HANDOVER_MS,
  PRESS_EFFECT_CHAIN_AURAS,
  PRESS_EFFECT_CHAIN_HOLDER_SOURCED,
} from "../data/pressEffectChains";
import { RACIAL_ABILITIES } from "../data/racialAbilities";
import { SPELL_CATEGORIES } from "../data/spellCategories";
import {
  effectiveCooldownSeconds,
  getEnglishSpellName,
} from "../data/spellEffectData";
import { SpellTag } from "../data/spellTypes";
import { PRESS_OUTCOME_AURAS } from "../data/talentDurationTooltips";
import {
  timeSpiralEchoMs,
  timeSpiralPressInstantMs,
  UNPRICED_COOLDOWN_TALENTS,
} from "../data/talentScriptedCooldowns";
import {
  dropAuraRebroadcasts,
  restatedRemovalReading,
} from "./auraRebroadcast";
import {
  buffDurationIsFloorForCaster,
  buffFullDurationForCaster,
  TIME_SPIRAL_PRESS_FLOOR_COPY_IDS,
} from "./buffDuration";
import { printsAsControlPress } from "./castMissRows";
import { castParamPartsAt } from "./castParam";
import { isNoPressRow } from "./castPress";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "./castRowLag";
import {
  ccLandingStateAt,
  oppressingRoarOnAt,
  prismaticBarrierOnAtMs,
  sanctuaryOnAt,
} from "./ccBreakAnalysis";
import {
  ccApplicationDurationMultiplier,
  oppressingRoarLengthens,
  prismaticBarrierShortens,
} from "./ccDuration";
import { isStasisReplayCast } from "./combatStates";
import { withoutControlPressNote } from "./controlPressNote";
import {
  canonicalSpellId,
  type IMajorCooldownInfo,
  playerTalentIdSets,
  pressReadyAgainAtSeconds,
  specToString,
  spellAliasIds,
  unitCooldownEntry,
  unitCooldownLedger,
  unreleasedHoldMs,
} from "./cooldowns";
import { AOE_CC_SPELL_IDS, aoeCcLandingWindowFor } from "./drAnalysis";
import { isEffectHolderUnit } from "./effectHolder";
import { SAVE_CAST_AURA_PAIR_S } from "./enemyDefensives";
import {
  hiddenPressCandidates,
  hiddenPressMs,
  isResyncBatchAt,
  sameNamedSelfAurasUpAt,
} from "./hiddenPress";
import { logInstantOf } from "./logEra";
import { relistsLiveAura } from "./resyncBatch";
import {
  OFFENSIVE_CD_SPELL_IDS,
  OFFENSIVE_PRESS_FACT_IDS,
  SPELL_EFFECT_OVERRIDES,
} from "./spellDanger";
import { returnToSay } from "./stackReadiness";
import { nonPlayerUnitKill } from "./summonLife";
import { equippedBadgeCount, GLADIATOR_BADGE_SPELL_ID } from "./trinketType";
import { deathTeardownWindowsMs, removedInDeathTeardown } from "./unitDeath";

/** user ruling 2026-11-02 (GH #176): 45 s, not 30 s; 14.1 lines per owner
 * view on the 605 set against 33.0 at 30 s */
export const PRESS_LINE_MIN_CD_SECONDS = 45;

/**
 * GH #183 (user picks, 2026-11-03, from the 605 set's `offListUnder45`
 * presses): buttons under `PRESS_LINE_MIN_CD_SECONDS` that still get a
 * `[PRESS]` line. Keyed on the cast id: a picked spell's other cast ids
 * (an override variant, a Font of Magic id) are listed on their own, as the
 * user picked them. Everything else a `[PRESS]` line needs (no roster, no
 * other family's tag) still applies.
 */
export const PRESS_LINE_WHITELIST_IDS: ReadonlySet<string> = new Set([
  // defensive / survival
  "586", // Fade
  "204336", // Grounding Totem
  "235313", // Blazing Barrier
  "235450", // Prismatic Barrier
  "1244088", // Interpose
  "3411", // Intervene
  // control / utility
  "51490", // Thunderstorm
  "57934", // Tricks of the Trade
  "15487", // Silence
  "353753", // Bonds of Fel
  "210873", // Hex (variant)
  "269352", // Hex (variant)
  "277778", // Hex (variant)
  // mobility
  "48020", // Demonic Circle: Teleport
  "212653", // Shimmer
  "101545", // Flying Serpent Kick
  // healer throughput
  "116680", // Thunder Focus Tea
  "443454", // Ancestral Swiftness
  "355936", // Dream Breath
  // short offensive cooldowns
  "212431", // Explosive Shot
  "198013", // Eye Beam
  "357208", // Fire Breath
  "382266", // Fire Breath (Font of Magic)
  "255937", // Wake of Ashes
  "258860", // Essence Break
  "80240", // Havoc
  "1233272", // Lunar Eclipse
  "1233346", // Solar Eclipse
  "1245412", // Voidblade
  "1245483", // Pierce the Veil (Voidblade's override variant)
  "359073", // Eternity Surge
  "382411", // Eternity Surge (Font of Magic)
  "436358", // Demolish
]);

/** a printed `[tag]` that states a press of the spell it names */
export const PRESS_LINE_TAG =
  /\[(YOU|TEAM)\] \[(CD|CC|PROC|CAST)\]|\[ENEMY (CD|DEF|UTILITY|HEAL CD|TRINKET|HARD CAST|PURGE|CLEANSE)\]|\[TRINKET\]|\[PRESS\]|\[(CLEANSE|PURGE|GRIP|KICK|DISARM|SILENCE|SHIELD|ROOT|DISPEL|MINOR DISPELS|CC ON ENEMY|CC ON TEAM|CC NOT LANDED|ENEMY SUMMON)\]/;

/** Gladiator's Medallion, Adaptation's activation, the two racials that share
 * the PvP trinket's lock: printed by `[TRINKET]` / `[ENEMY TRINKET]` */
export const TRINKET_LINE_IDS: ReadonlySet<string> = new Set([
  "336126",
  "336135",
  "59752",
  "7744",
]);
/** the group heal of the class (fact7 D51, D55), printed `[ENEMY HEAL CD]` */
export const FILLED_HEAL_IDS: ReadonlySet<string> = new Set(["15286"]);

const rosterIds = new Set(
  classMetadata.flatMap((c) => c.abilities.map((a) => a.spellId)),
);

/** On a hand roster some family prints a press of from (the ids `listGapPress`
 * calls `listed`). */
export function isRosterPressId(id: string): boolean {
  const canon = canonicalSpellId(id);
  return (
    rosterIds.has(id) ||
    rosterIds.has(canon) ||
    OFFENSIVE_CD_SPELL_IDS.has(id) ||
    OFFENSIVE_CD_SPELL_IDS.has(canon) ||
    id in SPELL_EFFECT_OVERRIDES
  );
}

/** The button a logged press id is priced under: the id itself when it has a
 * cooldown row of its own, else the button it aliases (`canonicalSpellId`) —
 * Heroic Leap's 52174 is the 6544 button (GH #225 B6). The `[PRESS]` line's
 * reading (`isOffListPressId`) and the gate's (scan5 offListPress) are this
 * one (bundle C review 80-WSL-BWC-1 #2: the gate dropped 52174 for having
 * no cooldown of its own). */
export function pressButtonId(id: string): string {
  return effectiveCooldownSeconds(id) !== undefined ? id : canonicalSpellId(id);
}

/** A press of `id` is the `[PRESS]` line's to print, when no other line does:
 * a major official cooldown on no roster, not a trinket and not a press fact
 * another family already owns.
 *
 * A logged id with no cooldown row of its own that aliases a button
 * (`canonicalSpellId`) is decided on that button: the press the log writes
 * as an activation the button itself never logs. GH #225 B6 (pipeline T375,
 * 5f387759 r0 2:46.873): Heroic Leap logs its press as 52174, the 6544
 * button carries the 45 s cooldown (`HAND_CANONICAL_IDS`, T359), and the
 * id test read 52174 as no major cooldown — the leap printed no line while
 * `gapClosers.ts` and the cooldown ledger already took 52174 as the press. */
export function isOffListPressId(id: string): boolean {
  if (offListPressIdOwn(id)) return true;
  const button = pressButtonId(id);
  if (button === id) return false;
  return (
    button !== id &&
    offListPressIdOwn(button) &&
    !TRINKET_LINE_IDS.has(id) &&
    !FILLED_HEAL_IDS.has(id) &&
    !OFFENSIVE_PRESS_FACT_IDS.has(id)
  );
}

function offListPressIdOwn(id: string): boolean {
  return (
    ((effectiveCooldownSeconds(id) ?? 0) >= PRESS_LINE_MIN_CD_SECONDS ||
      PRESS_LINE_WHITELIST_IDS.has(id)) &&
    !isRosterPressId(id) &&
    !TRINKET_LINE_IDS.has(id) &&
    !FILLED_HEAL_IDS.has(id) &&
    !OFFENSIVE_PRESS_FACT_IDS.has(id)
  );
}

/**
 * Pipeline T244: a roster press this unit's own ledger does not carry — the
 * `[PRESS]` line's to print as well. `isRosterPressId` asks the hand rosters,
 * not the unit: a healer's generated save roster drops a catalog `Defensive`
 * tag it rules out (`healerSaveCdStripDefensive` — an escape, CC relief, a
 * button measured below the door), and a spell with no other tag then leaves
 * that unit's ledger altogether (Transcendence: Transfer 119996 on a
 * Mistweaver: 71 teammate presses on the 605 files with no line anywhere —
 * no `[TEAM] [CD]`, and no `[PRESS]` because the catalog still lists it).
 * Keyed on that mechanism and on the resolved ledger (`unitCooldownLedger`),
 * with every other condition of `isOffListPressId`.
 */
export function isLedgerDroppedRosterPress(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  id: string,
): boolean {
  if (
    !isRosterPressId(id) ||
    !(
      (effectiveCooldownSeconds(id) ?? 0) >= PRESS_LINE_MIN_CD_SECONDS ||
      PRESS_LINE_WHITELIST_IDS.has(id)
    ) ||
    TRINKET_LINE_IDS.has(id) ||
    FILLED_HEAL_IDS.has(id) ||
    OFFENSIVE_PRESS_FACT_IDS.has(id)
  )
    return false;
  const strip = healerSaveCdStripDefensive(specToString(unit.spec));
  const canon = canonicalSpellId(id);
  if (!strip.has(id) && !strip.has(canon)) return false;
  // …and the strip is what took it off the ledger: `Defensive` was the
  // catalog's only tag (`extractMajorCooldowns` removes the row then). A
  // stripped id with another tag stays a ledger row unless something else
  // drops it — an unpicked talent, a form re-shift — and that is no press
  // for this line (codex 85-tk-L1-T244-1 #2)
  const tags = classMetadata
    .find((c) => c.unitClass === unit.class)
    ?.abilities.find((a) => a.spellId === id || a.spellId === canon)?.tags;
  if (!tags?.length || !tags.every((t) => t === SpellTag.Defensive))
    return false;
  const at = logInstantOf(combat, combat.startTime);
  return !unitCooldownLedger(unit, combat).some(
    (cd) =>
      cd.spellId === id ||
      cd.spellId === canon ||
      spellAliasIds(cd.spellId, at).includes(id),
  );
}

const FIRST_UNIT = /(?:^|[\s(])(\d+)\(/;
const BY_UNIT = /^ \((?:by|from) (\d+)\(/;
const OWNED_BY_UNIT = /(\d+)\([^)]*\)'s (?:\w+'s )?$/;

/**
 * Whose press a line's mention of `spell` states: the unit its own `(by N)` /
 * `(from N)` names (`← Dragon's Breath (by 3(FMage))`) or `N's` claims
 * (`interrupted 5(SPriest)'s Void Torrent`), the owner on a `[YOU]` line or a
 * `your X`, else the line's first unit (`[TEAM] [CD] 3(AWarrior) …`, `[PURGE]
 * 1(FMage) purged … (Spellsteal)`). `spell` undefined: the line's own subject,
 * a trinket line naming no spell. Returns the roster number (`"4"`).
 */
export function pressLineCaster(
  text: string,
  spell: string | undefined,
  ownerNumber: string | undefined,
): string | undefined {
  const at = spell === undefined ? -1 : text.indexOf(spell);
  if (at >= 0) {
    const by = BY_UNIT.exec(text.slice(at + spell!.length));
    if (by) return by[1];
    const owns = OWNED_BY_UNIT.exec(text.slice(0, at));
    if (owns) return owns[1];
  }
  if (/\[YOU\]|\byour /.test(at >= 0 ? text.slice(0, at) : text))
    return ownerNumber;
  return FIRST_UNIT.exec(text)?.[1];
}

/** a press-tag line within this many whole seconds of the press states it */
export const PRESS_LINE_NEAR_S = 1;

/** On a `[MINOR DISPELS]` line only a deliberate part states a press: it
 * lists the casts (`Spell ×N (m:ss …)`, `formatMinorDispelPart`). A
 * `(passive)` / `(side effect of the cast)` part carries none of the press's
 * facts — pipeline T119 (coordinator ruling on its 605 run): once such a part
 * got a line of its own in the press's second, 214 `[PRESS]` lines (Rescue,
 * Fire Breath, Mass Dispel …) lost their cooldown numbers to it. */
export function minorDispelsLineStatesSpell(
  text: string,
  name: string,
): boolean {
  return text.includes(`${name} ×`);
}

/** T143 (user ruling A2, 2026-11-17): a deliberate `[MINOR DISPELS]` part
 * lists a press's time and what it removed, not its cooldown — a press with
 * a cooldown of this many seconds or more keeps its `[PRESS]` line beside
 * the part (`Ns cd, back m:ss`); a short-cooldown dispel stays folded. */
export const MINOR_DISPELS_KEEPS_PRESS_CD_S = 30;

/** Does a rendered line (time stripped) state this unit's press of `name`?
 * `pressCooldownSeconds` — the unit's cooldown for the press, when the
 * caller is deciding whether the press still needs a `[PRESS]` line: a
 * `[MINOR DISPELS]` part does not state a press at or above
 * `MINOR_DISPELS_KEEPS_PRESS_CD_S`. Silence and disarm witness notes mention
 * another press without carrying that press's cooldown or effect details. */
export function lineStatesPress(
  text: string,
  name: string,
  casterNumber: string | undefined,
  ownerNumber: string | undefined,
  pressCooldownSeconds?: number,
): boolean {
  const statement = withoutControlPressNote(text);
  return (
    statement.includes(name) &&
    PRESS_LINE_TAG.test(statement) &&
    (!text.includes("[MINOR DISPELS]") ||
      (minorDispelsLineStatesSpell(text, name) &&
        !(
          pressCooldownSeconds !== undefined &&
          pressCooldownSeconds >= MINOR_DISPELS_KEEPS_PRESS_CD_S
        ))) &&
    pressLineCaster(statement, name, ownerNumber) === casterNumber
  );
}

export interface IOffListPress {
  unit: ICombatUnit;
  spellId: string;
  timeSeconds: number;
  /** the model's cooldown for this unit (talents and charges resolved) */
  cooldownSeconds: number;
  charges: number;
  /** The press does not state a cooldown or return: its talent effect is
   * unpriced, or a re-stated success only gives the latest press time. */
  cooldownUnpriced?: true;
  /** pipeline T492 (ruling R127): the press is a control
   * (`isRacialControlPress`) — the unit's cooldown entry of it, for the
   * `[YOU] [CC]` / `[TEAM] [CC]` line that files it (`offKitControlCooldowns`) */
  controlEntry?: IMajorCooldownInfo;
  /** …and the unit its cast row names, when it names one (the entry's own
   * cast carries no target: codex 85-tk-L8-T492-1 #1, e0e45175 r6 1:23 — a
   * Quaking Palm logged IMMUNE lost the paladin it was pressed on) */
  controlTargetName?: string;
  /** when the model gives a press back (`pressReadyAgainAtSeconds`); the
   * press's own second = a charge is still in hand; null = the model does
   * not count this row as a press of its entry */
  readyAgainAtSeconds: number | null;
  /** the talented duration of the aura this press put up (its own or its
   * effect aura's), when one went up — or was refreshed — within
   * `PRESS_AURA_LEAD_MS` */
  durationSeconds?: number;
  /** Basis of the duration on a press that distinguishes measurement from nominal length. */
  durationBasis?: "observed" | "nominal";
  /** `durationSeconds` is a floor (`pressDuration`'s `floor`): the line
   * prints `lasts 10s+` */
  durationIsFloor?: true;
  /** where `durationSeconds` was read: the unit and the APPLIED row
   * (`pressDuration`). The press scan measures the
   * life of this row, not one of its own choosing. */
  durationAura?: { unitId: string; spellId: string; atMs: number };
  /** the log names what took the effect off its one holder before
   * `durationSeconds` (`pressEffectCutShort`): the line prints
   * `lasts Ns — stolen at m:ss` (T141, ruling R57) */
  cutShort?: { cause: IPressCutShort["cause"]; atSeconds: number };
  /** the model's free press (`freeRecast` — Time Spiral, Death's Arrival,
   * Escape from Reality …): it spent no charge and restarted nothing;
   * `readyAgainAtSeconds` is the cooldown it stands on */
  free?: true;
  /** two of the item worn, a cooldown each (Gladiator's Badge,
   * `equippedBadgeCount`): `readyAgainAtSeconds` is when either is back */
  equipped?: number; /** a press made while the unit was out of the log's sight
   * (`hiddenPressMs`; pipeline T483): `timeSeconds` is the batch that showed
   * its aura again, the latest the press can have been. The line carries
   * `[pressed while unseen]` and states neither a length nor a return — both
   * would count from an instant the log does not have. */
  unseen?: true;
  /** pipeline T625 (GH #268 E2, ruling R177): an area control on a roster
   * that put its aura on nobody, logged no miss and did no damage
   * (`areaControlPressHitNobody`): the line ends `(hit nobody)` */
  hitNobody?: true;
}

/** When the press at `t` came back, as its line prints it: nothing where the
 * log does not show whether the button was down after it. */
function pressBackSeconds(
  unit: ICombatUnit,
  combat: Pick<AtomicArenaCombat, "startTime">,
  entry: IMajorCooldownInfo,
  t: number,
): number | null {
  const back = pressReadyAgainAtSeconds(upToPress(entry, t), t);
  if (back === null) return null;
  const ms = (s: number) => combat.startTime + s * 1000;
  const said = returnToSay(ms(back), unit, entry.spellId, Math.round(ms(t)));
  // (the ledger's own number where it is the one said)
  return said === null
    ? null
    : said === ms(back)
      ? back
      : (said - combat.startTime) / 1000;
}

/** The entry as it stood at the press: its later presses out. The ready
 * reading samples `CD_INSTANT_SLACK_S` past the instant, so a press 0.8 s
 * later (Between the Eyes after Ace Up Your Sleeve reset it) would be read
 * as this one's. */
function upToPress(entry: IMajorCooldownInfo, t: number): IMajorCooldownInfo {
  const keep = (c: { timeSeconds: number }) => c.timeSeconds <= t + 0.05;
  return {
    ...entry,
    // T244: the press that opens a free-recast window (Escape from Reality:
    // Transcendence: Transfer again within 10 s) has spent its cooldown — the
    // window is one more press, not a reset. `cdAvailableAt` answers "in
    // hand" inside the window, which is right for readiness and would print
    // the opener `reset, ready again`: 51 of the 71 teammate Transfers of the
    // 605 files, 31 of them with no second press. The line states when the
    // cooldown it spent is back; the free press, when made, has its own line.
    casts: entry.casts
      .filter(keep)
      // a buff's bonus charge in hand (T292) is no return of the spent
      // cooldown either
      .map((c) =>
        c.freeRecastUntil !== undefined || c.bonusChargeHeld !== undefined
          ? { ...c, freeRecastUntil: undefined, bonusChargeHeld: undefined }
          : c,
      ),
    ...(entry.sharedCasts
      ? { sharedCasts: entry.sharedCasts.filter(keep) }
      : {}),
  };
}

/** a shorter aura is the press's own blink (Berserker Shout's 0.1 s), not
 * an effect that runs: no `lasts` */
export const PRESS_LINE_MIN_DURATION_S = 1;

/** the press's own aura is applied within this of its cast row */
export const PRESS_AURA_LEAD_MS = 1000;

/** A press's aura on its cast's target may land this long after the cast
 * row: Holy Armaments travel (GH #179, 22 files: 370 target applications,
 * 200 within 1 s, 360 within 2 s, the latest 3.8 s). */
export const PRESS_TARGET_AURA_LEAD_MS = 4000;

/** An empowered press logs its SPELL_CAST_SUCCESS when the empower starts;
 * its effect goes out at the release (SPELL_EMPOWER_END), up to
 * `EMPOWER_RELEASE_MAX_MS` later. The release of `cast`, before the caster's
 * next press of the spell; undefined for a press with none (not empowered,
 * or Tip the Scales' instant release). */
export const EMPOWER_RELEASE_MAX_MS = 6000;
export function empowerReleaseMs(
  caster: Pick<ICombatUnit, "empowerEnds">,
  cast: { spellId?: string; logLine: { timestamp: number } },
  untilMs = Infinity,
): number | undefined {
  const at = cast.logLine.timestamp;
  return (caster.empowerEnds ?? []).find(
    (e) =>
      String(e.spellId) === cast.spellId &&
      e.logLine.timestamp >= at &&
      e.logLine.timestamp < untilMs &&
      e.logLine.timestamp <= at + EMPOWER_RELEASE_MAX_MS,
  )?.logLine.timestamp;
}

/** Whether `casterId`'s copy of `spellId` on `unit` was up at `atMs`: its
 * last row at or before then opened or refreshed it (APPLIED / REFRESH / a
 * dose), not a removal. */
function upFromCasterAt(
  unit: ICombatUnit,
  spellId: string,
  casterId: string,
  atMs: number,
): boolean {
  let last: string | undefined;
  for (const a of unit.auraEvents ?? [])
    if (
      a.spellId === spellId &&
      a.srcUnitId === casterId &&
      a.logLine.timestamp <= atMs
    )
      last = a.logLine.event;
  return (
    last === LogEvent.SPELL_AURA_APPLIED ||
    last === LogEvent.SPELL_AURA_REFRESH ||
    last === LogEvent.SPELL_AURA_APPLIED_DOSE ||
    last === LogEvent.SPELL_AURA_REMOVED_DOSE
  );
}

/** The aura rows a press may have put up — APPLIED / REFRESH by the caster
 * of its own or its effect aura's id — one per unit, the cast's target's
 * first: on the target within `PRESS_TARGET_AURA_LEAD_MS` (never at or past
 * the caster's next press of the spell, `untilMs`), on anyone else within
 * `PRESS_AURA_LEAD_MS`. A press that arms its target and its caster too
 * (Holy Armaments) prints the target's: the caster's copy is stretched by
 * later procs (GH #179, 2026-11-03: lives 26–48 s on the caster where the
 * target's ran its 20 s). */
export function pressAuraCandidates(
  caster: ICombatUnit,
  cast: {
    spellId?: string;
    destUnitId?: string;
    logLine: { timestamp: number };
  },
  allUnits: readonly ICombatUnit[],
  untilMs = Infinity,
  /** only these of the cast's auras (`pressDuration` after a re-stated row:
   * the same aura on another unit) */
  onlyAuraIds?: ReadonlySet<string>,
  /** how far ahead of the cast row a row may be logged — the re-state
   * fallback (GH #179 128-5: Holy Bulwark's 432496 on the caster 1 ms before
   * the SUCCESS) and a press with no row at or after its cast row (GH #179
   * 3d). Otherwise 0: widening it for every press moved lines that had read
   * a row of their own. */
  leadMs = 0,
  /** 仅用于否决将单人的减时套给整次施放，不能据此认定按键命中。
   * A travelling effect can hit a second player after the normal 1 s
   * search. Reuse the target travel bound only to challenge uniformity. */
  purpose: "match" | "check-other-holders" = "match",
): Array<{ unit: ICombatUnit; row: ICombatUnit["auraEvents"][number] }> {
  const release = empowerReleaseMs(caster, cast, untilMs);
  const at = release ?? cast.logLine.timestamp;
  // a press whose length another aura carries reads that aura only
  // (`PRESS_OUTCOME_AURAS`: a roll's enhancement, not its marker)
  const outcome = PRESS_OUTCOME_AURAS[cast.spellId!];
  const auraIds = new Set(
    outcome ?? [cast.spellId!, ...effectAurasOfCast(cast.spellId!)],
  );
  if (onlyAuraIds)
    for (const id of [...auraIds]) if (!onlyAuraIds.has(id)) auraIds.delete(id);
  // an empowered press's own id on the caster is the empower channel (Fire
  // Breath's 2.5 s), not its effect — on a released press and on one the
  // player let go of with no release (cancelled: no effect at all)
  if (
    release !== undefined ||
    (caster.empowerEnds ?? []).some((e) => String(e.spellId) === cast.spellId)
  )
    auraIds.delete(cast.spellId!);
  // a row logged in the lead the log gives a press ahead of its cast row
  // (`AURA_BEFORE_CAST_ROW_MAX_MS`) before the caster's next press of the
  // spell is that press's own, not this one's — whatever unit it is on
  // (pipeline T397: a Between the Eyes pressed again 0.8 s later read the
  // second press's re-stated row 6 ms ahead of its SUCCESS, found no combo
  // points at that instant and printed DB2's 0-point `lasts 2s`; 0f780baf:
  // 7 such presses in one file). Never a row at or before the press itself.
  const overlapPress = PRESS_APPLICATIONS_OVERLAP.has(cast.spellId ?? "");
  const nextPressLeadMs = Math.max(
    at + 1,
    untilMs - AURA_BEFORE_CAST_ROW_MAX_MS,
  );
  const ordered = [
    ...allUnits.filter((u) => u.id === cast.destUnitId),
    ...allUnits.filter((u) => u.id !== cast.destUnitId),
  ];
  const out: Array<{
    unit: ICombatUnit;
    row: ICombatUnit["auraEvents"][number];
  }> = [];
  for (const u of ordered) {
    // (an outcome aura is the press's own on whichever unit: never a row
    // at or past the next press — codex 85-tk-L1-T273-1b #5, a roll with no
    // enhancement row read the next roll's)
    const end =
      u.id === cast.destUnitId || purpose === "check-other-holders"
        ? Math.min(at + PRESS_TARGET_AURA_LEAD_MS, untilMs - 1)
        : outcome
          ? Math.min(at + PRESS_AURA_LEAD_MS, untilMs - 1)
          : at + PRESS_AURA_LEAD_MS;
    const rows = (u.auraEvents ?? []).filter(
      (a) =>
        (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          a.logLine.event === LogEvent.SPELL_AURA_REFRESH ||
          // a press of an aura whose presses each run their own length
          // adds a stack of it: its row (`PRESS_APPLICATIONS_OVERLAP`,
          // codex 85-tk-L8-T397-1 #1 — 0f780baf r5 27.1 s, a 22 s Between
          // the Eyes whose only row is its DOSE 6 ms ahead)
          (a.logLine.event === LogEvent.SPELL_AURA_APPLIED_DOSE &&
            PRESS_APPLICATIONS_OVERLAP.has(a.spellId ?? ""))) &&
        a.srcUnitId === caster.id &&
        !!a.spellId &&
        auraIds.has(a.spellId) &&
        a.logLine.timestamp >= at - leadMs &&
        a.logLine.timestamp <= end &&
        a.logLine.timestamp < nextPressLeadMs,
    );
    // a row at or after the press first; one logged ahead of it only when
    // there is none, the latest of them (codex 20-179a #1: a previous
    // press's APPLIED 100 ms ahead and this press's REFRESH 10 ms after —
    // the REFRESH is this press's) — the first logged in that millisecond,
    // as at the press (GH #179 3d: Holy Bulwark's 432496 then its shield
    // 432607 1 ms ahead; the shield is re-laid every 2 s and ran 40 s)
    const latestAheadOf = (
      rs: typeof rows,
    ): (typeof rows)[number] | undefined => {
      const ahead = rs.filter((a) => a.logLine.timestamp < at);
      const last = ahead[ahead.length - 1]?.logLine.timestamp;
      return ahead.find((a) => a.logLine.timestamp === last);
    };
    // …and for an aura whose presses each run their own length, the
    // press's own application (APPLIED / APPLIED_DOSE — a REFRESH there is
    // a stack dropping) first: in the lead ahead of its cast row, where
    // 12.1.5 writes it, else at or after it (codex 85-tk-L8-T397-1b #1:
    // 62d13045 r1 49.8 s, a REFRESH 658 ms later hid the press's own DOSE
    // 1 ms ahead; -1c #1: aec54f60 r1 106.7 s, a REFRESH 34 ms ahead hid
    // the APPLIED in the cast's millisecond)
    const applications =
      leadMs > 0 && overlapPress
        ? rows.filter((a) => a.logLine.event !== LogEvent.SPELL_AURA_REFRESH)
        : [];
    const row =
      latestAheadOf(applications) ??
      applications.find((a) => a.logLine.timestamp >= at) ??
      rows.find((a) => a.logLine.timestamp >= at) ??
      latestAheadOf(rows);
    if (row) out.push({ unit: u, row });
  }
  return out;
}

/** Time Stop: the Evoker's aura on a unit that stops every aura on it from
 * running down ("auras do not progress"). */
export const TIME_STOP_AURA_IDS: ReadonlySet<string> = new Set(["378441"]);

/**
 * GH #179 (2026-11-05): the seconds a Time Stop on `unit` held an aura that
 * went up at `fromMs` and was to run `seconds` — each logged Time Stop span
 * that starts inside the (growing) run adds its own length. 605 files:
 * Gladiator's Badge 19.96 / 19.95 s under a 5.0 s self Time Stop (5 others
 * 15.00–15.01 s), Explosive Shot 8.97 s ×2 under the target's own 5.0 s one,
 * Spirit Walk 9.34 = 8 + an ally's 1.33 s one. A Time Stop with no logged
 * end adds nothing (its length is not read), and neither does one that
 * starts after the aura's own REMOVED — it held nothing (Time Spiral's 375234
 * consumed 1.1 s after its press, a self Time Stop 3.2 s later: the first
 * cut printed `lasts 15s` for the 10 s press, 605 capture 41-2).
 */
export function timeStopHeldSeconds(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  fromMs: number,
  seconds: number,
  /** the held aura: its first REMOVED on `unit` after `fromMs` ends what a
   * Time Stop can hold */
  aura?: {
    spellId?: string;
    srcUnitId?: string;
    logLine?: { lineIndex?: number };
  },
  /** no Time Stop that starts at or past this instant is read (the caster's
   * next press of the button, the round's end — codex 85-tk-G-T40-1c #1: one
   * logged 1 s after the round turned Cheetah's `lasts 12s` into 17s) */
  untilMs = Infinity,
): number {
  // a REMOVED in the aura's own millisecond ends it when it is logged after
  // the aura's row (codex 20-179a #4: consumed at once); with no line index
  // on either side, the same millisecond counts as after
  const afterAura = (a: ICombatUnit["auraEvents"][number]) =>
    a.logLine.timestamp > fromMs ||
    (a.logLine.timestamp === fromMs &&
      (a.logLine.lineIndex ?? Infinity) >
        (aura?.logLine?.lineIndex ?? -Infinity));
  const goneMs = aura
    ? (unit.auraEvents ?? []).find(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
          a.spellId === aura.spellId &&
          a.srcUnitId === aura.srcUnitId &&
          a.destUnitId === unit.id &&
          afterAura(a),
      )?.logLine.timestamp
    : undefined;
  // paired per caster: an unclosed Time Stop never borrows another
  // Evoker's REMOVED (codex 20-179a #2)
  const spans: Array<{ from: number; to: number }> = [];
  const open = new Map<string, number>();
  for (const a of unit.auraEvents ?? []) {
    if (!TIME_STOP_AURA_IDS.has(a.spellId ?? "") || a.destUnitId !== unit.id)
      continue;
    const src = a.srcUnitId ?? "";
    if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED)
      open.set(src, a.logLine.timestamp);
    else if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      const from = open.get(src);
      if (from !== undefined) spans.push({ from, to: a.logLine.timestamp });
      open.delete(src);
    }
  }
  let endMs = fromMs + seconds * 1000;
  let held = 0;
  for (const sp of spans.sort((x, y) => x.from - y.from)) {
    if (sp.from < fromMs || sp.from >= endMs || sp.from >= untilMs) continue;
    if (goneMs !== undefined && sp.from >= goneMs) continue;
    held += sp.to - sp.from;
    endMs += sp.to - sp.from;
  }
  return held / 1000;
}

/** A re-stating batch this soon after the press is the press's own bundle,
 * not the unit coming back into sight (`pressDuration`). */
export const PRESS_RESTATE_MIN_LAG_MS = 1000;

/** One follow-up aura of a listed chain: who applies it, and its APPLIED
 * row when the log shows one. */
export interface IPressChainFollowUp {
  spellId: string;
  source: ICombatUnit;
  applied?: ICombatUnit["auraEvents"][number];
}

/**
 * When the aura instance `row` opened on `unit` ended, as logged: its own
 * REMOVED (same aura, same source), read in row order from the row — an
 * older instance's REMOVED in the row's millisecond sits before it. A second
 * APPLIED of the aura first is another application, whose end is not this
 * one's: undefined, as with no REMOVED at all. A REFRESH keeps the instance.
 * The one reading of "this instance's end" for the producer's series
 * (`pressChainFollowUps`) and the scan that follows it (scan5
 * `pressChainLasts` — codex 85-tk-G-T40-1c: a second copy of the rule
 * stopped at a REFRESH and at no round end).
 */
export function auraInstanceEndMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  row: ICombatUnit["auraEvents"][number],
): number | undefined {
  const events = unit.auraEvents ?? [];
  const from = events.indexOf(row);
  if (from < 0) return undefined;
  const next = events
    .slice(from + 1)
    .find(
      (a) =>
        a.spellId === row.spellId &&
        a.srcUnitId === row.srcUnitId &&
        a.destUnitId === unit.id &&
        (a.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED),
    );
  return next?.logLine.event === LogEvent.SPELL_AURA_REMOVED
    ? next.logLine.timestamp
    : undefined;
}

/**
 * The follow-up auras of the series `head` starts on `unit`
 * (`PRESS_EFFECT_CHAIN_AURAS`), in order: each one's source (the press's
 * caster, or the unit itself — `PRESS_EFFECT_CHAIN_HOLDER_SOURCED`) and its
 * APPLIED row — the one logged within `PRESS_CHAIN_HANDOVER_MS` of the
 * REMOVED that ends the aura before it (the hand-over is what makes it this
 * series': codex 85-tk-G-T40-1b #3, an ally's own Cheetah 30 s later was
 * read as the second phase of a copy that had ended without one), before
 * `untilMs` (the caster's next press of the button, the round's end). A
 * follow-up the log does not show (the series was cut, the aura before it
 * has no logged end or was applied again first, the round ended) has no
 * row, and neither has any after it. One reading for the line's length
 * (`pressDuration`) and the scans that follow the series to its end (scan5
 * `offListPressLine`, `pressChainLasts`).
 */
export function pressChainFollowUps(
  caster: ICombatUnit,
  unit: ICombatUnit,
  head: ICombatUnit["auraEvents"][number],
  untilMs = Infinity,
): IPressChainFollowUp[] {
  const ids = PRESS_EFFECT_CHAIN_AURAS[head.spellId ?? ""];
  if (!ids) return [];
  const source = PRESS_EFFECT_CHAIN_HOLDER_SOURCED.has(head.spellId!)
    ? unit
    : caster;
  const events = unit.auraEvents ?? [];
  let prev: ICombatUnit["auraEvents"][number] | undefined = head;
  return ids.map((spellId) => {
    let applied: ICombatUnit["auraEvents"][number] | undefined;
    if (prev !== undefined) {
      // the end of the aura before it (`auraInstanceEndMs`)
      const endMs = auraInstanceEndMs(unit, prev);
      if (endMs !== undefined)
        applied = events.find(
          (a) =>
            a !== prev &&
            a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
            a.spellId === spellId &&
            a.srcUnitId === source.id &&
            a.destUnitId === unit.id &&
            Math.abs(a.logLine.timestamp - endMs) <= PRESS_CHAIN_HANDOVER_MS &&
            a.logLine.timestamp >= prev!.logLine.timestamp &&
            a.logLine.timestamp < untilMs,
        );
    }
    prev = applied;
    return { spellId, source, ...(applied ? { applied } : {}) };
  });
}

/** How close to an aura's REMOVED a dispel / steal row naming it is that
 * removal's cause. */
export const PRESS_CUT_CAUSE_PAIR_MS = 50;

export interface IPressCutShort {
  /** `destroyed`: the unit the press summoned to hold its effect died
   * with it, early (`summonCutCause`) */
  cause: "dispelled" | "broken" | "stolen" | "destroyed";
  atMs: number;
}

/**
 * The row that took `from`'s application off `holder`, when the log names
 * one (T141): a BROKEN row of the aura — the caster's own, or any unit's
 * within `PRESS_CUT_CAUSE_PAIR_MS` of the application's REMOVED — or that
 * REMOVED with a dispel / steal naming it within the same margin. A later APPLIED / REFRESH /
 * dose of the aura, or a REMOVED with no such row, ends the search with
 * nothing. The one matcher: `pressEffectCutShort` and the several-holder
 * inventory of `scan5/offListPress` both ask it.
 */
export function auraCutCause(
  holder: ICombatUnit,
  from: ICombatUnit["auraEvents"][number],
  dispelPairMs = PRESS_CUT_CAUSE_PAIR_MS,
  press?: { id: string; rows: ICombatUnit["spellCastEvents"]; deadline: number },
): IPressCutShort | undefined {
  const start = from.logLine.timestamp;
  const rows = holder.auraEvents.filter(
    (r) => r.srcUnitId === from.srcUnitId && r.spellId === from.spellId,
  );
  for (let j = rows.indexOf(from) + 1; j > 0 && j < rows.length; j++) {
    const r = rows[j]!;
    const t = r.logLine.timestamp;
    if (t <= start || r.destUnitId !== from.destUnitId) continue;
    if (press && relistsLiveAura(holder, from, r, press.deadline, press.rows, press.id)) continue;
    const event = r.logLine.event as string;
    if (/BROKEN/.test(event)) return { atMs: t, cause: "broken" };
    if (event === LogEvent.SPELL_AURA_REMOVED) {
      // a BROKEN row carries the BREAKER as its source, so another unit's
      // break of this application is not among `rows`: it is the BROKEN row
      // of the aura on this holder beside this application's own REMOVED
      // (f8910d3a r1: Kill Command breaks a Landslide 11 ms before it)
      const broke = holder.auraEvents.find(
        (x) =>
          x.spellId === from.spellId &&
          /BROKEN/.test(x.logLine.event as string) &&
          x.logLine.timestamp > start &&
          Math.abs(x.logLine.timestamp - t) <= PRESS_CUT_CAUSE_PAIR_MS,
      );
      if (broke) return { atMs: broke.logLine.timestamp, cause: "broken" };
      const by = (holder.actionIn ?? []).find(
        (x) =>
          (x.logLine.event === LogEvent.SPELL_DISPEL ||
            x.logLine.event === LogEvent.SPELL_STOLEN) &&
          String((x as { extraSpellId?: string }).extraSpellId) ===
            String(from.spellId) &&
          Math.abs(x.logLine.timestamp - t) <= dispelPairMs,
      );
      return by
        ? {
            atMs: t,
            cause:
              by.logLine.event === LogEvent.SPELL_STOLEN
                ? "stolen"
                : "dispelled",
          }
        : undefined;
    }
    if (
      event === LogEvent.SPELL_AURA_APPLIED ||
      event === LogEvent.SPELL_AURA_REFRESH ||
      event === LogEvent.SPELL_AURA_APPLIED_DOSE
    )
      return undefined;
  }
  return undefined;
}

/** How far after its press a press's own SPELL_SUMMON row is logged: 0 or
 * 1 ms on the Ice Walls of the 605 (db71ab33 r0 1:43.594, the wall 1 ms
 * after the press) — the 5 ms a press's companion row is given
 * (`COMPANION_CAST_ROW_MS`). */
export const PRESS_SUMMON_LAG_MS = 5;

/**
 * Pipeline T479 (GH #258 A2): an effect a press holds through the unit it
 * summoned with it — Ice Wall 352278 on the mage, the wall
 * (its own aura 353703) the thing that is hit — is cut when that summon is
 * (summoned within `PRESS_SUMMON_LAG_MS` after the press):
 * a dispel / steal of one of the summon's own auras (applied by the presser
 * or by the summon), or a BROKEN row of one, within
 * `PRESS_CUT_CAUSE_PAIR_MS` of the effect's REMOVED on its holder or of the
 * summon's death. 51cdd502 0:33: Mass Dispel took the wall's 353703 at
 * 0:37.6, the wall died 37 ms later, and the line read `lasts 15s`. The cut
 * is the dispel's instant. A summon killed beside the effect's REMOVED with
 * no such row is `destroyed` at that REMOVED; undefined for a press that
 * summoned nothing.
 */
export function summonCutCause(
  caster: ICombatUnit,
  cast: { logLine: { timestamp: number } },
  allUnits: readonly ICombatUnit[],
  holder: ICombatUnit,
  from: ICombatUnit["auraEvents"][number],
): IPressCutShort | undefined {
  const castMs = cast.logLine.timestamp;
  const summons = allUnits.filter((u) =>
    (u.actionIn ?? []).some(
      (a) =>
        a.logLine.event === LogEvent.SPELL_SUMMON &&
        a.srcUnitId === caster.id &&
        a.logLine.timestamp >= castMs &&
        a.logLine.timestamp <= castMs + PRESS_SUMMON_LAG_MS,
    ),
  );
  if (!summons.length) return undefined;
  const start = from.logLine.timestamp;
  const rows = holder.auraEvents.filter(
    (r) => r.srcUnitId === from.srcUnitId && r.spellId === from.spellId,
  );
  let removedMs: number | undefined;
  for (let j = rows.indexOf(from) + 1; j > 0 && j < rows.length; j++) {
    const r = rows[j]!;
    if (r.logLine.timestamp <= start) continue;
    const event = r.logLine.event as string;
    if (event === LogEvent.SPELL_AURA_REMOVED) {
      removedMs = r.logLine.timestamp;
      break;
    }
    if (
      event === LogEvent.SPELL_AURA_APPLIED ||
      event === LogEvent.SPELL_AURA_REFRESH ||
      event === LogEvent.SPELL_AURA_APPLIED_DOSE
    )
      return undefined;
  }
  if (removedMs === undefined) return undefined;
  const near = (t: number, anchors: readonly number[]) =>
    anchors.some((a) => Math.abs(t - a) <= PRESS_CUT_CAUSE_PAIR_MS);
  for (const s of summons) {
    const own = new Set(
      (s.auraEvents ?? [])
        .filter((a) => a.srcUnitId === caster.id || a.srcUnitId === s.id)
        .map((a) => String(a.spellId)),
    );
    if (!own.size) continue;
    const killedMs = nonPlayerUnitKill(s)?.timestamp;
    const anchors =
      killedMs === undefined ? [removedMs] : [removedMs, killedMs];
    const by = (s.actionIn ?? []).find(
      (x) =>
        (x.logLine.event === LogEvent.SPELL_DISPEL ||
          x.logLine.event === LogEvent.SPELL_STOLEN) &&
        own.has(String((x as { extraSpellId?: string }).extraSpellId)) &&
        x.logLine.timestamp > start &&
        near(x.logLine.timestamp, anchors),
    );
    if (by)
      return {
        atMs: by.logLine.timestamp,
        cause:
          by.logLine.event === LogEvent.SPELL_STOLEN ? "stolen" : "dispelled",
      };
    const broke = (s.auraEvents ?? []).find(
      (x) =>
        own.has(String(x.spellId)) &&
        /BROKEN/.test(x.logLine.event as string) &&
        x.logLine.timestamp > start &&
        near(x.logLine.timestamp, anchors),
    );
    if (broke) return { atMs: broke.logLine.timestamp, cause: "broken" };
  }
  // no row names a cause: a summon dead beside the effect's REMOVED took it
  // down — `destroyed`, at that REMOVED (ruling R135 via global2, pipeline T506,
  // 2026-12-03, 「写『在某时被打掉』」: 74b8b3ce r0, the wall summoned at
  // 1:01.263 died with the mage's 352278 REMOVED at 1:05.230). The early
  // instant decides, not the death row: a wall logs UNIT_DIED on its natural
  // end too (the same round's 2:50.889 wall, REMOVED at 15.0 s and dead
  // 12 ms later), and `pressEffectCutShort`'s "ran its length" allowance
  // drops that one.
  // …unless the holder's own death took the effect off: the mage's REMOVED
  // in its death teardown, the wall's bare UNIT_DIED following it (codex
  // 85-tk-L6-T506-1 #1: f08202c8 r0 0:34.791, 966e13d9 r3 3:46.963) — the
  // predicate behind `ended at death`
  // A wall with a killing blow of its own (overkill) was destroyed whatever
  // happened to the mage in that ms; a bare UNIT_DIED in the teardown is the
  // death's (codex 85-tk-L6-T506-1b)
  const holderTornDown = removedInDeathTeardown(
    deathTeardownWindowsMs(holder),
    removedMs,
  );
  for (const s of summons) {
    const kill = nonPlayerUnitKill(s);
    const killedMs = kill?.timestamp;
    if (
      holderTornDown &&
      !(s.damageIn ?? []).some(
        (d) => (d.overkill ?? 0) > 0 && d.timestamp === killedMs,
      )
    )
      continue;
    if (
      killedMs !== undefined &&
      killedMs > start &&
      Math.abs(killedMs - removedMs) <= PRESS_CUT_CAUSE_PAIR_MS
    )
      return { atMs: removedMs, cause: "destroyed" };
  }
  return undefined;
}

/**
 * T141 (round-14 D21; user rulings R57 / R59, 2026-11-18): the row that took a
 * press's effect off its holder before its printed length, when the log
 * names one — a BROKEN row of the aura, or its REMOVED with a dispel /
 * steal naming it within `PRESS_CUT_CAUSE_PAIR_MS`. Only for a
 * single-holder effect: one aura, on one unit on that press (R59; another
 * player's copy makes it several, a pet's does not), no series behind it
 * and a length that is no floor. A plain REMOVED with no cause row prints
 * nothing (R60, withdrawn by the user after its 605 count). A debuff the press put on several units and a
 * dispel took off one stays unwritten (the ruling's second half: `lasts Ns`
 * is still true for the others). A REMOVED with no such row, or a later
 * APPLIED / REFRESH / dose of it, ends the search with nothing.
 */
export function pressEffectCutShort(
  dur: NonNullable<ReturnType<typeof pressDuration>>,
  caster: ICombatUnit,
  cast: Parameters<typeof pressDuration>[1],
  allUnits: readonly ICombatUnit[],
  casterRows: ICombatUnit["spellCastEvents"],
  roundEndAtMs = Infinity,
): IPressCutShort | undefined {
  if (dur.floor || dur.followUps.length > 0) return undefined;
  const from = dur.row;
  const start = from.logLine.timestamp;
  const classificationDuration =
    dur.durationBeforeRecipientPassive ?? dur.durationSeconds;
  const nextPressMs = casterRows.find(
    (r) =>
      r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      r.spellId === cast.spellId &&
      r.logLine.timestamp > cast.logLine.timestamp,
  )?.logLine.timestamp;
  // one holder on that press (R59): no copy of the aura from this press on
  // another PLAYER — a pet's or a guardian's copy is not a second holder
  // (the user's reading of 2026-11-18: Camouflage sits on the hunter and
  // the pet)
  // — each candidate read through its hand-off as the line's own row is
  // (codex 85-tk-L5-T284-1 #6: two Tricks windows, each handing off to a
  // 221630 on its unit)
  const untilMs = Math.min(nextPressMs ?? Infinity, roundEndAtMs + 1);
  const effectRowOf = (c: {
    unit: ICombatUnit;
    row: ICombatUnit["auraEvents"][number];
  }) => {
    if (c.row.spellId === from.spellId || cast.spellId === undefined)
      return c.row;
    const len = buffFullDurationForCaster(
      c.row.spellId!,
      caster,
      c.row.logLine.timestamp,
      {
        pressed: true,
        onUnitId: c.unit.id,
        onUnitAuras: c.unit.auraEvents,
      },
    );
    return len === undefined
      ? c.row
      : (pressEffectHandoffRow(
          caster,
          c.unit,
          cast.spellId,
          c.row,
          len,
          untilMs,
          allUnits,
          cast.logLine.timestamp,
          nextPressMs,
        )?.row ?? c.row);
  };
  const holders = pressAuraCandidates(caster, cast, allUnits, nextPressMs);
  if (
    holders.some(
      (c) =>
        c.unit.id !== dur.unit.id &&
        isEffectHolderUnit(c.unit) &&
        effectRowOf(c).spellId === from.spellId,
    )
  )
    return undefined;
  const cut =
    auraCutCause(dur.unit, from, PRESS_CUT_CAUSE_PAIR_MS, cast.spellId ? {
      id: cast.spellId, rows: casterRows, deadline: Math.min(untilMs, start + classificationDuration * 1000),
    } : undefined) ??
    summonCutCause(caster, cast, allUnits, dur.unit, from);
  if (!cut || cut.atMs >= untilMs || cut.atMs > roundEndAtMs) return undefined;
  // the allowance every "ran its length" reading has
  // (`BUFF_FADE_EARLY_TOLERANCE_S`)
  return (cut.atMs - start) / 1000 <
    classificationDuration - BUFF_FADE_EARLY_TOLERANCE_S
    ? cut
    : undefined;
}

/**
 * T284 (audit-1215 04 D2): the press's aura that `row` (on `unit`) handed
 * off to — the caster's own copy of `row`'s aura REMOVED before its length
 * (`lengthS`, less `BUFF_FADE_EARLY_TOLERANCE_S`), in the instant
 * (`PRESS_CHAIN_HANDOVER_MS`) another aura of the press (its id or
 * `effectAurasOfCast`) is APPLIED by the caster on `unit` or on a copy's
 * unit. Tricks of the Trade's 57934 is the window the rogue's next
 * hit closes (52816a5f r5: 0.6 s), its 221630 the 10 s it gives: the line
 * printed `lasts 30s` off the window. Undefined when `row` ran on, or no
 * aura of the press took over. A series (`PRESS_EFFECT_CHAIN_AURAS`) has
 * its own reading. An aura the caster already laid on the unit while `row`
 * ran is no hand-off (codex 85-tk-L5-T284-1 #2, 28b406d6 r0: Holy
 * Bulwark's 432607 shield, re-laid every 2 s), nor one applied at or past
 * `untilMs` (the caster's next press of the button, the round's end).
 */
export function pressEffectHandoffRow<
  U extends Pick<ICombatUnit, "id" | "auraEvents">,
>(
  caster: Pick<ICombatUnit, "id">,
  unit: U,
  castSpellId: string,
  row: ICombatUnit["auraEvents"][number],
  lengthS: number,
  untilMs = Infinity,
  /** the round's other units: the press's other copies of `row`'s aura on
   * them (`pressWindowCopyRow`) close the window too when one is consumed
   * early (codex 85-tk-L5-T284-1c #2, a38e62d8 r0: the rogue's own 57934
   * gone 2 ms after the press, the target's 221630 from that instant, its
   * 57934 running its 30 s; 1d #1, e9306c04 r3: the rogue's copy applied
   * 6 ms ahead of the cast row), and the successor may be on the copy's
   * unit (1e #1, 6e3bcedf r2: both windows closed at +330 ms, the 221630 on
   * the rogue only) */
  others: readonly U[] = [],
  /** the press's own instant: a window runs its length from the press, so
   * a copy laid late (a unit walking into Shadow Rift 0.97 s in) and
   * removed when the press's length is up ended on time, not early (M3
   * assembly review 80-PIPE-255 #2, 389530da r5 0:17: 353293 in at +0.965
   * s, out at +2.002 s with the rift — read as a 1.04 s life of 2 s, the
   * line printed 353821's 1 s) */
  pressMs?: number,
  /** the caster's next press of the button: an aura of the cast's own id
   * logged in the lead before it (`AURA_BEFORE_CAST_ROW_MAX_MS`, the lead
   * `pressAuraCandidates` gives a press's own aura) is that press's and no
   * successor of this one. T463 (wide own-102126_220755 r15 6:28): a Dream
   * Breath's 355941 HoT ended 36 ms before the next breath's 355936
   * empower aura, itself logged 2 ms ahead of that breath's SUCCESS — read
   * as the HoT handing off to it, the line printed the empower aura's
   * `lasts 2.5s` for the 22 s HoT. Another aura of the press in that lead
   * stays a successor (Tricks of the Trade's 221630 as its window closes
   * 149 ms before a recast on another target; codex 85-tk-L3-T463-1). */
  nextPressMs?: number,
): { unit: U; row: ICombatUnit["auraEvents"][number] } | undefined {
  if (PRESS_EFFECT_CHAIN_AURAS[row.spellId ?? ""]) return undefined;
  // a press whose length is read off a chosen outcome aura
  // (`PRESS_OUTCOME_AURAS`, T273: a roll's enhancement) hands off to
  // nothing — the next roll's marker, logged a millisecond before that
  // roll's cast row, is no successor of this one (M3 assembly review
  // 80-PIPE-255 #1, 0cf7193d r2 0:56: the enhancement's 59.8 s under Keep
  // It Rolling printed as the marker's 30 s)
  if (PRESS_OUTCOME_AURAS[castSpellId]) return undefined;
  // the auras that can take over: the press's own id and its effect
  // auras, less the window's — none for most presses, and then nothing is
  // read (codex 85-tk-L5-T284-1e #2: the copy search doubled
  // `extractOffListPresses` on a 176-unit round)
  const successorIds = new Set([
    castSpellId,
    ...effectAurasOfCast(castSpellId),
  ]);
  successorIds.delete(row.spellId!);
  if (!successorIds.size) return undefined;
  const window = pressWindowEarlyEnd(
    caster,
    unit,
    row,
    lengthS,
    untilMs,
    pressMs,
  );
  const own = window?.own ?? row;
  const nextPressOwn = (a: ICombatUnit["auraEvents"][number]) =>
    nextPressMs !== undefined &&
    a.spellId === castSpellId &&
    a.logLine.timestamp >= nextPressMs - AURA_BEFORE_CAST_ROW_MAX_MS;
  type End = { ms: number; removed: ICombatUnit["auraEvents"][number] };
  const copies: Array<{
    unit: U;
    own: ICombatUnit["auraEvents"][number];
    end?: End;
  }> = [
    {
      unit,
      own,
      end: window && { ms: window.endMs, removed: window.removed },
    },
  ];
  for (const o of others) {
    if (o === unit) continue;
    const copy = pressWindowCopyRow(caster, o, own);
    if (!copy) continue;
    const end = pressWindowEarlyEnd(caster, o, copy, lengthS, untilMs, pressMs);
    copies.push({
      unit: o,
      own: end?.own ?? copy,
      end: end && { ms: end.endMs, removed: end.removed },
    });
  }
  // the window that closes is the caster's own copy — the window its next
  // action consumes (Tricks of the Trade's 57934 on the rogue). A copy on
  // another unit ending early is that unit's (a stun broken, an aura
  // dispelled) and closes nothing (codex 85-tk-L5-T284-1h, a1cc7584 r1;
  // 1i #2, a8b818af r5 7.517 s / b5f8af9d r0 87.575 s: Wake of Ashes'
  // stun on two guardians broken as its DoT landed on the pet, whose own
  // stun ran 5 s — `lasts 5s` read as 13s / 9s off the DoT)
  const ends = copies
    .filter((c) => c.unit.id === caster.id)
    .map((c) => c.end)
    .filter((t): t is End => t !== undefined)
    .sort((x, y) => x.ms - y.ms);
  for (const end of ends)
    // the successor on the row's unit first, then on a copy's
    for (const c of copies) {
      const next = handoffOn(
        caster,
        c.unit,
        c.own,
        successorIds,
        end,
        untilMs,
        undefined,
        nextPressOwn,
      );
      if (next) return { unit: c.unit, row: next };
    }
  // another unit's copy ending early closes the window only when the
  // successor follows it on that same unit — logged after its REMOVED,
  // within `PRESS_CHAIN_HANDOVER_MS` (codex 85-tk-L5-T284-1j, d1553082 r0
  // 8.395 s: the target's 57934 gone at +1,601 ms, the rogue's 221630 on
  // it 21 ms later, the rogue's own 57934 with no logged REMOVED). A stun
  // broken by the press's DoT logs the DoT first (a1cc7584 r1), and a
  // guardian whose stun broke got no DoT (a8b818af r5)
  for (const c of copies) {
    if (c.unit.id === caster.id || !c.end) continue;
    const next = handoffOn(
      caster,
      c.unit,
      c.own,
      successorIds,
      c.end,
      untilMs,
      {
        after: c.end.removed,
      },
      nextPressOwn,
    );
    if (next) return { unit: c.unit, row: next };
  }
  // no copy's end is logged at all (codex 85-tk-L5-T284-1l #1, 9e8824f1
  // r0 153.751 s: neither 57934 REMOVED before the round's end 31.5 s on,
  // the rogue's 221630 at +620 ms and the target's at +827 ms): the
  // successor itself is the evidence, applied by the caster on a copy's
  // unit within the window's length — past `PRESS_CHAIN_HANDOVER_MS` of
  // the window's own row, so an aura the press lays with it (Wake of
  // Ashes' DoT, a1cc7584) is none. Only a window of the press's own id
  // handing to an effect aura of it: a Dream Breath HoT (355941) with no
  // REMOVED before the next breath is no window of the 355936 that follows
  // (8-log replay: `lasts 22s` read as 2.5s)
  const effects = new Set(effectAurasOfCast(castSpellId));
  effects.delete(row.spellId!);
  if (row.spellId !== castSpellId || !effects.size) return undefined;
  // the caster's own copy silent — the one its next action consumes; a
  // target's copy may log its end (codex 85-tk-L5-T284-1m, 897840ab r0
  // 14.157 s: the target's 57934 REMOVED at +5.51 s, the rogue's never,
  // its 59628 shown by a resync at +6.12 s). With no copy on the caster,
  // every copy silent.
  const casterCopies = copies.filter((c) => c.unit.id === caster.id);
  const silent = (casterCopies.length ? casterCopies : copies).every(
    (c) =>
      !rebroadcastFree(c.unit).some(
        (r) =>
          r.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
          r.spellId === c.own.spellId &&
          r.srcUnitId === caster.id &&
          r.logLine.timestamp >= c.own.logLine.timestamp &&
          r.logLine.timestamp < untilMs,
      ),
  );
  if (!silent) return undefined;
  for (const c of copies) {
    const from = c.own.logLine.timestamp + PRESS_CHAIN_HANDOVER_MS;
    const to = Math.min(untilMs, c.own.logLine.timestamp + lengthS * 1000);
    const events = rebroadcastFree(c.unit);
    const byCaster = (a: ICombatUnit["auraEvents"][number]) =>
      a.srcUnitId === caster.id && !!a.spellId && effects.has(a.spellId);
    const laidWith = new Set(
      events
        .filter(
          (a) =>
            byCaster(a) &&
            (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
              a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
            a.logLine.timestamp >= c.own.logLine.timestamp &&
            a.logLine.timestamp < from,
        )
        .map((a) => a.spellId!),
    );
    const next = events.find(
      (a) =>
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        byCaster(a) &&
        !laidWith.has(a.spellId!) &&
        a.logLine.timestamp >= from &&
        a.logLine.timestamp < to &&
        !events.some(
          (r) =>
            r.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
            r.spellId === a.spellId &&
            r.srcUnitId === caster.id &&
            r.logLine.timestamp >= a.logLine.timestamp &&
            r.logLine.timestamp <=
              a.logLine.timestamp + PRESS_CHAIN_HANDOVER_MS,
        ),
    );
    if (next) return { unit: c.unit, row: next };
  }
  return undefined;
}

/** `pressEffectHandoffRow`'s successor on one unit: the caster's APPLIED of
 * one of `successorIds` there within `PRESS_CHAIN_HANDOVER_MS` of the
 * window's end, after the window's copy `own` in log order (codex
 * 85-tk-L5-T284-1d #2, f156e7ac r0: the target's 57934 and its 221630 both
 * at +1 ms) and before `untilMs`, that runs on past the window — not
 * REMOVED within `PRESS_CHAIN_HANDOVER_MS` of its end (605 cover 39-17-343
 * 4:08: Berserker Shout's 384102 put up with its 384100 and removed with it
 * 70 ms later — `lasts 6s` lost; a successor logged ahead of the window's
 * REMOVED in its millisecond counts, codex 85-tk-L5-T284-1g #1, 6e3bcedf r2)
 * — and never an id the caster already laid there while the window ran (a
 * recurring aura of the press, not its successor). */
function handoffOn(
  caster: Pick<ICombatUnit, "id">,
  unit: Pick<ICombatUnit, "auraEvents">,
  own: ICombatUnit["auraEvents"][number],
  successorIds: ReadonlySet<string>,
  end: { ms: number },
  untilMs: number,
  /** only a successor logged after this row (the window copy's REMOVED) */
  follow?: { after: ICombatUnit["auraEvents"][number] },
  /** a row that is the caster's next press's own aura: no successor */
  nextPressOwn?: (a: ICombatUnit["auraEvents"][number]) => boolean,
): ICombatUnit["auraEvents"][number] | undefined {
  const endMs = end.ms;
  const logAfter = (
    a: ICombatUnit["auraEvents"][number],
    b: ICombatUnit["auraEvents"][number],
  ) =>
    a.logLine.timestamp > b.logLine.timestamp ||
    (a.logLine.timestamp === b.logLine.timestamp &&
      (a.logLine.lineIndex ?? -Infinity) > (b.logLine.lineIndex ?? Infinity));
  const ids = new Set(successorIds);
  const events = rebroadcastFree(unit);
  const afterOwn = (a: ICombatUnit["auraEvents"][number]) => logAfter(a, own);
  const byCaster = (a: ICombatUnit["auraEvents"][number]) =>
    a.srcUnitId === caster.id && !!a.spellId && ids.has(a.spellId);
  for (const a of events)
    if (
      byCaster(a) &&
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
      afterOwn(a) &&
      a.logLine.timestamp < endMs - PRESS_CHAIN_HANDOVER_MS
    )
      ids.delete(a.spellId!);
  return events.find(
    (a) =>
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      byCaster(a) &&
      afterOwn(a) &&
      (!follow || logAfter(a, follow.after)) &&
      a.logLine.timestamp < untilMs &&
      !nextPressOwn?.(a) &&
      // either side of the end (codex 85-tk-L5-T284-1i #1, 11475755 r1
      // 79.094 s: the rogue's 59628 at +292 ms, both 57934 windows removed
      // at +293 ms)
      Math.abs(a.logLine.timestamp - endMs) <= PRESS_CHAIN_HANDOVER_MS &&
      // it runs on past the window: not REMOVED with it
      !events.some(
        (r) =>
          r.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
          r.spellId === a.spellId &&
          r.srcUnitId === caster.id &&
          r.logLine.timestamp >= a.logLine.timestamp &&
          r.logLine.timestamp <= endMs + PRESS_CHAIN_HANDOVER_MS,
      ),
  );
}

/** A unit's aura rows with re-broadcasts dropped (`dropAuraRebroadcasts`),
 * built once per row array: the hand-off reading asks it of every unit for
 * every press (codex 85-tk-L5-T284-1e #2). */
const rebroadcastFreeMemo = new WeakMap<
  readonly ICombatUnit["auraEvents"][number][],
  ICombatUnit["auraEvents"]
>();
function rebroadcastFree(
  unit: Pick<ICombatUnit, "auraEvents">,
): ICombatUnit["auraEvents"] {
  const rows = unit.auraEvents ?? [];
  let out = rebroadcastFreeMemo.get(rows);
  if (!out) {
    out = dropAuraRebroadcasts(rows);
    rebroadcastFreeMemo.set(rows, out);
  }
  return out;
}

/** The press's copy of a window aura on another unit: the caster's
 * APPLIED / REFRESH of `own`'s id there nearest `own`, within
 * `PRESS_CHAIN_HANDOVER_MS` of it — the same press laying the same aura
 * on two units in one instant (Tricks of the Trade's 57934 on the rogue
 * and on its target). Re-broadcasts dropped. */
function pressWindowCopyRow(
  caster: Pick<ICombatUnit, "id">,
  unit: Pick<ICombatUnit, "auraEvents">,
  own: ICombatUnit["auraEvents"][number],
): ICombatUnit["auraEvents"][number] | undefined {
  const at = own.logLine.timestamp;
  let best: ICombatUnit["auraEvents"][number] | undefined;
  for (const a of rebroadcastFree(unit))
    if (
      a.spellId === own.spellId &&
      a.srcUnitId === caster.id &&
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
      Math.abs(a.logLine.timestamp - at) <= PRESS_CHAIN_HANDOVER_MS &&
      (!best ||
        Math.abs(a.logLine.timestamp - at) <
          Math.abs(best.logLine.timestamp - at))
    )
      best = a;
  return best;
}

/** Where a press's window aura `row` on `unit` ended before its length
 * (`lengthS`, less `BUFF_FADE_EARLY_TOLERANCE_S`) and before `untilMs` —
 * its own application to its first REMOVED, re-broadcasts dropped as every
 * aura reader drops them (codex 85-tk-L5-T284-1b #2, 7951f46f r0: Halo's
 * 120644 re-broadcast 0.35 s in read as a 2.2 s life of 2.5). Undefined
 * when it ran on. */
function pressWindowEarlyEnd(
  caster: Pick<ICombatUnit, "id">,
  unit: Pick<ICombatUnit, "auraEvents">,
  row: ICombatUnit["auraEvents"][number],
  lengthS: number,
  untilMs: number,
  /** the press's instant: the length runs from it when the copy was laid
   * more than `PRESS_CHAIN_HANDOVER_MS` after it (`pressEffectHandoffRow`'s
   * `pressMs`) */
  pressMs?: number,
):
  | {
      own: ICombatUnit["auraEvents"][number];
      startMs: number;
      endMs: number;
      removed: ICombatUnit["auraEvents"][number];
    }
  | undefined {
  const events = rebroadcastFree(unit);
  const own = events.includes(row)
    ? row
    : events
        .filter(
          (a) =>
            a.spellId === row.spellId &&
            a.srcUnitId === caster.id &&
            (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
              a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
            a.logLine.timestamp <= row.logLine.timestamp,
        )
        .pop();
  const startMs = (own ?? row).logLine.timestamp;
  const removed = events.find(
    (a) =>
      a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
      a.spellId === row.spellId &&
      a.srcUnitId === caster.id &&
      a.logLine.timestamp >= startMs &&
      a !== row,
  );
  if (!removed) return undefined;
  const endMs = removed.logLine.timestamp;
  if (endMs >= untilMs) return undefined;
  // …only for a copy laid after the press's own instant
  // (`PRESS_CHAIN_HANDOVER_MS`): a unit walking into a ground window late.
  // A copy laid with the press runs its own length from its own row — a
  // Tricks of the Trade window logged 149 ms after the cast (f156e7ac) and
  // consumed at +29.85 s ended early (codex 85-tk-L5-T284-1o)
  const fromMs =
    pressMs !== undefined && startMs - pressMs > PRESS_CHAIN_HANDOVER_MS
      ? pressMs
      : startMs;
  if ((endMs - fromMs) / 1000 >= lengthS - BUFF_FADE_EARLY_TOLERANCE_S)
    return undefined;
  return { own: own ?? row, startMs, endMs, removed };
}

/** A recorded, ordinary end of the same aura application, with no inferred cause. */
function ordinaryAuraRemovalMs(
  unit: ICombatUnit,
  applied: ICombatUnit["auraEvents"][number],
  casterRows: ICombatUnit["spellCastEvents"],
  pressSpellId: string,
  untilMs: number,
): number | undefined {
  const end = auraInstanceEndMs(unit, applied);
  if (end === undefined || end >= untilMs) return undefined;
  const copyRows = unit.auraEvents.filter(
    (a) =>
      a.spellId === applied.spellId &&
      a.srcUnitId === applied.srcUnitId &&
      a.destUnitId === unit.id,
  );
  const from = copyRows.indexOf(applied);
  const to = copyRows.findIndex(
    (a, i) =>
      i > from &&
      a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
      a.logLine.timestamp === end,
  );
  const start = applied.logLine.timestamp;
  if (
    to < 0 ||
    copyRows
      .slice(from + 1, to)
      .some(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_REFRESH ||
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED_DOSE,
      ) ||
    restatedRemovalReading(copyRows, to, casterRows, pressSpellId) !== "end" ||
    auraCutCause(unit, applied) ||
    removedInDeathTeardown(deathTeardownWindowsMs(unit), end) ||
    timeStopHeldSeconds(unit, start, (end - start) / 1000, applied)
  )
    return undefined;
  return end;
}

/** The duration a press's line prints, and the APPLIED row it is read
 * from: the first of `pressAuraCandidates` (bounded by the caster's next
 * press of the spell among `casterRows`) whose talented duration is at least
 * `PRESS_LINE_MIN_DURATION_S`; none when the first is a REFRESH. Shared by
 * the line and its gate (`offListPressLine` lastsBeyond, scan5). */
export function pressDuration(
  caster: ICombatUnit,
  cast: {
    spellId?: string;
    destUnitId?: string;
    logLine: { timestamp: number };
  },
  allUnits: readonly ICombatUnit[],
  casterRows: ICombatUnit["spellCastEvents"],
  /** the round's end: no follow-up row of a series is read past it (codex
   * 85-tk-G-T40-1b #2) */
  roundEndAtMs = Infinity,
):
  | {
      durationSeconds: number;
      /** The existing cutoff for the explicit removal-cause reader. */
      durationBeforeRecipientPassive?: number;
      /** the length is a floor: the caster's copy runs past it by an amount
       * the log cannot price (`buffDurationIsFloorForCaster`, Timewalker) */
      floor: boolean;
      unit: ICombatUnit;
      row: ICombatUnit["auraEvents"][number];
      /** the follow-ups of the series `row` heads (`pressChainFollowUps`),
       * their lengths in `durationSeconds`; empty for a single aura */
      followUps: IPressChainFollowUp[];
    }
  | undefined {
  const at = cast.logLine.timestamp;
  const nextPressMs = casterRows.find(
    (r) =>
      r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      r.spellId === cast.spellId &&
      r.logLine.timestamp > at,
  )?.logLine.timestamp;
  // a press of an aura whose presses each run their own length reads its
  // row in the lead ahead of its cast row first (`pressAuraCandidates`)
  let candidates = pressAuraCandidates(
    caster,
    cast,
    allUnits,
    nextPressMs,
    undefined,
    PRESS_APPLICATIONS_OVERLAP.has(cast.spellId ?? "")
      ? AURA_BEFORE_CAST_ROW_MAX_MS
      : 0,
  );
  // none at or after the cast row: a row the log wrote ahead of it is the
  // press's own (GH #179 3d — Divine Steed's 221883 1 ms before its
  // SUCCESS). Only then: widening every press moved lines that already read
  // a row of their own (a Holy Armament's self REFRESH 1 ms ahead hid the
  // ally's APPLIED it had printed)
  if (!candidates.length)
    candidates = pressAuraCandidates(
      caster,
      cast,
      allUnits,
      nextPressMs,
      undefined,
      AURA_BEFORE_CAST_ROW_MAX_MS,
    );
  // pipeline T194 (GH #218 3.6): the press's copy on an ally whose follow-up
  // the ALLY applies to itself (`PRESS_EFFECT_CHAIN_HOLDER_SOURCED` — Aspect
  // of the Cheetah's 356781) is the first row at or after the cast row when
  // the caster's own aura was logged just ahead of it, and the line then
  // priced the caster's press from the ally's second phase: 3 + 9 s printed
  // for a hunter whose own, with Aspect of the Fox, ran 3 + 13 s (605
  // capture: 22 press facts, 2 read the hunter's own row). The caster's own
  // row of the cast's own aura is the press's; the copy stands only when
  // the caster has none.
  if (
    candidates[0] !== undefined &&
    candidates[0].unit.id !== caster.id &&
    PRESS_EFFECT_CHAIN_HOLDER_SOURCED.has(candidates[0].row.spellId ?? "") &&
    cast.spellId !== undefined
  ) {
    const own = pressAuraCandidates(
      caster,
      cast,
      [caster],
      nextPressMs,
      new Set([cast.spellId]),
      AURA_BEFORE_CAST_ROW_MAX_MS,
    );
    if (own.length) candidates = [...own, ...candidates];
  }
  // an empowered press lands at its release (codex 20-179a #3: Dream
  // Breath's bundle at a 2 s release is no re-state)
  const release = empowerReleaseMs(caster, cast, nextPressMs);
  const landAt = release ?? at;
  const skipped = new Set<ICombatUnit>();
  // rows `pressEffectHandoffRow` named: the effect that ran, read at its
  // length whether its row is the application or a resync's re-statement
  // (codex 85-tk-L5-T284-1m, 897840ab r0: the rogue's 59628 shown only by
  // a resync at +6.12 s)
  const handedOff = new Set<ICombatUnit["auraEvents"][number]>();
  for (let k = 0; k < candidates.length; k++) {
    const { unit, row } = candidates[k]!;
    // laid on an aura already up: the life is what was left plus the
    // press's share, not the table's length (Holy Armaments: 605 files,
    // 96 + 71 of the presses printed `lasts 20s` lived 26–48 s)
    // An empowered release lays its copies on several units at once: a
    // REFRESH on one of them prices only that copy, so the next unit's fresh
    // APPLIED is still the press's (codex 85-tk-L2-T542-1b, 1215 3c66550b r2
    // Fire Breath 62.661 s and 2d4d9d9d r4 Dream Breath 82.642 s: a target's
    // REFRESH hid the release's APPLIED on another one, both 22 s)
    if (row.logLine.event === LogEvent.SPELL_AURA_REFRESH) {
      if (release !== undefined) continue;
      return undefined;
    }
    // an empowered press lands at its release: an APPLIED after it on a unit
    // whose copy from the caster was already up at the release re-states
    // that copy, it is not this press's (codex 85-tk-L2-T542-1 #2, 1215
    // 3c66550b r1: Fire Breath released at 63.497 s; the target's DoT from
    // 46.748 s, ticking until 65.443 s, re-listed at 64.092 s read the new
    // press's 22 s)
    if (
      release !== undefined &&
      row.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      row.logLine.timestamp > landAt &&
      upFromCasterAt(unit, row.spellId!, caster.id, landAt)
    )
      continue;
    // a row the log re-stated after the unit was unseen (Vanish, Mass
    // Invisibility) is when the aura showed again, not when it went up —
    // the press's own row is the next candidate (GH #179: a Holy Bulwark
    // read off the target's re-state 2.1 s after its Vanish printed 20 s
    // and ran 29.9 s with the caster's own refreshed copy). Only a row
    // apart from the press: the press's own millisecond carries its own
    // bundle of APPLIED rows on the caster (a Gladiator's Badge beside
    // wings and trinket procs — the first cut dropped `lasts` off 447
    // [PRESS] lines in the 605 capture)
    if (
      !handedOff.has(row) &&
      row.logLine.timestamp - landAt > PRESS_RESTATE_MIN_LAG_MS &&
      isResyncBatchAt(unit, row.logLine.timestamp)
    ) {
      // the rest are the same aura on the other units: a press's other
      // effect aura is not its length (Holy Bulwark's 432607 is the shield
      // it re-lays every 2 s — 47.4 s on the caster, 605 capture 128-5)
      skipped.add(unit);
      candidates.splice(
        k + 1,
        Infinity,
        ...pressAuraCandidates(
          caster,
          cast,
          allUnits,
          nextPressMs,
          new Set([row.spellId!]),
          AURA_BEFORE_CAST_ROW_MAX_MS,
        ).filter((c) => !skipped.has(c.unit)),
      );
      continue;
    }
    // nor when a second copy lands on it in the same millisecond: a Holy
    // Armament cast on oneself by a paladin it also arms — APPLIED then
    // REFRESH, and the aura runs 40 s (GH #179: 2 of 79 self-casts in 22
    // files, both 40.0 s)
    // (not an aura whose presses each run their own length: there the
    // press's DOSE and a REFRESH of the aura share its millisecond, one
    // press — 0f780baf r1 19:39:01.626; `PRESS_APPLICATIONS_OVERLAP`)
    if (
      !PRESS_APPLICATIONS_OVERLAP.has(row.spellId ?? "") &&
      (unit.auraEvents ?? []).some(
        (a) =>
          a !== row &&
          a.logLine.event === LogEvent.SPELL_AURA_REFRESH &&
          a.srcUnitId === caster.id &&
          a.spellId === row.spellId &&
          a.logLine.timestamp === row.logLine.timestamp,
      )
    )
      return undefined;
    // priced at the aura's own row, not the press: an empowered breath logs
    // its SPELL_CAST_SUCCESS when the empower STARTS, so the release
    // (SPELL_EMPOWER_END) that sets its length comes after the press and
    // `castParamAt` (which looks back from the aura) found no level — Fire
    // Breath / Dream Breath printed DB2's 2 s placeholder (GH #183)
    // a row logged ahead of the press reads its cast parameter at the
    // press: the cast that sets it comes after the row (GH #179 3d: a Tip the
    // Scales Dream Breath's 355941 1 ms before its SUCCESS read DB2's 2 s
    // placeholder). Extensions stay bounded by the row (codex 20-179d #1: a
    // Lightning Bolt between Spiritwalker's Grace's row and its SUCCESS
    // extends it)
    let paramAtMs = Math.max(row.logLine.timestamp, landAt);
    if (row.spellId === "357209") {
      // 2d4d9d9d r4: the DoT transferred back to the caster in the
      // millisecond it was dispelled from its original target.
      if (
        unit.id === caster.id &&
        row.auraType === "DEBUFF" &&
        candidates.some((other) => {
          if (
            other.unit.id === caster.id ||
            other.row.spellId !== row.spellId ||
            other.row.srcUnitId !== row.srcUnitId ||
            other.row.auraType !== "DEBUFF" ||
            other.row.logLine.timestamp >= row.logLine.timestamp
          )
            return false;
          const cut = auraCutCause(other.unit, other.row, 0);
          return cut?.cause === "dispelled" && cut.atMs === row.logLine.timestamp;
        })
      )
        continue;
      // ff31537b r4: the target's DoT landed 831 ms after the paired
      // release. cfe9ade3 r6: Tip the Scales was consumed at the press,
      // and the DoT followed 590 ms later.
      if (release !== undefined) paramAtMs = release;
      else {
        const spentTip = (caster.auraEvents ?? []).some(
          (a) =>
            a.spellId === "370553" &&
            a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
            a.logLine.timestamp === at &&
            a.srcUnitId === caster.id &&
            a.destUnitId === caster.id,
        );
        if (spentTip) paramAtMs = at;
        if (castParamPartsAt(caster, row.spellId, paramAtMs) === null)
          return undefined;
      }
    }
    const base = buffFullDurationForCaster(
      row.spellId!,
      caster,
      row.logLine.timestamp,
      {
        pressed: true,
        onUnitId: unit.id,
        onUnitAuras: unit.auraEvents,
        paramAtMs,
        naturalRemovalMs:
          row.spellId === "403695" && cast.spellId !== undefined
            ? ordinaryAuraRemovalMs(
                unit,
                row,
                casterRows,
                cast.spellId,
                Math.min(nextPressMs ?? Infinity, roundEndAtMs),
              )
            : undefined,
      },
    );
    if (base === undefined || base < PRESS_LINE_MIN_DURATION_S) continue;
    // a window the press's effect took over from: the effect's row is the
    // press's (`pressEffectHandoffRow`)
    const handoff =
      cast.spellId !== undefined
        ? pressEffectHandoffRow(
            caster,
            unit,
            cast.spellId,
            row,
            base,
            Math.min(nextPressMs ?? Infinity, roundEndAtMs + 1),
            allUnits,
            at,
            nextPressMs,
          )
        : undefined;
    if (handoff) {
      handedOff.add(handoff.row);
      candidates.splice(k, 1, handoff);
      k--;
      continue;
    }
    // what the game did to this application (GH #179, 2026-11-05): an
    // Oppressing Roar on the unit lengthens a control / slow / root it
    // covers by 30 % (the CC lines' own `ccFullDurationForApplication`
    // reading — Chimaeral Sting's slow 3.90–3.92 s ×4 under it, 2.98–3.02
    // s ×54 without; Flying Serpent Kick 5.21; Landslide 7.81), a Prismatic
    // Barrier up on it shortens a harmful Magic one by 15 % (GH #126, the
    // same reading — a debuff only: the barrier's own buff, or any other
    // Magic buff on its holder, keeps its length; codex 20-cat4A-01 #1), and
    // a Time Stop on the unit holds it for as long as it ran
    const lengthOf = (
      spellId: string,
      applied: ICombatUnit["auraEvents"][number],
      plain: number,
      untilMs: number,
    ) => {
      const harmful = applied.auraType === "DEBUFF";
      const canRoar = oppressingRoarLengthens(spellId);
      const landing = {
        roar: canRoar && oppressingRoarOnAt(unit, applied),
        prismaticBarrier:
          harmful && prismaticBarrierShortens(spellId) &&
          prismaticBarrierOnAtMs(unit, applied.logLine.timestamp),
        sanctuary: sanctuaryOnAt(unit, applied),
      };
      const category = SPELL_CATEGORIES[spellId]?.type;
      const control =
        canRoar || category === "cc" || category === "roots" ||
        category === "interrupts" || category === "disarms";
      const recipient =
        harmful && control && applied.destUnitId === unit.id ? unit : undefined;
      const previous = plain * ccApplicationDurationMultiplier(spellId, landing);
      const adjusted = recipient
        ? plain * ccApplicationDurationMultiplier(spellId, landing, recipient)
        : previous;
      // 一次施放只展示一个时长。山崩等同时命中多个玩家时，不能
      // 把首位受控者的减时写给整次施放。宠物不算另一名玩家。
      // Match the same press, including copies logged just before SUCCESS.
      const mixed = adjusted !== previous && pressAuraCandidates(
        caster, cast, allUnits, nextPressMs, new Set([spellId]),
        AURA_BEFORE_CAST_ROW_MAX_MS, "check-other-holders",
      ).some(({ unit: other, row: copy }) =>
        other.id !== unit.id && isEffectHolderUnit(other) &&
        copy.logLine.timestamp < untilMs &&
        (copy.destUnitId !== other.id || copy.auraType !== "DEBUFF" ||
          plain * ccApplicationDurationMultiplier(
            spellId, ccLandingStateAt(other, copy), other,
          ) !== adjusted),
      );
      const nominal = mixed ? previous : adjusted;
      const withTimeStop = (seconds: number) =>
        seconds + timeStopHeldSeconds(unit, applied.logLine.timestamp, seconds, applied, untilMs);
      const previousWithStop = withTimeStop(previous);
      return {
        previous: previousWithStop,
        nominal: nominal === previous ? previousWithStop : withTimeStop(nominal),
      };
    };
    // pipeline T40: an effect that is a series of auras, each applied when
    // the one before it ends (`PRESS_EFFECT_CHAIN_AURAS` — Chimaeral Sting's
    // three venoms, Aspect of the Cheetah's second phase), lasts the whole
    // series. Each follow-up at its own source's talented length (Aspect of
    // the Fox's +4 s on the second phase), under what sat on the unit as
    // ITS row landed — the two readings above, taken at that row (codex
    // 85-tk-G-T40-1 #2: 38f2679e, a Roar still up when Spider Venom landed
    // and gone before Viper, 3.9 + 3.9 + 3.0 s printed `lasts 9.9s`). A
    // follow-up the log does not show runs its plain length.
    // A Time Stop holds the phase it starts in, each observed phase read
    // on its own (codex 85-tk-G-T40-1b #1: one in Cheetah's second phase,
    // 3 + 9 + 5 s, printed `lasts 12s`).
    // strictly before the next press; a row AT the round's end is inside
    const untilMs = Math.min(nextPressMs ?? Infinity, roundEndAtMs + 1);
    const followUps = pressChainFollowUps(caster, unit, row, untilMs);
    const first = lengthOf(row.spellId!, row, base, untilMs);
    let len = first.nominal;
    let previousLen = first.previous;
    for (const f of followUps) {
      const plain =
        buffFullDurationForCaster(
          f.spellId,
          f.source,
          (f.applied ?? row).logLine.timestamp,
          {
            pressed: true,
            onUnitId: unit.id,
            onUnitAuras: unit.auraEvents,
          },
        ) ?? 0;
      if (!f.applied) {
        len += plain;
        previousLen += plain;
        continue;
      }
      const phase = lengthOf(f.spellId, f.applied, plain, untilMs);
      len += phase.nominal;
      previousLen += phase.previous;
    }
    // pipeline T397 (ruling A1): an aura whose presses each run their own
    // length (`PRESS_APPLICATIONS_OVERLAP`, Between the Eyes) stays up as
    // long as an earlier press of it still runs — each earlier press at its
    // own length from its own cast row, unless the aura ended on the unit
    // between that press and this one (a REMOVED the log does not re-state
    // within `AURA_REBROADCAST_GAP_MS`)
    if (PRESS_APPLICATIONS_OVERLAP.has(row.spellId!)) {
      const earlier = earlierPressesRunSeconds(caster, unit, cast, row, casterRows);
      len = Math.max(len, earlier);
      previousLen = Math.max(previousLen, earlier);
    }
    // be315629 r6: an energy-only SUCCESS leaves the finisher's points
    // unknown. Omit the 2 s placeholder, keeping an earlier priced stack.
    if (
      row.spellId === "315341" &&
      len === 2 &&
      castParamPartsAt(caster, row.spellId, paramAtMs) === null
    )
      return undefined;
    return {
      durationSeconds: len,
      ...(len === previousLen ? {} : { durationBeforeRecipientPassive: previousLen }),
      floor:
        buffDurationIsFloorForCaster(row.spellId!, caster) ||
        (cast.spellId === "374968" &&
          TIME_SPIRAL_PRESS_FLOOR_COPY_IDS.has(row.spellId!) &&
          buffDurationIsFloorForCaster("375234", caster)),
      unit,
      row,
      followUps,
    };
  }
  return undefined;
}

/** How long after `row` the caster's earlier presses of `cast`'s spell still
 * run on `unit` (`PRESS_APPLICATIONS_OVERLAP`): the latest of their ends,
 * each priced as its own line prices it, read from `row`; 0 with none.
 * A press whose run the log closed before `row` (a REMOVED of the aura on
 * the unit that no APPLIED re-states, `restatedRemovalReading`) runs no
 * longer. */
function earlierPressesRunSeconds(
  caster: ICombatUnit,
  unit: ICombatUnit,
  cast: { spellId?: string; logLine: { timestamp: number } },
  row: ICombatUnit["auraEvents"][number],
  casterRows: ICombatUnit["spellCastEvents"],
): number {
  const from = row.logLine.timestamp;
  const at = cast.logLine.timestamp;
  const auraRows = (unit.auraEvents ?? []).filter(
    (a) => a.spellId === row.spellId && a.srcUnitId === caster.id,
  );
  let best = 0;
  for (const c of casterRows) {
    const t = c.logLine.timestamp;
    if (
      c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      c.spellId !== cast.spellId ||
      t >= at
    )
      continue;
    const len = buffFullDurationForCaster(row.spellId!, caster, t, {
      pressed: true,
      onUnitId: unit.id,
      onUnitAuras: unit.auraEvents,
      paramAtMs: t,
    });
    if (len === undefined) continue;
    const end = t + len * 1000;
    if (end <= from) continue;
    // the aura ended on the unit between that press and this row: a
    // REMOVED the gate reads as an end too (`restatedRemovalReading` —
    // a re-statement, a later press's or the same aura's, is none)
    const closed = auraRows.some(
      (a, k) =>
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
        a.logLine.timestamp > t &&
        a.logLine.timestamp < from &&
        restatedRemovalReading(auraRows, k, casterRows, cast.spellId ?? "") ===
          "end",
    );
    if (closed) continue;
    best = Math.max(best, (end - from) / 1000);
  }
  return best;
}

/** Does the unit hold a talent that changes this spell's cooldown by a rule
 * the model cannot price (`UNPRICED_COOLDOWN_TALENTS`)? */
export function holdsUnpricedCooldownTalent(
  unit: ICombatUnit,
  spellId: string,
): boolean {
  const row =
    UNPRICED_COOLDOWN_TALENTS[spellId] ??
    UNPRICED_COOLDOWN_TALENTS[canonicalSpellId(spellId)];
  if (!row) return false;
  const { talentedSpellIds, pvpTalentIds } = playerTalentIdSets(unit);
  return (
    pvpTalentIds.has(row.talentSpellId) ||
    !!talentedSpellIds?.has(row.talentSpellId)
  );
}

/** How near a logged press row of the same button (its id or its name) makes
 * a hidden reading that press's own aura, not a second, unseen press. */
export const UNSEEN_PRESS_ROW_NEAR_MS = 3000;

/** The room before a round's start in which a press can still be this
 * round's (the gates' countdown): an unseen press whose aura could have
 * gone up earlier than this is not dated to the round. */
export const UNSEEN_PRESS_PREP_MS = 60_000;

/** A racial whose press is a control (`RACIAL_ABILITIES` kind `cc` that
 * `printsAsControlPress` takes): Bull Rush, War Stomp, Haymaker, Quaking
 * Palm (pipeline T492). */
export function isRacialControlPress(spellId: string): boolean {
  return (
    RACIAL_ABILITIES[spellId]?.kind === "cc" && printsAsControlPress(spellId)
  );
}

/**
 * Pipeline T492 (GH #258 A10, user ruling R127 2026-12-02 「全按控制技处理」):
 * a control press on no roster — a racial stun (Bull Rush, War Stomp,
 * Haymaker, Quaking Palm) — is filed as a control. Our side: a `[YOU] [CC]`
 * / `[TEAM] [CC]` cast line with the control lines' target, DR and miss
 * tags, `[hit no enemy player]` included; fe1efd0b 1:13 read `[YOU] [PRESS]
 * Bull Rush (lasts 1.5s, 120s cd, back 3:13)` for a stun that landed on pets
 * only, where Blinding Sleet prints `[YOU] [CC]   Blinding Sleet [hit no
 * enemy player]`. The enemy's: no line of its own, as an enemy class
 * control's press has none (its landing is the `[CC ON TEAM]` line).
 *
 * Racials only (`isRacialControlPress`), the ruling's subject. The other
 * control presses `[PRESS]` holds are class buttons on no roster — an enemy's
 * Strangulate / Silence / Hex / Imprison, Ring of Fire — and keep their
 * `[PRESS]` line (Silence and the Hex variants are the user's own picks,
 * `PRESS_LINE_WHITELIST_IDS`): 605 155 | 1215 81 such lines (wsl2 scan
 * T492-2), not ruled here.
 *
 * `unitId`'s off-roster control presses as cooldown entries for the cast
 * line emitters — each the unit's own entry (`unitCooldownEntry`) cut to the
 * presses the `[PRESS]` producer holds. One predicate, `isRacialControlPress`
 * (set on the press as `controlEntry`), for the two emitters, `[PRESS]`'s
 * own drop (`offKitControlPressHasNoPressLine`), CC USE's count and scan5/t492.
 */
export function offKitControlCooldowns(
  presses: readonly IOffListPress[],
  unitId: string,
): IMajorCooldownInfo[] {
  const byId = new Map<
    string,
    {
      entry: IMajorCooldownInfo;
      presses: Array<{ t: number; targetName?: string }>;
    }
  >();
  for (const p of presses) {
    if (p.unit.id !== unitId || !p.controlEntry) continue;
    const row = byId.get(p.spellId) ?? { entry: p.controlEntry, presses: [] };
    row.presses.push({ t: p.timeSeconds, targetName: p.controlTargetName });
    byId.set(p.spellId, row);
  }
  return [...byId.values()]
    .map(({ entry, presses: own }) => ({
      ...entry,
      offRosterControl: true as const,
      casts: entry.casts.flatMap((k) => {
        if (k.unreleased) return [];
        const press = own.find((x) => Math.abs(k.timeSeconds - x.t) < 0.05);
        if (!press) return [];
        return [
          press.targetName && !k.targetName
            ? { ...k, targetName: press.targetName }
            : k,
        ];
      }),
    }))
    .filter((entry) => entry.casts.length > 0);
}

/** T492: a racial control press prints no `[PRESS]` line. An enemy's has no
 * line of its own; a friendly one's is its `[CC]` cast line, and a row the
 * cooldown entry does not take for a press (a second SUCCESS row of one
 * press — codex 85-tk-L8-T492-1 #4) is no press to print either. */
export function offKitControlPressHasNoPressLine(
  press: Pick<IOffListPress, "controlEntry">,
): boolean {
  return press.controlEntry !== undefined;
}

/** A press no other family's line owns: what the extraction below takes. */
const isLineOwnPress = (
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  id: string,
): boolean =>
  isOffListPressId(id) || isLedgerDroppedRosterPress(unit, combat, id);

/** Does a press of `id` by this unit get a `[PRESS]` line, where nothing else
 * states it: an extracted press that is no racial control
 * (`offKitControlPressHasNoPressLine`). */
export const printsPressLine = (
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  id: string,
): boolean => isLineOwnPress(unit, combat, id) && !isRacialControlPress(id);

/** The round's off-list presses of every player, in time order. */
export function extractOffListPresses(
  players: readonly ICombatUnit[],
  combat: AtomicArenaCombat,
  roundEndAtMs: number,
): IOffListPress[] {
  const out: IOffListPress[] = [];
  const allUnits = Object.values(combat.units) as ICombatUnit[];
  for (const unit of players) {
    const rows = unit.spellCastEvents ?? [];
    for (const c of rows) {
      if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !c.spellId)
        continue;
      const at = c.logLine.timestamp;
      if (at < combat.startTime || at > roundEndAtMs) continue;
      if (
        !isLineOwnPress(unit, combat, c.spellId) ||
        isNoPressRow(c, rows)
      )
        continue;
      // Stasis replaying a stored spell: its copy, not a press (the ledger's
      // own reading, `isStasisReplayCast`)
      if (isStasisReplayCast(unit, c.spellId, at, c.logLine.lineIndex))
        continue;
      // nor is a row echoing a Time Spiral free press (`timeSpiralEchoMs`),
      // asked under the button the table keys (`canonicalSpellId`: a Heroic
      // Leap logged as 52174 is the 6544 button — codex 85-tk-L7-T375-1 #11)
      if (
        timeSpiralEchoMs(
          unit,
          canonicalSpellId(c.spellId),
          rows
            .filter(
              (r) =>
                r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
                r.spellId === c.spellId,
            )
            .map((r) => r.logLine.timestamp),
        ).includes(at)
      )
        continue;
      // a hold never released fired nothing (GH #183): no press to state —
      // read off the row itself (`unreleasedHoldMs`, the scan5 gate's own
      // pairing), not off the ledger, whose dedup may have kept another row
      if (unreleasedHoldMs(unit, c.spellId, [at]).length) continue;
      const entry = unitCooldownEntry(unit, combat, c.spellId);
      if (!entry) continue;
      // a Time Spiral free press logged at its landing (Heroic Leap) is
      // stated at its press, the aura's REMOVED — the instant the ledger
      // keeps for it (`timeSpiralPressInstantMs`, pipeline T510)
      const button = canonicalSpellId(c.spellId);
      const pressAt =
        timeSpiralPressInstantMs(
          unit,
          button,
          rows
            .filter(
              (r) =>
                r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
                canonicalSpellId(String(r.spellId)) === button,
            )
            .map((r) => r.logLine.timestamp),
          at,
        ) ?? at;
      const t = (pressAt - combat.startTime) / 1000;
      const dur = pressDuration(unit, c, allUnits, rows, roundEndAtMs);
      const cut = dur
        ? pressEffectCutShort(dur, unit, c, allUnits, rows, roundEndAtMs)
        : undefined;
      // Wraith Walk may end well ahead of its nominal duration. Price the
      // witnessed span only for the press's own self-applied instance.
      const wraithWalk = c.spellId === "212552";
      const wraithStart = dur?.row.logLine.timestamp;
      const wraithEnd =
        wraithWalk &&
        dur?.row.spellId === c.spellId &&
        dur.unit.id === unit.id &&
        wraithStart !== undefined &&
        !isResyncBatchAt(unit, wraithStart)
          ? ordinaryAuraRemovalMs(
              unit,
              dur.row,
              rows,
              c.spellId,
              Math.min(
                roundEndAtMs + 1,
                rows.find(
                  (r) =>
                    r.spellId === c.spellId &&
                    r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
                    r.logLine.timestamp > at,
                )?.logLine.timestamp ?? Infinity,
              ),
            )
          : undefined;
      const wraithObserved =
        wraithStart !== undefined &&
        wraithEnd !== undefined &&
        wraithEnd > wraithStart
          ? (wraithEnd - wraithStart) / 1000
          : undefined;
      const witnessed = cut && dur && !isResyncBatchAt(dur.unit, dur.row.logLine.timestamp)
        ? (cut.atMs - dur.row.logLine.timestamp) / 1000 : undefined;
      const durationSeconds = witnessed ?? (wraithWalk
        ? wraithObserved ??
          buffFullDurationForCaster(c.spellId, unit, at, { pressed: true })
        : dur?.durationSeconds);
      out.push({
        unit,
        spellId: c.spellId,
        timeSeconds: t,
        // the press's own when it has one (Cycle of Hatred's stacks, GH
        // #183 codex review: `Eye Beam (30s cd, back 1:20)` at 4 stacks)
        // (a cut hold in the same 50 ms is not this press: codex round 5)
        cooldownSeconds:
          entry.casts.find(
            (k) => !k.unreleased && Math.abs(k.timeSeconds - t) < 0.05,
          )?.baseCooldownSeconds ??
          // T369: the spell's stated cooldown, not the rating-hasted one
          // the return reads (the line says it shortens with haste)
          entry.unhastedCooldownSeconds ??
          entry.cooldownSeconds,
        charges: entry.charges ?? 1,
        readyAgainAtSeconds: pressBackSeconds(unit, combat, entry, t),
        ...(isRacialControlPress(c.spellId)
          ? {
              controlEntry: entry,
              ...(c.destUnitName && c.destUnitName !== "nil"
                ? { controlTargetName: c.destUnitName }
                : {}),
            }
          : {}),
        // An opening Sprint success can have a latest time rather than
        // an exact time. Keep its press line, without stating a return.
        ...(holdsUnpricedCooldownTalent(unit, c.spellId) ||
        (c.spellId === "2983" &&
          entry.casts.some(
            (k) =>
              k.timedAtLatest &&
              !k.unreleased &&
              Math.abs(k.timeSeconds - t) < 1e-6,
          ))
          ? { cooldownUnpriced: true as const }
          : {}),
        ...(entry.casts.some(
          (k) =>
            k.freeRecast && !k.unreleased && Math.abs(k.timeSeconds - t) < 0.05,
        )
          ? { free: true as const }
          : {}),
        ...(c.spellId === GLADIATOR_BADGE_SPELL_ID &&
        equippedBadgeCount(unit) >= 2
          ? { equipped: equippedBadgeCount(unit) }
          : {}),
        ...(durationSeconds === undefined
          ? {}
          : {
              durationSeconds,
              ...(wraithWalk || witnessed !== undefined
                ? {
                    durationBasis: witnessed === undefined && wraithObserved === undefined
                      ? "nominal" as const
                      : "observed" as const,
                  }
                : {}),
            }),
        ...(dur
          ? {
              ...(dur.floor && !wraithWalk ? { durationIsFloor: true as const } : {}),
              durationAura: {
                unitId: dur.unit.id,
                spellId: dur.row.spellId!,
                atMs: dur.row.logLine.timestamp,
              },
              ...(cut
                ? {
                    cutShort: {
                      cause: cut.cause,
                      atSeconds: (cut.atMs - combat.startTime) / 1000,
                    },
                  }
                : {}),
            }
          : {}),
      });
    }
    // fact11 D42 (ea47f4c6 r0 0:35): a press that logs only its own aura
    // (`NO_CAST_LOG_PRESS_IDS` — Rain from Above, DB2 NO_CAST_LOG; never a
    // proc-capable key): the ledger's aura-read presses, those no logged row
    // of the button backs
    for (const id of NO_CAST_LOG_PRESS_IDS) {
      if (!isOffListPressId(id)) continue;
      const entry = unitCooldownEntry(unit, combat, id);
      if (!entry) continue;
      for (const k of entry.casts) {
        if (k.unreleased) continue;
        const at = combat.startTime + k.timeSeconds * 1000;
        if (at > roundEndAtMs) continue;
        if (
          rows.some(
            (r) =>
              r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
              r.spellId === id &&
              Math.abs(r.logLine.timestamp - at) <=
                SAVE_CAST_AURA_PAIR_S * 1000,
          )
        )
          continue;
        out.push({
          unit,
          spellId: id,
          timeSeconds: k.timeSeconds,
          cooldownSeconds:
            k.baseCooldownSeconds ??
            entry.unhastedCooldownSeconds ??
            entry.cooldownSeconds,
          charges: entry.charges ?? 1,
          readyAgainAtSeconds: pressBackSeconds(unit, combat, entry, k.timeSeconds),
        });
      }
    }
    // Pipeline T483 (GH #258 A8, ea690690 r0: a rogue's Sprint pressed in
    // Stealth, its aura first seen in the batch at 0:06.6): a press made
    // while the unit was unseen writes no cast row; the ledger, `[ENEMY CD]`
    // and `[ENEMY DEF]` already read it (`hiddenPressMs`). The ledger's own
    // undated presses of the ids this line prints, each one a hidden press
    // of the round, with no logged row of the button's name beside it.
    const ledgerDropped = new Map<string, boolean>();
    const mine = (id: string): boolean => {
      if (isOffListPressId(id)) return true;
      if (!ledgerDropped.has(id))
        ledgerDropped.set(id, isLedgerDroppedRosterPress(unit, combat, id));
      return ledgerDropped.get(id)!;
    };
    for (const id of hiddenPressCandidates(unit, mine)) {
      if (NO_CAST_LOG_PRESS_IDS.has(id)) continue;
      const hidden = hiddenPressMs(unit, id, combat.startTime, roundEndAtMs);
      if (hidden.length === 0) continue;
      const entry = unitCooldownEntry(unit, combat, id);
      if (!entry) continue;
      const name = getEnglishSpellName(id, "");
      for (const at of hidden) {
        const t = (at - combat.startTime) / 1000;
        const k = entry.casts.find(
          (c) =>
            c.timedAtLatest &&
            !c.unreleased &&
            Math.abs(c.timeSeconds - t) < 0.05,
        );
        if (!k) continue;
        // how long the aura runs: the press was no earlier than that before
        // the batch
        const lifeMs = (buffFullDurationForCaster(id, unit, at) ?? 0) * 1000;
        // an aura long enough to have come into the round already up is
        // not dated to this round (codex 85-tk-L1-T483-1 #1, 869a16c0: a
        // ten-minute aura pressed in round 1, re-listed at the opening of
        // rounds 2 and 3)
        // …unless the log shows it coming OFF the unit inside that room: the
        // copy in the batch then went up after that (codex 85-tk-L1-T483-2,
        // 3f5210f3: removed at the death 35 s before the round)
        const lastOffMs = (unit.auraEvents ?? []).reduce(
          (m, a) =>
            a.spellId === id &&
            a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
            a.logLine.timestamp < at &&
            a.logLine.timestamp > m
              ? a.logLine.timestamp
              : m,
          Number.NEGATIVE_INFINITY,
        );
        if (
          lifeMs > 0 &&
          at - lifeMs < combat.startTime - UNSEEN_PRESS_PREP_MS &&
          lastOffMs < combat.startTime - UNSEEN_PRESS_PREP_MS
        )
          continue;
        // the batch re-lists a copy the log's rows show still up: no press
        // (the gate's reading, scan5/unseenPress `unseenPressStillUp` —
        // dac75479 r6: a Dream Breath heal-over-time listed again at 0:25)
        if (name !== "" && sameNamedSelfAurasUpAt(unit, name, at).length > 0)
          continue;
        // the press has its row: under another id of the button (Deep
        // Breath's aura 1236943 beside its cast 433874), or earlier while
        // the aura it put up can still be this one
        if (
          rows.some(
            (r) =>
              r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
              !!r.spellId &&
              r.logLine.timestamp <= at + UNSEEN_PRESS_ROW_NEAR_MS &&
              // (a row older than the aura's last REMOVED put up a copy
              // that ended — e7444643 r6: Thunder Focus Tea cast 24.98 s,
              // used up 31.65 s, up again 33.46 s)
              r.logLine.timestamp >=
                Math.max(
                  at - Math.max(UNSEEN_PRESS_ROW_NEAR_MS, lifeMs),
                  Math.min(lastOffMs, at - UNSEEN_PRESS_ROW_NEAR_MS),
                ) &&
              (r.spellId === id ||
                (name !== "" && getEnglishSpellName(r.spellId, "") === name)),
          )
        )
          continue;
        out.push({
          unit,
          spellId: id,
          timeSeconds: t,
          cooldownSeconds:
            k.baseCooldownSeconds ??
            entry.unhastedCooldownSeconds ??
            entry.cooldownSeconds,
          charges: entry.charges ?? 1,
          readyAgainAtSeconds: null,
          ...(holdsUnpricedCooldownTalent(unit, id)
            ? { cooldownUnpriced: true as const }
            : {}),
          unseen: true,
        });
      }
    }
  }
  return out.sort((a, b) => a.timeSeconds - b.timeSeconds);
}

/**
 * Pipeline T625 (GH #268 E2, user ruling R177: `[PRESS]` with "(hit
 * nobody)"): did this area-control press reach no unit at all — no aura of
 * its own ids (`castAndEffectIds`) applied or refreshed on any unit, no miss
 * row and no damage row of them, from the caster or a summon of its, inside
 * its landing window? The window is the area-control table's
 * (`aoeCcLandingWindowFor`, the friendly `[hit no enemy player]` tag's), else
 * the cast row −100 ms … +2.5 s; a control the table can not time (`null`)
 * is never called empty. Only an area control (`AOE_CC_SPELL_IDS`): an aimed
 * one reached its target whatever the log wrote.
 */
export function areaControlPressHitNobody(
  unit: ICombatUnit,
  cast: { spellId?: string; logLine: { timestamp: number } },
  allUnits: readonly ICombatUnit[],
): boolean {
  if (!cast.spellId) return false;
  const own = castAndEffectIds(cast.spellId);
  if (![...own].some((id) => AOE_CC_SPELL_IDS.has(id))) return false;
  const landing = aoeCcLandingWindowFor(
    cast.spellId,
    playerTalentIdSets(unit).pvpTalentIds,
  );
  if (landing === null) return false;
  const t0 = cast.logLine.timestamp;
  const inWindow = landing
    ? (ms: number) =>
        ms >= t0 + landing.fromS * 1000 - 100 && ms <= t0 + landing.toS * 1000
    : (ms: number) => ms >= t0 - 100 && ms <= t0 + 2500;
  const sources = new Set([
    unit.id,
    ...allUnits.filter((u) => u.ownerId === unit.id).map((u) => u.id),
  ]);
  const ownIn = (id: string | undefined, ms: number) =>
    id !== undefined && own.has(id) && inWindow(ms);
  for (const u of allUnits)
    if (
      (u.auraEvents ?? []).some(
        (x) =>
          sources.has(x.srcUnitId) &&
          (x.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
            x.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
          ownIn(x.spellId, x.timestamp),
      )
    )
      return false;
  for (const u of allUnits) {
    if (!sources.has(u.id)) continue;
    if ((u.missesOut ?? []).some((m) => ownIn(m.spellId, m.timestamp)))
      return false;
    if ((u.damageOut ?? []).some((d) => ownIn(d.spellId, d.timestamp)))
      return false;
  }
  return true;
}

/**
 * Pipeline T625 (GH #268 E2, ruling R177): the round's ENEMY presses of a
 * roster area control that hit nobody (`areaControlPressHitNobody`), as
 * `[PRESS]` presses carrying `hitNobody`. A roster press has no `[PRESS]`
 * line otherwise (`isRosterPressId`), and every control family reads
 * landings — 7792ca1a-r2's Blinding Sleet that reached no one was on no line.
 * Our side's are the `[CC]` cast line's `[hit no enemy player]`, so only the
 * enemy's are read here (`enemies`). Kept out of `extractOffListPresses`:
 * its other readers (the `[PRESS]` gates, CC USE) count only the presses no
 * roster names.
 */
export function extractHitNobodyControlPresses(
  enemies: readonly ICombatUnit[],
  combat: AtomicArenaCombat,
  roundEndAtMs: number,
): IOffListPress[] {
  const out: IOffListPress[] = [];
  const allUnits = Object.values(combat.units) as ICombatUnit[];
  for (const unit of enemies) {
    const rows = unit.spellCastEvents ?? [];
    for (const c of rows) {
      if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !c.spellId)
        continue;
      const at = c.logLine.timestamp;
      if (at < combat.startTime || at > roundEndAtMs) continue;
      if (!isRosterPressId(c.spellId) || !printsAsControlPress(c.spellId))
        continue;
      if (isNoPressRow(c, rows)) continue;
      if (!areaControlPressHitNobody(unit, c, allUnits)) continue;
      const entry = unitCooldownEntry(unit, combat, c.spellId);
      const t = (at - combat.startTime) / 1000;
      out.push({
        unit,
        spellId: c.spellId,
        timeSeconds: t,
        cooldownSeconds: entry
          ? (entry.casts.find(
              (k) => !k.unreleased && Math.abs(k.timeSeconds - t) < 0.05,
            )?.baseCooldownSeconds ??
            entry.unhastedCooldownSeconds ??
            entry.cooldownSeconds)
          : 0,
        charges: entry?.charges ?? 1,
        readyAgainAtSeconds: entry
          ? pressBackSeconds(unit, combat, entry, t)
          : null,
        ...(entry ? {} : { cooldownUnpriced: true as const }),
        hitNobody: true,
      });
    }
  }
  return out.sort((a, b) => a.timeSeconds - b.timeSeconds);
}
