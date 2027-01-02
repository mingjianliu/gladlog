/**
 * Talent effects on a cooldown that DB2 carries only as a dummy aura (server
 * script) and that the corpus shows the cooldown model missing — talent
 * impact audit 2026-09-26 (eval-private reports/talent-impact-audit-2026-09-26,
 * corpus-findings.md; all-ledger impossible-cast scan, new-season archive
 * every 10th file: 225,314 presses, 752 the model called impossible).
 *
 * Two shapes, both hand tables (registered in curatedIdRegistry), both keyed
 * by the TALENT so ownership is one lookup:
 *
 *  - FREE_RECAST_WINDOWS: after a press, the same spell can be pressed again
 *    within `windowS` ignoring its cooldown. The free press neither spends nor
 *    restarts the cooldown; while the window is open and unused the spell is
 *    available.
 *  - EVENT_COOLDOWN_REDUCTIONS: every successful cast of a trigger spell takes
 *    `seconds` off the remaining cooldown of the targets. The ready instant of
 *    a press is the fixed point R = press + cd − seconds × #triggers in
 *    (press, R); `remaining(t)` is monotone and reaches 0 exactly at R, so
 *    "available at t" ⇔ R ≤ t — no event after t can change the answer at t.
 *
 * Two more below, each with its own header: ON_INTERRUPT_COOLDOWN_REDUCTIONS
 * (the press's own cooldown, when it interrupts) and IDLE_COOLDOWN_CREDITS
 * (the time a spell sat ready comes off its next cooldown).
 */
import {
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  ALLY_DISPEL_MATCH_TOLERANCE_S,
  fatalEchoExpiryReapplications,
} from "../utils/auraRebroadcast";
import { buffFullDurationForCaster } from "../utils/buffDuration";
import { isFormReshiftCast } from "../utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "../utils/castRowLag";
import type { LogInstant } from "../utils/logEra";
import { logInstantOf } from "../utils/logEra";
import {
  type ILogDatedNumber,
  logDatedAt,
  logDatedNumberAt,
  PATCH_1215_ZONE_BAND_TAKES,
} from "../utils/logEra";
import { isResyncBatchAt } from "../utils/resyncBatch";
import { nonPlayerUnitKill } from "../utils/summonLife";
import { superchargedFinisherRows } from "../utils/superchargedPoints";
import { PATCH_1215_GOLIVE_EPOCH_MS } from "../utils/talents";
import { PRESS_REFRESH_PAIR_MS } from "./castEffectAuras";
import { SUPERCHARGED_FINISHERS } from "./castParamDurations";
import {
  type ISetBonusEventCredit,
  setBonusHeld,
  wearsSetBonus,
} from "./classSetBonuses";
import { RAMPAGING_BERSERKER_DISCOUNT } from "./furyAngerManagement";
import { isWeaponClassAttackRow } from "./spellDamageClass";
import { SUPPRESS_TARGET_PROCS_SPELL_IDS } from "./spellDamageClassGenerated";
import { spellEffectData } from "./spellEffectData";
import { spellSchoolMask } from "./spellSchools";
import { ccSpellIds } from "./spellTags";

export interface IFreeRecastWindow {
  /** the spell whose press opens the window */
  spellId: string;
  windowS: number;
  note: string;
  /** A self aura the game applies for the window (its DB2 duration is
   * `windowS`): when the log carries it, the window is that aura's life —
   * applied after the press lands, removed in the free press's own
   * millisecond or on expiry — rather than `windowS` from the press. */
  windowAuraId?: string;
  /** The loadout's `[a–Ns]` counts this window's free recast as the button
   * seen back (user ruling R182, 2026-12-08: Strafing Run's Deep Breath).
   * Only where ruled: the other windows keep their kit entry as it was. */
  kitCountsRecast?: true;
}

export const FREE_RECAST_WINDOWS: Readonly<Record<string, IFreeRecastWindow>> =
  {
    // Escape from Reality: "After you use Transcendence: Transfer, you can use
    // Transcendence: Transfer again within 10 sec, ignoring its cooldown."
    // DB2: dummy auras only (343249). Corpus: 83 presses of 119996 inside the
    // 45 s model, gaps 2.2–3.3 s; 91.6 % of monks take it.
    "394110": {
      spellId: "119996",
      windowS: 10,
      note: "Escape from Reality — Transcendence: Transfer again within 10 s",
    },
    // Save the Day (FT board item 1 follow-up, 2026-10-10): one more Leap of
    // Faith within 6 s of a press, ignoring its cooldown (the talent-coverage
    // join's tooltip row: "+1 free cast within 6s"). DB2: one dummy aura
    // (SpellEffect 1134708, aura 4, no mask — a server script).
    // Corpus, 605 new-season files, ranks from COMBATANT_INFO: 324 holder
    // rounds, 143 recast gaps, 39 inside the modelled cooldown and all of
    // them 2.0–6.0 s after the opener; 134 non-holder rounds, 21 gaps, 0
    // inside the cooldown. The press after a pair comes ≥ 64.9 s after the
    // OPENER on a 60 s cooldown — the cooldown stays anchored on it, this
    // table's shape. (Two holder gaps of 51 / 55 s stay unexplained.)
    // The row only exists on the ledger since Leap of Faith entered it for
    // every priest spec (`ENEMY_ONLY_SAVE_IDS`); before that these presses
    // were the healer gap-filler's and carried no cooldown.
    // The window is the self aura 458650 "Save the Day" (DB2 SpellMisc
    // DurationIndex 32 = 6000 ms; pipeline T361, GH #158): ef085806 r964
    // pressed 97.45 s, aura applied 2 ms later, second press 6.001 s after
    // the first and the aura's REMOVED 1 ms after that — 1 ms past a 6 s
    // window from the press. Holders 1 of 186 counted gaps impossible on the
    // 1215, non-holders 0 of 213 rounds.
    "440669": {
      spellId: "73325",
      windowS: 6,
      windowAuraId: "458650",
      note: "Save the Day — Leap of Faith again within 6 s",
    },
    // Strafing Run (fact8 class 1, D5–8, D28–29): "Deep Breath … can be cast
    // again within 18 sec of being used"; its buff 1266165 (18 s, DB2) reads
    // "Deep Breath can be cast for free". Scalecommander hero tree, so the
    // press is the override 433874 (OVERRIDE_VARIANTS_GENERATED) — no holder
    // press of 357210 in the wide sample. Corpus, 1-in-5 of the wide manifest:
    // 11 holder rounds, 56 presses all with a buff edge in the same ms, 27
    // free presses 1.71–9.19 s after the opener; a free press → next opener
    // gap as short as 39.45 s, so the cooldown stays on the opener, this
    // table's shape.
    // The window is the self aura 1266165 "Strafing Run" (pipeline T628,
    // ruling R182: read from the log, as Time Spiral's free presses are):
    // applied in the opener's millisecond and removed in the free press's
    // own (36139e8c: openers 26.1 / 73.3 / 125.0 s, free presses 15.8 /
    // 12.1 / 8.8 s later, each with the REMOVED 0–1 ms after its cast row).
    // The loadout counts the free recast (`kitCountsRecast`): `Deep Breath
    // [43–60s]` stood above those three returns.
    "1266151": {
      spellId: "433874",
      windowS: 18,
      windowAuraId: "1266165",
      kitCountsRecast: true,
      note: "Strafing Run — Deep Breath again within 18 s",
    },
    // Death's Arrival (Rogue, GH #176): "[Shadowstep][Grappling Hook] may be
    // used a second time within 3 sec (457333, DB2 3 s) with no cooldown, but
    // its total cooldown is increased by 5 sec" (aura 453, PvP multiplier 2:
    // the +10 s the model already prints, 55 s). Grappling Hook only — the
    // Shadowstep branch (Assassination) is a sub-45 s button. Corpus, 605
    // files: holders' gaps 0.87 / 1.03 / 1.18 / 2.09 / 2.20 / 3.09 s (6 of 19),
    // then 4.84 s on; 5 holder presses the model called impossible.
    // The window is the aura 457343 (DB2 3 s; GH #179 batch 3c): applied when
    // the hook lands, 0.55–0.84 s after the press (19/19 opener presses in the
    // 605 files); each of the 6 free presses has its REMOVED in its own
    // millisecond, logged right after the cast row; the 13 unused ones expire
    // 2.99–3.02 s after the APPLIED. Timed from the press, the 3.09 s gap
    // (2.43 s into the aura) fell outside the window.
    "454433": {
      spellId: "195457",
      windowS: 3,
      note: "Death's Arrival — Grappling Hook again within 3 s",
      windowAuraId: "457343",
    },
  };

export interface IEventCooldownReduction {
  /** spells whose remaining cooldown drops */
  targets: readonly string[];
  /** the unit's own successful casts that drop it */
  triggerCastIds: readonly string[];
  /** Fatal Echoes re-applies UA without a button press (GH #158). */
  triggerFatalEcho?: { auraId: string; seedId: string };
  /** A talent worded "each enemy hit by X": the unit's own damage rows of
   * these ids drop it too — one trigger per enemy hit (`eventTriggerTimesMs`). */
  triggerHitIds?: readonly string[];
  /** A trigger cast (`triggerCastIds`) logged in the millisecond of a press
   * of a target and BEFORE that press's row acts on the cooldown running
   * then, not on the one that press starts: the log's row order is the
   * order (T289, codex 85-tk-L8-T289-1b #1, a1cc7584 r2: Zenith, then
   * Rising Sun Kick four rows later, both 56.163 s — the kick read as back
   * the instant it was pressed). Opt-in per row: as a rule for every
   * trigger it is wrong (T240 1c #1, Grounding Totem). */
  triggerCastRowOrderInPressMs?: true;
  /** With `triggerHitIds`: at most this many hits of one use count (the
   * talent's "up to N sec" cap ÷ `seconds`). */
  maxHitsPerUse?: number;
  /** With `triggerHitIds`: several uses can land in ONE instant (Dragonrage
   * exhales Pyres at 3 enemies, each exploding on everyone near it), so a
   * second row on a unit inside the use window is that unit struck by
   * another use, not a re-logged hit: the k-th row on a unit belongs to the
   * k-th use, and each use credits each unit once and caps on its own
   * (`maxHitsPerUse`). This is the fewest credits the rows allow — the uses
   * are nested, so the cap bites as early as it can. */
  simultaneousUses?: boolean;
  /** A talent worded "when X fades": the unit's own SPELL_SUMMON rows of
   * these ids drop it, `summonFadeMs` after the summon (`eventTriggerTimesMs`). */
  triggerSummonIds?: readonly string[];
  /** With `triggerSummonIds`: how long the summon lives (its DB2 duration). */
  summonFadeMs?: number;
  /** With `triggerSummonIds`: the summoned creatures are read as fade
   * windows, not instants (`creatureFadeWindows`) — creature id (the GUID's
   * 6th field) → the longest it can live, in ms. Read both for creatures a
   * holder SPELL_SUMMON row names and for the ones the log ties to the
   * holder only through the owner field. A fade is credited at the window's
   * end; an owner-field-only creature's is dropped when a press of a
   * `targets` spell falls inside its window (`creatureFadeTimesMs`).
   * `summonFadeMs` is not read for such a row. */
  creatureLifeMs?: Readonly<Record<string, number>>;
  /** With `creatureLifeMs`: a talent that makes some creatures live longer —
   * its lives replace the row's for a holder (and, with the holder's talents
   * unknown, the longer one is read). */
  creatureLifeTalent?: {
    talentSpellId: string;
    lifeMs: Readonly<Record<string, number>>;
  };
  /** "Interrupting a spell with X": the unit's own SPELL_INTERRUPT rows of
   * these (interrupt-effect) ids. */
  triggerInterruptIds?: readonly string[];
  /** "When X is removed": an aura of these ids the unit applied ends —
   * SPELL_AURA_REMOVED or SPELL_AURA_REFRESH (a recast over a live one)
   * sourced by the unit, wherever it sits (the copy an enemy stole too). */
  triggerOwnAuraEndIds?: readonly string[];
  /** With `triggerOwnAuraEndIds`: an end the log pairs with a SPELL_DISPEL /
   * SPELL_STOLEN of that aura on the unit (`ALLY_DISPEL_MATCH_TOLERANCE_S`)
   * is no trigger, nor is the end of the copy the thief then holds — the
   * effect is on the aura running its course or being used on the unit, not
   * on its removal (Time Walk: "when you return"). */
  ownAuraEndNotTaken?: true;
  /** An observed early removal of this self aura needs its own return cast
   * or heal. Natural expiry and ends without a dated application still count. */
  ownAuraEndReturnEvidence?: { castId: string; healId: string };
  /** Credit only a logged end of an observed self-cast aura on the holder.
   * A matching self energize (value) proves an aura (key) in a resync batch. */
  ownAuraEndObservedSelf?: Readonly<Record<string, string>>;
  /** "Entering X": the unit's own buff of these ids applied on itself. */
  triggerSelfAuraAppliedIds?: readonly string[];
  /** "X critical strikes": one trigger per USE of the unit's own landed hits
   * of `hitIds` (`landedHitRows`: a damage row, or a hit a shield ate whole)
   * that holds a critical strike, at the use's first critical row. A use is
   * the rows inside `sameUseMs` of its first one (a kick and the extra hit
   * it triggers are one kick). A use whose rows of a `singleTargetOnlyIds`
   * id reached more than one unit is no trigger (`critHitUseTimesMs`,
   * pipeline T529). */
  triggerCritHitUses?: {
    hitIds: readonly string[];
    sameUseMs: number;
    singleTargetOnlyIds?: readonly string[];
  };
  /** "Your next X refreshes its own cooldown" (pipeline T526): the unit's
   * own buff `auraId` REMOVED on itself at most `withinMs` after its own
   * successful cast of `byCastIds` — the cast that spent it. A removal with
   * no such cast before it (the buff ran out) is no trigger, and the trigger
   * is the removal's instant: the same button pressed again right after it
   * is the press the refresh pays for, which `triggerAuraConsumed` — pairing
   * a cast on either side of the removal and dating the use at the nearest —
   * would read as the spender. */
  triggerSelfBuffSpentByCast?: {
    auraId: string;
    byCastIds: readonly string[];
    withinMs: number;
  };
  /** A proc the log shows only as the unit's own SPELL_ENERGIZE row of these
   * ids (Ace Up Your Sleeve 394120: the 4 combo points and the reset are one
   * effect, logged as the energize on the press's own millisecond). */
  triggerEnergizeIds?: readonly string[];
  /** "Being attacked": a direct hit, a miss or a debuff applied on the unit
   * by anyone else (arena has no friendly fire) — periodic ticks excluded —
   * at most one trigger per `internalCooldownMs`, none while the unit's own
   * `notWhileSelfAuraId` buff is up (`hostileTakenTriggers`). */
  triggerHostileTaken?: {
    internalCooldownMs: number;
    notWhileSelfAuraId?: string;
    /** "Taking direct Physical damage": only hits whose school lies inside
     * this mask (a swing is Physical; a spell row reads the hit's own
     * school, else its DB2 one), only ABSORB misses (a hit a shield ate
     * whole — a dodge or an immunity is no damage taken), and no debuff
     * applications */
    damageSchoolMask?: number;
    /** "Taking a melee or ranged attack" (a proc mask of taken melee /
     * ranged auto attack and melee- / ranged-class spell, no magic-class
     * bit): only weapon-class hits (`isWeaponClassAttackRow`: a swing, or a
     * spell row DB2 classes Melee or Ranged, whatever its school), only
     * ABSORB misses, and no debuff applications. With `damageSchoolMask`
     * too, a hit either one admits counts. */
    weaponClassAttacks?: true;
  };
  /** Bonuses on every give-back of this entry, added up: `pct` while the
   * unit's own `whileSelfAuraId` buff is up (Apotheosis +200 %), `pctPerRank`
   * per purchased rank of `talentId` (Light of the Naaru +10 %). */
  creditBonus?: {
    whileSelfAura?: { auraId: string; pct: number };
    perRank?: { talentId: string; pctPerRank: number };
  };
  /** A class set bonus that adds seconds to every give-back of this entry
   * for a unit wearing it (`wearsSetBonus`; Devastation 12.1 4pc on
   * Causality, GH #175 row 6). Not on a reset. */
  setBonus?: ISetBonusEventCredit;
  /** "Your Arcane abilities": the unit's own successful casts whose DB2
   * school mask (`spellSchoolMask`) shares a bit with this mask. */
  triggerCastSchoolMask?: number;
  /** "Each time X deals damage", for a channel: every periodic row of
   * `tickIds` — SPELL_PERIODIC_DAMAGE, or SPELL_PERIODIC_MISSED (a tick a
   * shield or an immunity ate) — on the TARGET of the unit's own cast of
   * `byCastIds` it belongs to, from that cast's millisecond up to the next
   * cast's (at most `windowMs`). A tick that also hits other units (Mass Disintegrate) is
   * one tick: their rows do not count. */
  triggerCastTargetTicks?: {
    byCastIds: readonly string[];
    tickIds: readonly string[];
    windowMs: number;
  };
  /** With `triggerHitIds`: every logged hit row is a trigger — separate
   * projectiles of one use, not "each enemy hit" (no one-credit-per-unit, no
   * cap). */
  hitsCountEachRow?: boolean;
  /** With `triggerHitIds`: "when it strikes at least N targets" — one
   * trigger per use, at the use's first hit, when the use hit this many
   * distinct units. */
  minHitsPerUse?: number;
  /** "Every N Rage you spend": each own successful cast gives back its
   * spent power ÷ `unitsPerSecond` (`powerSpendTriggers`). */
  triggerPowerSpend?: IPowerSpendTrigger;
  /** A baseline passive of these specs, owned without a talent (Restless
   * Blades, Outlaw). */
  ownedBySpecIds?: readonly string[];
  /** A class set bonus owns this row, not a talent: its key is the bonus
   * spell, and the holder is a unit wearing the bonus's pieces in its spec
   * (`setBonusHeld`, the set-bonus rows' one gate; Fury 12.0 4pc, T138). */
  ownedBySetBonus?: {
    itemSetId: string;
    pieces: number;
    specs: readonly string[];
  };
  /** The talent that owns this row when its key is not that talent's id —
   * one talent with give-backs to several spells (Serendipity: Smite →
   * Chastise, Flash Heal → Serenity, Prayer of Healing → Sanctify). The
   * holder check, the registry and the coverage doc read
   * `eventReductionOwner`. */
  talentSpellId?: string;
  /** The row applies only to a holder of this talent as well (Ultimate
   * Serenity moves Sanctify's give-backs to Serenity). */
  requiresTalentId?: string;
  /** The row does not apply to a holder of this talent. */
  unlessTalentId?: string;
  /** With `seconds: Infinity`: the trigger gives back ONE charge — the
   * recharge under way keeps its progress — not every charge (Apotheosis
   * with Miracle Worker: 「获得一次圣言术的使用次数」). On a one-charge spell
   * it is the reset it says without the talent. */
  oneCharge?: true;
  /** "Using Sudden Death": the unit's own buff of `auraIds` removed (or a
   * dose of it) within `withinMs` of its own cast of `byCastIds` — an
   * expiry or a cast without the removal is no use. With `perStackOfAuraId`
   * the use gives `seconds` × that buff's stacks before the paired cast
   * (none → 0). */
  triggerAuraConsumed?: {
    auraIds: readonly string[];
    byCastIds: readonly string[];
    withinMs: number;
    perStackOfAuraId?: string;
    /** "After gaining N stacks … your next X": the removed buff held at
     * least this many stacks just before — a buff below them running out
     * beside the cast consumed nothing. */
    minStacks?: number;
  };
  /** "Each stack of X shattered": one trigger per stack of the unit's own
   * `auraIds` on another unit lost — a REMOVED_DOSE's drop, a REMOVED's
   * whole count — in the millisecond of one of the unit's own hit rows of
   * `atOwnHitIds` on that unit (`ownAuraStacksLostTimesMs`). A loss with no
   * such hit (the aura running out) shattered nothing. */
  triggerOwnAuraStacksLost?: {
    auraIds: readonly string[];
    atOwnHitIds: readonly string[];
  };
  /** "X reduces the cooldown … for each unique target struck, up to N sec",
   * for a channel that pulses (Spinning Crane Kick): a use is the unit's own
   * cast of `byCastIds`, its rows the landed hits of `hitIds`
   * (`landedHitRows`) from the cast to the next cast of `byCastIds` or
   * `windowMs`. ONE trigger per use that shows all its `pulses` (hit
   * instants more than `CHANNEL_PULSE_GAP_MS` apart), at the last pulse:
   * `seconds` × the distinct units struck, at most `maxTargets` of them. A
   * channel the log shows fewer pulses of gives nothing (pipeline T530: the
   * corpus has no refused press that tells a cut channel's return apart).
   * `channelTargetTriggers`. */
  triggerChannelTargets?: {
    byCastIds: readonly string[];
    hitIds: readonly string[];
    pulses: number;
    windowMs: number;
    maxTargets: number;
  };
  /** "Mass Disintegrate … for each target struck": a use is the unit's own
   * cast of `byCastIds` that consumed `auraIds` within `withinMs` of it. One
   * trigger per distinct unit its rows of `hitIds` reached — damage, periodic
   * damage or a miss, from the cast to the next cast of `byCastIds` or
   * `windowMs`, at that unit's first row. */
  triggerBuffedUseTargets?: {
    auraIds: readonly string[];
    byCastIds: readonly string[];
    hitIds: readonly string[];
    withinMs: number;
    windowMs: number;
    landedOnly?: true;
    exceptSelfAuraId?: string;
    /** Require both Ice Lance spends, or omit that use from ordinary Glaciate. */
    thermalVoid?: "require" | "exclude";
    /** The double spend still applies on the 12.1.7 live rule for this talent. */
    thermalVoidVerifiedIn1217?: true;
    extraSecondsByTalent?: Readonly<Record<string, number>>;
    /** Confirm the same target's Shatter and exclude any real stack loss. */
    virtualShatter?: {
      hitIds: readonly string[];
      stackLoss: NonNullable<
        IEventCooldownReduction["triggerOwnAuraStacksLost"]
      >;
      requiredTalents: readonly string[];
    };
  };
  /** "Interrupting a spell with X", for a channel the game counts and the
   * log shows no interrupt row for: the unit's own cast of `castIds` on a
   * unit whose last cast before it, at most `withinMs` earlier, is one of
   * `channelIds`, with no SPELL_INTERRUPT row of the unit in that
   * millisecond (that one is `triggerInterruptIds`'), and no control put
   * on that unit since the channel began (a control ends the channel before
   * the kick does). Needs the round's other units (`eventTriggersFor`'s
   * `unitById`); without them it gives nothing. */
  triggerCastIntoChannel?: {
    castIds: readonly string[];
    channelIds: readonly string[];
    withinMs: number;
    /** how long after the cast its SPELL_INTERRUPT row may come: the kick
     * audit's `LANDED_PAIR_MS` (utils/enemyInterrupts, which imports this
     * module — the test pins the two equal) */
    interruptRowWithinMs: number;
  };
  /** The trigger cast's own aura rising on the unit with no SUCCESS row of
   * that id within `AURA_WITHOUT_CAST_ROW_MS` of it: the cast row the log
   * left out. Beside `triggerCastIds`, never instead of it. */
  triggerSelfAuraAppliedNoCastIds?: readonly string[];
  /** "X now applies <a stacking buff of the unit's own>", where the stack
   * it adds is what takes time off: the unit's own cast of `byCastIds`
   * whose own dose of `auraId` — a stack gained within
   * `PER_PRESS_OWN_DOSE_MS` of the cast — left the buff between
   * `minStacksAfter` and `maxStacksAfter` (`castDoseTriggerTimesMs`). A
   * cast that added no stack (the buff at its cap) is no trigger. */
  triggerCastDose?: {
    byCastIds: readonly string[];
    auraId: string;
    minStacksAfter: number;
    maxStacksAfter: number;
  };
  /** "For each enemy you X through / X applies <debuff> to": the unit's own
   * cast of `byCastIds` and the OTHER units its `auraId` then rises on — a
   * SPELL_AURA_APPLIED or SPELL_AURA_REFRESH the unit sourced, at most
   * `withinMs` after the cast and before the unit's next such cast. One
   * trigger per unit, at most `maxTargets` a cast, at the cast's
   * millisecond. A row a cast of `auraId` itself stands beside (the unit's
   * own SUCCESS of that id in the window) is that cast's, not this one's
   * (`castAppliedAuraTargetUses`). */
  triggerCastAppliedAuraTargets?: {
    byCastIds: readonly string[];
    auraId: string;
    withinMs: number;
    maxTargets: number;
  };
  /** What one trigger gives back. Not always one number, so no reader takes
   * it from here: `eventTriggersFor` hands every trigger out with its own
   * seconds (`eventReductionSecondsAt`). `Infinity` is a RESET: the spell is
   * back at the trigger (every charge of a charge spell). */
  seconds: number | IHolderSeconds;
  note: string;
}

export interface IPowerSpendTrigger {
  /** `CombatUnitPowerType` of the spend (Rage 1, Combo Points 4, Runic
   * Power 6) */
  powerType: number;
  /** cost units (the log's own: tenths for Rage and Runic Power, whole
   * Combo Points) per second given back, by holder spec */
  unitsPerSecond: { base: number; bySpec?: Readonly<Record<string, number>> };
  /** casts that do not count, for these specs ("on attacks": Ignore Pain) */
  exclude?: { castIds: readonly string[]; specIds: readonly string[] };
  /** The log states a cast's cost BEFORE the caster's reductions; the game
   * gives back what was spent. A reduction applies to `castIds`, while the
   * caster's `whileAuraId` buff is up and / or for a holder of `talentId`
   * (holder unknown → applied: the smaller give-back). */
  /** While one of the caster's own `whileAuraIds` buffs is up at the spend,
   * the give-back is `pct` % larger (DB2 aura 108 on the talent's own class
   * mask: Triple Threat / Jackpot +30 % on Restless Blades). */
  boosts?: ReadonlyArray<{
    whileAuraIds: readonly string[];
    pct: number;
    /** A talent that adds `pct` points to this bonus for its holder
     * (Dragon-Bone Dice 1259481: 「Bonuses to Restless Blades cooldown
     * reduction are 10% greater」 — DB2 aura 219, a FLAT label modifier on
     * the bonus effect (`talentInventory.ts`): 30 % → 40 %). */
    addWith?: { talentId: string; pct: number };
  }>;
  /** Supercharged combo points (Supercharger 470347, T136): a press of
   * `byCastIds` supercharges `pointsPerRank` combo points a purchased rank
   * (one rank when it cannot be read); each of the holder's next
   * finishers of `finisherIds` (a damaging one) consumes one and counts as
   * `extra` more points spent (+ `extraWith.extra` for a holder of that
   * talent). The log shows no aura of it: the press and the finisher rows
   * are the evidence. */
  /** A cast that counts as `extra` more points spent than its row states
   * (Coup de Grace 441776: 「functioning as if it had consumed $s3
   * additional combo points」). The cast is the evidence — only a holder of
   * the talent can make it. */
  extraSpends?: ReadonlyArray<{ castIds: readonly string[]; extra: number }>;
  supercharged?: {
    talentId: string;
    byCastIds: readonly string[];
    pointsPerRank: number;
    finisherIds: readonly string[];
    extra: number;
    extraWith?: { talentId: string; extra: number };
  };
  /** A finisher a proc made free logs no cost of `powerType`; the game
   * counts it as the maximum (Outlaw 12.1 4pc Fang Strike 1301405: 「your
   * next Dispatch … as if you spent the maximum combo points」, GH #198,
   * user ruling 2026-11-07 — Restless Blades too). A press of `castIds`
   * with the unit's own `consumedAuraId` removed within `withinMs` of it
   * spends the `powerType` maximum its nearest advanced reading states. */
  freeSpendAsMax?: {
    castIds: readonly string[];
    consumedAuraId: string;
    withinMs: number;
    set: string;
    durationMs: number;
  };
  /** the give-back may act on a button pressed up to
   * `SAME_INSTANT_CREDIT_MS` after the spending cast's row
   * (utils/sameInstantCredit.ts has the evidence) */
  landsOnPressAfter?: true;
  costReductions?: ReadonlyArray<{
    castIds: readonly string[];
    pct?: number;
    flatByRank?: { specId: string; amounts: readonly [number, ...number[]] };
    whileAuraId?: string;
    talentId?: string;
  }>;
}

/** Seconds the game changed on a date (`ILogDatedNumber`, utils/logEra.ts —
 * read through `logDatedNumberAt`). */
export type ILogDatedSeconds = ILogDatedNumber;

/** Seconds that are not the same for every holder: `bySpec` for a holder of
 * that spec (the unit's COMBATANT_INFO spec id), `base` for everyone else. */
export interface IHolderSeconds {
  base: number;
  bySpec: Readonly<Partial<Record<string, ILogDatedSeconds>>>;
}

/**
 * Storm Conduit's Restoration hotfix: 4 s → 2 s per cast (the entry below has
 * the evidence). The day is a community source's, the hour is not known, so
 * the instant is the start of that calendar day in UTC — the way 12.1
 * go-live is a `Date.UTC` instant (`PATCH_121_GOLIVE_EPOCH_MS`), and asked
 * the same way (`logIsFrom`, utils/logEra.ts, which also says how far a log
 * timestamp can be from the true instant). The holders' files that decide
 * the two values are dated 08-13 … 08-16 and 08-18 18:54 … 08-22 in their own
 * local time, and a log from the evening of 08-17 in the Americas already
 * reads 2 s here.
 *
 * The same instant dates the talent's other number, the interrupted-cast
 * lockout (`KICK_LOCKOUT_VICTIM_MODIFIERS`, utils/kickLockout.ts), and that
 * half places the change more exactly: the old lockout is still what the log
 * shows at 2026-08-18 18:56 in an Oceanic file (UTC+10, so 08:56 UTC), the
 * new one from 2026-08-19 04:37 UTC on. The true instant is therefore at
 * least nine hours after this one, and a log of 08-18 before the hotfix went
 * live reads the NEW numbers here — the longer lockout and the smaller
 * give-back, the side on which the model claims less. Not moved: the day is
 * the ruling's wording and the hour is still not known.
 */
export const STORM_CONDUIT_HOTFIX_EPOCH_MS = Date.UTC(2026, 7, 18, 0, 0, 0);

/** Every shaman totem is Nature school (DB2 SpellMisc.SchoolMask 8 for all
 * of these at 12.1.5.70391), so Storm Conduit's "Nature totems" is every
 * totem. Stone Bulwark 108270 and Mana Tide 16191 are Nature too but have
 * zero corpus casts (observedSpellIdsGenerated) — left out, a dead id only
 * looks authoritative (Curated-List Completeness Rule). */
export const SHAMAN_TOTEM_IDS = [
  "192058", // Capacitor Totem
  "108280", // Healing Tide Totem
  "98008", // Spirit Link Totem
  "204336", // Grounding Totem
  "8143", // Tremor Totem
  "2484", // Earthbind Totem
  "51485", // Earthgrab Totem
  "192077", // Wind Rush Totem
  "5394", // Healing Stream Totem
  "383013", // Poison Cleansing Totem
  "355580", // Static Field Totem
  "444995", // Surging Totem
  "1267068", // Stormstream Totem
] as const;

/** Devastation 12.1 4pc 1296640 (set 2058, spec 1467, 4 pieces; GH #175
 * row 6): 「Causality reduces the remaining cooldown of your empower spells
 * by an additional ${$s1/-1000}.1 sec each time the effect occurs」. Effects
 * 0 and 1 are aura 219 base −100 on SpellLabel 6673, a label only Causality
 * 375777 carries, misc 3 / 12 (its effect 0 / effect 1 points: the
 * Disintegrate and the Pyre give-back), × PvpMultiplier 0.5 = 0.05 s more
 * per trigger. */
const DEVASTATION_4PC_CAUSALITY: ISetBonusEventCredit = {
  bonusSpellId: "1296640",
  itemSetId: "2058",
  pieces: 4,
  specs: ["1467"],
  addSeconds: 0.05,
};

/** Brewmaster's "Brews" (pipeline T270): Celestial Brew, Celestial
 * Infusion, Purifying Brew, Fortifying Brew, Black Ox Brew — the set Keg
 * Smash / Tiger Palm / Blackout Combo reduce (no DB2 label of its own). */
export const BREWS = ["322507", "1241059", "119582", "115203", "115399"] as const;
/** Blackout Combo 228563's REMOVED by the Keg Smash it empowers sits in the
 * cast's own millisecond (0–1 ms, 125/125 in 41243fd2); wider would take a
 * buff that ran out beside the cast (codex 85-tk-L6-T270-1 #5). */
const BLACKOUT_COMBO_SPENT_MS = 5;

const FREEZING_SHATTER_STACK_LOSS = {
  auraIds: ["1221389"],
  atOwnHitIds: ["228598", "1246949"],
} as const;

const THERMAL_VOID_AURA_ID = "1247730";
export const THERMAL_FINGERS_TALENTS = ["1247729", "1247799", "1261082"] as const;
const THERMAL_FINGERS_SPEND_MS = 1;
// White Out's double-spend evidence stops at the 12.1.7 maintenance.
// Midnight UTC would drop the confirmed 194.992 s Orb re-press played
// during the prior Pacific evening (GH #158).
const PATCH_1217_MAINTENANCE_EPOCH_MS = Date.UTC(2026, 11, 1, 15);
const FINGERS_OF_FROST_ICE_LANCE = {
  auraIds: ["44544"],
  byCastIds: ["30455"],
  hitIds: ["228598"],
  landedOnly: true,
} as const;
const VIRTUAL_ICE_LANCE_SHATTER = {
  hitIds: ["1246949"],
  stackLoss: FREEZING_SHATTER_STACK_LOSS,
} as const;
const THERMAL_ICE_LANCE_SHATTER = {
  ...FINGERS_OF_FROST_ICE_LANCE,
  thermalVoid: "require",
  withinMs: THERMAL_FINGERS_SPEND_MS,
  windowMs: 800,
  virtualShatter: {
    ...VIRTUAL_ICE_LANCE_SHATTER,
    requiredTalents: THERMAL_FINGERS_TALENTS,
  },
} as const;

export const EVENT_COOLDOWN_REDUCTIONS: Readonly<
  Record<string, IEventCooldownReduction>
> = {
  // Vicious Agility (Slayer hero talent, 444777; pipeline T361, the T359
  // gap-closer residue): 「Heroic Leap reduces the cooldown of Charge by
  // $s1 sec and Charge reduces the cooldown of Heroic Leap by $s2 sec.」
  // DB2 12.1.5.70783 SpellEffect 444777 effects 0 / 1: aura 4 (a dummy, no
  // class mask — the tooltip names both spells) base 5 / 2, PvpMultiplier 1.
  // Heroic Leap logs its cast as 52174 (the cooldown row is 6544; 605 / 1215
  // SPELL_CAST_SUCCESS rows: 52174 689 / 612, 6544 0 / 0 — the trigger is
  // 52174 alone, so one leap is never credited twice, codex T361-1 #4). Corpus
  // (605 + 1215, cooldownRecastScan T359-2 records, sequential-recharge
  // replay, a press more than 0.5 s before a charge is back = impossible):
  // holders (444777 in COMBATANT_INFO) Charge 144 impossible of 566
  // unit-rounds → 31 with the give-backs; non-holders (the control) Charge
  // 6 of 239 → 6. The other half (Charge −2 s on Heroic Leap: Heroic Leap 44
  // of 244 → 12, control 12 → 12) targets Heroic Leap's ledger entry, 6544
  // since T359's 52174 → 6544 alias (`CAST_ID_ALIASES`); before it the 52174
  // entry had no cooldown row and a 6544 entry no cast (codex T361-1b #1,
  // d5f35ce9 r1). The gap reader asks that entry (`gapCloserStateAt`).
  "444777": {
    targets: ["100"],
    triggerCastIds: ["52174"],
    seconds: 5,
    note: "Vicious Agility — Heroic Leap −5 s on Charge",
  },
  "444777:leap": {
    talentSpellId: "444777",
    targets: ["6544"],
    triggerCastIds: ["100"],
    seconds: 2,
    note: "Vicious Agility — Charge −2 s on Heroic Leap",
  },
  // Storm Conduit (PvP, Elemental / Restoration): "Casting Lightning Bolt or
  // Chain Lightning reduces the cooldown of Astral Shift, Gust of Wind, Wind
  // Shear and your Nature totems by 1 sec." DB2 dummy 1000 ms. Corpus
  // (holders vs non-holders, shortest recast gap): Astral Shift 68.7 vs 90,
  // Healing Tide 77.9 vs 120, Spirit Link 132.6 vs 180, Capacitor 32.6 vs
  // 34.9; Lightning Lasso / Nature's Swiftness / Hex / Ascendance unchanged
  // (not named, not totems).
  //
  // RESTORATION holders get more than the tooltip's second, and the number
  // moved once — modelled BY THE DATE OF THE LOG (user ruling 2026-10-11):
  // 4 s per cast before 2026-08-18, 2 s from then on
  // (`STORM_CONDUIT_HOTFIX_EPOCH_MS`). Every other holder keeps DB2's 1 s.
  // FLAG (Game-Behaviour Rule — this is NOT three-way evidence, and stays
  // flagged in docs/talent-coverage-gaps.md §8):
  //  - DB2 has no leg for the seconds: a dummy effect of 1000 ms run by a
  //    server script, no class mask, no label, nothing per spec. What DB2
  //    does show is that the talent was changed then — its companion aura
  //    1223529 (interrupted-cast duration) went −65 → −40 between builds
  //    12.1.0.69382 and 69404.
  //  - The day and the two values are a community wiki's hotfix note
  //    (warcraft.wiki.gg/wiki/Storm_Conduit, read as a fetched summary, not
  //    the page itself): 2026-08-18, "Restoration 4 s → 2 s".
  //  - The corpus carries the numbers. 605 new-season files (fix-FT
  //    `n6_storm_conduit_fit.py` → `n6-stormConduit-fit-605.txt`): recast
  //    pairs of Healing Tide / Capacitor / Spirit Link / Astral Shift by
  //    holders, R = press + cd − s × #casts in (press, R), "early" = the
  //    next press more than 0.5 s before R. 11 files have recast pairs (78);
  //    in 9 of them (70 pairs) some pair is shorter than the unreduced
  //    cooldown, and the rest is about those. At 1 s: 28 early. Logs dated
  //    before 08-18 (4 files, 50 pairs): at 2 s 19 early, all in the two
  //    08-14 files, which need ≥ 3.56 / 4.26 s; at 4 s 1 early, by 2.4 s —
  //    unexplained. Logs dated 08-18 or later (5 files, 20 pairs): at 2 s 0
  //    early, the tightest file needs ≥ 1.95 s.
  //    The product's own predicate on five of those files
  //    (`ledgerImpossibleCastScan`, `cdAvailableAt` at each holder's recast
  //    of a target, 59 recasts): 27 pressed while the ledger said "not
  //    ready" at 1 s → 1 with the dated value; every other ledger entry in
  //    the same files 2 of 933 → 2 of 933.
  //
  // ELEMENTAL holders stay at DB2's 1 s — measured 2026-10-11 and too thin to
  // move (Game-Behaviour Rule 7: upward on corpus evidence only). The same
  // fit on every single-cooldown target, per spec and per side of the
  // cutover (fix-FT `scl_elemental_fit.ts` → `scl-elemental-fit-605.txt`):
  // the 605 files hold ONE Elemental holder — one player, three files of one
  // evening after the hotfix, 28 recast pairs, 5 of them shorter than the
  // unreduced cooldown. Four of the five fit 1 s, the press 0.4 – 1.4 s
  // after its ready instant. The fifth, a Gust of Wind 17.8 s after the last
  // on a 20 s cooldown with one Lightning Bolt in between, comes 1.2 s
  // before it: that one pair fits 2 s a cast — and equally 1 s a cast plus
  // 1 s for each of the two Lightning Bolt Overload hits that bolt made, a
  // second TRIGGER which Restoration's fit cannot speak to. No Elemental
  // holder before the hotfix. Control: 804 pairs of Elemental non-holders,
  // none shorter than the cooldown. Enhancement cannot take the talent (the
  // PvP talent pool; 0 of 113 unit-rounds in the corpus).
  // The same run on Restoration, all targets: before the cutover 281 pairs,
  // early at 2 s 52, at 4 s 3 (two Grounding Totem pairs of one file that
  // need 6.7 s a cast — some other source, not looked into — and the 2.4 s
  // Healing Tide one); since, 124 pairs, early at 1 s 2, at 2 s 0. Wind
  // Shear, Earthgrab, Grounding and Static Field are in those counts (Wind
  // Shear before: 32 pairs, early at 2 s 4, at 4 s 0).
  // Still not measured: Healing Stream / Stormstream Totem (charges, no
  // single cooldown to fit); a log older than 08-13 in the corpus — one
  // 07-27 Restoration match read outside it fits 4 s (29 pairs, early at 2 s
  // 5, at 4 s 0).
  "1217092": {
    targets: ["108271", "192063", "57994", ...SHAMAN_TOTEM_IDS],
    triggerCastIds: ["188196", "188443"],
    seconds: {
      base: 1,
      bySpec: {
        [CombatUnitSpec.Shaman_Restoration]: {
          cutoverEpochMs: STORM_CONDUIT_HOTFIX_EPOCH_MS,
          before: 4,
          since: 2,
        },
      },
    },
    note: "Storm Conduit — Lightning Bolt / Chain Lightning −1 s; Restoration −4 s before the 2026-08-18 hotfix, −2 s since (corpus + community date, FLAG)",
  },
  // Thunderlord (GH #220 P3), a single-rank Protection talent. DB2
  // 12.1.5.70391 effects 0 and 1 are script dummies (1500 ms and 3 targets,
  // both PvP multiplier 1); only the separate radius effect masks 1160.
  // Thunder Blast replaces Thunder Clap and uses the same per-use cap.
  "385840": {
    targets: ["1160"],
    triggerCastIds: [],
    triggerHitIds: ["6343", "435222"],
    maxHitsPerUse: 3,
    seconds: 1.5,
    note: "Thunderlord — Thunder Clap or Thunder Blast: Demoralizing Shout −1.5 s per landed target, up to three",
  },
  // Cull the Weak (fact8 class 6, D21 / D48): "Casting Unstable Affliction or
  // Seed of Corruption reduces the cooldown of Dark Harvest by 1.5 sec." DB2
  // 12.1.5.70575: 1259886 effect 0, aura 4 (a dummy, no mask), base 1500 ms,
  // PvpMultiplier 1. Corpus, every 4th file of the wide manifest, press gaps of
  // one unit in one round: 38 on holders, lowest 47.14 s, 13 below 59.5 s on
  // the bare 60; next press − (press + 60 − 1.5 × casts) lowest 0.0 / 0.1 /
  // 0.41 s, 0 of 38 below −0.5 s. 22 gaps on non-holders, lowest 59.98 s: the
  // talent is what splits them. No Seed cast fell inside a holder's gap in
  // that sample; Seed is the tooltip's half.
  // FLAG (T316, scan5/t316 cdResidual): 6 recasts on the 605 and 1 on the
  // 12.1.5 files come 0.8–1.5 s early, each one trigger short. No
  // mechanism found — the row is unchanged.
  // Re-checked (pipeline T377, GH #158 residue, on d6be4e375): the same
  // 6 | 1, residuals 0.73–1.48 s, every one under a single 1.5 s trigger; no
  // log stall inside any of the gaps; no other DB2 row reaches Dark Harvest
  // (class family 5 mask 0, its label rows are duration and damage, not
  // cooldown). Recorded unexplained (global2). Web lead (searched by spell /
  // talent name, 2026-11-30): an Icy Veins summary says spending Soul Shards
  // reduces Dark Harvest via Cull the Weak (page unreadable, 403;
  // warcraft.wiki.gg has no such sentence). DB2 SpellPower: the other shard
  // spender in these gaps is Soulburn (Haunt costs mana). Not supported: over
  // every holder gap (320 | 221) the residual floor does not drop with the
  // Soulburn count (2 → −1.49 s, 3 → +0.99 s), and 2 of the 6 early presses
  // have no Soulburn in the gap.
  "1259886": {
    targets: ["1257052"],
    triggerCastIds: ["1259790", "27243"],
    seconds: 1.5,
    note: "Cull the Weak — Unstable Affliction / Seed of Corruption −1.5 s",
  },
  // Fatal Echoes re-applies UA and triggers Cull the Weak, which supplies
  // the give-back (the PvP coefficient is the same as on its active casts).
  "1260229": {
    targets: ["1257052"],
    requiresTalentId: "1259886",
    triggerCastIds: [],
    triggerFatalEcho: { auraId: "1259790", seedId: "27243" },
    seconds: 1.5,
    note: "Cull the Weak — confirmed Fatal Echoes reapplication: Dark Harvest −1.5 s",
  },
  // Wingleader (fact8 class 1, D7 / D8 / D28 / D29): "Mass Disintegrate reduces
  // the remaining cooldown of Deep Breath by 1.0 sec for each target struck."
  // DB2 12.1.5.70391: SpellEffect 1135533 (aura 4, a dummy, no mask) base
  // 1000 ms; 1135534 base 1500 ms is the Breath of Eons half ("441206:eons"
  // below). Ranks from COMBATANT_INFO: every Strafing Run holder in the wide
  // manifest took it (57 distinct rounds, 106 opener pairs), so there is no
  // control group and none is required. R = opener
  // + 60 − #targets of its buffed Disintegrates: 0 of 106 next openers come
  // more than 0.5 s before R, the tightest 0.0 / 0.0 / 0.17 / 0.36 s after it.
  // Every other reading fails: 1 s per use 60 of 106, players only 30, a cap
  // of 3 targets per use 12. A miss counts (shields, immunities).
  // Fury 12.0 4pc 1264878 (set 1990, spec 72, 4 pieces — ItemSetSpell 7445;
  // T138): 「Rampage reduces the cooldown of Odyn's Fury by ${$s1/1000}.1
  // sec」 — effect 0 a dummy, base 2500 ms × PvpMultiplier 0.5 = 1.25 s per
  // Rampage press. Owned by the gear (`ownedBySetBonus`), still worn in
  // 12.1. Corpus, the 64 files of the 605 whose players wear a 12.0 set:
  // 4-piece wearers 2 of 11 Odyn's Fury re-presses impossible on the 45 s
  // model, 0 with the row; fewer pieces 0 of 6 either way.
  "1264878": {
    targets: ["385059"],
    triggerCastIds: ["184367"],
    seconds: 1.25,
    ownedBySetBonus: { itemSetId: "1990", pieces: 4, specs: ["72"] },
    note: "Fury 12.0 4pc — Rampage: Odyn's Fury −1.25 s",
  },
  // Havoc 12.1 4pc 1296612 (set 2056, spec 577; pipeline T264): 「Essence
  // Break now applies and benefits from the effects of Cycle of Hatred」 —
  // scripted, no cooldown row in DB2 (Cycle of Hatred 258887 is two dummies,
  // 2500 ms and 10 s; build 12.1.5.70391). Applying it while Eye Beam is on
  // cooldown takes its 2.5 s off the cooldown under way — the stack a press
  // of Eye Beam adds itself never does (`PER_PRESS_STACK_COOLDOWNS`: the
  // stacks BEFORE the press). Corpus, raw rows of the 285 12.1.5-manifest
  // logs, 481 Eye Beam recast pairs with no Metamorphosis between, every
  // Havoc a 4-piece holder; smallest gap by stacks before the press and
  // where the Essence Break dose inside the cooldown left the buff:
  //   0 before, dose to 2: 27.86 s (n 11; 30.0 with no dose, n 23)
  //   1 before, dose to 3: 25.17 s (n 30, 13 under 27.5; 30.03 with none, n 4)
  //   2 before, dose to 4: 25.05 s (n 22) against 25.01 with none (n 77)
  //   3 / 4 before (no dose possible): 22.47 (n 96) / 19.98 (n 218)
  // Rechecked for GH #226: SimC checks 1–3 stacks before the trigger, so
  // 3 → 4 also returns 2.5 s. In 004c79d3 r3, Eye Beam at 35.937 s was
  // followed by the dose to four at 57.947 s and a successful recast at
  // 60.153 s, before the old 25 s return. An unchanged count at the cap
  // still grants no credit.
  // A first application (0 → 1, an Essence Break before any Eye Beam: 1 in
  // the 285 logs, no Eye Beam on cooldown) is outside what was measured —
  // `minStacksAfter` 2.
  // Stacks before only: 18 of the 481 recasts impossible (gaps 25.2–29.4 s
  // against 27.5 / 30); with the row 0, the tightest 0.17 s after its
  // return, 41 presses repriced. Control: the 605 manifest (12.1.0, where
  // an Essence Break dose inside an Eye Beam cooldown occurs 3 times in 705
  // pairs) — 151 pairs at 1 stack before, floor 27.48 s; 0 repriced.
  "1296612": {
    targets: ["198013", "452497"],
    triggerCastIds: [],
    triggerCastDose: {
      byCastIds: ["258860"],
      auraId: "1214887",
      minStacksAfter: 2,
      maxStacksAfter: 4,
    },
    seconds: 2.5,
    ownedBySetBonus: { itemSetId: "2056", pieces: 4, specs: ["577"] },
    requiresTalentId: "258887",
    note: "Havoc 12.1 4pc — Essence Break's Cycle of Hatred stack (to 2–4): Eye Beam −2.5 s",
  },
  // The reciprocal 4pc effect (GH #217.3). In e7264a66 r3, Eye Beam's dose
  // to 3 brings Essence Break's return from 55.011 s to 52.511 s, before
  // the recast at 52.585 s. In 6e3bcedf r3, five clean cooldown refusals
  // at +31.442–32.281 s rule out credit for the dose that fills stack 4.
  "1296612:essence-break": {
    talentSpellId: "1296612",
    targets: ["258860"],
    triggerCastIds: [],
    triggerCastDose: {
      byCastIds: ["198013", "452497"],
      auraId: "1214887",
      minStacksAfter: 2,
      maxStacksAfter: 3,
    },
    seconds: 2.5,
    ownedBySetBonus: { itemSetId: "2056", pieces: 4, specs: ["577"] },
    requiresTalentId: "258887",
    note: "Havoc 12.1 4pc — Eye Beam's Cycle of Hatred stack (to 2 or 3): Essence Break −2.5 s",
  },
  // Slipstream (Scalecommander, 441257; T137): 「$?s403631[Breath of Eons]
  // [Deep Breath] resets a charge of Hover」 — a dummy; the press of the
  // breath is the trigger (357210, its Scalecommander override 433874, the
  // Augmentation 403631 and its override 442204). One charge back
  // (`oneCharge`), the running recharge kept. aad39190 r1: Hover 8.34 s,
  // Deep Breath 16.25 s, Hover 20.93 s and again 30.05 s on two charges of
  // 29.75 s — the third press had nothing in hand without the reset.
  "441257": {
    targets: ["358267"],
    triggerCastIds: ["357210", "433874", "403631", "442204"],
    seconds: Number.POSITIVE_INFINITY,
    oneCharge: true,
    note: "Slipstream — Deep Breath / Breath of Eons: one charge of Hover back",
  },
  "441206": {
    targets: ["433874"],
    triggerCastIds: [],
    triggerBuffedUseTargets: {
      auraIds: ["436336"], // Mass Disintegrate
      byCastIds: ["356995"], // Disintegrate
      hitIds: ["356995"],
      withinMs: 250,
      windowMs: 3600,
    },
    seconds: 1,
    note: "Wingleader — Deep Breath −1 s per target struck by a Mass Disintegrate",
  },
  // Wingleader's Augmentation half (fact10 D1 / D16): "Mass Eruption reduces
  // the remaining cooldown of Breath of Eons by 1.5 sec for each target
  // struck." DB2 12.1.5.70391: SpellEffect 1135534 (aura 4, a dummy, no
  // mask) base 1500 ms. The use is the unit's own Eruption that consumed
  // Mass Eruption; its hits are Eruption's and the extra targets' row.
  // Every Augmentation BoE holder in the corpus and the downloaded logs took
  // it (37 press pairs, 18 files; ranks from COMBATANT_INFO). R = press + 120
  // − 1.5 × #targets of its Mass Eruptions (Time Skip's rate window on the
  // clock): 0 of 37 next presses more than 0.5 s before R, the tightest
  // 0.55 / 1.46 / 1.70 s after it. 1 s per target fails 9, Eruption's own
  // row without 438653 fails 13, no reduction 33.
  "441206:eons": {
    talentSpellId: "441206",
    targets: ["403631"],
    triggerCastIds: [],
    triggerBuffedUseTargets: {
      auraIds: ["438588"], // Mass Eruption
      byCastIds: ["395160"], // Eruption
      hitIds: ["395160", "438653"],
      withinMs: 250,
      windowMs: 3600,
    },
    seconds: 1.5,
    note: "Wingleader — Breath of Eons −1.5 s per target struck by a Mass Eruption",
  },
  // Lethal Calibration (Survival, FT F20 2026-10-11): "Each enemy hit by
  // Wildfire Bomb reduces the cooldown of Boomstick by 2.0 sec, up to 10
  // sec." DB2 12.1.5.70391: SpellEffect 1272696 (aura 42, a server proc —
  // no trigger spell, no class mask) base 2000 ms, and 1285246 dummy 5 = the
  // cap in hits; the tooltip is `$s1/1000` and `$s1/1000*$s2`.
  // Corpus, 605 new-season files (ledgerImpossibleCastScan, talents from
  // COMBATANT_INFO): 4 holders, 32 Boomstick recast gaps, 19 under the
  // modelled 45 s (shortest 29.3 s) and all 10 "impossible" presses; 30
  // non-holders, 131 gaps, none under it (shortest 44.9 s). On three
  // holders' files (fix-FT `n6_event_fit.py`), R = press + 45 − 2 ×
  // #hits in (press, R): 0 of 31 recasts come before R, the tightest 0.0 /
  // 1.0 / 1.1 / 1.3 / 1.5 s after it; at 1 s per hit 9 come early, at 3 s
  // none lands within 2 s of R, and counting bomb CASTS fits no value.
  // A hit is a SPELL_DAMAGE row of the explosion (265157), or a SPELL_MISSED
  // one a shield soaked whole (ABSORB) — without those one recast is 2.0 s
  // early. IMMUNE misses are not counted (4 rows in the three files; none
  // decides a recast).
  "1262409": {
    targets: ["1261193"],
    triggerCastIds: [],
    triggerHitIds: ["265157"],
    maxHitsPerUse: 5,
    seconds: 2,
    note: "Lethal Calibration — each enemy hit by Wildfire Bomb −2 s (≤ 5 hits a bomb)",
  },
  // Cenarius' Guidance (Restoration, GH #154, 2026-10-20): "During
  // Incarnation: Tree of Life, you summon a Grove Guardian every 10 sec. The
  // cooldown of Incarnation: Tree of Life is reduced by 5.0 sec when Grove
  // Guardians fade." DB2 12.1.5.70391: 393381 dummy −5000 (no class mask, a
  // server script), 393418 the 10 s summon pulse; a Grove Guardian (102693)
  // lives 8 s in DB2. Every guardian counts — pressed, summoned by the
  // pulse, or by Reforestation's free Tree of Life. Its fade is read as a
  // window (pipeline T399, below), not summon + 8 s. 98 % of Restoration
  // Druids take it.
  // Corpus, 2,000 new-season files (every 3rd of the 08-28 manifest), 317
  // Tree of Life recast pairs (form re-shifts dropped): the bare 180 s holds
  // for few of them; 180 − 5 × (guardians summoned in the gap) − 15 ×
  // (holds Control of the Dream, below) holds for 307, the worst miss 9.1 s.
  // Ancient of Lore (473909) is the PvP talent that replaces Tree of Life
  // (PvpTalent 5739 OverridesSpellID 33891, the same class mask 0x10800),
  // and the script follows the slot (GH #179, 2026-11-03): 13 files, 59
  // recast pairs on its own 90 s, 35 come back early by up to 31 s; with
  // Guidance's 5 s per faded guardian and Control of the Dream's credit 2
  // are left, at 2.7 and 3.9 s — inside a guardian killed before its 8 s.
  // The Dryads count too (user ruling 2026-11-29, pipeline T378, GH #158 —
  // the T316 FLAG's 6 + 3 recasts): Keeper of the Grove's Sylvan Beckoning
  // 1264618 (creature 255261, 8 s) and Spirit of the Thicket 1264911
  // (creature 255363, 6 s), DB2 12.1.5.70783 SpellMisc durations, each
  // fade −5 s like a Grove Guardian's. Forensic replay (approximate; the
  // ledger numbers are the T378 scans): holders 9 of 181 unit-rounds
  // impossible → 1 when every owned Treant and Dryad counts, non-holders 0
  // of 269.
  // Fade windows (pipeline T399, GH #235, coordinator 2026-11-30). A guardian
  // outlives its DB2 life: its own SPELL_CAST_START / SUCCESS rows (alive
  // then) after its SPELL_SUMMON row reach 8.80 s on the 605 (1,140 of 5,803
  // past 8 s) and 8.99 s on the 1215, so summon + 8 s dated fades before the
  // game's. Durability of Nature 429227 (DB2: aura 218, label, duration
  // +20 % on 102693 only → 9.6 s) is the one DB2 mechanism, and the holder
  // split shows it: holders' p50 8.37 s, max 10.32 s (159), non-holders'
  // p50 7.34 s, max 8.80 s (5,803); the 1215 has no holder. The ~0.8 s past
  // either DB2 life has no DB2 mechanism (web search nominated only
  // Verdant Infusion, a dummy on HoTs). Lives patched upward to the corpus
  // max (Game-Behaviour Rule 7): Grove Guardian 9.0 s, 10.4 s with
  // Durability of Nature; Sylvan Beckoning's Dryad 9.2 s (DB2 8 s; 8.77 /
  // 9.12 s seen, Durability of Nature holders no longer); Spirit of the
  // Thicket's Dryad its DB2 6 s (5.2 s seen). The 1215's one 10.38 s
  // guardian is a log-stall flush (c964b67e: rows thin out after 50.3 s, 137
  // rows land at 53.0 s), not a longer life. A fade lies between the
  // creature's last own cast and spawn + life (or that cast, if later), and
  // is credited at the window's end — never before the game's fade, though
  // across a press it now lands on the new cooldown where summon + 8 s put
  // it 1 ms before the press (codex 85-claude-b-T399-2 #2: d86164f1 r3).
  // Creatures the log ties to the druid only through the owner field (no
  // SPELL_SUMMON row) are read the same way, their first row as the spawn,
  // and dropped when a Tree of Life / Ancient of Lore press falls inside
  // their window (user ruling 2026-11-30: only these; dropping every
  // straddling window turned 3 + 6 allowed presses on the 605 + 1215
  // impossible, see `creatureFadeTimesMs`). Ledger, holders' Tree of Life
  // presses the model calls impossible, 605 | 1215: T378 2 | 0, this 1 | 0.
  // On
  // tk/T378 the owner-field reading explains 1 of the 2 holder presses left
  // impossible on the 605 (dc0afedc r1143: a Treant first seen 2.7 s before
  // the press); 4cd262af r483 stays 3.8 s short with no such creature,
  // unexplained.
  "393371": {
    targets: ["33891", "473909"],
    triggerCastIds: [],
    triggerSummonIds: ["102693", "1264618", "1264911"],
    // Grove Guardian 54983, Sylvan Beckoning's Dryad 255261, Spirit of the
    // Thicket's Dryad 255363 (each summoned only by its own spell: 150 files
    // of the 605, 1,229 / 181 / 67 SPELL_SUMMON rows); lives above
    creatureLifeMs: { "54983": 9000, "255261": 9200, "255363": 6000 },
    creatureLifeTalent: {
      talentSpellId: "429227",
      lifeMs: { "54983": 10_400 },
    },
    seconds: 5,
    note: "Cenarius' Guidance — Incarnation: Tree of Life −5 s as each Grove Guardian or Dryad fades",
  },
  // Cooldown mastery round, 2026-10-20 (eval-private runs/cd-mastery-2026-10-20
  // research/*.md — DB2 12.1.5.70391, the 2,240-file ledger scan, raw-log
  // replays). Every row below is a dummy (server script) in DB2: the value
  // is the tooltip's, the trigger the log's.
  //
  // Offering from Beyond (Farseer, Elemental): "When an Ancestor is called,
  // they reduce the cooldown of Stormkeeper by 3 sec" — dummy −3 000 on the
  // Elemental branch (`$?a137040`; Restoration's −2 s is Riptide's, not
  // Stormkeeper's). Each Ancestor is the shaman's SPELL_SUMMON 445624.
  // Holders 706 of 927 Stormkeeper recasts under the 60 s model, non-holders
  // 0 of 79; replay (2 files, 233 summons): 30 impossible → 0 at 3 s, 12 at 2.
  "443451": {
    targets: ["191634"],
    triggerCastIds: [],
    triggerSummonIds: ["445624"],
    seconds: 3,
    note: "Offering from Beyond — Stormkeeper −3 s per Ancestor called",
  },
  // Savage Momentum (PvP, Feral): "Interrupting a spell with Skull Bash
  // reduces the remaining cooldown of Tiger's Fury, Survival Instincts and
  // Dash by 10 sec" — dummy 10. The interrupt row is SPELL_INTERRUPT 93985
  // (not the cast id 106839). Survival Instincts: holders 4 of 6 recasts
  // under the model, non-holders 0 of 13; replay 1 → 0.
  //
  // Pipeline T241: a Skull Bash into a Discipline Penance counts as well,
  // though the log has no SPELL_INTERRUPT row for it (and the priest is not
  // locked: 2d4d9d9d r309, Penance 19:37:05.307, Skull Bash 06.311, Power
  // Word: Radiance 06.520). The 285 files dated 12.1.5, holders' Tiger's
  // Fury pairs under 29.5 s: 35 with an interrupt row between, 14 without —
  // every one of the 14 a Skull Bash 0.5–1.4 s after its target's Penance
  // 47540 (gaps 20.2–28.7 s), none on anything else. Penance channels 2 s
  // (DB2), the window here; on the 605 (all 12.1.0) Tiger's Fury has no
  // model-impossible re-press.
  "205673": {
    targets: ["61336", "5217", "1850"],
    triggerCastIds: [],
    triggerInterruptIds: ["93985"],
    triggerCastIntoChannel: {
      castIds: ["93985"],
      channelIds: ["47540"],
      withinMs: 2000,
      interruptRowWithinMs: 1000,
    },
    seconds: 10,
    note: "Savage Momentum — Skull Bash interrupt: Tiger's Fury / Survival Instincts / Dash −10 s",
  },
  // Energy Transfer (Monk): "Successfully interrupting an enemy reduces the
  // cooldown of Paralysis and Roll by 5 sec" — dummy −5 000. Windwalker
  // holders 27 of 303 Paralysis recasts under the 30 s model (the 13
  // impossible ones 24.4–27.2 s: one interrupt each), non-holders 0 of 1,121.
  "450631": {
    targets: ["115078", "109132"],
    triggerCastIds: [],
    triggerInterruptIds: ["116705"],
    seconds: 5,
    note: "Energy Transfer — Spear Hand Strike interrupt: Paralysis / Roll −5 s",
  },
  // Lunation (Elune's Chosen, Balance): "Your Arcane abilities reduce the
  // cooldown of Fury of Elune by 1.5 sec" — dummy −1 500. "Arcane" read as
  // the cast's DB2 school having the Arcane bit (0x40; Astral 0x48 counts).
  // Holders 141 of 161 recasts under the model, non-holders 0 of 137;
  // replay (242 triggering casts): 14 impossible → 0 at 1.5 s, 8 at 1 s.
  "429539": {
    targets: ["202770"],
    triggerCastIds: [],
    triggerCastSchoolMask: 0x40,
    seconds: 1.5,
    note: "Lunation — Fury of Elune −1.5 s per Arcane-school cast",
  },
  // Spellfrost Teachings (Spellslinger, Frost): "Direct damage from Frost
  // Splinters reduces the cooldown of Frozen Orb by 0.30 sec" — dummy 300.
  // Every Frost Splinter (443722) row is a trigger — damage, or a hit a
  // shield soaked whole; separate projectiles, no per-enemy dedupe (the
  // fit needs up to 0.86 s a hit without the absorbed rows). Holders 92 %
  // of recasts under the 60 s model, shortest gap 22.0 s; replay (8 files,
  // 180 recasts): 165 early → 2 at 0.29 s → 0 at 0.30 s, every round's
  // tightest needs ≤ 0.295 s.
  // GH #176: Concentrated Coolness turns Frozen Orb into 198149, which the
  // row missed (605: 7 presses of 198149 the model called impossible, each
  // inside 60 − 0.3 × its hits).
  "444986": {
    targets: ["84714", "198149"],
    triggerCastIds: [],
    triggerHitIds: ["443722"],
    hitsCountEachRow: true,
    seconds: 0.3,
    note: "Spellfrost Teachings — Frozen Orb −0.3 s per Frost Splinter hit",
  },
  // Rumbling Earth (Warrior): "when it strikes at least 3 targets its
  // cooldown is reduced by 15 sec" — dummies 3 and 15. A strike counts a
  // unit's SPELL_DAMAGE or whole-absorb miss of Shockwave 46968 (pets
  // count, immune misses are not needed). Arms holders' floor is exactly
  // 25.0 s (= 40 − 15), holders whose Shockwave hit fewer than 3 never
  // under 40.2; 41 of 41 reduced pairs follow a 3+ hit.
  "275339": {
    targets: ["46968"],
    triggerCastIds: [],
    triggerHitIds: ["46968"],
    minHitsPerUse: 3,
    seconds: 15,
    note: "Rumbling Earth — Shockwave −15 s when it strikes 3+ targets",
  },
  // Anger Management (Warrior): "Every 20 Rage you spend [on attacks]
  // reduces the remaining cooldown on Avatar and Colossus Smash /
  // Recklessness / Shield Wall by 1 sec" — three dummies of 20, one per spec
  // branch; Fury's carries PvpMultiplier 0.5 → 10 Rage a second in the
  // arena (at 20, 190 of 194 Fury recast pairs break; at 10, none). The log
  // states Rage ×10 and the cost before the caster's reductions; the game
  // gives back what was spent (Battlelord's Mortal Strike −33 %,
  // Efficiency's Slam −25 %, Rampaging Berserker's Rampage −15 Rage per
  // rank during Recklessness).
  // Colossus Smash holders 76.5 % of recasts under the 45 s model,
  // non-holders 0 of 24; Arms replay 191 pairs, 0 violations, 32 within
  // 1 s. Arms / Fury: Ignore Pain is no attack.
  "152278": {
    targets: ["107574", "167105", "1719", "871"],
    triggerCastIds: [],
    triggerPowerSpend: {
      powerType: 1,
      unitsPerSecond: { base: 200, bySpec: { "72": 100 } },
      exclude: { castIds: ["190456", "1277297"], specIds: ["71", "72"] },
      costReductions: [
        { castIds: ["12294"], pct: 33, whileAuraId: "386631" },
        { castIds: ["1464"], pct: 25, talentId: "1261047" },
        RAMPAGING_BERSERKER_DISCOUNT,
      ],
    },
    seconds: 0,
    note: "Anger Management — Rage spent: Avatar / Colossus Smash / Recklessness / Shield Wall −1 s per 20 (Fury 10 in PvP)",
  },
  // Unrelenting Onslaught (Slayer, 444780): "Using Sudden Death causes you
  // to … reduce the cooldown of Bladestorm by 5 sec … per stack of
  // Executioner you have" — dummy 5; it also replaces Bladestorm 227847
  // with 446035 (aura 332), so the 446035 row is the holders'. A use is the
  // Sudden Death buff (Arms 52437, Fury 280776) removed within 0.15 s of the
  // unit's own Execute (163201 / 281000 / 280735 / 5308); the stacks are
  // Executioner 445584's just before. Holders 1,640 of 1,712 recasts under
  // the 90 s model, non-holders (227847) 0 of 130. Arms replay: flat 5 s a
  // use breaks 107 of 130 pairs, 5 s × stacks 0 of 129 (21 within 1 s).
  // Fury's buff and Execute ids are DB2's, not replayed (61 entries).
  // Explained, not modelled (pipeline T377, GH #158 residue; global2 call
  // (a)): one Bladestorm press on each corpus comes early on this row.
  // 605 8af36676 r1053, Bladestorm at 196.0: the game credited two MISSED
  // Executes at 162.8 and 163.9 — Sudden Death stays up (removed 6.1 / 5.1 s
  // later), yet an Imminent Demise dose lands at each cast's own ms.
  // 1215 718a8c44 r64, Bladestorm at 334.4: an Execute at 314.8 that hit,
  // with an Imminent Demise dose at its ms; Sudden Death's removal row comes
  // 152 ms after the cast, past `withinMs`.
  // Crediting every Execute cast while Sudden Death is up (the tooltip's
  // "using") was measured and dropped: of its 79 extra uses on the 605, 74
  // carry neither a Sudden Death removal nor an Imminent Demise dose, and
  // over-credit is the unsafe direction (an earlier ready time can add
  // "Bladestorm was available"). Keying on the Imminent Demise dose stays
  // off (global2).
  "444780": {
    targets: ["446035"],
    triggerCastIds: [],
    triggerAuraConsumed: {
      auraIds: ["52437", "280776"],
      byCastIds: ["163201", "281000", "280735", "5308"],
      withinMs: 150,
      perStackOfAuraId: "445584",
    },
    seconds: 5,
    note: "Unrelenting Onslaught — Bladestorm −5 s per Executioner stack when Sudden Death is used",
  },
  // Ranger's Finesse (Marksmanship PvP talent, 248443; T135): "Casting Aimed
  // Shot provides you with Ranger's Finesse. After gaining 3 stacks … your
  // next Volley's radius and duration [are increased]. Consuming Ranger's
  // Finesse reduces the remaining cooldown of Aspect of the Turtle by 20
  // sec." DB2 12.1.5.70391: SpellEffect 465408 (aura 4, a dummy, no mask)
  // base 20, PvpMultiplier 1. A use is the stack buff 408518 removed within
  // 0.5 s of the unit's own Volley 260243 — 20bba87d r2: Volley 71.38 s, the
  // buff REMOVED 71.52 s; Volley 141.58 s, REMOVED 141.74 s (those two
  // Volleys last 9 s, the one cast without the buff 6 s). The buff running
  // out (96.83 s, 169.83 s, no Volley) consumes nothing, and neither does
  // one below its 3 stacks (DB2 408518 stacks to 3; both uses above follow
  // APPLIED + 2 doses) running out beside a Volley (`minStacks`, codex
  // 85-tk-CD-T135-1 #1). Turtle pressed
  // 83.55 s and again 185.51 s on the 120 s model: 102.0 s apart, one use
  // between them → back at 183.55 s.
  "248443": {
    targets: ["186265"],
    triggerCastIds: [],
    triggerAuraConsumed: {
      auraIds: ["408518"],
      byCastIds: ["260243"],
      withinMs: 500,
      minStacks: 3,
    },
    seconds: 20,
    note: "Ranger's Finesse — Aspect of the Turtle −20 s when a Volley consumes the stacks",
  },
  // Barrier Diffusion (Frost, 455428): "When Ice Barrier is removed, its
  // remaining cooldown is reduced by 5 sec" — dummy 5 000, PvpMultiplier
  // 0.5 → 2.5 s in the arena (5 s runs ahead of the game). Ice Barrier has
  // two charges: the give-back goes to the charge recharging
  // (`IChargeEffects`). Three things are a removal: the barrier fading, a
  // recast over a live one (REFRESH), and the copy an enemy Spellsteal'd
  // fading on the thief — all aura rows the mage sourced. Replay (12 files,
  // 361 recasts): static 115 early, fades only 18, + refreshes 11, + the
  // stolen copy 0; at 2 s 44. Holders 29 % of recasts under the model,
  // non-holders 0 of 188. Blazing / Prismatic Barrier, the same talent (GH
  // #183, 2026-11-03): 52 of 52 Arcane mages hold it; Prismatic replay on
  // 605-file subsets, dev 53 of 188 presses early → 0, hold-out 67 of 259 →
  // 1 (a barrier with no REMOVED row); at 5 s the closest presses sit
  // 4.99–5.01 s past it, one give-back too many. Each spec has its one
  // barrier.
  // Blazing Barrier 235313 is not a target (pipeline T504): it was one on
  // the tooltip alone, and the log refuses the give-back — the Fire Mage's
  // own SPELL_CAST_FAILED "not ready" on a barrier the model had back only
  // through it, 605 107 | 1215 16 refusals (32 | 7 recharges), while 0 of
  // 427 | 345 later Blazing presses need it (scan5/t504
  // `refusedWhileLedgerReady`, `pressUnderGiveBacks`); the presses sit on
  // the plain two-charge recharge (14.9 / 20.3 / 45.5 / 75.0 / 106.0 /
  // 137.2 / 165.1 s: each 30 s after the charge before it landed).
  "455428": {
    targets: ["11426", "235450"],
    triggerCastIds: [],
    triggerOwnAuraEndIds: ["11426", "235450"],
    seconds: 2.5,
    note: "Barrier Diffusion — Ice / Prismatic Barrier −2.5 s (PvP) each time the barrier is removed",
  },
  // Protector of the Frail (Discipline, 373035): "Power Word: Shield reduces
  // the cooldown of Pain Suppression by 3 sec" — effect 1, dummy −3 000 (its
  // extra charge is a masked row, already modelled). The press is Power
  // Word: Shield 17 or, upgraded by Master the Darkness, Void Shield
  // 1253593. Pain Suppression has two charges (`IChargeEffects`). Replay (3
  // files): PW:S only still 13–18 s short; with Void Shield 0 violations,
  // the tightest presses 0.1 / 0.6 s after the predicted instant.
  "373035": {
    targets: ["33206"],
    triggerCastIds: ["17", "1253593"],
    seconds: 3,
    note: "Protector of the Frail — Pain Suppression −3 s per Power Word: Shield / Void Shield",
  },
  // Driven to Madness (PvP, Shadow, 199259): "While Voidform is not active,
  // being attacked reduces the cooldown of Voidform by 3 sec" — a proc
  // (aura 42 → 199260, effect 77, −3 000) with ProcCategoryRecovery 1 000 ms
  // and a proc mask of taken melee / ranged / spell / negative magic (no
  // periodic). Voidform's buff is 194249. Holders 742 gaps, p5 55.9 s on a
  // 120 s model; non-holders 42 gaps, p5 121.1. Replay (7 files, 39 pairs):
  // damage + misses + debuffs 0 violations; damage alone 1, by 11.1 s.
  "199259": {
    targets: ["228260"],
    triggerCastIds: [],
    triggerHostileTaken: {
      internalCooldownMs: 1000,
      notWhileSelfAuraId: "194249",
    },
    seconds: 3,
    note: "Driven to Madness — Voidform −3 s per attack taken (≤ 1 a second, not during Voidform)",
  },
  // GH #183 (2026-11-03): the [PRESS] whitelist's buttons under 45 s, each
  // replayed on 605-file subsets (eval-private runs/g8-183-2026-11-04,
  // research/evoker + research/cd4; dev and a disjoint hold-out, "early" =
  // the next press > 0.5 s before the modelled ready instant).
  //
  // Impish Instincts (PvP, Warlock, 409835): "Taking direct Physical damage
  // reduces the cooldown of Demonic Circle by 3 sec. Can only occur once
  // every 5 sec." DB2: aura 42 bp −3000, ProcCategoryRecovery 5000, proc
  // mask 680 = taken melee auto attack (0x8), melee-class spell (0x20),
  // ranged auto attack (0x80), ranged-class spell (0x200). The mask reads
  // the attack's damage CLASS (SpellCategories.DefenseType), not its school:
  // Final Verdict, Judgment and Blade of Justice are Holy and class 2. So a
  // trigger is a weapon-class hit (`isWeaponClassAttackRow`) or, the
  // tooltip's reading, a Physical-school one — swings, spell rows, and the
  // ones a shield ate whole. Holders 107 of 249 early (dev) / 91 of 207
  // (hold-out) under the base model, non-holders 1 of 8 / 0 of 14; replay
  // 9 / 0 with the Physical school alone. Any school / every miss type cut
  // it further but thin the pile of presses landing right at the ready
  // instant (13 / 9 → 1–5), so DB2's numbers.
  // Pipeline T266 (2026-11-25), Teleport presses the model reads as
  // impossible, 605 archives + the 285 12.1.5 files (`cooldownRecastScan
  // --spells 48020`; 909 + 962 model presses): Physical school alone 5 + 6;
  // weapon class alone 1 + 3, two of them presses the Physical school had
  // explained; either one 1 + 2. FLAG — the three left are open and stay
  // counted (user ruling 2026-11-26: this entry as is, no idle rule):
  // the 605 one (d780f387, 1.0 s short) was impossible before, the two
  // 1215 ones (0.5 s and 1.4 s short) are NEW (codex
  // 85-tk-L6-T266-1 #1: 4dd0c954 r3 127.9, 820bc81e r3 108.5 — a newly
  // admitted hit took the 5 s lockout just before a proc the press needed;
  // the lockout's phase decides them). Tried and rejected (review round,
  // 2026-11-26): "a hit while Teleport is off cooldown neither procs nor
  // takes the lockout" explains all three (0 + 0), but it makes the model
  // early: the game refused Teleport as "not ready" where that model
  // calls it ready — episodes (a unit's refusals between two presses, no
  // cast of its own in the 1.6 s before, no interrupt lockout, past the
  // model's exact ready instant) 1 + 0 with this entry, 1 + 2 with that
  // rule (b0c45be2: pressed 107.9 s, refused 132.5–134.6 s, back at
  // 135.5 s; ef085806: pressed 68.1 s, refused 88.1 s). Suppress Target Procs spells are left out (see
  // `hostileTakenTriggers`). The Physical-school leg (the parent's reading)
  // also admits a class-1 attack DB2's mask does not (Flurry Strikes
  // 450617, codex -1 #3); weapon class alone is 1 + 3, so it stays.
  "409835": {
    targets: ["48020"],
    triggerCastIds: [],
    triggerHostileTaken: {
      internalCooldownMs: 5000,
      weaponClassAttacks: true,
      damageSchoolMask: 1,
    },
    seconds: 3,
    note: "Impish Instincts — Demonic Circle: Teleport −3 s per direct melee / ranged-class or Physical hit taken (≤ 1 per 5 s)",
  },
  // Causality (Devastation, 375777): "Disintegrate reduces the remaining
  // cooldown of your empower spells by 0.50 sec each time it deals damage.
  // Pyre reduces the remaining cooldown of your empower spells by 0.40 sec
  // per enemy struck, up to 2.0 sec." DB2: dummies bp −500 / −400,
  // PvpMultiplier 1 (no mask or label: the tooltip is the coverage leg).
  // 29 of 29 dev / 24 of 24 hold-out Devastation units hold it. A tick is
  // the cast target's periodic row, absorbed or immuned ones too; a Mass
  // Disintegrate tick on 3–4 units is one (crediting every row made a Fire
  // Breath "ready" 4.8 s before two "Not yet recovered" failures).
  // Replay: Eternity Surge dev 98 of 141 early → 1, hold-out 73 of 89 → 0;
  // Fire Breath 105 of 158 → 2, 68 of 84 → 0. At 0.5 s 13 dev / 11
  // hold-out presses land within 0.5 s of the ready instant; at 0.55 s that
  // pile is gone, at 0.45 s 15 / 8 come early.
  "375777": {
    targets: ["357208", "382266", "359073", "382411"],
    triggerCastIds: [],
    triggerCastTargetTicks: {
      byCastIds: ["356995"],
      tickIds: ["356995"],
      windowMs: 6000,
    },
    seconds: 0.5,
    setBonus: DEVASTATION_4PC_CAUSALITY,
    note: "Causality — Fire Breath / Eternity Surge −0.5 s per Disintegrate tick",
  },
  "375777:pyre": {
    talentSpellId: "375777",
    targets: ["357208", "382266", "359073", "382411"],
    triggerCastIds: [],
    triggerHitIds: ["357212"],
    maxHitsPerUse: 5,
    simultaneousUses: true,
    seconds: 0.4,
    setBonus: DEVASTATION_4PC_CAUSALITY,
    note: "Causality — Fire Breath / Eternity Surge −0.4 s per enemy struck by Pyre (≤ 2 s)",
  },
  // Chaotic Transformation (Havoc, 388112): active Metamorphosis resets
  // Blade Dance and Eye Beam (DB2 tooltip, shared categories 1640 and the
  // Eye Beam / Abyssal Gaze category). The press is logged by its landing
  // 200166. Demonic (162264) only changes form. In 96ada059 r1, Death Sweep
  // at 16.591 s was followed by Demonic at 21.043 s, active Metamorphosis
  // at 21.961 s and Death Sweep again at 22.204 s (GH #226).
  "388112": {
    targets: ["198013", "452497", "188499", "210152"],
    triggerCastIds: ["200166"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Chaotic Transformation — active Metamorphosis resets Eye Beam and Blade Dance",
  },
  // Grand Crusader (Protection, 85043): the self aura 85416's DB2 effect
  // 86619 covers Avenger's Shield (31935). 5bc54887 r0: shield at 32.505 s,
  // aura applied at 33.322 s, shield again at 38.613 s. Blessed Hammer and
  // avoidance can roll the proc. The aura's actual start dates the reset.
  // A repeated APPLIED while it is up gives nothing back (GH #219).
  "85043": {
    targets: ["31935"],
    triggerCastIds: [],
    triggerSelfAuraAppliedNoCastIds: ["85416"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Grand Crusader — confirmed proc resets Avenger's Shield",
  },
  // Righteous Cause (Retribution, 402912): self aura 402916 has DB2
  // effect 1049583 on the Blade of Justice class mask. The confirmed proc
  // returns one charge (SimC reset(true)), leaving a running recharge in
  // place if a second charge is missing. 2202981c r4: Blade of Justice at
  // 130.589 s, aura gained at 131.813 s, next press at 141.218 s (GH #226).
  "402912": {
    targets: ["184575"],
    triggerCastIds: [],
    triggerSelfAuraAppliedNoCastIds: ["402916"],
    seconds: Number.POSITIVE_INFINITY,
    oneCharge: true,
    note: "Righteous Cause — confirmed proc returns one Blade of Justice charge",
  },
  // Time Walk (Mage, 1244087): "Alter Time resets the cooldown of Blink and
  // Shimmer when you return." Dummy only. The return is the end of the
  // mage's own Alter Time aura 342246 (recast or expiry; keyed on the 342247
  // recast instead 46 dev / 17 hold-out stay early). Every charge comes
  // back (one charge leaves 11 / 4). Shimmer holders 132 of 289 early under
  // the base model, non-holders 1 of 29; replay dev 129 of 413 → 4,
  // hold-out 63 of 178 → 1.
  // An Alter Time an enemy dispelled or stole is no return (pipeline T425,
  // GH #248; 7a24f4b3 r3: Shimmer 105.95 s, Alter Time 109.61 s, Tranquilizing
  // Shot takes it 110.92 s, Shimmer refused "Not yet recovered" 115.09 s and
  // 118.88 s). The owner's refusals the game answered while the model had the
  // spell back, the reset at a taken Alter Time the only thing that had it
  // back, 605 | 1215: Blink 4 | 0, Shimmer 4 | 6.
  // An early removal without the return cast or heal is also no return
  // (GH #248: 49643222 r1, 120.972–129.759 s, no position rewind;
  // Blink at 136.817 s spent the last charge and 144.017 s was refused).
  // Ethereal Blink (Mage PvP talent 410939; GH #248, pipeline T538): "Blink
  // and Shimmer apply Slow at $s2% effectiveness to all enemies you Blink
  // through. For each enemy you Blink through, the cooldown of Blink and
  // Shimmer are reduced by $s3 sec, up to $s4 sec." DB2 12.1.7 inventory:
  // four dummy effects (aura 42 / 4, no mask, no label — a server script),
  // base points 1 / 100 / 1 / 5. The log shows an enemy blinked through as
  // the mage's Slow (31589) rising on it beside the Blink / Shimmer row,
  // with no Slow cast of the mage's own.
  "410939": {
    targets: ["1953", "212653"],
    triggerCastIds: [],
    triggerCastAppliedAuraTargets: {
      byCastIds: ["1953", "212653"],
      auraId: "31589",
      withinMs: 300,
      maxTargets: 5,
    },
    seconds: 1,
    note: "Ethereal Blink — Blink / Shimmer −1 s per enemy blinked through, up to 5",
  },
  "1244087": {
    targets: ["212653", "1953"],
    triggerCastIds: [],
    triggerOwnAuraEndIds: ["342246"],
    ownAuraEndNotTaken: true,
    ownAuraEndReturnEvidence: { castId: "342247", healId: "1219545" },
    seconds: Number.POSITIVE_INFINITY,
    note: "Time Walk — Alter Time's return resets Blink / Shimmer",
  },
  // HOLY WORD: CHASTISE (Holy Priest; research/holyword.md — 21 clean raw
  // files replayed: 221 of 497 Chastise presses early → 0). Its static
  // cooldown is right only once the 12.1.0 talent map is used for 12.1.0
  // logs (`talentsOf`, utils/talents.ts: Holy Celerity / Ultimate Serenity
  // traded definitions at 12.1.5).
  // Serendipity (Holy baseline 63733): "Smite / Holy Nova reduce the
  // cooldown of Holy Word: Chastise by 4 sec" — 88625 effect 1 bp 4
  // (tooltip `$?s63733`). The replay's slack test: 3 s leaves 5 presses
  // before ready, 5 s none within 0.5 s of it, 4 s a tight pile and 0 early.
  "63733": {
    targets: ["88625"],
    triggerCastIds: ["585", "132157"],
    ownedBySpecIds: ["257"],
    seconds: 4,
    creditBonus: {
      whileSelfAura: { auraId: "200183", pct: 200 },
      perRank: { talentId: "196985", pctPerRank: 10 },
    },
    note: "Serendipity — Smite / Holy Nova: Holy Word: Chastise −4 s",
  },
  // Voice of Harmony (390994; 3,014 of 3,014 Holy rows): Holy Fire →
  // Chastise, 4 × PvpMultiplier 0.5 = 2 s (at 4 s the earliest press lands
  // 2.0 s after "ready", none tight; at 2 s, 10 within ±0.5 s of it).
  "390994": {
    targets: ["88625"],
    triggerCastIds: ["14914"],
    seconds: 2,
    creditBonus: {
      whileSelfAura: { auraId: "200183", pct: 200 },
      perRank: { talentId: "196985", pctPerRank: 10 },
    },
    note: "Voice of Harmony — Holy Fire: Holy Word: Chastise −2 s (PvP)",
  },
  // (Both carry Apotheosis's "increasing the cooldown reductions to your Holy
  // Words by 200 %" while its buff 200183 is up — +100 % leaves 125 early
  // presses, +200 % 13 — and Light of the Naaru's +10 % a rank, added to it.)
  //
  // HOLY WORD: SERENITY 2050 / SANCTIFY 34861 (GH #176, 2026-11-02: an
  // off-list press line needs their cooldown; research/holyword.md M2–M7,
  // the 21-file replay: Serenity 944 → 12 of 1,235 presses early, Sanctify
  // 58 → 0 of 166). Tooltips, 12.1.5.70575 zhCN:
  //  - Serendipity 63733 「快速治疗会使圣言术：静的冷却时间缩短$2050s2秒。
  //    治疗祷言会使圣言术：灵的冷却时间缩短$34861s3秒」, 6 s each; Serenity's
  //    own 「快速治疗$?a1246517[或治疗祷言][]」 — Ultimate Serenity 1246517
  //    「原本影响圣言术：灵的天赋效果现在改为影响圣言术：静」 sends Prayer of
  //    Healing's to Serenity (a holder never presses Sanctify: 262 of 340
  //    mapped "US only" August units did, the era swap, research §1).
  //    Benediction 1262763 is the upgraded Flash Heal (M2).
  //  - Voice of Harmony 390994 「愈合祷言$?S120517&?a1246517[和施放光晕][]会
  //    使圣言术：静的冷却时间缩短$s2秒。$?S120517&!?a1246517[光晕会使圣言术：灵
  //    的冷却时间缩短$s1秒。][]」, 4 s each (PvpMultiplier 1); a Halo is the
  //    holder's own 120517 APPLIED (M6).
  //  - Energy Cycle 453828 (Archon) 「消耗圣光涌动使得圣言术：静 / 灵的冷却时间
  //    降低4秒」 by Ultimate Serenity; Surge of Light 114255 spent by a Flash
  //    Heal / Benediction / Prayer of Healing (M7, 37 holder rows).
  // Each carries Apotheosis's +200 % and Light of the Naaru's +10 % a rank
  // (M9 / M10, the Chastise rows' bonus).
  "63733:2050": {
    talentSpellId: "63733",
    targets: ["2050"],
    triggerCastIds: ["2061", "1262763"],
    ownedBySpecIds: ["257"],
    seconds: 6,
    creditBonus: {
      whileSelfAura: { auraId: "200183", pct: 200 },
      perRank: { talentId: "196985", pctPerRank: 10 },
    },
    note: "Serendipity — Flash Heal / Benediction: Holy Word: Serenity −6 s",
  },
  "63733:34861": {
    talentSpellId: "63733",
    targets: ["34861"],
    triggerCastIds: ["596"],
    ownedBySpecIds: ["257"],
    unlessTalentId: "1246517",
    seconds: 6,
    creditBonus: {
      whileSelfAura: { auraId: "200183", pct: 200 },
      perRank: { talentId: "196985", pctPerRank: 10 },
    },
    note: "Serendipity — Prayer of Healing: Holy Word: Sanctify −6 s",
  },
  "63733:2050:us": {
    talentSpellId: "63733",
    targets: ["2050"],
    triggerCastIds: ["596"],
    ownedBySpecIds: ["257"],
    requiresTalentId: "1246517",
    seconds: 6,
    creditBonus: {
      whileSelfAura: { auraId: "200183", pct: 200 },
      perRank: { talentId: "196985", pctPerRank: 10 },
    },
    note: "Serendipity + Ultimate Serenity — Prayer of Healing: Holy Word: Serenity −6 s",
  },
  "390994:2050": {
    talentSpellId: "390994",
    targets: ["2050"],
    triggerCastIds: ["33076"],
    seconds: 4,
    creditBonus: {
      whileSelfAura: { auraId: "200183", pct: 200 },
      perRank: { talentId: "196985", pctPerRank: 10 },
    },
    note: "Voice of Harmony — Prayer of Mending: Holy Word: Serenity −4 s",
  },
  "390994:34861:halo": {
    talentSpellId: "390994",
    targets: ["34861"],
    triggerCastIds: [],
    triggerSelfAuraAppliedIds: ["120517"],
    unlessTalentId: "1246517",
    seconds: 4,
    creditBonus: {
      whileSelfAura: { auraId: "200183", pct: 200 },
      perRank: { talentId: "196985", pctPerRank: 10 },
    },
    note: "Voice of Harmony — Halo: Holy Word: Sanctify −4 s",
  },
  "390994:2050:halo": {
    talentSpellId: "390994",
    targets: ["2050"],
    triggerCastIds: [],
    triggerSelfAuraAppliedIds: ["120517"],
    requiresTalentId: "1246517",
    seconds: 4,
    creditBonus: {
      whileSelfAura: { auraId: "200183", pct: 200 },
      perRank: { talentId: "196985", pctPerRank: 10 },
    },
    note: "Voice of Harmony + Ultimate Serenity — Halo: Holy Word: Serenity −4 s",
  },
  "453828": {
    targets: ["34861"],
    triggerCastIds: [],
    triggerAuraConsumed: {
      auraIds: ["114255"],
      byCastIds: ["2061", "1262763", "596"],
      withinMs: 300,
    },
    unlessTalentId: "1246517",
    seconds: 4,
    creditBonus: {
      whileSelfAura: { auraId: "200183", pct: 200 },
      perRank: { talentId: "196985", pctPerRank: 10 },
    },
    note: "Energy Cycle — Surge of Light spent: Holy Word: Sanctify −4 s",
  },
  "453828:2050": {
    talentSpellId: "453828",
    targets: ["2050"],
    triggerCastIds: [],
    triggerAuraConsumed: {
      auraIds: ["114255"],
      byCastIds: ["2061", "1262763", "596"],
      withinMs: 300,
    },
    requiresTalentId: "1246517",
    seconds: 4,
    creditBonus: {
      whileSelfAura: { auraId: "200183", pct: 200 },
      perRank: { talentId: "196985", pctPerRank: 10 },
    },
    note: "Energy Cycle + Ultimate Serenity — Surge of Light spent: Holy Word: Serenity −4 s",
  },
  // Mistweaver's kick (pipeline T240): Rising Sun Kick 107428 and the talent
  // that replaces it, Rushing Wind Kick 467307, spend the same DB2 charge
  // category (1518, 10 s; +2 s on the Mistweaver passive 1258138, aura 453).
  // 605 files, 12.1.0: 1,107 of 1,574 Rushing Wind Kick re-presses came
  // inside that 12 s. Three logged mechanisms, DB2 12.1.0.69587 and
  // 12.1.5.70391 alike (dummy rows, aura 4, no mask — the tooltips name
  // Rising Sun Kick), read off the press before each of the 1,107:
  //  - 493: it spent a Thunder Focus Tea stack (`CONSUMED_BUFF_PRESS_COOLDOWNS`);
  //  - 266: a Thunder Focus Tea press came between (the reset further down);
  //  - 348 neither: 125 with a Blackout Kick between (Teachings of the
  //    Monastery 116645, "a 12 % chance to reset" — no row in the log) and
  //    223 at 0.7–0.9 of the cooldown, which is haste (GH #219: no haste is
  //    read). Not modelled, so the number still errs long for those.
  //
  // The tea-empowered kick's own 9 s is not a row here: it belongs to the
  // press that spent the stack (`CONSUMED_BUFF_PRESS_COOLDOWNS`).
  // Pool of Mists (173841, effect 2: 1000):
  // "Renewing Mist … reduces the remaining cooldown of Rising Sun Kick by
  // 1 sec." Held by all 126 Mistweaver rounds with a re-pressed kick.
  "173841": {
    targets: ["107428", "467307"],
    triggerCastIds: ["115151"],
    seconds: 1,
    note: "Pool of Mists — Renewing Mist: Rising Sun Kick −1 s",
  },
  // RESETS (seconds: Infinity — back at the trigger, every charge).
  //
  // Morning Breeze (1277302, Mistweaver; pipeline T240, evidence above): "Rising Sun Kick's
  // damage is increased by your Mastery rating and Thunder Focus Tea resets
  // its cooldown." Held by all 126 rounds.
  "1277302": {
    targets: ["107428", "467307"],
    triggerCastIds: ["116680"],
    // a tea whose cast row the log left out (codex 85-tk-L3-T240-1d #2:
    // e7444643, kick 32.603 s, the tea's aura 33.459 s with no cast row,
    // kicks 33.704 s and 34.671 s spending its two doses). 3 of the 616 tea
    // applications in the 64 files.
    triggerSelfAuraAppliedNoCastIds: ["116680"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Morning Breeze — Thunder Focus Tea resets Rising Sun Kick",
  },
  // Windwalker's kicks (pipeline T289). scan5/t289 `wwRecast`, the wsl2 base
  // capture, 605 | the 12.1.5 files: Rising Sun Kick 107428 pressed before
  // the model had it back 987 of 1,718 | 939 of 1,699 times, Fists of Fury
  // 113656 390 of 649 | 378 of 631. DB2 12.1.5.70391, dummies with no mask
  // (the tooltips name the spells); every one of the 3,417 kick re-presses
  // is by a holder of Sharp Reflexes and Zenith, 3,381 by a holder of Combo
  // Breaker, so there is no non-holder group to split on — the corpus leg
  // is what the rows clear, and that no re-press turns out later than the
  // model allows. Each row is gated on its talent read from COMBATANT_INFO.
  // Rushing Wind Kick 467307 is the kick under another id (Windwalker talent
  // 1250566: "After consuming Blackout Kick!, Rising Sun Kick has a chance
  // to become Rushing Wind Kick") on the same DB2 charge pool: every row
  // that names the kick names it too, as T240's Mistweaver rows do.
  //
  // Sharp Reflexes (261917): "Blackout Kick reduces the cooldown of Rising
  // Sun Kick and Fists of Fury by ${$100784m3/1000}.1 sec" — Blackout Kick
  // 100784 effect 2: 1000 ms. Zenith 1249625 effect 2 (1000): "Blackout
  // Kick reduces the cooldown of affected abilities by an additional 1 sec"
  // while it is up — the same give-back doubled under the Zenith buff.
  "261917": {
    targets: ["107428", "467307", "113656"],
    triggerCastIds: ["100784"],
    seconds: 1,
    creditBonus: { whileSelfAura: { auraId: "1249625", pct: 100 } },
    note: "Sharp Reflexes — Blackout Kick: Rising Sun Kick and Fists of Fury −1 s (−2 s inside Zenith)",
  },
  // Xuen's Battlegear (392993; pipeline T529, GH #234): "Rising Sun Kick
  // critical strikes reduce the cooldown of Fists of Fury by ${$m2/1000}
  // sec." DB2 12.1.7.71319, effect 1 (row 1031619): 4,000 ms with
  // PvpMultiplier 0.5 — 2 s in an arena; the talent's own class-mask effect
  // 0 (row 1031618, +crit) covers the kick's hit 185099, Glory of the
  // Dawn's 392959 and Rushing Wind Kick's 468179. Corpus (the issue's
  // replays, the model's own readiness predicate): the ordinary kick's crit
  // at 2 s, Fists of Fury re-presses earlier than the model 434 → 234 of
  // 1,333; at 4 s a logged refusal turns ready (press 23.281 s, a fully
  // absorbed crit 33.222 s, refused at 36.766 s and 36.960 s, cast again at
  // 37.401 s — 4 s has it back at 36.531 s), so the PvP value stands. A
  // single-target Rushing Wind Kick's crit 17 → 7 of 47, Glory of the Dawn's
  // 13 → 5 of 35. One credit per kick: the kick and the Glory hit it
  // triggers are one use (58 files: Glory's row 0–450 ms after the kick's in
  // 258 of 348, never 600–1,000 ms) — whether a double crit pays twice is
  // open, as is a Rushing Wind Kick that hit several targets (no credit).
  // The talent's Spinning Crane Kick clause is not read here.
  "392993": {
    targets: ["113656"],
    triggerCastIds: [],
    triggerCritHitUses: {
      hitIds: ["185099", "468179", "392959"],
      sameUseMs: 600,
      singleTargetOnlyIds: ["468179"],
    },
    seconds: 2,
    note: "Xuen's Battlegear — a Rising Sun Kick critical strike: Fists of Fury −2 s (the PvP value)",
  },
  // Xuen's Battlegear (392993), the Spinning Crane Kick half (pipeline T530,
  // GH #234): "Spinning Crane Kick reduces the cooldown of Fists of Fury by
  // ${$s4/1000}.1 sec for each unique target struck, up to ${$s5/1000}.1
  // sec." DB2 12.1.7.71319: SpellEffect 1310867 (#3, a dummy, no mask — the
  // tooltip names both spells) base 500 ms × PvpMultiplier 0.5 = 0.25 s a
  // target, 1310868 (#4) base 2500 × 0.5 = 1.25 s at most: 5 targets. The
  // channel 101546 pulses its damage 107270 four times (the cast's instant
  // and three periodic triggers). Corpus (the issue's 12-08 replay, 104
  // logs): Fists of Fury 35.682 s, a Spinning Crane Kick at 42.602 s whose
  // four pulses struck 4 distinct units in 12 rows, a refused press at
  // 53.340 s and the next one through at 53.533 s — back at 54.539 s
  // without the row, 53.539 s with it. Per hit row, or the PvE 0.5 s a
  // target, lets the refused press through. A channel cut short has no
  // such pair to read, and gets nothing. The talent's Rising Sun Kick half
  // is its own row (T529).
  "392993:sck": {
    talentSpellId: "392993",
    targets: ["113656"],
    triggerCastIds: [],
    triggerChannelTargets: {
      byCastIds: ["101546"],
      hitIds: ["107270"],
      pulses: 4,
      windowMs: 2000,
      maxTargets: 5,
    },
    seconds: 0.25,
    note: "Xuen's Battlegear — a full Spinning Crane Kick: Fists of Fury −0.25 s per unique target struck, up to 1.25 s",
  },
  // RESETS.
  // Zenith (1249625): "Activating Zenith resets the remaining cooldown on
  // Rising Sun Kick." A Zenith press sat between 253 | 246 of the kick's
  // early re-presses.
  "1249625": {
    targets: ["107428", "467307"],
    triggerCastIds: ["1249625"],
    triggerCastRowOrderInPressMs: true,
    seconds: Number.POSITIVE_INFINITY,
    note: "Zenith — its press resets Rising Sun Kick",
  },
  // GH #234: the proc grants the Rushing Wind Kick replacement (1250554,
  // DB2 aura 332) and resets Rising Sun Kick. The replacement's press
  // consumes the buff; it already leaves the normal kick's charge alone.
  "1250566": {
    targets: ["107428"],
    triggerCastIds: [],
    triggerSelfAuraAppliedNoCastIds: ["1250554"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Rushing Wind Kick — gaining the replacement buff resets Rising Sun Kick",
  },
  // NOT a row, FLAG — Combo Breaker. The sentence "When Tiger Palm causes
  // the Blackout Kick! effect, the cooldown of Rising Sun Kick is reset" is
  // on spell 262107, which is no node of the 12.1.5 tree (`talentIdMap`);
  // the tree's node 137384 is one dummy effect (8: the proc chance). And
  // the log does not show it (scan5/t289, T289-11): with the kick down for
  // 3 s more on its static 9 s, a press of the kick followed within 3 s
  // after 7 of 59 (12 %) | 11 of 78 (14 %) Blackout Kick! applications
  // that came with a Tiger Palm, against 877 of 6,216 (14 %) | 844 of 6,254
  // (14 %) of the same units' other whole seconds. The effect from another
  // source (≈ 86 % of its applications; Strike of the Windlord grants it)
  // reads 103 of 474 (22 %) | 118 of 474 (25 %): above the baseline, no
  // tooltip sentence, and one refusal by the game (codex 85-tk-L8-T289-1
  // #1, 7de9da81: kick 49.980 s, the effect 52.730 s, the kick refused
  // "not yet recovered" at 55.452 s). Unexplained, not modelled.
  // After these two rows and the Windwalker charge-pool exemption
  // (`SHARED_CHARGE_NOT_SPENT_BY_SPEC`), same scan and capture (T289-11):
  // the kick 372 of 1,813 | 276 of 1,775, Fists of Fury 268 of 649 | 229 of
  // 631. Is the Zenith reset real? With the kick down for 3 s more on its
  // static 9 s, a press of the kick followed within 3 s after 203 of 260
  // (78 %) | 193 of 252 (77 %) Zenith presses, against 14 % | 14 % of the
  // same units' other whole seconds.
  // NOT priced, FLAG: Teachings of the Monastery 116645 ("Blackout Kick has
  // a 12 % chance to reset the remaining cooldown on Rising Sun Kick": no
  // row in the log says it fired — the kick's 213 | 176 re-presses with a
  // Blackout Kick between that its second does not cover), the 140 | 90
  // with a Blackout Kick! application between (above), haste on the
  // recharge (GH #219; 19 | 10), and Fists of Fury's remainder, 115 | 110
  // of it with a Zenith press between (the tooltip names no Fists of Fury
  // reset).
  // Ordered Elements 451463 (Storm, Earth, and Fire resets the kick) is no
  // node of the 12.1.5 Windwalker tree (`talentIdMap.json`): left out.
  //
  // Apotheosis (Holy, 200183): 「$?s235587[获得一次圣言术的使用次数]
  // [重置圣言术的冷却时间]」 — one charge of each Holy Word with Miracle
  // Worker 235587 (Serenity, and Sanctify without Ultimate Serenity, hold two),
  // a reset without it: one charge back either way (`oneCharge`; a full reset
  // of a two-charge Serenity over-credits, research §6 (c)). Its buff can
  // land with no cast (out of Shadowmeld), so the trigger is the buff
  // applied.
  "200183": {
    targets: ["88625", "2050", "34861"],
    triggerCastIds: [],
    triggerSelfAuraAppliedIds: ["200183"],
    seconds: Number.POSITIVE_INFINITY,
    oneCharge: true,
    note: "Apotheosis — a charge of each Holy Word back (a reset of one that holds one)",
  },
  //
  // Demonic Intensity (Aldrachi / Devourer, 452415): "… and casting
  // Collapsing Star resets its cooldown" (The Hunt) — dummy rows only. All 4
  // impossible Hunt recasts (44.7 / 39.0 / 41.2 / 55.2 s on 90) have a
  // Collapsing Star 1221150 cast between; 26 other gaps in 12 files are all
  // ≥ 90 s. Predator's Wake 1259431 shares The Hunt's cooldown (DB2
  // SpellCategories Category 2427 on 1246167 and 1259431, both 90 s; the
  // aura-332 button swap under Demonsurge — 1263fff6 recasts it 7.4 s apart
  // across a Collapsing Star): it is a press of 1246167 through
  // `SPELL_CANONICAL_IDS` (F20 D23), so this one target covers it.
  "452415": {
    targets: ["1246167"],
    triggerCastIds: ["1221150"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Demonic Intensity — Collapsing Star resets The Hunt",
  },
  // Violent Transformation (Devourer branch, 452409): "Entering Void
  // Metamorphosis resets the cooldown of Voidblade and Soul Immolation" —
  // dummy only. Entering = buff 1217607 applied on the demon hunter.
  // Holders 96 of 964 Soul Immolation pairs under the model, non-holders 0
  // of 180. Replay (6 files, 161 presses): static 53 impossible, reset to
  // full charges 9, one charge 15. (Leaving Void Meta as a second reset
  // would take 9 → 6 — unproven, not modelled.)
  // Voidblade 1245412 (its Void Meta variant Pierce the Veil 1245483 is the
  // same button, `overrideVariantsGenerated`) is named by the tooltip on both
  // eras (12.1.0.69587 "… resets the cooldown of Voidblade and The Hunt",
  // 12.1.5 "… Voidblade and Soul Immolation"); GH #179: the `[PRESS]` line's
  // `back` sat 9–20 s after a Pierce the Veil pressed right after an entry.
  // Soul Immolation 1241937 is reset on both eras (user ruling 2026-11-29,
  // pipeline T378, GH #158 — overturning the 12.1.5-only reading of codex
  // 20-F26-07 #1 / GH #193): 12.1.0 holders' re-presses early on the
  // 30 s × 2 model without → with the reset, 605 17 of 137 → 3, 1215 4 of
  // 33 → 0 (forensic charge replay, approximate — the ledger numbers are
  // the T378 scans); non-holders 0 of 50 either way; the 12.1.5
  // holders the dated row already reset, 40 of 262 → 11. 6 presses stay
  // unexplained (GH #158).
  "452409": {
    targets: ["1245412", "1241937"],
    triggerCastIds: [],
    triggerSelfAuraAppliedIds: ["1217607"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Violent Transformation — entering Void Metamorphosis resets Voidblade and Soul Immolation",
  },
  // Violent Transformation on Havoc (pipeline T526, GH #226 item 7). DB2
  // 12.1.7.71319, Spell 452409: "$?a212612[When you activate Metamorphosis,
  // reset the cooldown of Immolation Aura][Entering Void Metamorphosis
  // resets the cooldown of Voidblade and Soul Immolation]" — the first
  // branch is Havoc's (212612); the effects are dummies, as on the Devourer
  // row above. The press is logged by its landing 200166 (Chaotic
  // Transformation's trigger; Demonic's 162264 only changes form). The
  // targets are the four ids Immolation Aura's pool is pressed under:
  // 258920, A Fire Inside's 427917, Consuming Fire 452487 and its companion
  // 456640. a8512cca r2: Immolation Aura at 24.363 s, Consuming Fire at
  // 34.626 s, active Metamorphosis at 34.966 s, then successful presses at
  // 35.256 s and 36.191 s — both charges back.
  "452409:havoc": {
    talentSpellId: "452409",
    targets: ["258920", "427917", "452487", "456640"],
    triggerCastIds: ["200166"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Violent Transformation (Havoc) — active Metamorphosis resets Immolation Aura",
  },
  // Eternal Hunt (pipeline T526, GH #226 item 7). DB2 12.1.7.71319, Spell
  // 1270901: "Fully channeling Eye Beam causes your next Blade Dance to
  // refresh its own cooldown"; its buff 1271092 (8 s): "Your next Blade
  // Dance immediately refreshes its cooldown". The log shows the spend as
  // the buff's REMOVED after the Blade Dance / Death Sweep cast: 60 files
  // holding the buff, 1,489 removals — 761 of them 400–700 ms after such a
  // cast, 12 inside 400 ms or at 700–1000 ms, 9 at 1–3 s, and 707 with no
  // such cast in the 3 s before (174 of those after 7.5–8.5 s up: it ran
  // out). 96ada059 r1: applied 31.043 s, Death Sweep 34.050 s, removed
  // 34.604 s, Death Sweep again 34.874 s.
  "1270901": {
    targets: ["188499", "210152"],
    triggerCastIds: [],
    triggerSelfBuffSpentByCast: {
      auraId: "1271092",
      byCastIds: ["188499", "210152"],
      withinMs: 1000,
    },
    seconds: Number.POSITIVE_INFINITY,
    note: "Eternal Hunt — the Blade Dance that spends its buff refreshes its own cooldown",
  },
  // GH #200: the shared Hunt / Predator's Wake impact logs 1246169.
  // Verified in 12.1.5 and 12.1.7 with Violent Transformation and Tempered
  // Soul on Devourer. The impact returns one charge and preserves its running
  // recharge. In 12.1.7 replays it explains 20 otherwise impossible presses
  // and 20 that previously needed the empirical cooldown floor.
  "452409:hunt-refund-1215": {
    talentSpellId: "452409",
    requiresTalentId: "1246555",
    targets: ["1241937"],
    triggerCastIds: ["1246169"],
    oneCharge: true,
    seconds: {
      base: 0,
      bySpec: {
        [CombatUnitSpec.DemonHunter_Devourer]: {
          cutoverEpochMs: PATCH_1215_GOLIVE_EPOCH_MS,
          before: 0,
          since: Number.POSITIVE_INFINITY,
          zoneBandTakes: PATCH_1215_ZONE_BAND_TAKES,
          uncertainTakes: "before",
        },
      },
    },
    note: "Violent Transformation with Tempered Soul — The Hunt impact returns one Soul Immolation charge from 12.1.5",
  },
  // Reap's pool (Devourer, charge category 2409: 8 s, two charges), DB2
  // 12.1.7.71319. Charge replay of 175 logs, 3,685 Reap / Cull presses by
  // holders without Umbral Blade: 1,184 more than 0.5 s before the modelled
  // return with neither row below, 143 without Devour, 999 without Moment of
  // Craving, 0 with both; of 8 refusals 0, 0, 1 and 1 fell while modelled
  // ready. Two charges for Craving instead of one also leave 0, but then 66
  // presses fall within 0.25 s of the return, against 121.
  // Devour 1217610: "Reduces the cooldown of Reap by 1 sec" (effect 1242727
  // of Void Metamorphosis, 1000 ms).
  "471306:devour": {
    // the Devour press and the form's aura prove the form by themselves: no
    // talent list needed
    ownedBySpecIds: ["1480"],
    talentSpellId: "471306",
    targets: ["1226019"],
    triggerCastIds: ["1217610"],
    seconds: 1,
    note: "Void Metamorphosis - Devour: Reap -1 s",
  },
  // Moment of Craving 1238488: "After fully channeling Void Ray, the
  // cooldown of Reap is reset"; its buff 1238495 dates it.
  "1238488": {
    targets: ["1226019"],
    triggerCastIds: [],
    triggerSelfAuraAppliedNoCastIds: ["1238495"],
    seconds: Number.POSITIVE_INFINITY,
    oneCharge: true,
    note: "Moment of Craving - a fully channelled Void Ray: one Reap charge back",
  },
  // Leaving Void Metamorphosis takes Void Ray's cooldown with it: it has one
  // only in the form (`demonHunterFormCooldown.ts`). Without this row 18 of
  // 2,756 presses come more than 0.5 s before the modelled return, with it 0.
  "1217607:void-ray": {
    ownedBySpecIds: ["1480"],
    talentSpellId: "471306",
    targets: ["473728"],
    triggerCastIds: [],
    triggerOwnAuraEndIds: ["1217607"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Void Metamorphosis ends - Void Ray has no cooldown outside it",
  },
  // Mass Acceleration 1256295: "reset the cooldown of Reap upon activating
  // Void Metamorphosis". Umbral Blade holders' 2,614 presses, more than
  // 0.5 s before the modelled return: 54 without the row, 13 with it; refusals
  // while modelled ready 4 of 11 either way. One charge and both fit alike (36 entries found
  // no charge in hand, every later press fits both), DB2 gives no count
  // (effect 1263732 is the 3 stacks of Voidfall): the smaller is credited.
  "1256295": {
    targets: ["1226019"],
    triggerCastIds: [],
    triggerSelfAuraAppliedIds: ["1217607"],
    seconds: Number.POSITIVE_INFINITY,
    oneCharge: true,
    note: "Mass Acceleration - entering Void Metamorphosis: one Reap charge back",
  },
  // Voidrush (Devourer, 1272422; pipeline T241): "Collapsing Star reduces
  // the cooldown of Voidblade by 10 sec" — DB2 12.1.5.70391 SpellEffect of
  // 1272422 effect 0, a dummy, 10000, PvpMultiplier 1. The 285 files dated
  // 12.1.5: 57 of 225 Voidblade model pairs came inside the 30 s, in 35
  // rounds, every one of them a holder's (35 of 35; 11 rounds without an
  // impossible re-press) — 78408483 r69: Voidblade 34.6 s, Collapsing Star
  // 1221150 57.6 s, Voidblade 60.0 s (54.6 s with the 10 s); 117.7 s, star
  // 129.5 s, 138.4 s (137.7 s).
  "1272422": {
    // Pierce the Veil 1245483 is the same button in Void Metamorphosis and
    // has an entry of its own with the same presses (codex 85-tk-L3-T241-1
    // #2: 78408483, the 34.575 s press back at 57.586 s under 1245412 and at
    // 64.575 s under 1245483, after the 60.023 s re-press)
    targets: ["1245412", "1245483"],
    triggerCastIds: ["1221150"],
    seconds: 10,
    note: "Voidrush — Collapsing Star: Voidblade −10 s",
  },
  // Violent Transformation before 12.1.5 (GH #193, fact11; user ruling
  // 2026-11-07 「两个都修」): the 12.1.0 tooltip (69299 / 69587 enUS, 69933
  // zhCN 「进入虚空变形时，重置虚空之刃和恶魔追击的冷却时间」) resets Voidblade
  // and The Hunt; from 12.1.5.70340 it names Soul Immolation instead (the
  // "452409" row resets Soul Immolation on both eras, user ruling
  // 2026-11-29). Before 12.1.5 Predator's Wake 1259431 — The Hunt's button
  // under Demonsurge — is its own 90 s cooldown (`OVERRIDE_VARIANT_SHARES_
  // BY_ERA`), so it is a target of its own. 12 August files (08-28
  // manifest): 39 Wake re-presses, all 34 under 90 s (37.0–67.8 s) with a
  // Void Metamorphosis entry 1217607 between, none without; Wake pressed a
  // median 2.5 s after the latest entry (n 75). Every Wake user held the
  // talent (no non-holder control); that the reset reaches the Wake variant
  // rests on those timings, not on DB2 (dummy effects only).
  "452409:hunt-1210": {
    talentSpellId: "452409",
    targets: ["1246167", "1259431"],
    triggerCastIds: [],
    triggerSelfAuraAppliedIds: ["1217607"],
    seconds: {
      base: 0,
      bySpec: {
        [CombatUnitSpec.DemonHunter_Devourer]: {
          cutoverEpochMs: PATCH_1215_GOLIVE_EPOCH_MS,
          before: Number.POSITIVE_INFINITY,
          since: 0,
          zoneBandTakes: PATCH_1215_ZONE_BAND_TAKES,
        },
      },
    },
    note: "Violent Transformation before 12.1.5 — entering Void Metamorphosis resets The Hunt and Predator's Wake (12.1.0 tooltip; dated)",
  },
  // Cold Snap (Frost, 235219): resets Ice Block and Ice Barrier (and Frost
  // Nova / Cone of Cold, not ledger spells). 0.5 % of Frost hold it (the
  // choice node against Glacial Bulwark); its casts explain the 3 Ice
  // Barrier impossible presses of one file and Ice Block gaps of 46.9 /
  // 83.6 s on a 240 s model, the reset visible in the log.
  "235219": {
    targets: ["45438", "11426"],
    triggerCastIds: ["235219"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Cold Snap — resets Ice Block and Ice Barrier",
  },
  // Preparation (Outlaw, 1277933): an active talent — SPELL_CAST_SUCCESS
  // 1277933 (140 of 147 Outlaw rounds take it). Replay (1 file): Adrenaline
  // Rush static 4 impossible → 1 with the reset. Its tooltip names four more
  // (GH #176, 2026-11-02, 12.1.5.70575 zhCN): 「立即重置冲动、正中眉心、剑刃
  // 乱舞、刀锋冲刺和影舞步的冷却时间」 — Between the Eyes 315341, Blade Flurry
  // 13877, Blade Rush 271877, Killing Spree 51690.
  "1277933": {
    targets: ["13750", "315341", "13877", "271877", "51690"],
    triggerCastIds: ["1277933"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Preparation — resets Adrenaline Rush, Between the Eyes, Blade Flurry, Blade Rush and Killing Spree",
  },
  // Valiance (Paladin Lightsmith, 432919; GH #176): "Consuming Infusion of
  // Light / Shining Light reduces the cooldown of Holy Armaments by 3.0 s"
  // (DB2 effect bp 3000, PvP ×1). Holy Bulwark 432459 and Sacred Weapon
  // 432472 are one charge pool (category 2220). Spent by Flash of Light,
  // Holy Light, Judgment, Hammer of Wrath (Holy: 54149) and Word of Glory
  // (Protection: 327510). 605 files: 265 of 265 holders take it (no control
  // group); the replay at 3 s takes the 537 presses the model called
  // impossible to 2, against 112 at 2.5 s and 19 at 2.9 s.
  "432919": {
    targets: ["432459", "432472"],
    triggerCastIds: [],
    triggerAuraConsumed: {
      auraIds: ["54149", "327510"],
      byCastIds: ["19750", "82326", "275773", "1241413", "85673"],
      withinMs: 150,
    },
    seconds: 3,
    note: "Valiance — Infusion of Light / Shining Light spent: Holy Armaments −3 s",
  },
  // GH #158: Laying Down Arms (DB2 12.1.5.70783 effect 1121857,
  // scripted 15,000 ms, PvP ×1). Two 12.1.5 windows account for the
  // recast with ends and refreshes of the holder's own full Armaments.
  "432866": {
    targets: ["633", "471195"],
    triggerCastIds: [],
    triggerOwnAuraEndIds: ["432496", "432502"],
    ownAuraEndObservedSelf: { "432496": "432459", "432502": "432472" },
    seconds: 15,
    note: "Laying Down Arms — self Armament ends or refreshes: Lay on Hands −15 s",
  },
  // Ace Up Your Sleeve (Outlaw, 381828; GH #176): 「正中眉心每消耗一个连击
  // 点数，便有3%的几率获得4个连击点数并重置其冷却时间」. The proc is logged
  // only as its energize 394120 on the press's own millisecond (605 file
  // 0284fcd9: 21:47:41.978 Between the Eyes + energize, pressed again 0.8 s
  // later).
  "381828": {
    targets: ["315341"],
    triggerCastIds: [],
    triggerEnergizeIds: ["394120"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Ace Up Your Sleeve — the proc (energize 394120) resets Between the Eyes",
  },
  // Gravedigger (Outlaw, 1265863; GH #176): 「当你藏了6颗子弹时，你的下一次
  // 正中眉心不再消耗能量，而是消耗这些子弹，产生6个连击点数，并立即重置其冷却
  // 时间」 — logged as its energize 1279356 on that press's millisecond.
  "1265863": {
    targets: ["315341"],
    triggerCastIds: [],
    triggerEnergizeIds: ["1279356"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Gravedigger — the bullet-fed Between the Eyes (energize 1279356) resets its own cooldown",
  },
  // Summon Doomguard (Demonology, 1276672; GH #176): its own tooltip
  // 「消耗一个恶魔之核可使召唤末日守卫的冷却时间缩短$s2秒」, s2 = 3 s (PvP
  // 1). A Demonic Core 264173 is spent by a Demonbolt 264178.
  "1276672": {
    targets: ["1276672"],
    triggerCastIds: [],
    triggerAuraConsumed: {
      auraIds: ["264173"],
      byCastIds: ["264178"],
      withinMs: 300,
    },
    seconds: 3,
    note: "Summon Doomguard — each Demonic Core spent: −3 s",
  },
  // White Out (Frost, 1281638; GH #176): 「冰枪术使寒冰宝珠的冷却时间缩短
  // ${$s1/1000}.1秒，每粉碎一层冻结额外缩短${$s2/1000}.1秒」 — DB2 1281638
  // s1 500, s2 100: 0.5 s an Ice Lance, plus 0.1 s a Freezing 1221389 stack
  // it shatters. fact12 D17 (T16): the 0.5 s is per Ice Lance HIT (228598 —
  // Splitting Ice's second bolt too), and the stacks are the log's own: the
  // caster's Freezing on the struck unit dropping (REMOVED_DOSE n → m, or
  // REMOVED) in the millisecond of its Ice Lance or Shatter 1246949 hit
  // there (`triggerOwnAuraStacksLost`). 584 downloaded logs, 28 Frozen Orb
  // recast gaps of White Out + Spellfrost Teachings holders: per cast and
  // no stacks (this row before) 7 recasts impossible, up to 7.9 s early
  // (64e9a3f3 r0 1:14 → 1:40, 26.0 s: 72 splinters, 9 casts / 18 hits, 38
  // stacks); per hit with the shattered stacks 1 (a gap whose 2 s are
  // 21 stacks that ran out, no hit — not shattered, left out).
  "1281638": {
    targets: ["84714", "198149"],
    triggerCastIds: [],
    triggerHitIds: ["228598"],
    hitsCountEachRow: true,
    seconds: 0.5,
    note: "White Out — each Ice Lance hit: Frozen Orb −0.5 s",
  },
  "1281638:shatter": {
    talentSpellId: "1281638",
    targets: ["84714", "198149"],
    triggerCastIds: [],
    triggerOwnAuraStacksLost: FREEZING_SHATTER_STACK_LOSS,
    seconds: 0.1,
    note: "White Out — each Freezing stack an Ice Lance shatters: Frozen Orb −0.1 s",
  },
  // GH #158: the six virtual stacks of an ordinary Fingers of Frost use
  // also feed White Out (DB2 1294838, 0.1 s/stack, PvP ×1). Price only the
  // two-talent configuration from the 12.1.5 replay: four base stacks plus
  // Heart of Ice and Polished Focus, one each through label 5382.
  "1281638:fingers": {
    talentSpellId: "1281638",
    targets: ["84714", "198149"],
    triggerCastIds: [],
    triggerBuffedUseTargets: {
      ...FINGERS_OF_FROST_ICE_LANCE,
      exceptSelfAuraId: THERMAL_VOID_AURA_ID,
      withinMs: 0,
      windowMs: 800,
      virtualShatter: {
        ...VIRTUAL_ICE_LANCE_SHATTER,
        requiredTalents: ["1247799", "1261082"],
      },
    },
    seconds: 0.6,
    note: "White Out — confirmed ordinary Fingers of Frost Shatter: Frozen Orb −0.6 s",
  },
  // GH #158: in the verified 12.1.5 setup Thermal Void doubles the six
  // virtual stacks (4 + 1 + 1) on each confirmed landed target. The hit's
  // separate 0.5 s still comes from White Out's ordinary hit rule.
  "1281638:thermal-fingers": {
    talentSpellId: "1281638",
    targets: ["84714", "198149"],
    triggerCastIds: [],
    triggerBuffedUseTargets: THERMAL_ICE_LANCE_SHATTER,
    seconds: 1.2,
    note: "White Out — Thermal Void and Fingers of Frost Shatter: Frozen Orb −1.2 s",
  },
  // Glaciate (Frost, 1247798; T135): "When Ice Lance Shatters a stack of
  // Freezing, the cooldown of Ray of Frost is reduced by 0.10 sec." DB2
  // 12.1.5.70391: SpellEffect 1250249 (aura 4, a dummy, no mask) base 100 ms,
  // PvpMultiplier 1. The shattered stacks are White Out's reading above — the
  // caster's Freezing 1221389 on the struck unit dropping in the millisecond
  // of its Ice Lance / Shatter hit there (`triggerOwnAuraStacksLost`).
  // Ray of Frost has two charges under Hand of Frost: the give-back goes to
  // the charge recharging (`IChargeEffects`).
  "1247798": {
    targets: ["205021"],
    triggerCastIds: [],
    triggerOwnAuraStacksLost: FREEZING_SHATTER_STACK_LOSS,
    seconds: 0.1,
    note: "Glaciate — each Freezing stack an Ice Lance shatters: Ray of Frost −0.1 s",
  },
  // GH #158: Fingers of Frost shatters virtual stacks on each landed
  // target without removing Freezing. DB2 1246769 effect 3 gives four;
  // label 5382 covers it for 1247799 and 1261082 (aura 219, misc 32, +1
  // each). In 12.1.5 and 12.1.7, the confirmed double spend uses the
  // separate twelve-stack rule for Glaciate.
  "1247798:fingers": {
    talentSpellId: "1247798",
    targets: ["205021"],
    triggerCastIds: [],
    triggerBuffedUseTargets: {
      ...FINGERS_OF_FROST_ICE_LANCE,
      exceptSelfAuraId: THERMAL_VOID_AURA_ID,
      thermalVoid: "exclude",
      thermalVoidVerifiedIn1217: true,
      withinMs: 25,
      windowMs: 1000,
      extraSecondsByTalent: { "1247799": 0.1, "1261082": 0.1 },
    },
    seconds: 0.4,
    note: "Glaciate — non-Thermal Fingers of Frost: Ray of Frost −0.4 s per landed Ice Lance target, plus −0.1 s per stack talent",
  },
  "1247798:thermal-fingers": {
    talentSpellId: "1247798",
    targets: ["205021"],
    triggerCastIds: [],
    triggerBuffedUseTargets: {
      ...THERMAL_ICE_LANCE_SHATTER,
      thermalVoidVerifiedIn1217: true,
    },
    seconds: 1.2,
    note: "Glaciate — Thermal Void and Fingers of Frost Shatter: Ray of Frost −1.2 s",
  },
  // Red Thirst (Blood): "Every 10 Runic Power spent reduces the cooldown of
  // Vampiric Blood by 2.0 sec" — s1 2 000, s2 10. Runic Power is ×10 in the
  // log (Death Strike 450 = 45). Holders 13 of 13 recasts under the model,
  // non-holders 0 of 3; replay 12 impossible → 0 at 2 s per 10.
  "205723": {
    targets: ["55233"],
    triggerCastIds: [],
    triggerPowerSpend: { powerType: 6, unitsPerSecond: { base: 50 } },
    seconds: 0,
    note: "Red Thirst — Vampiric Blood −2 s per 10 Runic Power spent",
  },
  // Restless Blades (Outlaw baseline 79096): finishers reduce "many Rogue
  // skills" by `$<cdr>` sec per combo point — dummy 10 (1.0 s), PvpMultiplier
  // 0.8. Combo points are the finisher row's second cost (whole points).
  // DB2 leaves two readings, 1.0 s and 0.8 s. User ruling R119 (2026-11-25,
  // T272): 0.8 s per point — the dummy with its PvP multiplier — for every
  // log. GH #179 (2026-11-03) had picked 1.0 on 12.1.0 logs by one direction
  // alone, the presses the model calls impossible (39 at 0.8 → 3 at 1.0 on
  // 13 files); the other direction — the game refusing a press, `Not yet
  // recovered`, after the model has the spell back — is logged for the
  // log's owner only and hardly shows there (6 judged refusals on the 605
  // logs, none after the model's return at either rate). On the 285 12.1.5
  // logs it does: 45 of 305 judged refusals at 1.0, 0 at 0.8 (0cf7193d r4:
  // Sprint pressed 25.6 s with 33 points spent under Jackpot before its
  // last judged refusal at 46.59 s — under 1.19 s a point with the boost,
  // where 1.0 × 1.4 gives 1.4 — and pressed 48.10 s right after the next
  // Dispatch). An over-credit prints "ready" for a spell that was not; the
  // under-credit left at 0.8 (most 1–4 s short; scan5/t136
  // `restlessBladesPressBeforeBack`) prints a later `back` than the truth.
  // DB2 is the same in 12.1.0 and 12.1.5. Open: 0.8 × 1.4 and about
  // 0.86 × 1.3 fit the tight brackets alike — most are one player's.
  "79096": {
    targets: [
      "13750",
      "315341",
      "13877",
      "271877",
      "195457",
      "381989",
      "51690",
      "1214909",
      "2983",
    ],
    triggerCastIds: [],
    ownedBySpecIds: ["260"],
    triggerPowerSpend: {
      powerType: 4,
      // points per second given back: 1 / 0.8 s (R119)
      unitsPerSecond: { base: 1.25 },
      landsOnPressAfter: true,
      // Triple Threat 1214935 / Jackpot 1214937 (Roll the Bones outcomes,
      // GH #176): aura 108 +30 % on mask 0/0/8192/0 — Restless Blades' own
      // Dragon-Bone Dice 1259481 (T136): 「Bonuses to Restless Blades
      // cooldown reduction are $s3% greater」 — SpellEffect index 2, aura
      // 219 (a flat label modifier) base 10, PvpMultiplier 1: the 30 %
      // becomes 40 % (codex 85-tk-CD-T136-1 #1).
      boosts: [
        {
          whileAuraIds: ["1214935", "1214937"],
          pct: 30,
          addWith: { talentId: "1259481", pct: 10 },
        },
      ],
      // Supercharger 470347 (T136): 「Adrenaline Rush supercharges $m1 combo
      // points. Damaging finishing moves consume a supercharged combo point
      // to function as if they spent $m2 additional combo points」 — dummies
      // 1 and 2, PvpMultiplier 1; Forced Induction 470668 「Increase the
      // bonus … by $s1」, dummy 1. Round-14 audit D24 (ae1d0895): Sprint
      // pressed 98.39 s, Adrenaline Rush 99.94 s, then Dispatch 7, Kidney
      // Shot 5, Between the Eyes 7 / 6 / 5 under Triple Threat — 30 points,
      // 42.0 s at 40 %, back 116.4 s; Sprint was pressed again at 115.35 s.
      // With the first damaging finisher counted 3 points more (holder of
      // both): 46.2 s, back 112.2 s. A press while a point is still in hand
      // adds another (Preparation resets Adrenaline Rush); a finisher whose
      // cost the log does not state takes its point all the same.
      // Coup de Grace (Trickster, 441423; T136): 「your next Dispatch will be
      // performed as a Coup de Grace, functioning as if it had consumed $s3
      // additional combo points」 — SpellEffect index 2, a dummy, base 5,
      // PvpMultiplier 1. The Coup de Grace row 441776 states the 7 points it
      // spent. 0284fcd9 r4: Blade Flurry pressed 108.50 s and again
      // 118.12 s on the 30 s model with a Dispatch (7) and a Coup de Grace
      // (7) between them under Jackpot with Dragon-Bone Dice (40 %) — at
      // 0.8 s a point 15.7 s given back, 4.7 s short; with the 5 more,
      // 21.3 s.
      extraSpends: [{ castIds: ["441776"], extra: 5 }],
      // the ids and the amounts are the duration model's table
      // (`SUPERCHARGED_FINISHERS`): one fact, two readers
      supercharged: {
        talentId: SUPERCHARGED_FINISHERS.talentSpellId,
        byCastIds: SUPERCHARGED_FINISHERS.bySpec["260"]!.chargeCastIds,
        pointsPerRank: 1,
        finisherIds: SUPERCHARGED_FINISHERS.bySpec["260"]!.finisherCastIds,
        extra: SUPERCHARGED_FINISHERS.pointsPerCharge,
        extraWith: {
          talentId: SUPERCHARGED_FINISHERS.bonusTalentSpellId,
          extra: SUPERCHARGED_FINISHERS.bonusPoints,
        },
      },
      // GH #198 (user ruling 2026-11-07): a Fang Strike Dispatch (Outlaw
      // 12.1 4pc 1296589, buff 1301405) logs no combo-point cost; counted
      // at the maximum. 11 Outlaw logs, 39 Sprint intervals: recasts before
      // the model 2 → 1 (the third needs a finisher logged ≤ 0.1 s before
      // the press). The opposite side — 7–8 intervals where Sprint failed
      // `not yet recovered` after the model called it back — was left open
      // then; at R119's rate no judged refusal on the 12.1.5 logs comes
      // after the model's return. User ruling R120 (2026-11-25, T272): a Coup de Grace under
      // Fang Strike logs no cost either and counts the same way — the
      // maximum, plus its 5 (`extraSpends`).
      freeSpendAsMax: {
        castIds: ["2098", "441776"],
        consumedAuraId: "1301405",
        // 12.1.7.71319: Outlaw 4pc 1296589 effect 1319250 triggers
        // Fang Strike for 15s. Prefix pricing needs the opening set.
        set: "2064",
        durationMs: 15000,
        withinMs: 100,
      },
    },
    seconds: 0,
    note: "Restless Blades — Outlaw finishers: −0.8 s per combo point on Adrenaline Rush and the Outlaw kit",
  },
  // Brewmaster brews (pipeline T270). Tooltips at 12.1.5.70391:
  //  - Keg Smash 121253 `$?a322120[… reduces the remaining cooldown on all
  //    Brews by $s4 sec]`: SpellEffect index 3, a dummy, base 3, PvP 1 —
  //    under Shuffle 322120 (a Brewmaster talent).
  //  - Tiger Palm 100780 `$?a137023[… all Brews … by $s3 sec]`: index 2,
  //    base 1, PvP 1 — the Brewmaster spec aura, so baseline for 268.
  //  - Face Palm 389942: Tiger Palm's reduction `${$s3/1000}.1` more: index
  //    2, base 500 → 0.5 s.
  //  - Blackout Combo 196736 → buff 228563: a Keg Smash it empowers takes
  //    `$s3` more off (228563 index 2, base 2); Meditative Focus 1271105
  //    (Brewmaster branch) `${$s3/1000}.1` more again (index 2, base 1000 →
  //    1.0 s). The buff's REMOVED sits in the empowered cast's millisecond
  //    (0–1 ms, 125/125 in 41243fd2; 112 by Tiger Palm, 13 by Keg Smash).
  //  - Black Ox Brew 115399: "refills your Energy and Purifying Brew charges
  //    and gives one charge of Celestial Brew or Celestial Infusion".
  // "Brews" is a server script's set, no DB2 label of its own (22 / 16 / 292
  // are every monk spell's); the brews this reads: Celestial Brew 322507,
  // Celestial Infusion 1241059, Purifying Brew 119582, Fortifying Brew
  // 115203, Black Ox Brew 115399 — all pressed in the corpus.
  // Corpus (12.1.5, the only Brewmaster in 605 + 1215: 41243fd2, six rounds,
  // 31 Celestial Brew presses, holder of Light Brewing −20 % and Endless
  // Draught +1 charge → 2 charges of 72 s): presses with no charge back
  // under the model 18 with none of this; 1 with Keg Smash / Tiger Palm /
  // Black Ox Brew alone (55.404 s, 5.3 s short); 0 with Face Palm,
  // Blackout Combo and Meditative Focus too.
  "322120": {
    targets: BREWS,
    triggerCastIds: ["121253"],
    seconds: 3,
    note: "Shuffle — Keg Smash: every Brew −3 s",
  },
  // Tiger Palm's two give it on a landed hit only (a parried or dodged one
  // gives nothing — SimulationCraft's `tiger_palm_t::execute` returns on
  // `result_is_miss` before both `brews.adjust`; codex 85-tk-L6-T270-1 #1:
  // 41243fd2 r2 33.150 s, PARRY 1 ms later); a hit a shield soaked whole
  // landed (`landedHitRows`). Keg Smash's give it per cast.
  "137023": {
    targets: BREWS,
    triggerCastIds: [],
    triggerHitIds: ["100780"],
    maxHitsPerUse: 1,
    ownedBySpecIds: ["268"],
    seconds: 1,
    note: "Brewmaster — Tiger Palm: every Brew −1 s",
  },
  "389942": {
    targets: BREWS,
    triggerCastIds: [],
    triggerHitIds: ["100780"],
    maxHitsPerUse: 1,
    seconds: 0.5,
    note: "Face Palm — Tiger Palm: every Brew −0.5 s more",
  },
  "196736": {
    targets: BREWS,
    triggerCastIds: [],
    triggerAuraConsumed: {
      auraIds: ["228563"],
      byCastIds: ["121253"],
      withinMs: BLACKOUT_COMBO_SPENT_MS,
    },
    seconds: 2,
    note: "Blackout Combo — an empowered Keg Smash: every Brew −2 s more",
  },
  "1271105": {
    targets: BREWS,
    triggerCastIds: [],
    triggerAuraConsumed: {
      auraIds: ["228563"],
      byCastIds: ["121253"],
      withinMs: BLACKOUT_COMBO_SPENT_MS,
    },
    requiresTalentId: "196736",
    seconds: 1,
    note: "Meditative Focus — a Blackout Combo Keg Smash: every Brew −1 s more",
  },
  "115399": {
    targets: ["322507", "1241059"],
    triggerCastIds: ["115399"],
    // the press proves the choice node's pick (codex 85-tk-L6-T270-1 #3)
    ownedBySpecIds: ["268"],
    seconds: Number.POSITIVE_INFINITY,
    oneCharge: true,
    note: "Black Ox Brew — one charge of Celestial Brew / Celestial Infusion",
  },
  "115399:119582": {
    talentSpellId: "115399",
    targets: ["119582"],
    triggerCastIds: ["115399"],
    ownedBySpecIds: ["268"],
    seconds: Number.POSITIVE_INFINITY,
    note: "Black Ox Brew — every Purifying Brew charge back",
  },
};

/** Hits of one use land together; rows of `triggerHitIds` further apart than
 * this are different uses (`maxHitsPerUse` and the one-credit-per-unit rule
 * count per use). The Wildfire Bomb's explosion rows sit within 0.1 s of
 * each other. Two bombs are at least a global cooldown apart when CAST
 * (0.75 s at the haste floor), but they are projectiles: the second can be
 * thrown from closer, so their IMPACTS can be nearer than the casts — a
 * window of 1 s merged two bombs landing 0.8–0.96 s apart on one enemy and,
 * with one credit per unit, dropped the second (review 40-FT-70,
 * 2026-10-11). 0.3 s is three times one explosion's spread and under the
 * closest two impacts can get (a 0.75 s cast gap less the ~0.3 s of flight
 * a unit can close in that time). */
export const EVENT_HIT_SAME_USE_MS = 300;

/** A logged removal this close to the DB2 duration can be natural expiry. */
export const AURA_EXPIRY_LOG_SLACK_MS = 100;

/**
 * When an aura of `auraIds` the unit sourced ended (epoch ms, ascending) —
 * `triggerOwnAuraEndIds`' reading: every SPELL_AURA_REMOVED / REFRESH row
 * the unit sourced, wherever the aura sat, plus the ends the log left out on
 * the unit itself (GH #179 batch 3c). An APPLIED of its own aura on itself
 * while the last one has no end row ended that one there — no later than its
 * DB2 duration after its own APPLIED; the last one with no end row ends its
 * duration after its APPLIED; no inferred end lies past `untilMs`. An APPLIED in a re-state batch (`isResyncBatchAt`:
 * the log re-listing the unit's auras after a stall — 83 of the 106 such
 * re-applies in the 605 files) is the same aura still up and ends nothing.
 * 605 files, own APPLIED with no end row before the next: Ice Barrier 11
 * of 1,113, Blazing 6 of 1,103, Prismatic 4 of 631, Alter Time 2 of 822
 * (outside re-state batches); 18 more still open at the round's end.
 */
export function ownAuraEndTimesMs(
  unit: Partial<
    Pick<
      ICombatUnit,
      "actionOut" | "actionIn" | "auraEvents" | "spellCastEvents" | "id"
    >
  >,
  auraIds: readonly string[],
  /** the round's end (epoch ms): no end is inferred past it — the log goes
   * on recording a unit after the round is decided (codex review of batch
   * 3c round 2). Absent → the logged end rows only. */
  untilMs?: number,
  /** `ownAuraEndNotTaken`: a REMOVED on the unit itself that a SPELL_DISPEL /
   * SPELL_STOLEN of the aura on it sits beside is left out, and so is every
   * end of a copy on another unit (the one a thief holds) */
  notTaken?: boolean,
  observedSelf?: {
    fromMs: number;
    energizeByAura: Readonly<Record<string, string>>;
  },
  returnEvidence?: IEventCooldownReduction["ownAuraEndReturnEvidence"],
): number[] {
  const out: number[] = [];
  const rows = (unit.actionOut ?? []).filter((e) =>
    auraIds.includes(String(e.spellId)),
  );
  const isEnd = (e: (typeof rows)[number]) =>
    e.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
    e.logLine.event === LogEvent.SPELL_AURA_REFRESH;
  if (observedSelf) {
    const self = unit.id;
    if (!self) return [];
    const own = rows
      .filter(
        (e) =>
          e.srcUnitId === self &&
          e.destUnitId === self &&
          e.logLine.timestamp >= observedSelf.fromMs &&
          e.logLine.timestamp < (untilMs ?? Infinity),
      )
      .sort(
        (a, b) =>
          a.logLine.timestamp - b.logLine.timestamp ||
          (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
      );
    const energize = new Set(
      (unit.actionOut ?? [])
        .filter(
          (e) =>
            e.logLine.event === LogEvent.SPELL_ENERGIZE &&
            e.srcUnitId === self &&
            e.destUnitId === self,
        )
        .map((e) => `${e.spellId}@${e.logLine.timestamp}`),
    );
    const open = new Set<string>();
    const lastEnd = new Map<string, number>();
    for (const e of own) {
      const id = String(e.spellId);
      const at = e.logLine.timestamp;
      const ev = e.logLine.event;
      if (ev !== LogEvent.SPELL_AURA_APPLIED && !isEnd(e)) continue;
      if (
        ev !== LogEvent.SPELL_AURA_REMOVED &&
        unit.auraEvents &&
        !energize.has(`${observedSelf.energizeByAura[id]}@${at}`) &&
        isResyncBatchAt({ id: self, auraEvents: unit.auraEvents }, at)
      ) {
        open.delete(id);
        continue;
      }
      if (ev === LogEvent.SPELL_AURA_APPLIED) {
        open.add(id);
        continue;
      }
      if (!open.has(id)) continue;
      if (lastEnd.get(id) !== at) {
        out.push(at);
        lastEnd.set(id, at);
      }
      if (ev === LogEvent.SPELL_AURA_REMOVED) open.delete(id);
    }
    return out;
  }
  const takes = notTaken
    ? (unit.actionIn ?? []).filter(
        (x) =>
          (x.logLine.event === LogEvent.SPELL_DISPEL ||
            x.logLine.event === LogEvent.SPELL_STOLEN) &&
          x.destUnitId === unit.id &&
          auraIds.includes(String(x.extraSpellId)),
      )
    : [];
  const taken = (e: (typeof rows)[number]) =>
    e.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
    e.destUnitId === unit.id &&
    takes.some(
      (x) =>
        String(x.extraSpellId) === String(e.spellId) &&
        Math.abs(x.logLine.timestamp - e.logLine.timestamp) <=
          ALLY_DISPEL_MATCH_TOLERANCE_S * 1000,
    );
  // …and so is the copy a thief holds: its end is not the unit's
  const elsewhere = (e: (typeof rows)[number]) =>
    notTaken === true && unit.id !== undefined && e.destUnitId !== unit.id;
  for (const e of rows)
    if (isEnd(e) && !taken(e) && !elsewhere(e)) out.push(e.logLine.timestamp);
  const self = unit.id;
  if (self === undefined || (untilMs === undefined && !returnEvidence))
    return out;
  const returnMs = returnEvidence && [
    ...(unit.spellCastEvents ?? [])
      .filter(
        (e) =>
          e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          e.srcUnitId === self &&
          String(e.spellId) === returnEvidence.castId,
      )
      .map((e) => e.logLine.timestamp),
    ...(unit.actionOut ?? [])
      .filter(
        (e) =>
          e.logLine.event === LogEvent.SPELL_HEAL &&
          e.srcUnitId === self &&
          e.destUnitId === self &&
          String(e.spellId) === returnEvidence.healId,
      )
      .map((e) => e.logLine.timestamp),
  ];
  // the unit's own copy in log order (a same-millisecond REMOVED after an
  // APPLIED is that aura removed at once, not the one before it — codex
  // review of batch 3c #1)
  const own = rows
    .filter(
      (e) =>
        e.destUnitId === self &&
        e.srcUnitId === self &&
        (isEnd(e) || e.logLine.event === LogEvent.SPELL_AURA_APPLIED),
    )
    .sort(
      (a, b) =>
        a.logLine.timestamp - b.logLine.timestamp ||
        (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
    );
  const open = new Map<string, number>();
  const lastsMs = (id: string) =>
    (spellEffectData[id]?.durationSeconds ?? 0) * 1000;
  const infer = (ms: number) => {
    if (untilMs !== undefined && ms <= untilMs) out.push(ms);
  };
  // an end row that is the open aura's, logged right after the APPLIED of
  // the next one in the same millisecond (a recast): read once, as that end
  const endOfPrevious = new Map<(typeof own)[number], number>();
  const earlyWithoutReturn = new Set<number>();
  for (let i = 0; i < own.length; i++) {
    const e = own[i]!;
    const id = String(e.spellId);
    const at = e.logLine.timestamp;
    if (e.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      const appliedAt = endOfPrevious.get(e) ?? open.get(id);
      if (
        returnMs &&
        appliedAt !== undefined &&
        at - appliedAt < lastsMs(id) - AURA_EXPIRY_LOG_SLACK_MS &&
        !returnMs.some((ms) => Math.abs(ms - at) <= CAST_ROW_LAG_MAX_MS)
      )
        earlyWithoutReturn.add(at);
      if (!endOfPrevious.has(e)) open.delete(id);
      continue;
    }
    // a recast over a live one: that one ended, this one is up
    if (e.logLine.event === LogEvent.SPELL_AURA_REFRESH) {
      open.set(id, at);
      continue;
    }
    if (
      unit.auraEvents &&
      isResyncBatchAt({ id: self, auraEvents: unit.auraEvents }, at)
    )
      continue;
    const prev = open.get(id);
    // (one opened in this very millisecond is this aura's own row pair)
    if (prev !== undefined && prev < at) {
      const sameMsEnd = own
        .slice(i + 1)
        .find(
          (n) =>
            String(n.spellId) === id && n.logLine.timestamp === at && isEnd(n),
        );
      // …only while the open one can still be up: one already past its
      // duration ended then, and this end row is the new one's (codex 3c
      // round 3)
      const prevLive = lastsMs(id) === 0 || prev + lastsMs(id) >= at;
      if (sameMsEnd && prevLive) endOfPrevious.set(sameMsEnd, prev);
      else infer(Math.min(prev + lastsMs(id), at));
    }
    open.set(id, at);
  }
  // the last one with no end row: its duration after its APPLIED, inside the
  // round (d510865c r5: a stolen Alter Time applied at 0:24, never REMOVED —
  // its return reset Shimmer, pressed again at 1:46, 24 s into a 28.5 s
  // recharge)
  for (const [id, at] of open) if (lastsMs(id) > 0) infer(at + lastsMs(id));
  return out.filter((ms) => !earlyWithoutReturn.has(ms)).sort((a, b) => a - b);
}

/**
 * When a reduction's triggers fired for `unit` (epoch ms, ascending) — the
 * ONE reading of "a trigger happened" for the ledger (`extractMajorCooldowns`),
 * the [RES] utility entries (`resUtilityCds`) and the interrupt cooldown
 * (`interruptReadyAtMs`), which all get it through `eventTriggersFor`: the
 * unit's own successful casts of `triggerCastIds`, plus, for a per-hit
 * talent, its damage rows of `triggerHitIds` (and the hits a shield soaked
 * whole, logged as an ABSORB miss), at most `maxHitsPerUse` per use; for a
 * fade talent, each of its summons of `triggerSummonIds` `summonFadeMs` after
 * the summon.
 */
/** A unit another unit owns, as `creatureFadeWindows` reads it. */
export type OwnedUnit = Pick<
  ICombatUnit,
  "id" | "actionOut" | "actionIn" | "spellCastEvents"
> &
  Partial<Pick<ICombatUnit, "castStartEvents" | "damageIn" | "deathRecords">>;

/** The round's units `holderId` owns (the parser's `ownerId`: a SPELL_SUMMON
 * row's source, else the advanced log's owner field), the holder itself
 * left out. */
export function unitsOwnedBy<U extends OwnedUnit & { ownerId?: string }>(
  units: Readonly<Record<string, U>> | undefined,
  holderId: string | undefined,
): U[] {
  if (!units || !holderId) return [];
  return Object.values(units).filter(
    (u) => u.ownerId === holderId && u.id !== holderId,
  );
}

/** Where a summoned creature can have faded (epoch ms). */
export interface ICreatureFadeWindow {
  id: string;
  /** its SPELL_SUMMON row; for a creature the log ties to the holder only
   * through the owner field, its first row (no earlier than the spawn) */
  spawnMs: number;
  /** the last instant the log shows it alive: its last own cast start or
   * success, else the spawn; never past its logged death */
  lowerMs: number;
  /** the latest it can have faded: spawn + its longest life, or its last own
   * cast when that is later; its logged death when that is earlier */
  upperMs: number;
  ownerOnly: boolean;
}

/** The fade windows of the creatures `lifeMs` names that the holder summoned
 * or owns (GH #235, pipeline T399). The window's end is never before the
 * game's fade: a cast proves the creature alive, the spawn is never later
 * than the row read for it, the life is the longest seen. A logged death
 * (`nonPlayerUnitKill`: its overkill row or its UNIT_DIED, the reading the
 * [UNIT DESTROYED] line prints) is the fade: it caps both ends (M8 review
 * 80-PIPE-267-M8 #7, eee45a66 r1: a Grove Guardian summoned 0:17.671 died
 * 0:19.261, credited 0:26.671 before). */
export function creatureFadeWindows(
  holder: Partial<Pick<ICombatUnit, "actionOut">>,
  summonIds: readonly string[],
  lifeMs: Readonly<Record<string, number>>,
  ownedUnits: readonly OwnedUnit[] = [],
): ICreatureFadeWindow[] {
  const npcOf = (id: string) =>
    id.startsWith("Creature-") ? (id.split("-")[5] ?? "") : "";
  const byId = new Map(ownedUnits.map((u) => [u.id, u]));
  const lastCastMs = (c: OwnedUnit | undefined, fromMs: number) => {
    let last = Number.NEGATIVE_INFINITY;
    for (const e of [
      ...(c?.spellCastEvents ?? []),
      ...(c?.castStartEvents ?? []),
    ])
      if (e.logLine.timestamp >= fromMs && e.logLine.timestamp > last)
        last = e.logLine.timestamp;
    return last;
  };
  const windowOf = (
    id: string,
    spawnMs: number,
    life: number,
    ownerOnly: boolean,
  ): ICreatureFadeWindow => {
    const c = byId.get(id);
    const cast = lastCastMs(c, spawnMs);
    const killMs = c
      ? nonPlayerUnitKill({
          damageIn: c.damageIn ?? [],
          deathRecords: c.deathRecords ?? [],
        } as unknown as ICombatUnit)?.timestamp
      : undefined;
    const died =
      killMs !== undefined && killMs >= spawnMs
        ? killMs
        : Number.POSITIVE_INFINITY;
    return {
      id,
      spawnMs,
      lowerMs: Math.min(Math.max(spawnMs, cast), died),
      upperMs: Math.min(Math.max(spawnMs + life, cast), died),
      ownerOnly,
    };
  };
  const out: ICreatureFadeWindow[] = [];
  const summoned = new Set<string>();
  for (const e of holder.actionOut ?? []) {
    if (e.logLine.event !== LogEvent.SPELL_SUMMON) continue;
    summoned.add(e.destUnitId);
    if (!summonIds.includes(String(e.spellId))) continue;
    const life = lifeMs[npcOf(e.destUnitId)];
    if (life !== undefined)
      out.push(windowOf(e.destUnitId, e.logLine.timestamp, life, false));
  }
  for (const c of ownedUnits) {
    if (summoned.has(c.id)) continue;
    const life = lifeMs[npcOf(c.id)];
    if (life === undefined) continue;
    let first = Number.POSITIVE_INFINITY;
    for (const e of [...(c.actionOut ?? []), ...(c.actionIn ?? [])])
      if (e.logLine.timestamp < first) first = e.logLine.timestamp;
    if (Number.isFinite(first)) out.push(windowOf(c.id, first, life, true));
  }
  return out.sort((x, y) => x.spawnMs - y.spawnMs);
}

/** The fade instants a `creatureLifeMs` row credits: each window's end.
 * An owner-field-only creature's window that a press of one of the row's
 * `targets` falls inside is dropped: its spawn is only bounded, the fade
 * may have come before that press (and fed the cooldown it ended) or after
 * it, so neither cooldown is credited (codex 85-claude-b-T399-1 #1). A
 * summoned creature's window across a press is credited at its end, on the
 * new cooldown: the game does so — dropping those turned 3 + 6 allowed Tree
 * of Life presses on the 605 + 1215 impossible (e50442f 104.0 s: three
 * guardians whose last casts lie 0.2-0.9 s before the 27.7 s press), user
 * ruling 2026-11-30. A shift back into a form still up is no press
 * (`isFormReshiftCast`). */
export function creatureFadeTimesMs(
  holder: Partial<
    Pick<ICombatUnit, "id" | "actionOut" | "spellCastEvents" | "auraEvents">
  >,
  r: Pick<
    IEventCooldownReduction,
    "targets" | "triggerSummonIds" | "creatureLifeMs" | "creatureLifeTalent"
  >,
  ownedUnits: readonly OwnedUnit[] = [],
  /** the holder's talents, for `creatureLifeTalent`; absent → the longer
   * life */
  holds?: (talentSpellId: string) => boolean,
): number[] {
  if (!r.creatureLifeMs) return [];
  const t = r.creatureLifeTalent;
  const lifeMs: Record<string, number> = { ...r.creatureLifeMs };
  if (t)
    for (const [id, ms] of Object.entries(t.lifeMs))
      lifeMs[id] = holds
        ? holds(t.talentSpellId)
          ? ms
          : (lifeMs[id] ?? ms)
        : Math.max(ms, lifeMs[id] ?? 0);
  const presses = (holder.spellCastEvents ?? [])
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        r.targets.includes(String(e.spellId)) &&
        // a shift back into a form still up is no press (codex
        // 85-claude-b-T399-2 #1: 0284fcd9 r0 167.1 s)
        !isFormReshiftCast(
          { id: holder.id ?? "", auraEvents: holder.auraEvents ?? [] },
          e,
        ),
    )
    .map((e) => e.logLine.timestamp);
  return creatureFadeWindows(
    holder,
    r.triggerSummonIds ?? [],
    lifeMs,
    ownedUnits,
  )
    .filter(
      (w) =>
        !w.ownerOnly || !presses.some((p) => p > w.lowerMs && p <= w.upperMs),
    )
    .map((w) => w.upperMs);
}

/** How far from an aura's application a cast row of its id still is that
 * application's (`triggerSelfAuraAppliedNoCastIds`). */
export const AURA_WITHOUT_CAST_ROW_MS = 500;

export function eventTriggerTimesMs(
  unit: Pick<ICombatUnit, "spellCastEvents" | "damageOut" | "missesOut"> &
    Partial<Pick<ICombatUnit, "actionOut" | "actionIn" | "auraEvents" | "id">>,
  r: Pick<
    IEventCooldownReduction,
    | "triggerCastIds"
    | "triggerFatalEcho"
    | "triggerHitIds"
    | "maxHitsPerUse"
    | "simultaneousUses"
    | "triggerSummonIds"
    | "summonFadeMs"
    | "creatureLifeMs"
    | "creatureLifeTalent"
    | "targets"
    | "triggerInterruptIds"
    | "triggerOwnAuraEndIds"
    | "ownAuraEndNotTaken"
    | "ownAuraEndObservedSelf"
    | "ownAuraEndReturnEvidence"
    | "triggerSelfAuraAppliedIds"
    | "triggerCritHitUses"
    | "triggerSelfBuffSpentByCast"
    | "triggerSelfAuraAppliedNoCastIds"
    | "triggerEnergizeIds"
    | "triggerCastSchoolMask"
    | "hitsCountEachRow"
    | "minHitsPerUse"
  >,
  /** the round's end (epoch ms), for the aura ends the log left out
   * (`ownAuraEndTimesMs`) */
  untilMs?: number,
  /** the units the holder owns (`unitsOwnedBy`), for `creatureLifeMs`:
   * their casts and the owner-field-only ones; absent → the summoned ones
   * alone, on spawn + life */
  ownedUnits?: readonly OwnedUnit[],
  /** the holder's talents, for `creatureLifeTalent`; absent → the longer
   * life */
  holds?: (talentSpellId: string) => boolean,
  /** Start of the analyzed round for observed self-aura lifetimes. */
  fromMs?: number,
): number[] {
  const schoolMask = r.triggerCastSchoolMask;
  const out = unit.spellCastEvents
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        (r.triggerCastIds.includes(String(e.spellId)) ||
          (schoolMask !== undefined &&
            ((spellSchoolMask(String(e.spellId)) ?? 0) & schoolMask) !== 0)),
    )
    .map((e) => e.logLine.timestamp);
  const appliedIds = r.triggerSelfAuraAppliedIds;
  if (r.triggerFatalEcho)
    out.push(
      ...fatalEchoExpiryReapplications(
        unit.actionOut ?? [],
        unit.spellCastEvents,
        r.triggerFatalEcho.auraId,
        r.triggerFatalEcho.seedId,
      ),
    );
  if (appliedIds?.length)
    for (const e of unit.actionOut ?? [])
      if (
        e.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        e.destUnitId === e.srcUnitId &&
        appliedIds.includes(String(e.spellId))
      )
        out.push(e.logLine.timestamp);
  if (r.triggerCritHitUses)
    out.push(...critHitUseTimesMs(unit, r.triggerCritHitUses));
  const spent = r.triggerSelfBuffSpentByCast;
  if (spent) {
    const castMs = unit.spellCastEvents
      .filter(
        (e) =>
          e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          spent.byCastIds.includes(String(e.spellId)),
      )
      .map((e) => e.logLine.timestamp);
    for (const e of unit.actionOut ?? [])
      if (
        e.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
        e.destUnitId === e.srcUnitId &&
        String(e.spellId) === spent.auraId &&
        castMs.some(
          (ms) =>
            ms <= e.logLine.timestamp &&
            e.logLine.timestamp - ms <= spent.withinMs,
        )
      )
        out.push(e.logLine.timestamp);
  }
  const uncastIds = r.triggerSelfAuraAppliedNoCastIds;
  if (uncastIds?.length) {
    const castMs = unit.spellCastEvents
      .filter(
        (e) =>
          e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          uncastIds.includes(String(e.spellId)),
      )
      .map((e) => e.logLine.timestamp);
    // an APPLIED of an aura that is already up is the log re-stating it,
    // not an application (codex 85-tk-L3-T240-1e #4: 62d13045 r3, the tea
    // cast and applied at 82.950 s and re-stated in a 24-aura batch at
    // 85.334 s): the id must have come off since its last APPLIED
    const up = new Set<string>();
    const rows = (unit.actionOut ?? [])
      .filter(
        (e) =>
          e.destUnitId === e.srcUnitId && uncastIds.includes(String(e.spellId)),
      )
      .sort(
        (a, b) =>
          a.logLine.timestamp - b.logLine.timestamp ||
          (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
      );
    for (const e of rows) {
      const id = String(e.spellId);
      if (e.logLine.event === LogEvent.SPELL_AURA_REMOVED) up.delete(id);
      if (e.logLine.event !== LogEvent.SPELL_AURA_APPLIED) continue;
      const restated = up.has(id);
      up.add(id);
      if (
        !restated &&
        !castMs.some(
          (c) => Math.abs(c - e.logLine.timestamp) <= AURA_WITHOUT_CAST_ROW_MS,
        )
      )
        out.push(e.logLine.timestamp);
    }
  }
  const energizeIds = r.triggerEnergizeIds;
  if (energizeIds?.length)
    for (const e of unit.actionOut ?? [])
      if (
        e.logLine.event === LogEvent.SPELL_ENERGIZE &&
        energizeIds.includes(String(e.spellId))
      )
        out.push(e.logLine.timestamp);
  const auraEndIds = r.triggerOwnAuraEndIds;
  if (auraEndIds?.length)
    out.push(
      ...ownAuraEndTimesMs(
        unit,
        auraEndIds,
        untilMs,
        r.ownAuraEndNotTaken,
        r.ownAuraEndObservedSelf
          ? {
              fromMs: fromMs ?? -Infinity,
              energizeByAura: r.ownAuraEndObservedSelf,
            }
          : undefined,
        r.ownAuraEndReturnEvidence,
      ),
    );
  const interruptIds = r.triggerInterruptIds;
  if (interruptIds?.length)
    for (const e of unit.actionOut ?? [])
      if (
        e.logLine.event === LogEvent.SPELL_INTERRUPT &&
        interruptIds.includes(String(e.spellId))
      )
        out.push(e.logLine.timestamp);
  const summonIds = r.triggerSummonIds;
  if (r.creatureLifeMs)
    out.push(...creatureFadeTimesMs(unit, r, ownedUnits, holds));
  else if (summonIds?.length)
    for (const e of unit.actionOut ?? [])
      if (
        e.logLine.event === LogEvent.SPELL_SUMMON &&
        summonIds.includes(String(e.spellId))
      )
        out.push(e.logLine.timestamp + (r.summonFadeMs ?? 0));
  const hitIds = r.triggerHitIds;
  if (hitIds?.length) {
    const hits = landedHitRows(unit, hitIds)
      .map((e) => ({ t: e.logLine.timestamp, dest: e.destUnitId }))
      .sort((a, b) => a.t - b.t);
    if (r.hitsCountEachRow) {
      out.push(...hits.map((h) => h.t));
      return out.sort((a, b) => a - b);
    }
    if (r.minHitsPerUse !== undefined) {
      // one trigger per use that struck enough distinct units
      let start = Number.NEGATIVE_INFINITY;
      let units = new Set<string>();
      const flush = () => {
        if (units.size >= r.minHitsPerUse!) out.push(start);
      };
      for (const { t, dest } of hits) {
        if (t - start > EVENT_HIT_SAME_USE_MS) {
          flush();
          start = t;
          units = new Set();
        }
        if (dest) units.add(dest);
      }
      flush();
      return out.sort((a, b) => a - b);
    }
    const cap = r.maxHitsPerUse ?? Number.POSITIVE_INFINITY;
    let useStart = Number.NEGATIVE_INFINITY;
    // One use credits each unit it hits once — "per enemy hit", not per
    // logged row: a second row on the same unit inside the use (a hit and
    // the part of it a shield soaked, a re-logged hit) is the same enemy
    // (codex review 45-FT-101, 2026-10-11).
    // unit → its rows inside the current use window; with
    // `simultaneousUses` the k-th row of a unit is the k-th use's hit on it
    let rowsOfUnit = new Map<string, number>();
    // use index → units that use has credited
    let creditedOfUse: number[] = [];
    for (const { t, dest } of hits) {
      if (t - useStart > EVENT_HIT_SAME_USE_MS) {
        useStart = t;
        rowsOfUnit = new Map();
        creditedOfUse = [];
      }
      // a row that names no destination is not evidence of another enemy
      // (the parser allows an empty one — review 40-FT-72)
      if (!dest) continue;
      const use = rowsOfUnit.get(dest) ?? 0;
      if (use > 0 && !r.simultaneousUses) continue;
      rowsOfUnit.set(dest, use + 1);
      if ((creditedOfUse[use] ?? 0) < cap) {
        out.push(t);
        creditedOfUse[use] = (creditedOfUse[use] ?? 0) + 1;
      }
    }
  }
  return out.sort((a, b) => a - b);
}

/** The unit's own hit rows of `hitIds` that landed — a SPELL_DAMAGE, or a
 * SPELL_MISSED a shield ABSORBed; an immune, reflected or dodged one is no
 * hit. The one reading of "an enemy hit by X" for every trigger kind. */
export function landedHitRows(
  unit: Pick<ICombatUnit, "damageOut"> &
    Partial<Pick<ICombatUnit, "missesOut">>,
  hitIds: readonly string[],
): Array<
  | ICombatUnit["damageOut"][number]
  | NonNullable<ICombatUnit["missesOut"]>[number]
> {
  return [
    ...unit.damageOut.filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_DAMAGE &&
        hitIds.includes(String(e.spellId)),
    ),
    ...(unit.missesOut ?? []).filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_MISSED &&
        e.missType === "ABSORB" &&
        hitIds.includes(String(e.spellId)),
    ),
  ];
}

/** `triggerCritHitUses`: the instant of the first critical row of each use
 * of the unit's landed hits of `c.hitIds` that has one — none for a use
 * whose `singleTargetOnlyIds` rows reached two or more units. */
export function critHitUseTimesMs(
  unit: Pick<ICombatUnit, "damageOut"> &
    Partial<Pick<ICombatUnit, "missesOut">>,
  c: NonNullable<IEventCooldownReduction["triggerCritHitUses"]>,
): number[] {
  const rows = landedHitRows(unit, c.hitIds)
    .map((e) => ({
      t: e.logLine.timestamp,
      id: String(e.spellId),
      dest: e.destUnitId,
      crit: (e as { crit?: true }).crit === true,
    }))
    .sort((a, b) => a.t - b.t);
  const out: number[] = [];
  let use: typeof rows = [];
  const flush = () => {
    if (!use.length) return;
    const wide = (c.singleTargetOnlyIds ?? []).some(
      (id) =>
        new Set(use.filter((r) => r.id === id).map((r) => r.dest)).size > 1,
    );
    const crit = use.find((r) => r.crit);
    if (!wide && crit) out.push(crit.t);
  };
  for (const r of rows) {
    if (use.length && r.t - use[0]!.t > c.sameUseMs) {
      flush();
      use = [];
    }
    use.push(r);
  }
  flush();
  return out;
}

/**
 * `triggerOwnAuraStacksLost`: one instant per stack of the unit's own aura
 * lost on a unit in the millisecond of one of its own landed hits there
 * (`landedHitRows`: an immune or reflected Ice Lance shatters nothing). Stacks
 * are read off the unit's own aura rows in log order (APPLIED 1 — a
 * restated one keeps the count —, a DOSE row's count, REMOVED 0).
 */
export function ownAuraStacksLostTimesMs(
  unit: Pick<ICombatUnit, "damageOut"> &
    Partial<Pick<ICombatUnit, "missesOut" | "actionOut">>,
  c: NonNullable<IEventCooldownReduction["triggerOwnAuraStacksLost"]>,
): number[] {
  const out: number[] = [];
  for (const { atMs, stacks } of ownAuraStackLosses(unit, c))
    for (let i = 0; i < stacks; i++) out.push(atMs);
  return out;
}

function ownAuraStackLosses(
  unit: Pick<ICombatUnit, "damageOut"> &
    Partial<Pick<ICombatUnit, "missesOut" | "actionOut">>,
  c: NonNullable<IEventCooldownReduction["triggerOwnAuraStacksLost"]>,
): Array<{ atMs: number; dest: string; stacks: number }> {
  const hitAt = new Set<string>();
  for (const e of landedHitRows(unit, c.atOwnHitIds))
    if (e.destUnitId) hitAt.add(`${e.destUnitId}@${e.logLine.timestamp}`);
  const rows = (unit.actionOut ?? [])
    .filter((e) => e.destUnitId && c.auraIds.includes(String(e.spellId)))
    .sort(
      (a, b) =>
        a.logLine.timestamp - b.logLine.timestamp ||
        (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
    );
  const stacks = new Map<string, number>();
  const out: Array<{ atMs: number; dest: string; stacks: number }> = [];
  for (const e of rows) {
    const key = `${e.destUnitId}|${e.spellId}`;
    const before = stacks.get(key) ?? 0;
    const ev = e.logLine.event;
    const count = Number(e.logLine.parameters?.at(-1));
    let after = before;
    if (ev === LogEvent.SPELL_AURA_APPLIED) after = before > 0 ? before : 1;
    else if (
      ev === LogEvent.SPELL_AURA_APPLIED_DOSE ||
      ev === LogEvent.SPELL_AURA_REMOVED_DOSE
    )
      after = Number.isFinite(count) ? count : before;
    else if (ev === LogEvent.SPELL_AURA_REMOVED) after = 0;
    stacks.set(key, after);
    if (after < before && hitAt.has(`${e.destUnitId}@${e.logLine.timestamp}`))
      out.push({
        atMs: e.logLine.timestamp,
        dest: e.destUnitId,
        stacks: before - after,
      });
  }
  return out;
}

/**
 * The seconds ONE trigger of `r` gives back to a holder of spec `holderSpec`
 * when it fires at `logEpochMs` — the one reading of "how much", next to
 * `eventTriggerTimesMs`'s "when".
 *
 * The date is the trigger's own log timestamp, not the match start: the three
 * readers all hold it (the interrupt cooldown is asked with a unit and an
 * instant, no combat), so none of them can ask with a different day, and a
 * round played across the cutover gives each cast what the game gave then.
 * It is the DR gate's reading — `drResetMsAt` is asked with the timestamp of
 * the CC being applied.
 *
 * A timestamp that is not a number is not a date and takes the CURRENT value
 * (`since`), never the old one (`logDatedNumberAt`, the reading the lockout
 * half shares): the dated value is a past exception, and for
 * the one entry that has one the current number is the smaller give-back —
 * the cooldown reads "not ready" for longer, so the model claims less was in
 * hand, not more. (A real trigger always has its timestamp; a fixture's
 * small synthetic epoch is a date long before any cutover, as it is for the
 * DR gate.)
 */
export function eventReductionSecondsAt(
  r: Pick<IEventCooldownReduction, "seconds">,
  holderSpec: string | undefined,
  logEpochMs: LogInstant,
): number {
  if (typeof r.seconds === "number") return r.seconds;
  const dated =
    holderSpec === undefined ? undefined : r.seconds.bySpec[holderSpec];
  if (!dated) return r.seconds.base;
  return logDatedNumberAt(dated, logEpochMs);
}

/** One trigger of an event reduction: when it fired and what it gave back. */
export interface IEventTrigger {
  /** A summon identifies the exact spend that earned this credit. Do not
   * give a later totem's credit to an older, apparently unfinished timer. */
  pressAtMs?: number;
  atMs: number;
  seconds: number;
  /** one charge back, not every one (`IEventCooldownReduction.oneCharge`) */
  oneCharge?: true;
  /** when the use that earned it happened, if not at `atMs`: a consumed
   * buff's removal row logged after its cast (`auraConsumedTriggers`) —
   * which round earned the trigger (T468) */
  earnedAtMs?: number;
  /** the spells whose cast is that use, when the use is a cast of the
   * unit's own (`triggerCastAppliedAuraTargets.byCastIds`): a ledger of one
   * of them, read without that press, is read without this too
   * (`cooldownViewBefore`) */
  earnedByCastIds?: readonly string[];
  /** `IPowerSpendTrigger.landsOnPressAfter`: the spending cast's own row */
  landsOnPressAfter?: { spellId: string; lineIndex?: number };
}

/**
 * Every trigger of `reductions` for `unit`, ascending — what the three
 * readers walk. "When" is `eventTriggerTimesMs`, "how much" is
 * `eventReductionSecondsAt` at that same instant for the unit's spec; a
 * reader has no other way to the seconds.
 */
export function eventTriggersFor(
  unit: Pick<
    ICombatUnit,
    "spec" | "spellCastEvents" | "damageOut" | "missesOut"
  > &
    Partial<
      Pick<
        ICombatUnit,
        "actionOut" | "auraEvents" | "id" | "damageIn" | "missesIn" | "info"
      >
    >,
  reductions: readonly IEventCooldownReduction[],
  /** the holder's talents, for a power trigger's talent-gated cost
   * reductions; absent → every reduction applies */
  holds?: (talentSpellId: string) => boolean,
  /** the holder's purchased rank of a talent (`creditBonus.perRank`);
   * absent → no per-rank bonus */
  rankOf?: (talentSpellId: string) => number,
  /** the round's end (epoch ms): the ledger passes it so an own aura's end
   * the log left out is read (`ownAuraEndTimesMs`); absent → logged ends only */
  untilMs?: number,
  /** the round's other units, for a trigger that reads what its target was
   * doing (`triggerCastIntoChannel`); absent → no such trigger */
  unitById?: (
    id: string,
  ) => Pick<ICombatUnit, "spellCastEvents" | "auraEvents"> | undefined,
  /** the units the holder owns (`unitsOwnedBy`), for a summon trigger's
   * `creatureLifeMs`: their casts and the owner-field-only ones; absent →
   * the summoned ones alone, on spawn + life */
  ownedUnits?: readonly OwnedUnit[],
  /** Start of the analyzed round for observed self-aura lifetimes. */
  fromMs?: number,
): IEventTrigger[] {
  const holderSpec = unit.spec === undefined ? undefined : String(unit.spec);
  const bonused = (
    r: IEventCooldownReduction,
    gs: IEventTrigger[],
  ): IEventTrigger[] => {
    const b = r.creditBonus;
    if (!b) return gs;
    const rankPct = b.perRank
      ? b.perRank.pctPerRank * (rankOf?.(b.perRank.talentId) ?? 0)
      : 0;
    return gs.map((g) => {
      const auraPct =
        b.whileSelfAura && selfAuraUpAt(unit, b.whileSelfAura.auraId, g.atMs)
          ? b.whileSelfAura.pct
          : 0;
      return g.seconds === Number.POSITIVE_INFINITY
        ? g
        : { ...g, seconds: g.seconds * (1 + (rankPct + auraPct) / 100) };
    });
  };
  const charged = (
    r: IEventCooldownReduction,
    gs: IEventTrigger[],
  ): IEventTrigger[] =>
    r.oneCharge ? gs.map((g) => ({ ...g, oneCharge: true as const })) : gs;
  const setBonused = (
    r: IEventCooldownReduction,
    gs: IEventTrigger[],
  ): IEventTrigger[] => {
    const b = r.setBonus;
    if (!b || !wearsSetBonus(unit, b)) return gs;
    return gs.map((g) =>
      g.seconds === Number.POSITIVE_INFINITY
        ? g
        : { ...g, seconds: g.seconds + b.addSeconds },
    );
  };
  return reductions
    .flatMap((r) =>
      charged(
        r,
        setBonused(
          r,
          bonused(r, [
            ...eventTriggerTimesMs(
              unit,
              r,
              untilMs,
              ownedUnits,
              holds,
              fromMs,
            ).map((atMs) => ({
              atMs,
              seconds: eventReductionSecondsAt(
                r,
                holderSpec,
                logInstantOf(unit, atMs),
              ),
            })),
            ...(r.triggerPowerSpend
              ? powerSpendTriggers(
                  unit,
                  r.triggerPowerSpend,
                  holderSpec,
                  holds,
                  rankOf,
                )
              : []),
            ...(r.triggerAuraConsumed ? auraConsumedTriggers(unit, r) : []),
            ...(r.triggerOwnAuraStacksLost
              ? ownAuraStacksLostTimesMs(unit, r.triggerOwnAuraStacksLost).map(
                  (atMs) => ({
                    atMs,
                    seconds: eventReductionSecondsAt(
                      r,
                      holderSpec,
                      logInstantOf(unit, atMs),
                    ),
                  }),
                )
              : []),
            ...(r.triggerBuffedUseTargets
              ? buffedUseTargetTriggers(unit, r, holds)
              : []),
            ...(r.triggerChannelTargets ? channelTargetTriggers(unit, r) : []),
            ...(r.triggerCastDose
              ? castDoseTriggerTimesMs(unit, r.triggerCastDose).map((atMs) => ({
                  atMs,
                  seconds: eventReductionSecondsAt(
                    r,
                    holderSpec,
                    logInstantOf(unit, atMs),
                  ),
                }))
              : []),
            ...(r.triggerCastAppliedAuraTargets
              ? castAppliedAuraTargetUses(
                  unit,
                  r.triggerCastAppliedAuraTargets,
                ).map(({ atMs, earnedAtMs }) => ({
                  atMs,
                  earnedAtMs,
                  earnedByCastIds: r.triggerCastAppliedAuraTargets!.byCastIds,
                  seconds: eventReductionSecondsAt(
                    r,
                    holderSpec,
                    logInstantOf(unit, earnedAtMs),
                  ),
                }))
              : []),
            ...(r.triggerHostileTaken ? hostileTakenTriggers(unit, r) : []),
            ...(r.triggerCastTargetTicks
              ? castTargetTickTriggers(unit, r, holderSpec)
              : []),
            ...(r.triggerCastIntoChannel && unitById
              ? castIntoChannelTimesMs(
                  unit,
                  r.triggerCastIntoChannel,
                  unitById,
                ).map((atMs) => ({
                  atMs,
                  seconds: eventReductionSecondsAt(
                    r,
                    holderSpec,
                    logInstantOf(unit, atMs),
                  ),
                }))
              : []),
          ]),
        ),
      ),
    )
    .sort((a, b) => a.atMs - b.atMs);
}

/**
 * The instants of `triggerCastIntoChannel`: the unit's own SUCCESS rows of
 * `castIds` whose target's last SUCCESS row at or before them is one of
 * `channelIds`, at most `withinMs` earlier — and no SPELL_INTERRUPT row of
 * the unit within `interruptRowWithinMs` after it (the kick audit's pairing
 * of a press with its interrupt row, `LANDED_PAIR_MS`; an interrupt the log does show is
 * `triggerInterruptIds`': never both), and no control (`ccSpellIds`) applied
 * to the target from the channel's cast to the kick: that ended the channel
 * first (codex 85-tk-L3-T241-1 #1: 2d4d9d9d r5, Penance 41.173, Sleep Walk
 * on the priest 41.508, Skull Bash 41.991 — Dash read back 10 s early).
 */
export function castIntoChannelTimesMs(
  unit: Pick<ICombatUnit, "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "actionOut">>,
  c: NonNullable<IEventCooldownReduction["triggerCastIntoChannel"]>,
  unitById: (
    id: string,
  ) => Pick<ICombatUnit, "spellCastEvents" | "auraEvents"> | undefined,
): number[] {
  const interruptMs = (unit.actionOut ?? [])
    .filter((e) => e.logLine.event === LogEvent.SPELL_INTERRUPT)
    .map((e) => e.logLine.timestamp);
  const out: number[] = [];
  for (const e of unit.spellCastEvents) {
    if (
      e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      !c.castIds.includes(String(e.spellId))
    )
      continue;
    const atMs = e.logLine.timestamp;
    if (
      interruptMs.some(
        (t) => t >= atMs - 1 && t - atMs <= c.interruptRowWithinMs,
      )
    )
      continue;
    const target = unitById(e.destUnitId);
    let last: { spellId?: string | null; ms: number } | undefined;
    for (const t of target?.spellCastEvents ?? []) {
      const ms = t.logLine.timestamp;
      if (
        t.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        ms <= atMs &&
        (!last || ms >= last.ms)
      )
        last = { spellId: t.spellId, ms };
    }
    if (
      !last ||
      !c.channelIds.includes(String(last.spellId)) ||
      atMs - last.ms > c.withinMs
    )
      continue;
    const fromMs = last.ms;
    const controlled = (target?.auraEvents ?? []).some(
      (a) =>
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        a.destUnitId === e.destUnitId &&
        a.logLine.timestamp >= fromMs &&
        a.logLine.timestamp <= atMs &&
        ccSpellIds.has(String(a.spellId)),
    );
    if (!controlled) out.push(atMs);
  }
  return out;
}

/** When a cast of `t.byCastIds` added its own stack of the unit's
 * `t.auraId` and left it between `t.minStacksAfter` and `t.maxStacksAfter`
 * (`triggerCastDose`): the cast's millisecond. The stacks are
 * `ownStacksBefore`'s, read strictly before the cast and again
 * `PER_PRESS_OWN_DOSE_MS` after it. */
export function castDoseTriggerTimesMs(
  unit: Pick<ICombatUnit, "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "auraEvents" | "id">>,
  t: NonNullable<IEventCooldownReduction["triggerCastDose"]>,
): number[] {
  if (unit.id === undefined) return [];
  const holder = { id: unit.id, auraEvents: unit.auraEvents };
  const out: number[] = [];
  // one stack gained is one cast's: a press logged as two SUCCESS rows (the
  // ledger folds them into one press) reads the same dose row from both —
  // the row credits the first only (codex 80-WSL-BW57-13 #3: Essence Break
  // 20.000 and 20.001 s, one dose to 3 at 20.010 s, Eye Beam back 5 s early
  // instead of 2.5; 0 such row pairs within 2 s on the 605 and 1215 manifests)
  const credited = new Set<unknown>();
  for (const e of unit.spellCastEvents) {
    if (
      e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      !t.byCastIds.includes(String(e.spellId))
    )
      continue;
    const atMs = e.logLine.timestamp;
    const before = ownStacksBefore(holder, t.auraId, atMs);
    const after = ownStacksBefore(
      holder,
      t.auraId,
      atMs + PER_PRESS_OWN_DOSE_MS,
    );
    if (
      !(after > before) ||
      after < t.minStacksAfter ||
      after > t.maxStacksAfter
    )
      continue;
    const gain = ownStackGainRowIn(
      holder,
      t.auraId,
      atMs,
      atMs + PER_PRESS_OWN_DOSE_MS,
    );
    if (gain === undefined || credited.has(gain)) continue;
    credited.add(gain);
    out.push(atMs);
  }
  return out;
}

/** The first row of `unit`'s own `auraId` in [`fromMs`, `toMs`) that ADDS a
 * stack:
 * an APPLIED of a buff that was not up, or an APPLIED_DOSE above the count
 * the rows before it state. A REMOVED_DOSE never does, and a dose row that
 * is the first row seen of its life states a count whose predecessor the
 * log does not hold — `ownStacksBefore` reads 0 there, which is "not
 * seen", not "none" (codex 80-WSL-BW57-12 #3: a REMOVED_DOSE leaving 2 as
 * the life's first row read as a gain of two). */
function ownStackGainRowIn(
  unit: Pick<ICombatUnit, "id"> & Partial<Pick<ICombatUnit, "auraEvents">>,
  auraId: string,
  fromMs: number,
  toMs: number,
): object | undefined {
  let stacks = 0;
  let up = false;
  for (const e of unit.auraEvents ?? []) {
    const ms = e.logLine.timestamp;
    if (String(e.spellId) !== auraId || e.destUnitId !== unit.id || ms >= toMs)
      continue;
    const ev = e.logLine.event;
    if (ev === LogEvent.SPELL_AURA_REMOVED) {
      stacks = 0;
      up = false;
    } else if (ev === LogEvent.SPELL_AURA_REMOVED_DOSE) {
      stacks = e.amount ?? stacks;
      up = true;
    } else if (ev === LogEvent.SPELL_AURA_APPLIED_DOSE) {
      const to = e.amount ?? stacks;
      if (up && to > stacks && ms >= fromMs) return e;
      stacks = to;
      up = true;
    } else if (ev === LogEvent.SPELL_AURA_APPLIED) {
      if (!up) {
        if (ms >= fromMs) return e;
        stacks = e.amount ?? 1;
      }
      up = true;
    }
  }
  return undefined;
}

/** When a cast of `t.byCastIds` put the unit's `t.auraId` on other units
 * (`triggerCastAppliedAuraTargets`): once per unit the aura rose on, at
 * most `t.maxTargets` a cast. Each is dated at the aura's row on that unit
 * — after the cast's own millisecond at the earliest, because the cast
 * earned it: the press spends its charge first and the give-back then
 * shortens the recharge that spend started, and a view of the ledger taken
 * just before the press does not hold it (codex 85-tk-L13-T538-1 #1 / #2,
 * 7a404f6a r0: Shimmer at 60.449 s with both charges and one unit slowed —
 * dated at the cast, the give-back met a full pool and was lost, the
 * charge read back at 88.949 s for 87.949 s). `earnedAtMs` is the cast. */
export function castAppliedAuraTargetUses(
  unit: Pick<ICombatUnit, "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "actionOut" | "id">>,
  t: NonNullable<IEventCooldownReduction["triggerCastAppliedAuraTargets"]>,
): Array<{ atMs: number; earnedAtMs: number }> {
  const casts = unit.spellCastEvents
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        t.byCastIds.includes(String(e.spellId)),
    )
    .map((e) => e.logLine.timestamp)
    .sort((a, b) => a - b)
    // a press logged twice is one press, read from its first row (#3: a
    // second SUCCESS 30 ms on hid the aura that rose between the two) —
    // measured from the last row kept, so a real press 70 ms after the
    // first is not hidden by the duplicate between them (round 2 #3)
    .reduce<number[]>((kept, ms) => {
      if (kept.length === 0 || ms - kept[kept.length - 1]! > 50) kept.push(ms);
      return kept;
    }, []);
  if (casts.length === 0) return [];
  // the aura's own button, pressed in the window, owns the rows beside it
  const ownPresses = unit.spellCastEvents
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        String(e.spellId) === t.auraId,
    )
    .map((e) => e.logLine.timestamp);
  const rows = (unit.actionOut ?? []).filter(
    (e) =>
      String(e.spellId) === t.auraId &&
      (e.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        e.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
      e.destUnitId !== unit.id,
  );
  const out: Array<{ atMs: number; earnedAtMs: number }> = [];
  casts.forEach((castMs, i) => {
    const untilMs = Math.min(castMs + t.withinMs, casts[i + 1] ?? Infinity);
    if (ownPresses.some((p) => p >= castMs - 50 && p <= untilMs)) return;
    // each unit's first row in the window
    const hit = new Map<string, number>();
    for (const e of rows) {
      const ms = e.logLine.timestamp;
      if (ms >= castMs && ms <= untilMs && ms < (casts[i + 1] ?? Infinity))
        hit.set(e.destUnitId, Math.min(hit.get(e.destUnitId) ?? ms, ms));
    }
    [...hit.values()]
      .sort((a, b) => a - b)
      .slice(0, t.maxTargets)
      .forEach((ms) =>
        out.push({ atMs: Math.max(ms, castMs + 1), earnedAtMs: castMs }),
      );
  });
  return out;
}

/** The triggers of a channel's ticks on its cast's target
 * (`triggerCastTargetTicks`). */
export function castTargetTickTriggers(
  unit: Pick<ICombatUnit, "spellCastEvents" | "damageOut" | "missesOut">,
  r: Pick<IEventCooldownReduction, "triggerCastTargetTicks" | "seconds">,
  holderSpec: string | undefined,
): IEventTrigger[] {
  const c = r.triggerCastTargetTicks;
  if (!c) return [];
  type Row = { logLine: { timestamp: number; lineIndex?: number } };
  // log order: the millisecond, then the line (codex review round 2: the
  // old channel's last tick and the new cast share a millisecond)
  const before = (a: Row, b: Row) =>
    a.logLine.timestamp < b.logLine.timestamp ||
    (a.logLine.timestamp === b.logLine.timestamp &&
      (a.logLine.lineIndex ?? 0) < (b.logLine.lineIndex ?? 0));
  const casts = unit.spellCastEvents
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.byCastIds.includes(String(e.spellId)) &&
        !!e.destUnitId,
    )
    .sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
  const ticks = [
    ...unit.damageOut.filter(
      (e) => e.logLine.event === LogEvent.SPELL_PERIODIC_DAMAGE,
    ),
    ...(unit.missesOut ?? []).filter(
      (e) => e.logLine.event === LogEvent.SPELL_PERIODIC_MISSED,
    ),
  ].filter((e) => c.tickIds.includes(String(e.spellId)));
  const out: IEventTrigger[] = [];
  for (const e of ticks) {
    const t = e.logLine.timestamp;
    // the first cast it belongs to: on that cast's target, from the cast's
    // millisecond (its first tick can be logged before the cast row), and
    // before the next cast in log order — counted once
    const owner = casts.find((cast, i) => {
      const from = cast.logLine.timestamp;
      const next = casts[i + 1];
      return (
        e.destUnitId === cast.destUnitId &&
        t >= from &&
        t < from + c.windowMs &&
        (next === undefined || before(e, next))
      );
    });
    if (owner)
      out.push({
        atMs: t,
        seconds: eventReductionSecondsAt(r, holderSpec, logInstantOf(unit, t)),
      });
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}

/** The triggers of a "being attacked" talent (`triggerHostileTaken`). */
export function hostileTakenTriggers(
  unit: Partial<
    Pick<ICombatUnit, "id" | "damageIn" | "missesIn" | "auraEvents">
  >,
  r: Pick<IEventCooldownReduction, "triggerHostileTaken" | "seconds">,
): IEventTrigger[] {
  const h = r.triggerHostileTaken;
  if (!h) return [];
  const per = typeof r.seconds === "number" ? r.seconds : r.seconds.base;
  const times: number[] = [];
  const other = (src: string | undefined) => !!src && src !== unit.id;
  const mask = h.damageSchoolMask;
  // a damage-taken trigger: hits and whole-absorbed hits only
  const damageOnly = mask !== undefined || h.weaponClassAttacks === true;
  const inMask = (e: {
    spellId?: string;
    logLine: { event: string };
    spellSchoolId?: string;
    damageSchoolId?: string;
  }): boolean => {
    if (!damageOnly) return true;
    // a hit whose spell carries DB2's "Suppress Target Procs"
    // (SpellMisc.Attributes_3 bit 17: Divine Storm 224239) procs nothing on
    // the unit it hits, whatever the trigger reads (class or school) —
    // pipeline T266, codex 85-tk-L6-T266-1 #2, -2. It moved no count of the
    // scan (Teleport model-impossible 1 | 2 with or without it).
    if (e.spellId && SUPPRESS_TARGET_PROCS_SPELL_IDS.has(String(e.spellId)))
      return false;
    if (
      h.weaponClassAttacks &&
      isWeaponClassAttackRow(e.logLine.event, e.spellId)
    )
      return true;
    if (mask === undefined) return false;
    const school = e.logLine.event.startsWith("SWING_")
      ? 1
      : parseInt(e.damageSchoolId ?? e.spellSchoolId ?? "", 16) ||
        (spellSchoolMask(String(e.spellId)) ?? 0);
    return school > 0 && (school & ~mask) === 0;
  };
  for (const e of unit.damageIn ?? [])
    if (
      e.logLine.event !== LogEvent.SPELL_PERIODIC_DAMAGE &&
      other(e.srcUnitId) &&
      inMask(e)
    )
      times.push(e.logLine.timestamp);
  for (const e of unit.missesIn ?? [])
    if (
      e.logLine.event !== LogEvent.SPELL_PERIODIC_MISSED &&
      other(e.srcUnitId) &&
      (!damageOnly || (e.missType === "ABSORB" && inMask(e)))
    )
      times.push(e.logLine.timestamp);
  for (const e of unit.auraEvents ?? [])
    if (
      !damageOnly &&
      e.auraType === "DEBUFF" &&
      e.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
      other(e.srcUnitId)
    )
      times.push(e.logLine.timestamp);
  times.sort((a, b) => a - b);
  const out: IEventTrigger[] = [];
  let last = Number.NEGATIVE_INFINITY;
  for (const t of times) {
    if (t - last < h.internalCooldownMs) continue;
    if (h.notWhileSelfAuraId && selfAuraUpAt(unit, h.notWhileSelfAuraId, t))
      continue;
    last = t;
    out.push({ atMs: t, seconds: per });
  }
  return out;
}

/** Stacks of the unit's own buff `auraId` strictly before `atMs` (a gain or
 * a loss at that very instant is the use's own, not its state). */
function selfAuraStacksBefore(
  unit: Partial<Pick<ICombatUnit, "auraEvents">>,
  auraId: string,
  atMs: number,
): number {
  let stacks = 0;
  for (const e of unit.auraEvents ?? []) {
    if (String(e.spellId) !== auraId || e.logLine.timestamp >= atMs) continue;
    const ev = e.logLine.event;
    if (ev === LogEvent.SPELL_AURA_REMOVED) stacks = 0;
    else if (
      ev === LogEvent.SPELL_AURA_APPLIED_DOSE ||
      ev === LogEvent.SPELL_AURA_REMOVED_DOSE
    )
      stacks = e.amount ?? stacks;
    else if (ev === LogEvent.SPELL_AURA_APPLIED) stacks = e.amount ?? 1;
  }
  return stacks;
}

/** The uses of a consumed-buff talent (`triggerAuraConsumed`). */
export function auraConsumedTriggers(
  unit: Pick<ICombatUnit, "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "auraEvents">>,
  r: Pick<IEventCooldownReduction, "triggerAuraConsumed" | "seconds">,
): IEventTrigger[] {
  const c = r.triggerAuraConsumed;
  if (!c) return [];
  const per = typeof r.seconds === "number" ? r.seconds : r.seconds.base;
  const casts = unit.spellCastEvents
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.byCastIds.includes(String(e.spellId)),
    )
    .map((e) => e.logLine.timestamp);
  const out: IEventTrigger[] = [];
  let lastUse = Number.NEGATIVE_INFINITY;
  for (const e of unit.auraEvents ?? []) {
    const ev = e.logLine.event;
    if (
      (ev !== LogEvent.SPELL_AURA_REMOVED &&
        ev !== LogEvent.SPELL_AURA_REMOVED_DOSE) ||
      !c.auraIds.includes(String(e.spellId))
    )
      continue;
    const t = e.logLine.timestamp;
    const paired = casts.filter((ct) => Math.abs(ct - t) <= c.withinMs);
    if (!paired.length) continue;
    if (
      c.minStacks !== undefined &&
      selfAuraStacksBefore(unit, String(e.spellId), t) < c.minStacks
    )
      continue;
    if (t - lastUse <= c.withinMs) continue; // one removal row per use
    lastUse = t;
    // the use is its cast: the removal can be logged past the round's end
    // (codex 85-tk-L6-T468-1 #1: 41243fd2 1:43, Execute 103.295 s, the
    // deciding death 103.306 s, Sudden Death removed 103.326 s)
    const earnedAtMs = paired.reduce((a, b) =>
      Math.abs(b - t) < Math.abs(a - t) ? b : a,
    );
    // Executioner can expire in the gap between Execute and the logged
    // Sudden Death removal (GH #158). Read its stacks before Execute.
    const stacks = c.perStackOfAuraId
      ? selfAuraStacksBefore(unit, c.perStackOfAuraId, earnedAtMs)
      : 1;
    if (stacks > 0)
      out.push({
        atMs: t,
        seconds: per * stacks,
        ...(earnedAtMs !== t ? { earnedAtMs } : {}),
      });
  }
  return out;
}

/** Hit rows of one pulse of a channel share an instant; rows further apart
 * than this are different pulses (`triggerChannelTargets`). Spinning Crane
 * Kick pulses every 0.5 s ÷ haste: 0.25 s apart at 100 % haste. */
export const CHANNEL_PULSE_GAP_MS = 100;

/** The one trigger of each completed channel (`triggerChannelTargets`). */
export function channelTargetTriggers(
  unit: Pick<ICombatUnit, "spellCastEvents" | "damageOut"> &
    Partial<Pick<ICombatUnit, "missesOut">>,
  r: Pick<IEventCooldownReduction, "triggerChannelTargets" | "seconds">,
): IEventTrigger[] {
  const c = r.triggerChannelTargets;
  if (!c) return [];
  const per = typeof r.seconds === "number" ? r.seconds : r.seconds.base;
  const casts = unit.spellCastEvents
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.byCastIds.includes(String(e.spellId)),
    )
    .map((e) => e.logLine.timestamp)
    .sort((a, b) => a - b);
  const hits = landedHitRows(unit, c.hitIds)
    .map((e) => ({ t: e.logLine.timestamp, dest: e.destUnitId }))
    .sort((a, b) => a.t - b.t);
  const out: IEventTrigger[] = [];
  casts.forEach((castMs, i) => {
    const untilMs = Math.min(
      castMs + c.windowMs,
      casts[i + 1] ?? Number.POSITIVE_INFINITY,
    );
    const own = hits.filter((h) => h.t >= castMs && h.t < untilMs);
    let pulses = 0;
    let last = Number.NEGATIVE_INFINITY;
    const units = new Set<string>();
    for (const h of own) {
      if (h.t - last > CHANNEL_PULSE_GAP_MS) pulses++;
      last = h.t;
      // a row that names no destination is not evidence of another unit
      if (h.dest) units.add(h.dest);
    }
    if (pulses < c.pulses || units.size === 0) return;
    out.push({
      atMs: last,
      seconds: per * Math.min(units.size, c.maxTargets),
    });
  });
  return out;
}

/** The per-target triggers of a buffed use (`triggerBuffedUseTargets`). */
export function buffedUseTargetTriggers(
  unit: Pick<ICombatUnit, "spellCastEvents" | "damageOut"> &
    Partial<Pick<ICombatUnit, "auraEvents" | "missesOut" | "id" | "actionOut">>,
  r: Pick<IEventCooldownReduction, "triggerBuffedUseTargets" | "seconds">,
  holds?: (talentSpellId: string) => boolean,
): IEventTrigger[] {
  const c = r.triggerBuffedUseTargets;
  if (!c) return [];
  const proof = c.virtualShatter;
  const requiresThermal = c.thermalVoid === "require";
  const isOwnHit = (e: { srcUnitId?: string }) =>
    !requiresThermal || e.srcUnitId === unit.id;
  if (proof && (!unit.id || !proof.requiredTalents.every((id) => holds?.(id))))
    return [];
  if (requiresThermal && !unit.actionOut) return [];
  const shatters =
    proof &&
    new Set(
      landedHitRows(unit, proof.hitIds)
        .filter(isOwnHit)
        .map((e) => `${e.destUnitId}@${e.logLine.timestamp}`),
    );
  const realLosses =
    proof &&
    new Set(
      ownAuraStackLosses(unit, proof.stackLoss).map(
        (e) => `${e.dest}@${e.atMs}`,
      ),
    );
  if (proof && realLosses && requiresThermal) {
    // A clipped log may show the loss without the earlier stack count.
    for (const e of unit.actionOut ?? []) {
      if (
        e.srcUnitId === unit.id &&
        e.destUnitId &&
        proof.stackLoss.auraIds.includes(String(e.spellId)) &&
        (e.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
          e.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE)
      ) {
        realLosses.add(`${e.destUnitId}@${e.logLine.timestamp}`);
      }
    }
  }
  const base = typeof r.seconds === "number" ? r.seconds : r.seconds.base;
  const per = Object.entries(c.extraSecondsByTalent ?? {}).reduce(
    (sec, [talent, bonus]) => sec + (holds?.(talent) ? bonus : 0),
    base,
  );
  const casts = unit.spellCastEvents
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.byCastIds.includes(String(e.spellId)),
    )
    .map((e) => e.logLine.timestamp)
    .sort((a, b) => a - b);
  const consumed = (unit.auraEvents ?? [])
    .filter(
      (e) =>
        (e.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
          e.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE) &&
        c.auraIds.includes(String(e.spellId)) &&
        (!proof || (e.srcUnitId === unit.id && e.destUnitId === unit.id)),
    )
    .map((e) => e.logLine.timestamp);
  const ownSpendRows =
    c.thermalVoid &&
    unit.id &&
    THERMAL_FINGERS_TALENTS.every((id) => holds?.(id))
      ? (unit.auraEvents ?? []).filter(
          (e) => e.srcUnitId === unit.id && e.destUnitId === unit.id,
        )
      : [];
  const thermalSpends = ownSpendRows
    .filter(
      (e) =>
        String(e.spellId) === THERMAL_VOID_AURA_ID &&
        e.logLine.event === LogEvent.SPELL_AURA_REMOVED,
    )
    .map((e) => e.logLine.timestamp);
  const fingersSpends = ownSpendRows
    .filter(
      (e) =>
        c.auraIds.includes(String(e.spellId)) &&
        (e.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
          e.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE),
    )
    .map((e) => e.logLine.timestamp);
  const hits = c.landedOnly
    ? landedHitRows(unit, c.hitIds)
    : [...unit.damageOut, ...(unit.missesOut ?? [])].filter((e) =>
        c.hitIds.includes(String(e.spellId)),
      );
  const rows = hits
    .filter(isOwnHit)
    .map((e) => ({ t: e.logLine.timestamp, dest: e.destUnitId }))
    .sort((a, b) => a.t - b.t);
  const out: IEventTrigger[] = [];
  const distinctUses = proof || c.thermalVoid ? [...new Set(casts)] : casts;
  const uses = proof ? distinctUses : casts;
  uses.forEach((t, i) => {
    if (!consumed.some((x) => Math.abs(x - t) <= c.withinMs)) return;
    if (c.thermalVoid) {
      const paired =
        uniquelySpentAt(thermalSpends, distinctUses, t) &&
        uniquelySpentAt(fingersSpends, distinctUses, t) &&
        thermalFingersEraAt(logInstantOf(unit, t), c.thermalVoidVerifiedIn1217);
      if (paired !== requiresThermal) return;
    }
    if (c.exceptSelfAuraId && selfAuraUpAt(unit, c.exceptSelfAuraId, t)) return;
    if (
      proof &&
      c.exceptSelfAuraId &&
      (unit.auraEvents ?? []).some(
        (e) =>
          (e.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
            e.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE) &&
          String(e.spellId) === c.exceptSelfAuraId &&
          Math.abs(e.logLine.timestamp - t) <= 1,
      )
    )
      return;
    const endMs = Math.min(uses[i + 1] ?? Infinity, t + c.windowMs);
    const seen = new Set<string>();
    for (const h of rows) {
      if (h.t < t - BUFFED_USE_ROW_LEAD_MS || h.t > endMs) continue;
      // a row that names no destination is not evidence of another enemy
      if (!h.dest || seen.has(h.dest)) continue;
      if (shatters && realLosses) {
        // A projectile assigned to two possible launches is inconclusive.
        if (
          h.dest === unit.id ||
          h.t >= endMs ||
          h.t < Math.max(t, (uses[i - 1] ?? -Infinity) + c.windowMs)
        )
          continue;
        const shatterAt = [h.t, h.t - 1, h.t + 1].find((at) =>
          shatters.has(`${h.dest}@${at}`),
        );
        if (
          shatterAt === undefined ||
          [shatterAt - 1, shatterAt, shatterAt + 1].some((at) =>
            realLosses.has(`${h.dest}@${at}`),
          )
        )
          continue;
      }
      seen.add(h.dest);
      out.push({ atMs: h.t, seconds: per });
    }
  });
  return out;
}

function uniquelySpentAt(
  spends: readonly number[],
  casts: readonly number[],
  atMs: number,
): boolean {
  return spends.some(
    (spend) =>
      Math.abs(spend - atMs) <= THERMAL_FINGERS_SPEND_MS &&
      !casts.some(
        (cast) =>
          cast !== atMs && Math.abs(cast - spend) <= THERMAL_FINGERS_SPEND_MS,
      ),
  );
}

function thermalFingersEraAt(at: LogInstant, verifiedIn1217?: true): boolean {
  return (
    logDatedAt(
      {
        cutoverEpochMs: PATCH_1215_GOLIVE_EPOCH_MS,
        before: false,
        since: true,
        zoneBandTakes: PATCH_1215_ZONE_BAND_TAKES,
        uncertainTakes: "before",
      },
      at,
    ) &&
    (verifiedIn1217 ||
      !logDatedAt(
        {
          cutoverEpochMs: PATCH_1217_MAINTENANCE_EPOCH_MS,
          before: false,
          since: true,
        },
        at,
      ))
  );
}

/** A hit row can sit a few ms before its cast row in the log. */
const BUFFED_USE_ROW_LEAD_MS = 50;

/** Is the unit's own buff `auraId` up at `atMs` (a removal at that very
 * instant still counts — a cost reduction is consumed by the cast it
 * reduces)? */
/** @internal exported for test/fact4Batch6a.test.ts */
export function selfAuraUpAt(
  unit: Partial<Pick<ICombatUnit, "auraEvents" | "id">>,
  auraId: string,
  atMs: number,
): boolean {
  // up from an APPLIED / REFRESH until its REMOVED — or, only when the log
  // lost that REMOVED (none before the next application), until the aura's
  // caster-resolved official length after that row: `buildAuraIntervals`'
  // cap (codex 59-POSTHOC-11e #6 / 60-POSTHOC-08d #1: an Apotheosis with no
  // REMOVED gave Smite 12 s of Chastise reduction instead of 4). A logged
  // REMOVED is the end even past the official length (Voidform, extended,
  // ran 0:21–0:57 on a 20 s row).
  const rows = (unit.auraEvents ?? []).filter(
    (e) => String(e.spellId) === auraId,
  );
  let lastOn: number | undefined;
  let k = -1;
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i]!.logLine.timestamp;
    if (t > atMs) break;
    if (rows[i]!.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      if (t < atMs) lastOn = undefined;
    } else {
      lastOn = t;
      k = i;
    }
  }
  if (lastOn === undefined) return false;
  // its own end: the first REMOVED after it, before another APPLIED
  for (let i = k + 1; i < rows.length; i++) {
    const ev = rows[i]!.logLine.event;
    if (ev === LogEvent.SPELL_AURA_REMOVED) return true;
    if (ev === LogEvent.SPELL_AURA_APPLIED) break;
  }
  const d =
    buffFullDurationForCaster(
      auraId,
      (unit as { spellCastEvents?: unknown }).spellCastEvents !== undefined
        ? (unit as never)
        : undefined,
      lastOn,
    ) ?? spellEffectData[auraId]?.durationSeconds;
  return !(typeof d === "number" && d > 0) || atMs <= lastOn + d * 1000;
}

/**
 * The give-backs of a power-spend talent: each own successful cast that
 * states a cost of `powerType` gives back the power actually spent ÷
 * `unitsPerSecond`. A cast whose row states no cost gives nothing (unknown,
 * not free — documents stored before 2026-10-11 carry no costs at all).
 */
/** The `powerType` maximum a free finisher spent (`freeSpendAsMax`), 0 when
 * the press is not one or no advanced reading states the maximum. */
function freeSpendMax(
  unit: Partial<Pick<ICombatUnit, "auraEvents" | "id" | "advancedActions">>,
  p: IPowerSpendTrigger,
  castId: string,
  atMs: number,
): number {
  const f = p.freeSpendAsMax;
  if (!f || !f.castIds.includes(castId)) return 0;
  const consumed = (unit.auraEvents ?? []).some(
    (a) =>
      a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
      String(a.spellId) === f.consumedAuraId &&
      a.destUnitId === unit.id &&
      Math.abs(a.logLine.timestamp - atMs) <= f.withinMs,
  );
  if (!consumed) return 0;
  let best: { dt: number; max: number } | undefined;
  for (const s of unit.advancedActions ?? []) {
    if (s.advancedActorId !== unit.id) continue;
    const max = s.advancedActorPowers.find(
      (w) => (w.type as number) === p.powerType,
    )?.max;
    if (!max) continue;
    const dt = Math.abs(s.timestamp - atMs);
    if (!best || dt < best.dt) best = { dt, max };
  }
  return best?.max ?? 0;
}

export function powerSpendTriggers(
  unit: Pick<ICombatUnit, "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "auraEvents" | "id" | "advancedActions">>,
  p: IPowerSpendTrigger,
  holderSpec: string | undefined,
  holds?: (talentSpellId: string) => boolean,
  /** the holder's purchased rank of a talent (`supercharged`); absent or 0
   * (unread) → one rank */
  rankOf?: (talentSpellId: string) => number,
): IEventTrigger[] {
  const units =
    (holderSpec !== undefined
      ? p.unitsPerSecond.bySpec?.[holderSpec]
      : undefined) ?? p.unitsPerSecond.base;
  const out: IEventTrigger[] = [];
  // supercharged points in hand (`supercharged`); a holder unknown gets none
  const sc =
    p.supercharged && holds?.(p.supercharged.talentId)
      ? p.supercharged
      : undefined;
  const scExtra = sc
    ? sc.extra +
      (sc.extraWith && holds?.(sc.extraWith.talentId) ? sc.extraWith.extra : 0)
    : 0;
  // the finishers that took a point: the walk the duration model reads
  // (`superchargedFinisherRows`), one point a rank as it does (the tooltip's
  // `$m1`). The ledger counted one a press whatever the rank (codex
  // 85-tk-L1-T273-1b #1) on 6bf9a4d0 r3 (0-based): Sprint 0.648 s, refused
  // "Not yet recovered" until 30.844 s, pressed 37.856 s. That was read at
  // 1.0 s a point (two points: back at 27.0 s). At R119's 0.8 s two points
  // put it back at 33.8 s, one point at 37.1 s: no refusal is contradicted.
  // 45 Outlaw logs of 12.1.7, presses of rank-2 holders made more than
  // 0.5 s before the modelled return, of those made before it or within 2 s
  // after it: a second supercharged finisher in the interval 126 of 494 ->
  // 22 of 429, none in it 27 of 442 both ways. Refusals with no own cast in
  // the 1.6 s before, after the modelled return: 0 of 366 both ways (at
  // 1.0 s a point 41 and 56). Every holder seen has both ranks.
  const scUsed = sc
    ? superchargedFinisherRows(
        unit.spellCastEvents,
        sc.byCastIds,
        sc.finisherIds,
        sc.pointsPerRank * Math.max(1, rankOf?.(sc.talentId) ?? 1),
      )
    : undefined;
  for (const e of unit.spellCastEvents) {
    if (e.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    const id = String(e.spellId);
    if (
      p.exclude?.castIds.includes(id) &&
      holderSpec !== undefined &&
      p.exclude.specIds.includes(holderSpec)
    )
      continue;
    // a damaging finisher takes its supercharged point whether or not its
    // cost can be read (codex 85-tk-CD-T136-1 #2)
    const superchargedUse = !!scUsed?.has(e);
    const stated =
      e.powerCosts?.find((c) => c.type === p.powerType)?.cost ||
      freeSpendMax(unit, p, id, e.logLine.timestamp);
    if (!stated || stated <= 0) continue;
    let cost = stated;
    for (const red of p.costReductions ?? []) {
      if (!red.castIds.includes(id)) continue;
      if (red.talentId && holds && !holds(red.talentId)) continue;
      if (
        red.whileAuraId &&
        !selfAuraUpAt(unit, red.whileAuraId, e.logLine.timestamp)
      )
        continue;
      if (red.pct !== undefined) cost *= 1 - red.pct / 100;
      if (red.flatByRank) {
        const { specId, amounts } = red.flatByRank;
        const rank = holderSpec === specId && red.talentId
          ? rankOf?.(red.talentId) ?? 1
          : 1;
        cost -= amounts[rank - 1] ?? amounts[0];
      }
    }
    for (const x of p.extraSpends ?? [])
      if (x.castIds.includes(id)) cost += x.extra;
    if (superchargedUse) cost += scExtra;
    let mult = 1;
    for (const b of p.boosts ?? [])
      if (
        b.whileAuraIds.some((a) => selfAuraUpAt(unit, a, e.logLine.timestamp))
      )
        mult *=
          1 +
          (b.pct +
            (b.addWith && holds?.(b.addWith.talentId) ? b.addWith.pct : 0)) /
            100;
    if (cost > 0)
      out.push({
        atMs: e.logLine.timestamp,
        seconds: (cost / units) * mult,
        ...(p.landsOnPressAfter
          ? {
              landsOnPressAfter: {
                spellId: id,
                lineIndex: e.logLine.lineIndex,
              },
            }
          : {}),
      });
  }
  return out;
}

export interface IOnInterruptCooldownReduction {
  /** the interrupt (its CAST id) whose own cooldown the talent shortens */
  spellId: string;
  /** seconds off the cooldown of a press that interrupted a cast */
  seconds: number;
  note: string;
}

/**
 * A third shape (FT-T11c, 2026-10-09): the talent shortens the interrupt's
 * OWN cooldown when the press interrupts a cast — nothing happens on a press
 * that stops nothing. Keyed by the talent, hand table, registered in
 * curatedIdRegistry.
 *
 * Three-way evidence (Game-Behaviour Rule), 605 new-season files, gaps
 * between two casts of the kick by one player in one round, split by
 * COMBATANT_INFO ownership × "the first press has a SPELL_INTERRUPT of the
 * player's within LANDED_PAIR_MS" (eval-private fix-FT
 * `t11c_onInterruptScan.ts`):
 *  - Coldthirst 378848 → Mind Freeze 47528, −3 s. DB2: the talent triggers
 *    378849, effect 292 on cooldown category 88 (the interrupt category
 *    Quick Witted's aura 341 names), −3000 ms. Corpus: holders after a
 *    landed kick 245 gaps, shortest 12.0 s, 40 under 14.5 s, none under
 *    11.5 s; holders after a kick that stopped nothing 108 gaps, 3 under
 *    14.5 s; non-holders 279 gaps, none under 14.5 s.
 *  - Light of the Sun 202918 → Solar Beam 78675, −15 s. DB2: dummy aura,
 *    base points 15 (tooltip: 15 sec when it interrupts the primary
 *    target). Corpus: holders after a landed beam 30 gaps, shortest 45.1 s,
 *    17 under 59.5 s, none under 44.5 s; holders otherwise 104 gaps, 2 under
 *    59.5 s; non-holders 9 gaps, shortest 61.4 s.
 * The five short gaps after a press with no interrupt line stay unexplained.
 */
export const ON_INTERRUPT_COOLDOWN_REDUCTIONS: Readonly<
  Record<string, IOnInterruptCooldownReduction>
> = {
  "378848": {
    spellId: "47528",
    seconds: 3,
    note: "Coldthirst — Mind Freeze −3 s when it interrupts",
  },
  "202918": {
    spellId: "78675",
    seconds: 15,
    note: "Light of the Sun — Solar Beam −15 s when it interrupts",
  },
};

/** Seconds a holder's press of `spellId` (the interrupt's cast id) gets back
 * when it interrupts a cast; 0 for everyone else. */
export function onInterruptReductionFor(
  spellId: string,
  holds: (talentSpellId: string) => boolean,
): number {
  let seconds = 0;
  for (const [talent, r] of Object.entries(ON_INTERRUPT_COOLDOWN_REDUCTIONS))
    if (r.spellId === spellId && holds(talent)) seconds += r.seconds;
  return seconds;
}

/**
 * Time Spiral (Evoker 374968, GH #176): "allowing you and your allies within
 * 40 yds to cast their major movement ability once in the next 10 sec, even
 * if it is on cooldown". Each class gets its own 10 s aura; the press that
 * consumes it neither spends a charge nor restarts the cooldown. Keyed by the
 * aura; the spells are DB2's own: the aura's effect is either aura 383
 * (ignore cooldown) with a class mask, or aura 411 / 500 on a charge
 * category, resolved here to the spells of that category (SpellCategories,
 * 12.1.5.70575) — only the ids the corpus has seen (observedSpellIds; DB2's
 * other members of those categories — Infernal Strike 189110, Displacer
 * Beast 137452, the 1294067/8 Blink and Shimmer rows, 361138 Roll, 430762
 * Hover, 433693 Steed, 336471 Leap of Faith — have no row). The press is
 * the cast row the aura's REMOVED follows by at most `TIME_SPIRAL_PAIR_MS` — 605 files: 143 of 145 movement presses paired
 * with a REMOVED at +0…16 ms (the two others 287 / 468 ms BEFORE the row: an
 * aura that ran out, not a consumed one).
 */
export const TIME_SPIRAL_FREE_PRESSES: Readonly<
  Record<
    string,
    {
      spellIds: readonly string[];
      note: string;
      /** the pairing window for this aura's REMOVED after the press, when
       * not `TIME_SPIRAL_PAIR_MS` */
      pairMs?: number;
      /** the spell's cast row is written when the press LANDS: the aura's
       * REMOVED (the press) comes first and the row follows it by at most
       * this long — in place of the `pairMs` reading */
      rowAfterRemovedMs?: number;
      /** not a movement ability: the movement audits (scan5 t318 / t194c)
       * skip the row */
      notMovement?: true;
    }
  >
> = {
  // aura 411/500, charge category 1941
  "375226": {
    spellIds: ["48265", "444347"],
    note: "Death Knight — Death's Advance / Death Charge",
  },
  // charge categories 1545 / 2448
  "375229": {
    spellIds: ["195072", "344865", "1234796"],
    note: "Demon Hunter — Fel Rush / Shift",
  },
  // aura 383, class mask
  "375230": {
    spellIds: ["1850", "252216"],
    note: "Druid — Dash / Tiger Dash",
  },
  // charge category 1948
  "375234": { spellIds: ["358267"], note: "Evoker — Hover" },
  // aura 383, class mask
  "375238": { spellIds: ["186257"], note: "Hunter — Aspect of the Cheetah" },
  // charge categories 1446 / 1632
  "375240": {
    spellIds: ["1953", "212653"],
    note: "Mage — Blink / Shimmer",
  },
  // charge category 1365
  "375252": {
    spellIds: ["109132", "115008"],
    note: "Monk — Roll / Chi Torpedo",
  },
  // charge category 1662
  "375253": { spellIds: ["190784"], note: "Paladin — Divine Steed" },
  // charge category 2308
  "375254": { spellIds: ["73325"], note: "Priest — Leap of Faith" },
  // aura 383, class mask
  "375255": { spellIds: ["2983"], note: "Rogue — Sprint" },
  // aura 383, class mask
  "375256": {
    spellIds: ["79206", "58875", "192063"],
    note: "Shaman — Spiritwalker's Grace / Spirit Walk / Gust of Wind",
  },
  // aura 383, class mask on Demonic Circle: Teleport (GH #183: the one class
  // without a row; a press with the aura REMOVED on its millisecond)
  "375257": { spellIds: ["48020"], note: "Warlock — Demonic Circle: Teleport" },
  // charge category 1211. Heroic Leap writes its cast row (52174) when the
  // leap lands, so the aura goes at the press and the row follows it
  // (pipeline T424, GH #241; d90bd21f r1: REMOVED 18:50:52.516, the row
  // 18:50:53.137, the leap before it 6.7 s earlier). 605 | 1215 raw rows of
  // 375258 on a warrior: 10 | 35 REMOVED, 3 | 18 before the aura's 10 s;
  // of those, 3 | 16 have a 52174 row 0.56–0.94 s later (the other 2 none
  // within 5 s), none within 60 ms of the REMOVED; of the 7 | 17 that ran
  // out, none has a row within 5 s.
  "375258": {
    spellIds: ["6544"],
    note: "Warrior — Heroic Leap",
    rowAfterRemovedMs: 1200,
  },
  // Not Time Spiral: the same encoding on another proc (pipeline T360, GH
  // #231). The Mistweaver 12.1 class set 4pc 1296620 (「Rising Sun Kick and
  // Rushing Wind Kick have a chance to cause their next cast to ignore
  // their cooldown」, aura 4, 25 × PvpMultiplier 0.5) puts up 1296687
  // (20 s), whose effects 0 / 1 are aura 411 (+1) and 500 on charge
  // category 1518 — Rising Sun Kick 107428 and Rushing Wind Kick 467307
  // (178341, the category's third member, has no corpus row). 1215 (285
  // files): 234 Mistweavers, all wearing 4–5 pieces (no control group),
  // 222 with the aura; 704 REMOVED rows: 681 within 0–74 ms after one of
  // those cast rows (678 within 50 ms, median 14 ms), none at 80–1000 ms,
  // 23 with no cast within 1 s (the aura ran out) — hence `pairMs` 100
  // (codex T360-1 #3: 7ab0339e r6 paired at 52 ms, r2 at 74 ms). Not
  // modelled: the kick in hand while the aura is up (codex T360-1 #2,
  // 1f7baf49 r1) — the pool's two entries would need one shared bonus
  // charge (a per-entry `bonusChargeHeld` on shared casts recursed, codex
  // -1b #1); no healer-lock selection changed with it (10 + 8 checked),
  // and 69 presses of the 70-file 1215 Mistweaver set that it explained
  // (627 → 696 impossible of 3,701) wait for that model.
  "1296687": {
    spellIds: ["107428", "467307"],
    note: "Mistweaver 12.1 4pc — Rising Sun Kick / Rushing Wind Kick",
    pairMs: 100,
    notMovement: true,
  },
};
/**
 * A talent whose effect on a spell's cooldown the log does not let the
 * model price — keyed by the spell. A `[PRESS]` line of a holder states the
 * press and no cooldown (pipeline T244, codex 85-tk-L1-T244-1 / -1b).
 * Eminence 353584 (Mistweaver): Transcendence: Transfer can be cast while
 * stunned, "cooldown reduced by 15 sec if you are not". DB2: one dummy aura
 * (SpellEffect 885458, aura 4, no mask, base points -15000) — a server
 * script. The corpus does not agree with one reading: 5ca963aa r4, a
 * stunned press 0:32.261, the free return unstunned 0:34.638, the next paid
 * press accepted 1:04.642 (30.0 s after the RETURN); d430e832 r1, an
 * unstunned press 0:48.961 with no return, "Not yet recovered" 43.7 s later
 * (no 30 s); 0b15235a, unstunned 5:44.755, stunned return 5:49.218, "Not
 * yet recovered" at 6:25.246. Re-press gaps past the 10 s free window,
 * holders by COMBATANT_INFO: downloaded logs — holders 61, 5 inside
 * 30–44.5 s, non-holders 58, none under 45.4 s. So 45 s is wrong for some
 * presses and 30 s for others, and which is not established.
 */
export const UNPRICED_COOLDOWN_TALENTS: Readonly<
  Record<string, { talentSpellId: string; note: string }>
> = {
  "119996": {
    talentSpellId: "353584",
    note: "Eminence — Transcendence: Transfer's cooldown is 30 or 45 s by a rule the log does not settle",
  },
};

/**
 * A talent that shortens a press's OWN cooldown by the stacks of a buff the
 * holder had up just before it (GH #183) — keyed by the spell. Cycle of
 * Hatred 258887 (Havoc): "Activating Eye Beam reduces the cooldown of your
 * next Eye Beam by 2.5 sec, stacking up to 10 sec." Dummy only; its stack
 * buff 1214887 lasts the round, up to 4 stacks. Every Havoc unit holds it,
 * so the split is by stack count: the shortest Eye Beam gaps at 0 … 4
 * stacks are 30.01 / 27.49 / 24.99 / 22.51 / 19.99 s (n 7 / 67 / 69 / 60 /
 * 149, 605-file subsets). A second APPLIED with no REMOVED between restates
 * the buff and keeps its count.
 */
export const PER_PRESS_STACK_COOLDOWNS: Readonly<
  Record<
    string,
    {
      talentSpellId: string;
      auraId: string;
      secondsPerStack: number;
      maxStacks: number;
      /** the row needs this class set bonus held as well (`wearsSetBonus`:
       * the bonus's spec and pieces — the one set-bonus gate) */
      requiresSet?: {
        bonusSpellId: string;
        itemSetId: string;
        pieces: number;
        specs: readonly string[];
      };
      /** the press's own dose of the aura counts too: the stacks up
       * `PER_PRESS_OWN_DOSE_MS` after the press, not strictly before it */
      ownDoseCounts?: true;
      note: string;
    }
  >
> = {
  "198013": {
    talentSpellId: "258887",
    auraId: "1214887",
    secondsPerStack: 2.5,
    maxStacks: 4,
    note: "Cycle of Hatred — Eye Beam −2.5 s per stack up before the press (≤ 4)",
  },
  // Havoc 12.1 4pc 1296612 (GH #197, fact11 D35–D37): 「Essence Break now
  // applies and benefits from the effects of Cycle of Hatred」 — scripted, no
  // cooldown row in DB2 (why the talent inventory found nothing). 40 − 4 ×
  // 2.5 = 30.0 s, the corpus minimum. 25 downloaded logs, 228 recast gaps:
  // holders' minimum gap by stacks up before the press 29.99 s at 4 (n 201),
  // 35.25 at 3, 38.76 at 2; each Essence Break press adds a 1214887 dose.
  // The one 0-piece player (73 Havoc logs) got no dose from Essence Break,
  // gaps 43.7–55.8 s with 3–4 stacks up — a single-player control.
  // fact12 D4 (T16): the press's own dose counts — it applies the stack and
  // benefits from it (`ownDoseCounts`; the dose row 0–117 ms after the
  // SUCCESS). 584 downloaded logs, 61 recast gaps of presses that add a
  // dose: stacks strictly before the press call 14 recasts impossible (12 at
  // 1 stack, up to 3.2 s early: 1d26a991 r0 0:17, 1 stack, recast 34.3 s
  // later against 37.5); with the own dose 1 (that one, 0.7 s under 35);
  // stacks gained later in the cooldown taking time off too would leave no
  // recast within 1.85 s of its return — 0 of 61, so they do not.
  // Known open (pipeline T409, user ruling 2026-11-30: not modelled, no DB2
  // mechanism): on the 285 12.1.5-manifest logs, 265 recast pairs of
  // holders, 3 recasts come before this return, each with a stack rise an
  // Eye Beam added 1.15 / 3.15 / 4.17 s after the press (b8c0fa87 r5 0:18,
  // 30ffed47 r0 0:32, e7264a66 r3 0:20 — 32.58 s against 35; the [PRESS]
  // line prints back 0:55, re-pressed 0:52.6). A rise counted all the way to
  // the return is still ruled out (recasts sit at this return: 35713d0e
  // 0.00 s, 82e9c56d 0.03 s with a rise at +7.56 s); a rise counted inside
  // 4.2–7.5 s of the press would leave none, nothing in the corpus pins
  // that end, and DB2 holds dummy effects only. offListPressScan, the 64
  // Havoc files of that manifest: back after the next press 2 / 280.
  "258860": {
    talentSpellId: "258887",
    auraId: "1214887",
    secondsPerStack: 2.5,
    maxStacks: 4,
    requiresSet: {
      bonusSpellId: "1296612",
      itemSetId: "2056",
      pieces: 4,
      specs: ["577"],
    },
    ownDoseCounts: true,
    note: "Havoc 12.1 4pc — Essence Break −2.5 s per Cycle of Hatred stack up once the press's own dose is in (≤ 4)",
  },
};

/** How long after a press its own dose of a `PER_PRESS_STACK_COOLDOWNS`
 * aura is still that press's (`ownDoseCounts`, `triggerCastDose`): the
 * 1214887 dose row comes with Essence Break's hit, 0–117 ms after its
 * SUCCESS — 168 doses in the 285 12.1.5-manifest logs: 165 within 60 ms,
 * 2 more within 100, one at 117 (c964b67e r5 0:31), none from there to 1 s
 * (pipeline T264, codex review). */
export const PER_PRESS_OWN_DOSE_MS = 150;

/**
 * A buff that shortens the OWN cooldown of the press that spends it — keyed
 * by the spell pressed (pipeline T240). Thunder Focus Tea 116680, effect 0
 * (−9000, a dummy, DB2 12.1.0.69587 and 12.1.5.70391): "Rising Sun Kick:
 * Cooldown reduced by 9 sec" for the kick the buff empowers; Rushing Wind
 * Kick 467307 replaces Rising Sun Kick and spends the same charge category
 * (1518). Baseline for the Mistweaver.
 *
 * The press that spent a stack is the one whose cast row is the unit's last
 * before the buff's REMOVED (or a dose of it — Focused Thunder holds two),
 * at most `withinMs` earlier (`consumedBuffPressMs`): cc0a95d4 r411, kick
 * 48.52 s on a tea pressed 48.31 s, the next kick 51.94 s. The 64 files of
 * the 605 with a re-pressed kick, 1,214 tea removals: 909 follow a kick's
 * cast row — 907 inside 50 ms, one at 50–100 ms, one at 156 ms (85a6cad9,
 * 1 ms after the kick's damage landed) — and the other 305 follow another
 * spell's row (Enveloping Mist 257, Renewing Mist 23, Life Cocoon 16) or
 * run out. A removal is one press's: not a time off whatever kick is
 * cooling down (codex 85-tk-L3-T240-1b #1: 267 removals had shortened two
 * kicks; #3, 6e8d3ba4: Life Cocoon's dose 230 ms before a kick is Life
 * Cocoon's).
 */
export interface IConsumedBuffPressCooldown {
  /** the spell that grants the buff — what the registry and the coverage
   * doc call the owner */
  ownerSpellId: string;
  /** baseline for these specs */
  ownedBySpecIds: readonly string[];
  auraId: string;
  /** off the cooldown of the press that spent a stack */
  seconds: number;
  withinMs: number;
  note: string;
}
const TEA_EMPOWERED_KICK: IConsumedBuffPressCooldown = {
  ownerSpellId: "116680",
  ownedBySpecIds: ["270"],
  auraId: "116680",
  seconds: 9,
  withinMs: 250,
  note: "Thunder Focus Tea — the kick it empowers has 9 s less cooldown",
};
export const CONSUMED_BUFF_PRESS_COOLDOWNS: Readonly<
  Record<string, IConsumedBuffPressCooldown>
> = {
  "107428": TEA_EMPOWERED_KICK,
  "467307": TEA_EMPOWERED_KICK,
};

/** The row of `spellId` a unit of `specId` owns, if any. */
export function consumedBuffPressCooldownFor(
  spellId: string,
  specId: string | undefined,
): IConsumedBuffPressCooldown | undefined {
  const r = CONSUMED_BUFF_PRESS_COOLDOWNS[spellId];
  return r && specId !== undefined && r.ownedBySpecIds.includes(specId)
    ? r
    : undefined;
}

/**
 * The instants (ms) of the unit's presses of `spellId` that spent a stack of
 * its own `auraId`: in log order (timestamp, then `lineIndex`), the removal
 * row — SPELL_AURA_REMOVED or a REMOVED_DOSE on the unit itself — whose last
 * cast row of the unit before it is that press, at most `withinMs` earlier.
 * One removal credits one press and a press is credited once.
 */
export function consumedBuffPressMs(
  unit: Pick<ICombatUnit, "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "id" | "auraEvents">>,
  spellId: string,
  r: Pick<IConsumedBuffPressCooldown, "auraId" | "withinMs">,
): number[] {
  type Row = {
    spellId?: string | null;
    logLine: { timestamp: number; lineIndex?: number };
  };
  const rows: Array<{ row: Row; cast: boolean }> = [
    ...unit.spellCastEvents
      .filter((e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
      .map((row) => ({ row, cast: true })),
    ...(unit.auraEvents ?? [])
      .filter(
        (e) =>
          (e.logLine.event === LogEvent.SPELL_AURA_REMOVED ||
            e.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE) &&
          String(e.spellId) === r.auraId &&
          (unit.id === undefined || e.destUnitId === unit.id),
      )
      .map((row) => ({ row, cast: false })),
  ].sort(
    (a, b) =>
      a.row.logLine.timestamp - b.row.logLine.timestamp ||
      (a.row.logLine.lineIndex ?? 0) - (b.row.logLine.lineIndex ?? 0),
  );
  const out: number[] = [];
  let lastCast: Row | undefined;
  for (const { row, cast } of rows) {
    if (cast) {
      lastCast = row;
      continue;
    }
    if (
      lastCast &&
      String(lastCast.spellId) === spellId &&
      row.logLine.timestamp - lastCast.logLine.timestamp <= r.withinMs
    ) {
      out.push(lastCast.logLine.timestamp);
      lastCast = undefined; // one removal a press
    }
  }
  return out;
}

/** Stacks of `unit`'s own `auraId` strictly before `atMs`, a restated
 * APPLIED (no REMOVED since the last one) keeping the count. */
export function ownStacksBefore(
  unit: Pick<ICombatUnit, "id"> & Partial<Pick<ICombatUnit, "auraEvents">>,
  auraId: string,
  atMs: number,
): number {
  let stacks = 0;
  let up = false;
  for (const e of unit.auraEvents ?? []) {
    if (
      String(e.spellId) !== auraId ||
      e.destUnitId !== unit.id ||
      e.logLine.timestamp >= atMs
    )
      continue;
    const ev = e.logLine.event;
    if (ev === LogEvent.SPELL_AURA_REMOVED) {
      stacks = 0;
      up = false;
    } else if (
      ev === LogEvent.SPELL_AURA_APPLIED_DOSE ||
      ev === LogEvent.SPELL_AURA_REMOVED_DOSE
    ) {
      stacks = e.amount ?? stacks;
      up = true;
    } else if (ev === LogEvent.SPELL_AURA_APPLIED) {
      if (!up) stacks = e.amount ?? 1;
      up = true;
    }
  }
  return stacks;
}

/**
 * Rate carriers whose speed-up is per STACK, not per aura (GH #183): the
 * generated rate row (`conditionalCooldownsGenerated.json`) prices one stack
 * for as long as the buff is up; the recovery runs at 1 + `pctPerStack` % ×
 * the stacks up at the time. The APPLIED row carries no count: it opens at
 * `appliedStacks`, each APPLIED_DOSE / REMOVED_DOSE row then states it.
 * Temporal Burst 431698 (Chronowarden): DB2 bp 1 × PvpMultiplier 0.5 per
 * stack, 30 stacks, one dropping about every second (the log's REMOVED_DOSE
 * 29, 28, … from the APPLIED). Replay on 605-file subsets with the rest of
 * the evoker model on: Preservation Fire Breath dev 1 → 0, Dream Breath 3
 * → 2; hold-out 3 → 0, 1 → 0.
 */
export const STACKED_RATE_CARRIERS: Readonly<
  Record<string, { pctPerStack: number; appliedStacks: number; note: string }>
> = {
  "431698": {
    pctPerStack: 0.5,
    appliedStacks: 30,
    note: "Temporal Burst — cooldowns recover 0.5 % faster per stack (PvP)",
  },
};

// GH #219: Preservation passive 356810 (DB2 row 1283586, aura 457) links
// Verdant Embrace's category 2471 to haste. Primacy's row 1119562 (aura
// 193) gives 3% haste per stack with a PvP multiplier of 1 and a cap of 3.
export const VERDANT_EMBRACE_PRIMACY = {
  spellId: "360995",
  auraId: "431654",
  hastePerStack: 0.03,
  maxStacks: 3,
};

// GH #219: Druid passive 137009 (DB2 effect 191162) scales charge
// category 1568 with haste. Starlord's talent/holder aura effects
// 298293/736174 give 2% per rank per stack (PvP multiplier 1, max 3).
export const FRENZIED_REGENERATION_STARLORD = {
  spellId: "22842",
  talentId: "202345",
  auraId: "279709",
  hastePerRankPerStack: 0.02,
  maxStacks: 3,
};

// GH #219: for Unhindered Assault, a logged Vengeful Retreat can separate
// two genuine Felblade presses that the ledger would otherwise fold.
export const FELBLADE_RETREAT_SPENDS = {
  spellId: "232893",
  talentId: "444931",
  retreatId: "198793",
};

/** a Time Spiral aura's REMOVED this long after a cast row is that press */
export const TIME_SPIRAL_PAIR_MS = 50;
/** the class auras' length (DB2 SpellDuration: 10 s on each of 375226 …
 * 375258), and how far short of it a REMOVED still reads as the aura running
 * out (`rowAfterRemovedMs` rows; 605 | 1215 warrior rows: the 3 | 18 consumed
 * ones end 1.3–8.9 s in, the 7 | 17 others at 9.98–10.02 s) */
export const TIME_SPIRAL_AURA_MS = 10_000;

/** The instants (ms) `unit` pressed `spellId` for free under Time Spiral:
 * a cast row of the spell followed within `TIME_SPIRAL_PAIR_MS` by the
 * REMOVED of the unit's own Time Spiral aura that lists it — or, for a
 * spell whose row is written at its landing (`rowAfterRemovedMs`), the
 * first cast row at most that long after the REMOVED. */
export function timeSpiralFreePressMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  spellId: string,
  castMs: readonly number[],
): number[] {
  return timeSpiralFreePressPairs(unit, spellId, castMs).map((p) => p.rowMs);
}

/** pipeline T510: the instant a Time Spiral free press of `spellId` was
 * made, for its cast row at `rowMs` — the aura's REMOVED for a spell whose
 * row is written at its landing (`rowAfterRemovedMs`: Heroic Leap's 52174
 * row 0.56–0.94 s after the consume, d90bd21f r3 16.768 s → 17.389 s), the
 * row itself otherwise; undefined when the row is no free press. The press
 * line and the ledger read it, and the gate that re-reads the line
 * (scan5/offListPress) asks the same function. */
export function timeSpiralPressInstantMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  spellId: string,
  castMs: readonly number[],
  rowMs: number,
): number | undefined {
  return timeSpiralFreePressPairs(unit, spellId, castMs).find(
    (p) => p.rowMs === rowMs,
  )?.pressMs;
}

function timeSpiralFreePressPairs(
  unit: Pick<ICombatUnit, "id" | "auraEvents">,
  spellId: string,
  castMs: readonly number[],
): Array<{ rowMs: number; pressMs: number }> {
  const pairMs = new Map(
    Object.entries(TIME_SPIRAL_FREE_PRESSES)
      .filter(([, r]) => r.spellIds.includes(spellId))
      .map(([a, r]) => [
        a,
        {
          within: r.pairMs ?? TIME_SPIRAL_PAIR_MS,
          rowAfter: r.rowAfterRemovedMs,
        },
      ]),
  );
  if (!pairMs.size || !castMs.length) return [];
  const removed = (unit.auraEvents ?? [])
    .filter(
      (a) =>
        a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
        a.destUnitId === unit.id &&
        pairMs.has(a.spellId ?? ""),
    )
    .map((a) => ({
      r: a.logLine.timestamp,
      id: a.spellId ?? "",
      ...pairMs.get(a.spellId ?? "")!,
    }));
  // an aura that ran its length was not consumed: the row after its REMOVED
  // is a press of its own (the pairing before the REMOVED needs no such
  // test — a row within its window is the consumer)
  const ranOut = (id: string, r: number): boolean => {
    let appliedMs: number | undefined;
    for (const a of unit.auraEvents ?? []) {
      if (a.logLine.timestamp >= r) break;
      if (
        a.spellId === id &&
        a.destUnitId === unit.id &&
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED
      )
        appliedMs = a.logLine.timestamp;
    }
    return (
      appliedMs !== undefined &&
      r - appliedMs >= TIME_SPIRAL_AURA_MS - AURA_EXPIRY_LOG_SLACK_MS
    );
  };
  const out: Array<{ rowMs: number; pressMs: number }> = [];
  for (const { r, id, within, rowAfter } of removed) {
    if (rowAfter !== undefined && ranOut(id, r)) continue;
    const row =
      rowAfter === undefined
        ? castMs
            .filter((c) => c <= r && r - c <= within)
            .reduce((best, c) => Math.max(best, c), Number.NEGATIVE_INFINITY)
        : castMs
            .filter((c) => c >= r && c - r <= rowAfter)
            .reduce((best, c) => Math.min(best, c), Number.POSITIVE_INFINITY);
    if (Number.isFinite(row) && !out.some((o) => o.rowMs === row))
      out.push({ rowMs: row, pressMs: rowAfter === undefined ? row : r });
  }
  return out;
}

/**
 * A cast row of the same spell this soon after a Time Spiral free press is
 * normally the free press's echo (GH #176 codex review): on the 132
 * Time Spiral / Stasis files of the 605 set, 2 of 143 free presses have one,
 * 0.255 s and 0.258 s later (Subtlety Sprint, Marksmanship Aspect of the
 * Cheetah), both 2.7 s / 8.6 s before the cooldown could be back.
 * The next-nearest row is an Evoker's Hover charge
 * 0.94 s later, a press of its own.
 */
export const TIME_SPIRAL_ECHO_MS = 500;

/** GH #198 only adjudicated Sprint pairs more than 50 ms apart. */
const SPRINT_REPRESS_MIN_GAP_MS = 50;

/** The rows of `castMs` that echo a Time Spiral free press of `spellId`. */
export function timeSpiralEchoMs(
  unit: Pick<ICombatUnit, "id" | "auraEvents" | "spec">,
  spellId: string,
  castMs: readonly number[],
): number[] {
  const free = timeSpiralFreePressMs(unit, spellId, castMs);
  if (!free.length) return [];
  const echoes = castMs.filter((c) =>
    free.some((f) => c > f && c - f <= TIME_SPIRAL_ECHO_MS),
  );
  if (
    !echoes.length ||
    spellId !== "2983" ||
    unit.spec !== CombatUnitSpec.Rogue_Outlaw
  )
    return echoes;

  // GH #198: 696cea08 r3 (35.641 s free, 35.874 s paid) and four other
  // Outlaw pairs have a second self REFRESH. Bind each refresh to its
  // uniquely nearest success. The free press's refresh stays with it,
  // and one refresh can corroborate at most one paid press.
  const refreshes = (unit.auraEvents ?? []).filter(
    (a) =>
      a.spellId === spellId &&
      a.logLine.event === LogEvent.SPELL_AURA_REFRESH &&
      a.srcUnitId === unit.id &&
      a.destUnitId === unit.id,
  );
  return echoes.filter(
    (c) =>
      free.some((f) => c > f && c - f <= SPRINT_REPRESS_MIN_GAP_MS) ||
      !refreshes.some((a) => {
        const at = a.logLine.timestamp;
        const gap = Math.abs(c - at);
        return (
          gap <= PRESS_REFRESH_PAIR_MS &&
          castMs.every((other) => other === c || Math.abs(other - at) > gap)
        );
      }),
  );
}

export interface IIdleCooldownCredit {
  /** spells whose next cooldown the idle time comes off */
  targets: readonly string[];
  /** at most this many seconds a press */
  capSeconds: number;
  note: string;
}

/**
 * A fourth shape (GH #154, 2026-10-20): the time a spell sat READY before a
 * press comes off the cooldown that press starts, up to a cap. Keyed by the
 * talent, hand table, registered in curatedIdRegistry; applied by the
 * ledger's `applyEventReductions`, press by press (each press's idle time
 * starts at the previous press's ready instant, credit and event reductions
 * included).
 *
 * Control of the Dream (Keeper of the Grove, 434249): "Time elapsed while
 * your major abilities are available to be used or at maximum charges is
 * subtracted from that ability's cooldown after the next time you use it, up
 * to 15 seconds. Affects Nature's Swiftness, Incarnation: Tree of Life,
 * [Force of Nature,] [Incarnation: Chosen of Elune | Celestial Alignment,]
 * and Convoke the Spirits" (Restoration the first two, Balance the bracketed
 * ones). DB2 12.1.5.70391: one dummy aura, base points 15, no class mask —
 * a server script, invisible to the mask-keyed talent tables; the log shows
 * no buff for it either, so the idle time is the ledger's own.
 * Targets are the ids the ledger keys (Celestial Alignment 194223 and
 * Chosen of Elune 102560 also log as 383410 / 390414, which the ledger reads
 * as the same entry). A multi-charge target (two charges of Chosen of
 * Elune) gets it through the charge simulation (`IChargeEffects`, 2026-10-20):
 * the time spent at full charges comes off the recharge the next press
 * starts — holders' Chosen of Elune floors at 105 s on a 120 s recharge,
 * non-holders never under it (other.md research, 44 of 326 pairs).
 * Corpus, 2,000 new-season files (every 3rd of the 08-28 manifest),
 * Restoration, Nature's Swiftness recast gaps of players without Call of
 * Ohn'ahra, talents from COMBATANT_INFO (entry 117894): with the talent 34 %
 * come back before the modelled cooldown and none more than 15 s before it;
 * without it 0 %.
 * A round's first press gets the whole cap: the spell sat ready through the
 * preparation phase. Counted from the round's start instead, the ledger's
 * own scan (`ledgerImpossibleCastScan`, the same 2,000 files plus 240
 * downloaded ones) called 55 Balance Force of Nature presses impossible —
 * nearly all the round's second press, 30.0–31.2 s after a first one made
 * well inside 15 s of the gates, on a 45 s cooldown: 45 − 15.
 */
export const IDLE_COOLDOWN_CREDITS: Readonly<
  Record<string, IIdleCooldownCredit>
> = {
  "434249": {
    targets: [
      "132158",
      "33891",
      "473909", // Ancient of Lore, Tree of Life's replacement (GH #179)
      "391528",
      "205636",
      "102560",
      "194223",
    ],
    capSeconds: 15,
    note: "Control of the Dream — the time a target sat ready comes off its next cooldown, ≤ 15 s",
  },
};

/** The idle-credit cap a holder of these talents has on `spellId`; 0 when
 * none applies. */
export function idleCreditCapFor(
  spellId: string,
  holds: (talentSpellId: string) => boolean,
): number {
  let cap = 0;
  for (const [talent, r] of Object.entries(IDLE_COOLDOWN_CREDITS))
    if (r.targets.includes(spellId) && holds(talent))
      cap = Math.max(cap, r.capSeconds);
  return cap;
}

/** Whether some talent gives `spellId` a free-recast window
 * (`FREE_RECAST_WINDOWS`), held or not. */
export function hasFreeRecastWindow(spellId: string): boolean {
  return Object.values(FREE_RECAST_WINDOWS).some((w) => w.spellId === spellId);
}

/** The free-recast window a spell has for a holder of these talents. */
export function freeRecastWindowFor(
  spellId: string,
  holds: (talentSpellId: string) => boolean,
): IFreeRecastWindow | undefined {
  for (const [talent, w] of Object.entries(FREE_RECAST_WINDOWS))
    if (w.spellId === spellId && holds(talent)) return w;
  return undefined;
}

/** Event reductions on `spellId` for a holder, flattened. */
/**
 * A talent that shortens a cooldown by "up to N %" on a condition the log
 * does not state at the press (T135). The model cannot price one press, so it
 * prices the two ends: the entry keeps its full cooldown and gets
 * `earliestCooldownSeconds` = cooldown × (1 − pct / 100) — the `[a–b s]` of
 * the kit, the `(a–Ns)` of a [RES] row, `cdMaybeAvailableAt`.
 *
 *  - Healing Hands 326734: "The cooldown of Lay on Hands is reduced up to
 *    60%, based on the target's missing health." DB2 12.1.5.70391:
 *    SpellEffect 817890 (aura 4, a dummy, no mask) base 60, PvpMultiplier
 *    0.5 → 30 % in the arena. 718f9d48 r1, a Retribution holder (Unbreakable
 *    Spirit, 600 × 0.8 = 480 s): pressed 71.3 s and again 417.2 s, 345.9 s
 *    apart — inside 480 × 0.7 = 336 s … 480 s; at the bare 60 % the floor
 *    would be 192 s (the smaller number is the weaker claim; DB2's arena
 *    value is the one used).
 * Registered in curatedIdRegistry.
 */
export interface IUpToCooldownReduction {
  /** spells whose cooldown the talent shortens */
  targets: readonly string[];
  /** the most it takes off, percent of the cooldown (the arena value) */
  pct: number;
  note: string;
}
export const UP_TO_COOLDOWN_REDUCTIONS: Readonly<
  Record<string, IUpToCooldownReduction>
> = {
  "326734": {
    targets: ["633", "471195"],
    pct: 30,
    note: "Healing Hands — Lay on Hands up to −30 % (60 % × PvP 0.5) by the target's missing health",
  },
};

/** The most a held "up to N %" talent takes off `spellId`'s cooldown, in
 * percent (0 = none held). */
export function upToCooldownPctFor(
  spellId: string,
  holds: (talentSpellId: string) => boolean,
): number {
  let pct = 0;
  for (const [talent, r] of Object.entries(UP_TO_COOLDOWN_REDUCTIONS))
    if (r.targets.includes(spellId) && holds(talent))
      pct = Math.max(pct, r.pct);
  return pct;
}

/** The talent a row of `EVENT_COOLDOWN_REDUCTIONS` belongs to: its key, or
 * `talentSpellId` for a talent's second row. */
export function eventReductionOwner(
  key: string,
  r: Pick<IEventCooldownReduction, "talentSpellId">,
): string {
  return r.talentSpellId ?? key;
}

/** `EVENT_COOLDOWN_REDUCTIONS` by the spell a row shortens, in its order. */
const REDUCTIONS_OF: ReadonlyMap<
  string,
  ReadonlyArray<readonly [key: string, row: IEventCooldownReduction]>
> = (() => {
  const out = new Map<string, Array<readonly [string, IEventCooldownReduction]>>();
  for (const row of Object.entries(EVENT_COOLDOWN_REDUCTIONS))
    for (const target of new Set(row[1].targets))
      out.set(target, [...(out.get(target) ?? []), row]);
  return out;
})();

export function eventReductionsFor(
  spellId: string,
  holds: (talentSpellId: string) => boolean,
  /** the unit's spec, for a baseline passive (`ownedBySpecIds`) */
  specId?: string,
  /** the unit's gear, for a row a set bonus owns (`ownedBySetBonus`):
   * pieces worn of a class set (`setPiecesWorn` / the `classSetPieces`
   * snapshot). Absent: no such row applies. */
  piecesOf?: (itemSetId: string) => number,
): IEventCooldownReduction[] {
  return (REDUCTIONS_OF.get(spellId) ?? [])
    .filter(
      ([key, r]) =>
        (r.ownedBySetBonus
          ? piecesOf !== undefined &&
            setBonusHeld(r.ownedBySetBonus, specId, piecesOf)
          : holds(eventReductionOwner(key, r)) ||
            (specId !== undefined && !!r.ownedBySpecIds?.includes(specId))) &&
        (r.requiresTalentId === undefined || holds(r.requiresTalentId)) &&
        (r.unlessTalentId === undefined || !holds(r.unlessTalentId)),
    )
    .map(([, r]) => r);
}

/**
 * The effective cooldown of ONE press under event reductions: R − press,
 * where R is the fixed point described above. `triggers` are the holder's
 * (`eventTriggersFor`) on the press's clock — match seconds, any order —
 * each with the seconds it gave back.
 */
export function eventReducedCooldownSeconds(
  pressSeconds: number,
  cooldownSeconds: number,
  triggers: ReadonlyArray<{ atSeconds: number; seconds: number }>,
): number {
  if (!triggers.length || !(cooldownSeconds > 0)) return cooldownSeconds;
  // a trigger in the press's own instant counts (codex 59-POSTHOC-11e #7 /
  // 60-POSTHOC-08d #2, 5b724629 r2: a Shockwave's six hits in its own ms —
  // Rumbling Earth — were dropped, and the ledger kept 40 s instead of 25)
  const events = triggers
    .filter((g) => g.atSeconds >= pressSeconds)
    .sort((a, b) => a.atSeconds - b.atSeconds);
  // walk forward: each trigger before the (current) ready instant pulls it in
  let ready = pressSeconds + cooldownSeconds;
  for (const e of events) {
    if (e.atSeconds >= ready) break;
    ready = Math.max(e.atSeconds, ready - e.seconds);
  }
  return ready - pressSeconds;
}

/**
 * A talent of a TEAMMATE's that shortens this unit's cooldown (pipeline
 * T318) — keyed by the talent, held by the unit whose cast triggers it, not
 * by the unit whose cooldown drops.
 *
 * Lead the Charge (Paladin, 469780): "Divine Steed reduces the cooldown of
 * $s1 nearby ally's major movement ability by ${$s2/-1000}.1 sec." DB2
 * 12.1.5.70391: four dummy effects (aura 4, no mask, no label — a server
 * script), base points 4 (allies) / −3000 (ms, PvpMultiplier 1) / 12 / 3
 * (the tooltip's speed %). GH #179 batch 3c left it unmodelled: no spell
 * list, no range. Both are read here as DB2 nominates them and the corpus
 * chose (scan5 `t318`, 605 + 12.1.5 files, wsl2 base e479d06d8):
 *
 *  - the range is the unnamed third number, 12 yd, between the two units at
 *    the Divine Steed cast. Presses of the listed movement spells the model
 *    has impossible: 173 with no give-back; 129 at 12 yd, 124 at 20 yd, 118
 *    at 30 yd, 114 at any distance — and past 12 yd what is gained is Sprint
 *    and Chi Torpedo, which have gaps of their own on teams with no paladin
 *    (Sprint 26 + 37 presses there). The log owner's refused presses
 *    ("not yet recovered") the model has back: a Divine Steed with a 30 yd
 *    trigger and a Hover with 46 / 19 / 17 yd ones appear only without the
 *    12 yd bound. A distance the log does not give is no trigger: the
 *    official number stays.
 *  - the spell list is Time Spiral's per-class "major movement ability"
 *    (`TIME_SPIRAL_FREE_PRESSES`, the list DB2 does carry), a class at a
 *    time, for the classes whose impossible presses the 12 yd give-back
 *    explains more than once and with no new refusal: Demon Hunter (Fel
 *    Rush 8 of 8), Evoker (Hover 9 of 25), Mage (Shimmer 3 of 5), Monk
 *    (Roll 11 of 22, Chi Torpedo 2 of 15), Paladin (Divine Steed 7 of 8).
 *    The initial scan left Rogue open (Sprint 3 of 81 explained and 2 new
 *    refusals, both Outlaw), along with the classes with no such press
 *    (Death Knight, Druid, Hunter, Priest, Warlock, Warrior).
 *  - GH #158 confirms Spirit Walk (58875) from the Shaman Time Spiral row.
 *    On 23 logs, regular re-presses judged early fell from 3/88 to 0/88.
 *    A Restoration Shaman pressed at 29.821 and 86.957 s, with a holder's
 *    Steed at 68.441 s and 9.361 yd. An Enhancement Shaman had a separate
 *    59.125 s re-press. Two observed cooldown refusals stayed on cooldown;
 *    neither interval had an eligible Steed.
 *  - GH #220 confirms Assassination Sprint (2983) from the Rogue Time
 *    Spiral row. In df1229fb r0 a talent holder's Steed at 46.957 s
 *    and 8.39 yd falls between the 0.961 s and 59.256 s Sprint presses.
 *    The Steed at 16.936 s and 43.84 yd gives no reduction.
 *  - GH #248 (pipeline T537) confirms Demonic Circle: Teleport (48020), the
 *    whole Warlock Time Spiral row. A warlock without Impish Instincts
 *    pressed at 121.288 and 149.300 s against a 30 s cooldown, with a
 *    holder's Steed at 141.742 s inside 12 yd: back at 148.288 s. Two
 *    Impish Instincts holders pressed again at 40.401 and 44.167 s, before
 *    the earliest their own credit allows (43.296 / 46.408 s) and after it
 *    with one Steed's 3 s (40.296 / 43.408 s).
 *
 * c96dcb74 r1: Shimmer pressed 11.78 / 19.99 s, the Holy Paladin's Divine
 * Steed 15.58 s and 21.97 s (both inside 12 yd), Shimmer pressed again 34.272 s —
 * 28.5 − 6 = 22.5 s after the first press, to 8 ms.
 */
export interface IAllyCastCooldownReduction {
  /** the holder's own successful casts that give the reduction */
  triggerCastIds: readonly string[];
  /** the teammates' spells whose remaining cooldown drops */
  targets: readonly string[];
  /** additional targets verified for the recipient's specialization */
  targetsBySpec?: Readonly<Record<string, readonly string[]>>;
  /** "nearby": the teammate is at most this far from the holder at the
   * cast (a distance the log does not give is no trigger) */
  withinYards: number;
  seconds: number;
  note: string;
}
/** Time Spiral class rows verified in full for Lead the Charge. */
export const LEAD_THE_CHARGE_CLASS_ROWS = [
  "375229",
  "375234",
  "375240",
  "375252",
  "375253",
] as const;
export const ALLY_CAST_COOLDOWN_REDUCTIONS: Readonly<
  Record<string, IAllyCastCooldownReduction>
> = {
  "469780": {
    triggerCastIds: ["190784"],
    targets: [
      ...LEAD_THE_CHARGE_CLASS_ROWS.flatMap(
        (row) => TIME_SPIRAL_FREE_PRESSES[row]!.spellIds,
      ),
      "58875", // Spirit Walk — the verified spell from the Shaman row
      "48020", // Demonic Circle: Teleport — the Warlock row (GH #248)
    ],
    targetsBySpec: {
      [CombatUnitSpec.Rogue_Assassination]: ["2983"],
      // GH #248 (pipeline T538): Subtlety Sprint too — a 62.592 → 120.454 s
      // pair with a holder's Steed at 90.064 s and 7.13 yd (120 − 3 s)
      [CombatUnitSpec.Rogue_Subtlety]: ["2983"],
      // GH #248 (pipeline T665, user ruling R236 2026-12-12): Outlaw Sprint
      // too. Corpus-only evidence (DB2 has no Sprint target): 0cf7193d r2
      // 30.106 s and 9af1eba3 r5 84.862 s re-press after a holder's Steed
      // inside 12 yd; 12.1.5 impossible Sprint re-presses 36 → 29, no new
      // refusal contradiction (runs/T665/repro.txt).
      [CombatUnitSpec.Rogue_Outlaw]: ["2983"],
    },
    withinYards: 12,
    seconds: 3,
    note: "Lead the Charge — a teammate's Divine Steed within 12 yd takes 3 s off the major movement ability",
  },
};

/** two SUCCESS rows of a teammate's trigger cast closer than this are one
 * press logged twice (the ledger's `MULTI_CHARGE_MIN_GAP_S`, 0.05 s) */
export const ALLY_CAST_SAME_PRESS_MS = 50;

/**
 * Every trigger the unit's teammates gave `spellId`, ascending: a
 * successful cast of a row's `triggerCastIds` by a teammate holding the
 * row's talent, at most the row's `withinYards` from the unit. `mates` are the unit's teammates (never the unit itself:
 * "nearby ally's"), each with its own talent lookup.
 */
export function allyCastTriggersFor(
  spellId: string,
  mates: ReadonlyArray<{
    unit: Pick<ICombatUnit, "spellCastEvents">;
    holds: (talentSpellId: string) => boolean;
    /** yards between this teammate and the unit at `atMs`; undefined when
     * the log places either of them nowhere near that instant */
    yardsAt: (atMs: number) => number | undefined;
  }>,
  targetSpec = "",
): IEventTrigger[] {
  const out: IEventTrigger[] = [];
  for (const [talent, r] of Object.entries(ALLY_CAST_COOLDOWN_REDUCTIONS)) {
    const specTargets = r.targetsBySpec?.[targetSpec];
    if (!r.targets.includes(spellId) && !specTargets?.includes(spellId))
      continue;
    for (const m of mates) {
      if (!m.holds(talent)) continue;
      // one press logged twice is one press (the ledger's own fold of two
      // rows of a charge spell, `ALLY_CAST_SAME_PRESS_MS` apart)
      let lastMs = Number.NEGATIVE_INFINITY;
      const rows = (m.unit.spellCastEvents ?? [])
        .filter(
          (c) =>
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            r.triggerCastIds.includes(c.spellId ?? ""),
        )
        .map((c) => c.logLine.timestamp)
        .sort((x, y) => x - y);
      for (const atMs of rows) {
        if (atMs - lastMs < ALLY_CAST_SAME_PRESS_MS) continue;
        lastMs = atMs;
        if ((m.yardsAt(atMs) ?? Number.POSITIVE_INFINITY) <= r.withinYards)
          out.push({ atMs, seconds: r.seconds });
      }
    }
  }
  return out.sort((a, b) => a.atMs - b.atMs);
}
