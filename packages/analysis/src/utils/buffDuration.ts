import { CombatUnitSpec, ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import {
  sourcePressedAuraNear,
  triggeredEffectAurasOfCast,
} from "../data/castEffectAuras";
import { CASTER_WINDOW_DURATIONS } from "../data/casterWindowDurations";
import {
  type ISetBonusPerPressDuration,
  setBonusDurationSeconds,
  setBonusPerEventFor,
} from "../data/classSetBonuses";
import { PERIODIC_DAMAGE_AURA_PERIOD_MS } from "../data/periodicAuraGenerated";
import {
  BUFF_DURATION_TALENT_MODIFIERS,
  spellEffectData,
} from "../data/spellEffectData";
import {
  type IHiddenCastEffect,
  type ITooltipAuraGainDuration,
  type ITooltipAuraSpendDuration,
  type ITooltipPerEventDuration,
  type ITooltipPerHitDuration,
  type ITooltipStartStacksDuration,
  TOOLTIP_DURATION_ROWS,
  TOOLTIP_PER_EVENT_DURATIONS,
  TOOLTIP_PER_HIT_DURATIONS,
} from "../data/talentDurationTooltips";
import {
  ALLY_DISPEL_MATCH_TOLERANCE_S,
  dropAuraRebroadcasts,
  withReapplicationRefreshes,
} from "./auraRebroadcast";
import { pressLandedOn } from "./castMissRows";
import { castParamBaseSeconds, type CastParamCaster } from "./castParam";
import {
  demonFormGrowsWithFury,
  demonFormSeconds,
  isDemonFormSpell,
  METAMORPHOSIS_PRESS_SECONDS,
} from "./demonForm";
import { epochWeakMap } from "./epochCache";
import {
  recordedPassiveRank,
  talentModifierOwnershipOf,
  talentRankOf,
} from "./talentOwnership";

/**
 * Hand corrections to `spellEffectData[id].durationSeconds` for buffs whose DB2
 * duration does not describe what the game does, and where NO talent explains
 * the gap (a talent-explained gap belongs in `BUFF_DURATION_TALENT_MODIFIERS`
 * instead — see that table's "NOT registered" list before adding anything
 * here). Registered in curatedIdRegistry.
 *
 * Moved here from context/timelineHelpers.ts on 2026-09-06: the override was
 * being consulted by exactly ONE of the module's duration readers, so a
 * corrected value could not reach the others. Base duration + overrides +
 * talent layer now answer from this one function.
 */
export const SPELL_DURATION_OVERRIDES: Record<string, number> = {
  "421453": 6.5, // Ultimate Penitence
  // Alter Time (triage other F-O8, 2026-10-01). The ledger keys on the press
  // 342245, whose DB2 row says 20 s; the aura it puts up is 342246, and THAT
  // row says 10 s (a test pins this value to it). Corpus, 60 library files:
  // 152 of 153 342246 applications end within 11.43 s (median 6.35 — the
  // mage snaps back early); one ran 15.13 s — FLAG, not explained. Downward
  // with a mechanism (Game-Behaviour rule 7): the aura's own official row.
  // buffDurationScan cannot see this class: it measures aura ids, and 342245
  // never appears as an aura.
  "342245": 10,
};

/**
 * Auras whose DB2 duration is only an upper bound — the tooltip says "lasts
 * up to $d" and the aura ends on the holder's own action — so no fixed length
 * exists and `buffFullDurationForCaster` answers undefined ("unknown": every
 * consumer's no-duration path; the ledger label prints no "lasts").
 * Feign Death 5384 (triage H15, 2026-09-30): DB2 360 s, 「装死……持续最多$d」;
 * the ledger printed "Feign Death [25s, lasts 360s]" on 1,345 `<cooldowns>`
 * labels of the 605-file capture — the only defensive ≥ 60 s there, and the
 * only ledger Defensive whose zhCN tooltip reads 「持续最多」. Registered in
 * curatedIdRegistry.
 */
export const NO_FIXED_DURATION_IDS: ReadonlySet<string> = new Set([
  "5384", // Feign Death
]);

/** Augmentation's mastery, Timewalker. */
export const TIMEWALKER_MASTERY_ID = "406380";
/**
 * The auras Timewalker lengthens: DB2 406380 effect 1 (row 1082679) is a
 * percent duration SpellMod (aura 108, misc 1) on class mask [0, 0, 8, 0],
 * with basePoints 0 — the percent is the evoker's mastery, which the log
 * does not state as a number. So an Augmentation evoker's copy of these runs
 * PAST the length `buffFullDurationForCaster` gives (the official one, a
 * lower bound): GH #179 batch 3 agent B, 605 capture — Spatial Paradox
 * 406732 10 × 1.083; Obsidian Scales 12.20–12.88 s on Augmentation against
 * 12.02 s on the other two specs. The number every reader gets stays the
 * official one (no reader knows the mastery); only the printed length says
 * it is a floor — `lasts 10s+` (user ruling 2026-11-05, cat1 #10). The
 * readers that cap an aura's end at it still cut such a copy early: known,
 * GH #179.
 * FLAG (T274, 2026-11-28): Ebon Might 395152 / 395296 runs longer for a
 * second reason this model does not price — Sands of Time 395153 (DB2: four
 * dummies, 1000 / 2000 / 5000 ms / 50 %; tooltip: Eruption +1 s, each
 * empower spell +2 s, Breath of Eons +5 s on the active Ebon Might, and the
 * extension can crit for half as much again, which no log row states), and
 * Mighty Inferno 1291457 passes the same extensions to Inferno's Blessing
 * 410263. scan5/t65 `timewalkerCap`, 605 | the 12.1.5 files: Ebon Might 27
 * runs at 12.2–29.2 s | 46 at 10.5–31.8 s against 10; Inferno's Blessing 20
 * at 11.5–20.1 s | 20 at 9.6–17.6 s against 8. Temporal Wound 409560 is
 * Timewalker alone (7 at 10.7–10.8 s | 16 at 10.5–10.7 s). The cap decided
 * a run's end while play was on 0 | 3 times (Inferno's Blessing 2; Ebon
 * Might 1, capped 9.7 s before the deciding death with no REMOVED row to
 * say when the aura left). No prompt line of those two rounds names
 * either aura (base capture e479d06d8), so the early end reaches no
 * printed line —
 * not priced: the presses would give a floor only, the crit and the
 * mastery staying unpriced either way (coordinator ruling 2026-11-28); a season run with more Augmentation rounds can ask again.
 * The mask's whole target list (`talentEffectInventoryGenerated.json`,
 * `test/buffDuration.test.ts` pins it there). Registered in
 * curatedIdRegistry.
 */
export const TIMEWALKER_LENGTHENED_IDS: ReadonlySet<string> = new Set([
  "360827", // Blistering Scales
  "363916", // Obsidian Scales
  "369459", // Source of Magic
  "370889", // Twin Guardian
  "370901", // Leaping Flames
  "374227", // Zephyr
  "374348", // Renewing Blaze
  "375234", // Time Spiral
  "375802", // Burnout
  "392268", // Essence Burst
  "395152", // Ebon Might
  "395296", // Ebon Might
  "406043", // Nourishing Sands
  "406732", // Spatial Paradox
  "406789", // Spatial Paradox (the ally's)
  "407244", // Bronze Aspect's Favor
  "407254", // Black Aspect's Favor
  "408005", // Momentum Shift
  "409311", // Prescience
  "409560", // Temporal Wound
  "409678", // Chrono Ward
  "410089", // Prescience
  "410256", // Reactive Hide
  "410263", // Inferno's Blessing
  "410651", // Molten Blood
  "410686", // Symbiotic Bloom
  "413984", // Shifting Sands
  "431698", // Temporal Burst
  "431872", // Temporality
  "431991", // Time Convergence
  "432061", // Motes of Acceleration
  "439606", // Perilous Fate
  "459574", // Imminent Destruction
]);

/**
 * Target copies of 374968 whose observed lives support the same Timewalker
 * floor as 375234. They are separate from the DB2 mask above. GH #179:
 * excluding Time Stop, lives >10.6 s by spec (Aug/Dev/Pres):
 * Druid 1/5, 0/40, 0/39; Priest 9/19, 0/120, 0/16; Shaman 2/3, 0/29, 0/37.
 * Only the press's selected copy has this evidence.
 */
export const TIME_SPIRAL_PRESS_FLOOR_COPY_IDS: ReadonlySet<string> = new Set([
  "375230", // Druid
  "375254", // Priest
  "375256", // Shaman
]);

/** Does this caster's copy of the aura run past its printed length by an
 * amount the log cannot price (`TIMEWALKER_LENGTHENED_IDS`)? The renderers
 * print the length as a floor (`lasts 10s+`) and the gates that re-read it
 * do not hold the aura's logged life to it. */
export function buffDurationIsFloorForCaster(
  spellId: string,
  caster:
    | (Pick<ICombatUnit, "spec"> & Partial<Pick<ICombatUnit, "info">>)
    | undefined,
): boolean {
  return (
    (caster?.spec === CombatUnitSpec.Evoker_Augmentation &&
      TIMEWALKER_LENGTHENED_IDS.has(spellId)) ||
    // T337: Shattered Destiny lengthens a demon form by the Fury spent in
    // it — the number with no application to read it on is the least a
    // press gives
    (isDemonFormSpell(spellId, caster) && demonFormGrowsWithFury(caster))
  );
}

/**
 * WO3 Part 2 (r1008-151): a cast whose own DB2 row lasts under a
 * second while its effect is an aura of the SAME name the cast triggers —
 * Summon Infernal 1122 (0.25 s) puts up 111685 (30 s) — lasts as that aura.
 * f4647408: an Infernal summoned 14.5 s before a Hex read as long over while it
 * was hitting inside the lock. Of the 199 casts of the cast → aura table only
 * 1122 meets every condition (eval-private fix-FT scan, 2026-10-14).
 */
function summonedEffectSeconds(spellId: string): number | undefined {
  const own = spellEffectData[spellId];
  // a row that STATES a sub-second length (a row with none is another
  // reader's case: 26 casts would move, Corruption to Doom Winds)
  if (own?.durationSeconds === undefined || own.durationSeconds >= 1)
    return undefined;
  let best: number | undefined;
  for (const aura of triggeredEffectAurasOfCast(spellId)) {
    const e = spellEffectData[aura];
    if (e?.name !== own.name || e.durationSeconds === undefined) continue;
    best = Math.max(best ?? 0, e.durationSeconds);
  }
  return best;
}

/** The share of its length a re-stated (refreshed) periodic aura can carry
 * over from the copy it replaced — the pandemic window: up to 30 % of the
 * new length (a refreshed copy runs at most 1.3 x). A per-hit talent's walk
 * on a refreshed copy runs on its base plus this share (`carriedSeconds`);
 * scan5/t290 and the interval builder read the same constant (T290). */
export const PANDEMIC_CARRY_SHARE = 0.3;

type BuffDurationCaster = Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> &
  Partial<Pick<ICombatUnit, "id">> &
  CastParamCaster;

/**
 * Duration of a non-CC buff AS CAST BY THIS UNIT — the buff/CD twin of
 * `ccDuration.ts` → `ccFullDurationForCaster`, and the single predicate every
 * "when did this buff end" consumer should call.
 *
 * base (`SPELL_DURATION_OVERRIDES`, else a summon's triggered aura —
 * `summonedEffectSeconds` — else the DB2 PvP-aware `durationSeconds`) → plus every `BUFF_DURATION_TALENT_MODIFIERS` entry the
 * caster is known to hold, PER PURCHASED RANK (`talentRankOf`; a rank we
 * cannot read never lengthens — see its contract). Flat seconds are added
 * before percentages, matching the order the game applies SpellMods.
 *
 * Without a caster it returns the plain base duration, which is what every
 * call site did for all of them before the talent layer existed.
 *
 * `atMs` (GH #65 item 1, 2026-09-23): the application time. For an aura whose
 * length is set by its producing cast (`CAST_PARAM_DURATIONS` — empower level,
 * combo points), the base is that cast's formula value when `castParamAt` can
 * read the parameter; the talent layer then stacks on it. Omit `atMs`, or
 * leave the parameter unreadable, and nothing changes.
 *
 * Percent modifiers MULTIPLY (2026-09-23): Rip under Circle of Life and Death
 * −20 % and Veinripper +25 % runs 24 × 0.8 × 1.25 = 24, not 24 × 1.05 — the
 * same multiplicative stacking measured for mitigation (80fc353c). Within one
 * talent, ranks still add (+25 % × rank 2 = +50 %).
 */
export function buffFullDurationForCaster(
  spellId: string,
  caster: BuffDurationCaster | undefined,
  atMs?: number,
  /** `pressed`: the length of a hard cast — a `replaceSeconds` row prices
   * the proc a talent produces, not the press (GH #176: Restoration's
   * pressed Ascendance runs its DB2 15 s, the Deeply Rooted Elements proc
   * 6 s) */
  opts?: {
    pressed?: boolean;
    /** the unit this application is on, for a self-only or per-crit talent
     * (`ITooltipPerCritDuration`: Burn to Ash grows each Truth's Wake copy
     * by its own crit ticks); without it that talent adds nothing */
    onUnitId?: string;
    /** that unit's aura rows, for a per-hit talent
     * (`ITooltipPerHitDuration`): the walk runs on the application the log
     * shows on the unit — from its APPLIED / REFRESH row to the next row of
     * the aura there, by log line inside one millisecond. Without them the
     * walk has only `atMs` as its start and no end. */
    onUnitAuras?: ICombatUnit["auraEvents"];
    /** seconds this application carried over from the copy it refreshed
     * (the pandemic share): a per-hit talent's walk runs on the base plus
     * these, and they are not in the answer (codex 85-tk-L8-T290-1 #3: a
     * bolt 23.6 s into a refreshed 20 s Shadow Word: Pain is inside it) */
    carriedSeconds?: number;
    /** every unit of the round, for a per-hit talent whose events depend on
     * the caster's copies on OTHER units (T345, Dawnlight: where a
     * targetless charge spend went, how many copies one Divine Storm
     * struck); without them those events add nothing */
    allUnits?: readonly Pick<ICombatUnit, "id" | "auraEvents">[];
    /** the instant the cast parameter (empower level, combo points) is read
     * back from, when not `atMs`: an aura row logged ahead of its own cast
     * row (GH #179 3d) — `atMs` still bounds the per-event extensions */
    paramAtMs?: number;
    /** Natural end of this same application, if the press can confirm one. */
    naturalRemovalMs?: number;
  },
): number | undefined {
  const talented = talentedDuration(
    spellId,
    caster,
    atMs,
    opts?.pressed,
    opts?.onUnitId,
    opts?.paramAtMs,
    opts?.onUnitAuras,
    opts?.carriedSeconds,
    opts?.allUnits,
    opts?.naturalRemovalMs,
  );
  // fact8 D15: a class set bonus, on top of everything the talents give
  return talented === undefined
    ? undefined
    : talented +
        setBonusDurationSeconds(spellId, caster) +
        casterWindowExtensionSeconds(spellId, caster, atMs);
}

/**
 * The length of ONE application: `buffFullDurationForCaster` with the
 * application's time required. A reader that prices an effect a unit put up
 * at a known instant — an end to estimate, a span to cover — calls this, so
 * that everything the application earned is in the number: the cast's own
 * parameter, the window it was applied in, and the presses that extend it
 * while it is up (Avatar under Capacitance, +2 s per Thunder Blast). The
 * time-less call is for a statement about the kit, or an existence test
 * (batch review 80-PIPE-64-B62: the enemy timeline priced a Capacitance
 * holder's Avatar without its presses — 30 s against the 34 s the aura cap
 * and `[BUFF FADED]` read).
 */
export function buffDurationOfApplication(
  spellId: string,
  caster: Parameters<typeof buffFullDurationForCaster>[1],
  appliedAtMs: number,
  opts?: Parameters<typeof buffFullDurationForCaster>[3],
): number | undefined {
  return buffFullDurationForCaster(spellId, caster, appliedAtMs, opts);
}

/**
 * T84: the seconds an aura gains because it was applied while another
 * effect of its caster was running (`CASTER_WINDOW_DURATIONS` — Enveloping
 * Mist inside Invoke Yu'lon / Chi-Ji). The window is the caster's own press
 * of the effect → that press's length. 0 without the application's time or
 * a caster, and unless the caster is known not to hold the row's excluding talent.
 */
function casterWindowExtensionSeconds(
  spellId: string,
  caster: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> | undefined,
  atMs: number | undefined,
): number {
  const row = CASTER_WINDOW_DURATIONS[spellId];
  if (!row || !caster || atMs === undefined) return 0;
  if (
    row.notWithTalentSpellId !== undefined &&
    talentModifierOwnershipOf(caster, row.notWithTalentSpellId) !== "no"
  )
    return 0;
  for (const c of caster.spellCastEvents ?? []) {
    const t = c.logLine.timestamp;
    // not a `break`: the rows are in log order, and a log's timestamps step
    // back now and then (codex 85-tk-G-T84-1 #1: an Invoke stored after a
    // cast 10 ms later was never reached)
    if (t > atMs) continue;
    if (c.logLine.event !== "SPELL_CAST_SUCCESS") continue;
    if (!row.windowCastIds.includes(c.spellId ?? "")) continue;
    const windowS = buffFullDurationForCaster(c.spellId ?? "", caster);
    if (windowS !== undefined && atMs <= t + windowS * 1000)
      return row.addSeconds;
  }
  return 0;
}

function talentedDuration(
  spellId: string,
  caster: BuffDurationCaster | undefined,
  atMs?: number,
  pressed = false,
  onUnitId?: string,
  paramAtMs?: number,
  onUnitAuras?: ICombatUnit["auraEvents"],
  carriedSeconds = 0,
  allUnits?: readonly Pick<ICombatUnit, "id" | "auraEvents">[],
  naturalRemovalMs?: number,
): number | undefined {
  if (NO_FIXED_DURATION_IDS.has(spellId)) return undefined;
  // T337: a Havoc demon form runs what its presses and Eye Beams gave it
  // (`demonFormSeconds`); with no application, one press's 20 s
  if (caster && isDemonFormSpell(spellId, caster)) {
    if (atMs === undefined) return METAMORPHOSIS_PRESS_SECONDS;
    const form = demonFormSeconds(caster, atMs);
    if (!(form.seconds > 0)) return METAMORPHOSIS_PRESS_SECONDS;
    // to the end of the form and of the ones that took it over (the
    // interval builder reads a press into a Demonic form as one run); a
    // reader can ask at the press's landing row, logged after the form went
    // up: what is left of it from there
    return Math.max(0, (form.chainEndMs - Math.max(atMs, form.startMs)) / 1000);
  }
  const noCasterValue =
    SPELL_DURATION_OVERRIDES[spellId] ??
    summonedEffectSeconds(spellId) ??
    spellEffectData[spellId]?.durationSeconds;
  const paramAt = paramAtMs ?? atMs;
  const paramBase =
    paramAt === undefined
      ? null
      : castParamBaseSeconds(caster, spellId, paramAt);
  // GH #155 (2026-10-21): the hand table, plus the tooltip-stated and
  // corpus-confirmed rows (`TOOLTIP_DURATION_ROWS`) for talents it does not
  // already price
  const hand = BUFF_DURATION_TALENT_MODIFIERS[spellId] ?? [];
  let recordedRanks: Map<string, number> | undefined;
  const mods = [
    ...hand.filter((row) => {
      if (!row.requiresRecordedRank) return true;
      const { talentSpellId, specs } = row;
      if (!caster || !talentSpellId || (specs && !specs.includes(caster.spec)))
        return false;
      const rank = recordedPassiveRank(caster, talentSpellId)?.count;
      if (!rank) return false;
      (recordedRanks ??= new Map()).set(talentSpellId, rank);
      return true;
    }),
    ...(TOOLTIP_DURATION_ROWS[spellId] ?? []).filter(
      (r) => !hand.some((h) => h.talentSpellId === r.talentSpellId),
    ),
  ];
  if (!caster || mods.length === 0) {
    const plain = paramBase ?? noCasterValue;
    return plain === undefined || !caster
      ? plain
      : plain +
          perEventExtensionSeconds(
            spellId,
            caster,
            plain,
            atMs,
            onUnitId,
            onUnitAuras,
            carriedSeconds,
            allUnits,
            naturalRemovalMs,
          );
  }

  // With a caster we can price the talents exactly, so we start from the
  // UNTALENTED base rather than from `noCasterValue` — the latter already
  // carries the typical caster's talent (Barkskin 12, not 8) and would double
  // it.
  //
  // Three-state, and note the asymmetry with the CC side: there, "unknown"
  // means "do not lengthen", because the base IS the official duration and
  // lengthening is the claim needing evidence. Here the no-caster value is
  // ALREADY the talented one, so falling back to the untalented base on
  // unknown would be an equally unevidenced claim in the other direction —
  // and a worse one, since ~100 % of observed casters hold these talents. So:
  // a definite "no" prices the base; anything we cannot read (no
  // COMBATANT_INFO, an unresolvable loadout, or a "yes" that carries no rank —
  // cast evidence / PvP slot / baseline) falls back to the typical value,
  // exactly what this call site got before the talent layer existed.
  const inSpec = (m: { specs?: readonly string[] }) =>
    m.specs === undefined || m.specs.includes(caster.spec);

  // Pass 1: this spec's own base, when the spell has one (Divine Steed runs
  // 6 s for Retribution and 5 s for Holy against a DB2 3 s).
  let seconds = mods[0]!.untalentedBaseSeconds;
  let specBase: number | undefined;
  for (const m of mods)
    if (m.specBaseSeconds !== undefined && inSpec(m))
      specBase = m.specBaseSeconds;
  if (specBase !== undefined) seconds = specBase;
  if (paramBase !== null) seconds = paramBase;

  let mult = 1;
  /** a talent row of this caster has been read and applied */
  let applied = false;
  for (const m of mods) {
    if (m.talentSpellId === undefined) continue; // pure spec-base row
    // Spec gate first: a modifier for another spec must not even reach the
    // rank-0 fallback below, or it would short-circuit this caster's own one.
    if (!inSpec(m)) continue;
    if ("selfOnly" in m && m.selfOnly && (!onUnitId || onUnitId !== caster.id))
      continue;
    // modifier predicate (GH #96 review): the plain one reads another spec's
    // talent as baseline "yes", whose rank-0 path below then returns early and
    // skips this caster's own later modifiers
    const recordedRank = recordedRanks?.get(m.talentSpellId);
    if (
      recordedRank === undefined &&
      talentModifierOwnershipOf(caster, m.talentSpellId) === "no"
    ) continue;
    const also =
      "alsoRequiresTalentId" in m ? m.alsoRequiresTalentId : undefined;
    if (also !== undefined && talentModifierOwnershipOf(caster, also) === "no")
      continue;
    // a hard cast is not the proc the row prices
    if (pressed && m.replaceSeconds !== undefined) continue;
    const rank = recordedRank ?? talentRankOf(caster, m.talentSpellId);
    // Cannot price this talent. Fall back to the most specific thing still
    // known: this spec's own base when the spell has one (a Retribution
    // paladin with an unreadable loadout is 6 s, not the DB2 3 s), otherwise
    // the typical caster value this call site got before the talent layer.
    if (rank <= 0) {
      // a row added after the others, whose talent cannot be read, is left
      // out: the rest price as they did before it (codex 85-tk-L6-T474-1 #1)
      if ("unreadSkips" in m && m.unreadSkips) continue;
      // …except for a talent that only SHORTENS the aura (Call of the
      // Righteous), met after a modifier this caster is KNOWN to hold has
      // already been applied: falling back there would throw that one away
      // (codex 85-tk-H-T89-1: Sanctified Wrath read, one other node
      // unresolved — Avenging Wrath 30 s read 20 s, a length no rank of
      // either talent gives). Unreadable, the shortening is left out: the
      // aura keeps the length it had before the row existed. With nothing
      // applied yet the fallback stands as before (codex 85-tk-H-T89-1b:
      // Envenom, whose base is its combo points — skipping there read 0 s
      // where the length is unknown).
      if (applied && ((m.addSeconds ?? 0) < 0 || (m.pct ?? 0) < 0)) continue;
      const fallback = paramBase ?? specBase ?? noCasterValue;
      // the gear is read whatever the talents are: a per-press set bonus
      // still walks on the fallback (codex B25 #1)
      return fallback === undefined
        ? undefined
        : fallback +
            perEventExtensionSeconds(
              spellId,
              caster,
              fallback,
              atMs,
              onUnitId,
              onUnitAuras,
              carriedSeconds,
              allUnits,
              naturalRemovalMs,
            );
    }
    // A proc-producing talent replaces the duration outright and does not
    // compose with anything (see `replaceSeconds`).
    if (m.replaceSeconds !== undefined) return m.replaceSeconds;
    if (m.addSeconds !== undefined) seconds += m.addSeconds * rank;
    if (m.pct !== undefined) mult *= 1 + (m.pct / 100) * rank;
    applied = true;
  }
  const fixed = seconds * mult;
  return (
    fixed +
    perEventExtensionSeconds(
      spellId,
      caster,
      fixed,
      atMs,
      onUnitId,
      onUnitAuras,
      carriedSeconds,
      allUnits,
      naturalRemovalMs,
    )
  );
}

/** Does `caster` hold the per-event talent on this aura (spec and talent),
 * or wear the per-press set bonus on it (GH #175: Fury 2pc on Recklessness)? */
function perEventFor(
  spellId: string,
  caster: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents">,
):
  | ITooltipPerEventDuration
  | ITooltipPerHitDuration
  | ISetBonusPerPressDuration
  | undefined {
  const p = TOOLTIP_PER_EVENT_DURATIONS[spellId];
  if (
    p &&
    p.specs.includes(caster.spec) &&
    (talentModifierOwnershipOf(caster, p.talentSpellId) === "yes" ||
      // …or the row's second talent alone (codex 85-tk-L5-T309-1 #3: Savor
      // the Moment without Fired Up)
      (p.event === "aura-gain" &&
        p.startStacks !== undefined &&
        talentModifierOwnershipOf(caster, p.startStacks.talentSpellId) ===
          "yes"))
  )
    return p;
  for (const h of TOOLTIP_PER_HIT_DURATIONS[spellId] ?? [])
    if (
      h.specs.includes(caster.spec) &&
      talentModifierOwnershipOf(caster, h.talentSpellId) === "yes"
    )
      return h;
  return setBonusPerEventFor(spellId, caster);
}

/**
 * GH #155: the seconds a per-event talent added to one application
 * (`TOOLTIP_PER_EVENT_DURATIONS` — Spiritwalker's Momentum: each qualifying
 * press while the aura is up adds 1 s, up to 4 s). Read off the caster's own
 * presses from `atMs`: each press inside the (growing) duration extends it,
 * so the window is walked press by press. 0 without `atMs`, without the
 * talent, or with no qualifying press. A per-press set bonus walks the same
 * way, and the window it walks includes a flat set bonus on the same aura.
 */
function perEventExtensionSeconds(
  spellId: string,
  caster: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> &
    Partial<
      Pick<
        ICombatUnit,
        "id" | "auraEvents" | "damageOut" | "healOut" | "missesOut"
      >
    >,
  baseSeconds: number,
  atMs: number | undefined,
  onUnitId: string | undefined,
  onUnitAuras?: ICombatUnit["auraEvents"],
  carriedSeconds = 0,
  allUnits?: readonly Pick<ICombatUnit, "id" | "auraEvents">[],
  naturalRemovalMs?: number,
): number {
  if (atMs === undefined) return 0;
  const p = perEventFor(spellId, caster);
  if (!p) return 0;
  if (
    p.event === "aura-gain" ||
    p.event === "aura-spend" ||
    p.event === "start-stacks"
  )
    return auraGainExtensionSeconds(p, spellId, caster, baseSeconds, atMs);
  if (p.event === "own-crit")
    return onUnitId === undefined
      ? 0
      : perCritExtensionSeconds(
          p,
          spellId,
          caster,
          baseSeconds,
          atMs,
          onUnitId,
          naturalRemovalMs,
        );
  if (p.event === "hit-on-target")
    return onUnitId === undefined
      ? 0
      : perHitExtensionSeconds(
          p,
          spellId,
          caster,
          baseSeconds + carriedSeconds,
          atMs,
          onUnitId,
          onUnitAuras,
          allUnits,
          (p.alsoHits ?? []).filter(
            (h) =>
              h.talentSpellId === undefined ||
              talentModifierOwnershipOf(caster, h.talentSpellId) === "yes",
          ),
        );
  const windowBase = baseSeconds + setBonusDurationSeconds(spellId, caster);
  // the walk runs on the application the log shows: readers pass the
  // press's time, which can sit after the aura row, and a press after the
  // aura's REMOVED extends nothing (codex 85-tk-A-T18-1 #1, a set bonus's
  // walk). A talent's walk reads the same run (codex 85-tk-G-T76-1: Avatar
  // removed at 20.000 s, a Thunder Blast logged after that row in the same
  // millisecond read 22 s); with no logged run of the aura on its caster it
  // walks from the time it was given, as before.
  // …of the caster's own copy when the aura asked for sits on another unit
  // (`runAuraId`; codex 85-tk-L5-T309-1 #2: the ghoul's Dark Transformation
  // had no end to stop at and counted three coils cast after it)
  const run = ownAuraRunNear(
    caster,
    ("runAuraId" in p ? p.runAuraId : undefined) ?? spellId,
    atMs,
  );
  const fromMs = run?.fromMs ?? atMs;
  // …and it ends at the press that replaces it (`endsAtCastIds`: the next
  // roll), whatever the aura rows merge into — a re-roll into the same
  // enhancement is one REMOVED → APPLIED pair, read as one run. The roll
  // that gave this application is the one nearest its row; the one logged
  // after it replaces it, at its own line (codex 85-tk-L1-T273-1b #3)
  const replacers =
    "endsAtCastIds" in p && p.endsAtCastIds
      ? (caster.spellCastEvents ?? []).filter(
          (c) =>
            c.logLine.event === "SPELL_CAST_SUCCESS" &&
            p.endsAtCastIds!.includes(c.spellId ?? ""),
        )
      : [];
  let own = -1;
  replacers.forEach((c, k) => {
    if (
      own < 0 ||
      Math.abs(c.logLine.timestamp - fromMs) <
        Math.abs(replacers[own]!.logLine.timestamp - fromMs)
    )
      own = k;
  });
  // a row with no roll beside it is a re-stated one (8c70dc85 r6: Double
  // Trouble written again 2.4 s before the roll that replaced it): the
  // first roll after it replaces it (codex 85-tk-L1-T273-1c #1)
  const replacer =
    own >= 0 &&
    Math.abs(replacers[own]!.logLine.timestamp - fromMs) <= OWN_AURA_PAIR_MS
      ? replacers[own + 1]
      : replacers.find((c) => c.logLine.timestamp > fromMs);
  const replaced =
    replacer !== undefined &&
    replacer.logLine.timestamp <= (run?.toMs ?? Number.POSITIVE_INFINITY);
  const toMs = replaced
    ? replacer.logLine.timestamp
    : (run?.toMs ?? Number.POSITIVE_INFINITY);
  const toLine = replaced ? replacer.logLine.lineIndex : run?.toLine;
  // a press in the APPLIED's own ms but logged before it is not inside the
  // run (codex B25 #2)
  const beforeRun = (c: IWalkRow) => {
    const t = c.logLine.timestamp;
    if (t !== fromMs) return t < fromMs;
    const line = c.logLine.lineIndex;
    return (
      run?.fromLine !== undefined && line !== undefined && line < run.fromLine
    );
  };
  // a press in the REMOVED's own ms but logged after it is past the run
  // (codex 85-tk-A-T18-1c #1)
  const afterRun = (c: IWalkRow) => {
    const t = c.logLine.timestamp;
    if (t !== toMs) return t > toMs;
    const line = c.logLine.lineIndex;
    return toLine !== undefined && line !== undefined && line > toLine;
  };
  // …and the casts the log wrote no SPELL_CAST_SUCCESS for
  // (`hiddenCastEffects`, T246), in time order with the presses
  const hidden =
    "hiddenCastEffects" in p && p.hiddenCastEffects
      ? hiddenCastRows(caster, p.hiddenCastEffects)
      : [];
  const walk: Array<{ c: IWalkRow; hidden: boolean }> = hidden.length
    ? [
        ...(caster.spellCastEvents ?? []).map((c) => ({ c, hidden: false })),
        ...hidden.map((c) => ({ c, hidden: true })),
      ].sort(
        (x, y) =>
          x.c.logLine.timestamp - y.c.logLine.timestamp ||
          (x.c.logLine.lineIndex ?? 0) - (y.c.logLine.lineIndex ?? 0),
      )
    : (caster.spellCastEvents ?? []).map((c) => ({ c, hidden: false }));
  // a tiered talent's amount is per purchased rank; a recast adds its share
  const rankFactor =
    "perRank" in p && p.perRank ? talentRankOf(caster, p.talentSpellId) : 1;
  const shares = "eventShareBySpellId" in p ? p.eventShareBySpellId : undefined;
  let ext = 0;
  for (const { c, hidden: isHidden } of walk) {
    const t = c.logLine.timestamp;
    if (beforeRun(c)) continue;
    if (t > fromMs + (windowBase + ext) * 1000 || afterRun(c)) break;
    if (!isHidden) {
      if (c.logLine.event !== "SPELL_CAST_SUCCESS") continue;
      if (!p.qualifyingSpellIds.has(c.spellId ?? "")) continue;
      if (
        "landedOnly" in p &&
        p.landedOnly &&
        !pressLanded(caster, c as ICombatUnit["spellCastEvents"][number])
      )
        continue;
    }
    const cap = p.capSeconds ?? Number.POSITIVE_INFINITY;
    ext = Math.min(
      cap,
      ext +
        p.addSecondsPerEvent *
          rankFactor *
          (isHidden ? 1 : (shares?.[c.spellId ?? ""] ?? 1)),
    );
    if (ext >= cap) break;
  }
  return ext;
}

/** An effect row lands within this of the cast that sent it (a Lava Burst
 * in flight; the 605 files' longest cast → own-target hit is under it). */
export const HIDDEN_CAST_EFFECT_WINDOW_MS = 4000;
/** An effect row can be logged this far ahead of its own cast row. */
export const HIDDEN_CAST_ROW_LEAD_MS = 50;

/**
 * T246: the casts of a unit the log shows only by their effect. Each logged
 * cast of an effect's own spell accounts for one direct effect row (the
 * unit's SPELL_DAMAGE / SPELL_HEAL / SPELL_MISSED of that effect id) on the
 * unit it was cast at, the first one inside `HIDDEN_CAST_EFFECT_WINDOW_MS`
 * after it. Every other effect row is a cast the game made with no cast row
 * of its own — a Lava Burst that also flew at a second enemy, Ascendance's
 * volley, the second ally of a Healing Wave — and it was made when the
 * press that sent it was: the latest cast of the effect's spell or of its
 * `otherTriggerIds` inside the window before the row. A row with no such
 * press is not read. One walk row per hidden cast, at its press's time and
 * logged after it.
 */
export function hiddenCastRows(
  caster: Pick<ICombatUnit, "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "id" | "damageOut" | "healOut" | "missesOut">>,
  effects: Readonly<Record<string, IHiddenCastEffect>>,
): IWalkRow[] {
  const direct = new Set(["SPELL_DAMAGE", "SPELL_HEAL", "SPELL_MISSED"]);
  const byLog = (
    x: { logLine: { timestamp: number; lineIndex?: number } },
    y: { logLine: { timestamp: number; lineIndex?: number } },
  ) =>
    x.logLine.timestamp - y.logLine.timestamp ||
    (x.logLine.lineIndex ?? 0) - (y.logLine.lineIndex ?? 0);
  const casts = (caster.spellCastEvents ?? [])
    .filter((c) => c.logLine.event === "SPELL_CAST_SUCCESS" && !!c.spellId)
    .sort(byLog);
  const out: IWalkRow[] = [];
  for (const [effectId, e] of Object.entries(effects)) {
    const rows = [
      ...(caster.damageOut ?? []),
      ...(caster.healOut ?? []),
      ...(caster.missesOut ?? []),
    ]
      .filter(
        (r) =>
          r.spellId === effectId &&
          direct.has(String(r.logLine.event)) &&
          (caster.id === undefined || r.srcUnitId === caster.id),
      )
      .sort(byLog);
    if (rows.length === 0) continue;
    // row index → the cast it is the own-target row of
    const explained = new Map<number, number>();
    // press time → the time its own row landed (a press without one: itself)
    const landedAt = new Map<(typeof casts)[number], number>();
    for (const c of casts) {
      if (c.spellId !== e.castId) continue;
      const t = c.logLine.timestamp;
      const own = (dest: string | undefined) =>
        rows.findIndex(
          (r, k) =>
            !explained.has(k) &&
            r.destUnitId === dest &&
            // a heal can be logged a millisecond ahead of its cast row
            // (fc7fb5fb r1 1:14: Healing Wave's heal 1 ms before its
            // SPELL_CAST_SUCCESS)
            r.logLine.timestamp >= t - HIDDEN_CAST_ROW_LEAD_MS &&
            r.logLine.timestamp - t <= HIDDEN_CAST_EFFECT_WINDOW_MS,
        );
      // …or on the caster itself: a reflected cast lands there (17664ae3 r3,
      // a Lava Burst into Spell Reflection — the row on the shaman is that
      // cast's, not a second one)
      let i = own(c.destUnitId);
      if (i < 0 && caster.id !== undefined) i = own(caster.id);
      if (i >= 0) {
        explained.set(i, t);
        landedAt.set(c, rows[i]!.logLine.timestamp);
      }
    }
    const triggers = casts.filter(
      (c) =>
        c.spellId === e.castId ||
        (e.otherTriggerIds ?? []).includes(c.spellId!),
    );
    rows.forEach((r, k) => {
      if (explained.has(k)) return;
      const t = r.logLine.timestamp;
      // of the presses that can have sent it, the one whose own row landed
      // closest to it: the rows of one cast fly together (baf8a7df r1 0:41,
      // a Lava Burst pressed before the aura and another 0.4 s later — the
      // first one's second-enemy hit lands 60 ms after its own row and
      // 265 ms before the second's)
      let press: (typeof triggers)[number] | undefined;
      let off = Number.POSITIVE_INFINITY;
      for (const c of triggers) {
        const pressed = c.logLine.timestamp;
        // (no lead here: the lead pairs a cast with its OWN row; a press
        // made after this row landed did not send it)
        if (pressed > t) break;
        if (t - pressed > HIDDEN_CAST_EFFECT_WINDOW_MS) continue;
        const d = Math.abs(t - (landedAt.get(c) ?? pressed));
        if (d <= off) {
          off = d;
          press = c;
        }
      }
      if (!press) return;
      out.push({
        spellId: effectId,
        logLine: {
          timestamp: press.logLine.timestamp,
          // a further row of a logged cast left with it: it sits where
          // its cast row does. A volley another press fires (Ascendance)
          // leaves after that press: in the millisecond the aura goes on
          // it is inside the run whichever row the log wrote first
          // (2cd6b75d r1 6:37 — Ascendance, then the two APPLIED rows, one
          // millisecond; four hits, Aegis 8.99 s)
          lineIndex:
            press.spellId !== e.castId || press.logLine.lineIndex === undefined
              ? undefined
              : press.logLine.lineIndex + 0.5,
          event: String(r.logLine.event),
        },
      });
    });
  }
  return out.sort(byLog);
}

/** What the per-press walk reads of a row: a logged cast, or an effect row
 * standing for a cast the log did not write (`hiddenCastRows`). */
interface IWalkRow {
  spellId?: string;
  logLine: { timestamp: number; lineIndex?: number; event: string };
}

/** How far from the press's time its own aura row can be logged (either
 * side: GH #179 3d, an aura row ahead of its cast row). */
const OWN_AURA_PAIR_MS = 1000;

/** One run of a caster's own aura on itself: its APPLIED row and the
 * REMOVED that ended it, when logged. */
export interface IOwnAuraRun<R> {
  from: R;
  to?: R;
}

/**
 * The caster's own runs of `spellId` on itself, in log order: rows read
 * through `dropAuraRebroadcasts` (a REMOVED → APPLIED re-broadcast is one
 * run — codex 85-tk-A-T18-1b), an APPLIED while a run is open is a duplicate
 * row of it (codex 85-tk-A-T18-1c #2) unless the caster logged a cast of it
 * there (`sourcePressedAuraNear`: a new press whose earlier REMOVED was lost,
 * which starts a run and leaves the earlier one with no end — codex
 * 85-tk-A-T18-2b #1). The set-bonus walk and the scans that audit it read
 * these runs.
 */
export function ownAuraRuns<
  R extends {
    spellId?: string | null;
    srcUnitId?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string; timestamp: number };
  },
>(
  caster: {
    id?: string;
    auraEvents?: readonly R[];
    spellCastEvents?: ReadonlyArray<{
      spellId?: string | null;
      logLine: { timestamp: number };
    }>;
  },
  spellId: string,
): Array<IOwnAuraRun<R>> {
  const id = caster.id;
  if (!id || !caster.auraEvents) return [];
  const rows = dropAuraRebroadcasts(
    caster.auraEvents.filter(
      (a) => a.spellId === spellId && a.srcUnitId === id && a.destUnitId === id,
    ),
  );
  const runs: Array<IOwnAuraRun<R>> = [];
  let open: IOwnAuraRun<R> | undefined;
  for (const a of rows) {
    if (a.logLine.event === "SPELL_AURA_APPLIED") {
      if (
        !open ||
        sourcePressedAuraNear(
          caster.spellCastEvents ?? [],
          spellId,
          a.logLine.timestamp,
        )
      ) {
        open = { from: a };
        runs.push(open);
      }
    } else if (a.logLine.event === "SPELL_AURA_REMOVED" && open) {
      open.to = a;
      open = undefined;
    }
  }
  return runs;
}

/**
 * The caster's own run of this aura (`ownAuraRuns`) whose APPLIED is nearest
 * `atMs`, within `OWN_AURA_PAIR_MS`: the run a press at `atMs` put up, which
 * the set-bonus walk reads (and the scan that audits it — codex
 * 85-tk-A-T18-2e #2). Undefined without the caster's aura rows or a run
 * there.
 */
export function ownAuraRunAt<
  R extends {
    spellId?: string | null;
    srcUnitId?: string;
    destUnitId?: string;
    timestamp: number;
    logLine: { event: string; timestamp: number };
  },
>(
  caster: Parameters<typeof ownAuraRuns<R>>[0],
  spellId: string,
  atMs: number,
): IOwnAuraRun<R> | undefined {
  let best: IOwnAuraRun<R> | undefined;
  for (const r of ownAuraRuns(caster, spellId)) {
    const d = Math.abs(r.from.logLine.timestamp - atMs);
    if (d > OWN_AURA_PAIR_MS) continue;
    if (!best || d < Math.abs(best.from.logLine.timestamp - atMs)) best = r;
  }
  return best;
}

/** `ownAuraRunAt` as the walk's bounds: its APPLIED and the REMOVED that
 * ended it, with their log lines. */
function ownAuraRunNear(
  caster: Partial<Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents">>,
  spellId: string,
  atMs: number,
):
  | { fromMs: number; fromLine?: number; toMs?: number; toLine?: number }
  | undefined {
  const best = ownAuraRunAt(caster, spellId, atMs);
  if (!best) return undefined;
  return {
    fromMs: best.from.logLine.timestamp,
    fromLine: best.from.logLine.lineIndex,
    toMs: best.to?.logLine.timestamp,
    toLine: best.to?.logLine.lineIndex,
  };
}

/** Did one of this press's hits land on its target — a damage row, or a hit
 * a shield ate whole (an ABSORB miss)? `pressLandedOn` is the reading; a
 * press with no target logged is not judged. */
function pressLanded(
  caster: Pick<ICombatUnit, "spellCastEvents"> &
    Partial<Pick<ICombatUnit, "damageOut" | "missesOut">>,
  c: ICombatUnit["spellCastEvents"][number],
): boolean {
  const dest = c.destUnitId;
  if (!dest || !c.spellId) return true;
  const sameSpellCastMs = (caster.spellCastEvents ?? [])
    .filter(
      (x) =>
        x.spellId === c.spellId && x.logLine.event === "SPELL_CAST_SUCCESS",
    )
    .map((x) => x.logLine.timestamp);
  return pressLandedOn(
    [
      ...(caster.damageOut ?? []),
      ...(caster.missesOut ?? []).filter((m) => m.missType === "ABSORB"),
    ],
    c.spellId,
    c.spellName ?? "",
    sameSpellCastMs,
    c.logLine.timestamp,
    dest,
  );
}

/** A REMOVED of the stack aura this close before the application is the
 * press spending it (the rows of one press can be logged either way round). */
const START_STACKS_SPENT_LEAD_MS = 100;

/** A cast of the aura's own spell this long after a run's APPLIED is a second
 * application inside it, not the press that opened it. */
const RUN_SECOND_CAST_AFTER_MS = 1000;

/** A stack aura whose last row is more than its own length plus this ago
 * is down: its REMOVED was lost. */
const STACK_AURA_LOST_END_SLACK_S = 1;

/** A REMOVED logged at least its aura's own length less this after the row
 * before it is the aura running out, not spent (T338: Rime REMOVED 15.004 /
 * 15.014 s after its APPLIED, no Howling Blast — read as consumed, two Breath
 * of Sindragosa runs of the 605 0.8 s too long; the replica fit is the same
 * at 0.25, 0.5 and 1 s). */
const STACK_AURA_RAN_OUT_SLACK_S = 0.25;

/** A REMOVED of a spent aura this soon after its caster's own press of one
 * that consumes it is that press spending it: a REMOVED → APPLIED pair there
 * is a fresh proc, not a re-broadcast (codex 85-tk-L9-T338-1 #4, 1215-set
 * 003da7ee: Obliterate, then Killing Machine REMOVED and APPLIED in one
 * millisecond — two stacks spent read as none, two Breath of Sindragosa runs
 * 1.6 s short), and a REMOVED in the aura's last moments is not its running
 * out (codex 85-tk-L9-T338-1b #1, 90c57b63: Killing Machine REMOVED 9.916 s
 * after its APPLIED, 45 ms after an Obliterate). Raw logs of the 78 Breath of
 * Sindragosa files: 3 such Killing Machine / Rime pairs, at 51, 105 and 107
 * ms after an Obliterate, none part of a re-broadcast batch; a Killing
 * Machine consumed by an Obliterate is REMOVED up to 136 ms after it; 4
 * REMOVED rows past the run-out cut have a consuming press 45–56 ms before.
 * Only a consuming press counts (codex 85-tk-L9-T338-1b #3: a Mind Freeze
 * before a re-broadcast is not a spend). */
const SPENT_AFTER_PRESS_MAX_MS = 200;

/** A REMOVED of a stack aura this close before its caster's own death (and
 * no consuming press before it) is the death clearing it, not spent (codex
 * 85-tk-L9-T338-1c #1, 003da7ee: a fresh Killing Machine stripped in the
 * millisecond of Breath of Sindragosa's REMOVED and the UNIT_DIED read as a
 * spend, 10.4 s for 9.6 s). Raw logs of the 78 Breath of Sindragosa files:
 * 24 Killing Machine / Rime REMOVED rows with no consuming press have the
 * Death Knight's UNIT_DIED 0–70 ms after them, the next one 291 ms. */
const DEATH_STRIP_MAX_MS = 100;

type IRunEdge = { ms: number; line?: number };
/** `a` is logged before the edge: by time, then — in its millisecond — by
 * log line (a row with no line there is taken as inside) */
const loggedBeforeEdge = (
  a: { logLine: { timestamp: number; lineIndex?: number } },
  edge: IRunEdge,
): boolean =>
  a.logLine.timestamp !== edge.ms
    ? a.logLine.timestamp < edge.ms
    : edge.line !== undefined &&
      a.logLine.lineIndex !== undefined &&
      a.logLine.lineIndex < edge.line;
const loggedAfterEdge = (
  a: { logLine: { timestamp: number; lineIndex?: number } },
  edge: IRunEdge,
): boolean =>
  a.logLine.timestamp !== edge.ms
    ? a.logLine.timestamp > edge.ms
    : edge.line !== undefined &&
      a.logLine.lineIndex !== undefined &&
      a.logLine.lineIndex > edge.line;

/** When the caster pressed one of `spellIds` (its own SPELL_CAST_SUCCESS). */
function spendPressMsOf(
  caster: Partial<Pick<ICombatUnit, "id" | "spellCastEvents">>,
  spellIds: readonly string[],
): number[] {
  if (spellIds.length === 0) return [];
  return (caster.spellCastEvents ?? [])
    .filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        spellIds.includes(c.spellId ?? "") &&
        (c.srcUnitId === undefined || c.srcUnitId === caster.id),
    )
    .map((c) => c.logLine.timestamp);
}

/** A row at `ms` follows one of those presses within
 * `SPENT_AFTER_PRESS_MAX_MS`. */
const spentByPress = (pressMs: readonly number[], ms: number): boolean =>
  pressMs.some((p) => p <= ms && ms - p <= SPENT_AFTER_PRESS_MAX_MS);

/** The caster's own rows of `auraId`, in log order. */
function ownAuraRowsOf(
  caster: Partial<Pick<ICombatUnit, "id" | "auraEvents" | "spellCastEvents">>,
  auraId: string,
  /** a pair right after the caster's own press of one of these is that
   * press spending the aura and a fresh one, not a re-broadcast
   * (`SPENT_AFTER_PRESS_MAX_MS`) */
  spendPressIds: readonly string[] = [],
): ICombatUnit["auraEvents"] {
  // …with the game's re-broadcasts taken out first (`dropAuraRebroadcasts`,
  // the one predicate every aura reader filters through — review
  // 80-PIPE-261 #3: a REMOVED → APPLIED pair of one millisecond read as the
  // aura lost and a stack gained)
  const pressMs = spendPressMsOf(caster, spendPressIds);
  return dropAuraRebroadcasts(
    (caster.auraEvents ?? []).filter(
      (a) =>
        a.spellId === auraId &&
        a.srcUnitId === caster.id &&
        a.destUnitId === caster.id,
    ),
    pressMs.length > 0
      ? (removed) => spentByPress(pressMs, removed.logLine.timestamp)
      : undefined,
  ).sort(
    (x, y) =>
      x.logLine.timestamp - y.logLine.timestamp ||
      (x.logLine.lineIndex ?? 0) - (y.logLine.lineIndex ?? 0),
  );
}

/**
 * The stack count of the caster's own `auraId` row by row, and the rows
 * that are a stack GAINED: an APPLIED that finds it down, a DOSE row with a
 * higher count (by as many stacks as it rose). An APPLIED while it is up is the aura re-sent — the count
 * stands and nothing is gained (codex 85-tk-L5-T309-1 #1, 30846f8e r1: a
 * re-listed Fired Up read as a third gain); a lone REFRESH shows it up.
 * A row logged more than the aura's own length after its last one finds
 * it down, whatever the log closed.
 */
function ownStackWalk(
  caster: Partial<
    Pick<
      ICombatUnit,
      "id" | "auraEvents" | "actionIn" | "spellCastEvents" | "deathRecords"
    >
  >,
  auraId: string,
  /** the spend walk: the presses that consume the aura (`ownAuraRowsOf`;
   * a REMOVED right after one is spent, not run out) */
  spendPressIds: readonly string[] = [],
): Array<{
  row: ICombatUnit["auraEvents"][number];
  stacks: number;
  /** stacks this row shows gained over the count before it; 0 = none */
  gained: number;
  /** stacks this row shows lost: a REMOVED every stack held (one at the
   * least), a numbered REMOVED_DOSE the drop to its count (one at the
   * least); 0 = none, and for a REMOVED that is the aura running out (its
   * own length after the row that last started its clock — an APPLIED that
   * found it down, a REFRESH, a dose applied — `STACK_AURA_RAN_OUT_SLACK_S`)
   * or taken off it (a SPELL_DISPEL / SPELL_STOLEN of it on the caster
   * within `ALLY_DISPEL_MATCH_TOLERANCE_S`) or cleared by the caster's death
   * (`DEATH_STRIP_MAX_MS`) */
  spent: number;
  /** the row that set the count this one found (a counted DOSE, an APPLIED
   * / REFRESH that found it down, a REMOVED), if any — a re-listing sets
   * nothing */
  prev: ICombatUnit["auraEvents"][number] | undefined;
}> {
  // a REMOVED the log lost: the aura cannot outlive its own length from
  // its last row, so a row later than that finds it down (codex
  // 85-tk-L5-T309-1b, f966f2d1: a Fired Up gained 53 s after the last row
  // of an 8 s aura read as re-listed)
  const lengthS = spellEffectData[auraId]?.durationSeconds;
  let stacks = 0;
  let lastMs = -Infinity;
  // when the current application's clock last started; unknown after a
  // REMOVED (codex 85-tk-L9-T338-1 #3: a re-listed APPLIED or a closed
  // application's REMOVED is not when the next one went up)
  let clockMs = -Infinity;
  let prevRow: ICombatUnit["auraEvents"][number] | undefined;
  const takenMs = (caster.actionIn ?? [])
    .filter(
      (x) =>
        ((x.logLine.event as LogEvent) === LogEvent.SPELL_DISPEL ||
          (x.logLine.event as LogEvent) === LogEvent.SPELL_STOLEN) &&
        x.extraSpellId === auraId,
    )
    .map((x) => x.logLine.timestamp);
  const deathMs = (caster.deathRecords ?? []).map((d) => d.timestamp);
  const pressMs = spendPressMsOf(caster, spendPressIds);
  return ownAuraRowsOf(caster, auraId, spendPressIds).map((row) => {
    const prev = prevRow;
    const ev = row.logLine.event;
    const t = row.logLine.timestamp;
    const ranOut =
      ev === LogEvent.SPELL_AURA_REMOVED &&
      lengthS !== undefined &&
      lengthS > 0 &&
      // nothing says when it went up: not known to run out
      clockMs > -Infinity &&
      t >= clockMs + (lengthS - STACK_AURA_RAN_OUT_SLACK_S) * 1000 &&
      !spentByPress(pressMs, t);
    // codex 85-tk-L9-T338-1 #1: a dispelled or stolen Rime is not consumed
    const taken =
      ev === LogEvent.SPELL_AURA_REMOVED &&
      takenMs.some(
        (ms) => Math.abs(ms - t) <= ALLY_DISPEL_MATCH_TOLERANCE_S * 1000,
      );
    const stripped =
      ev === LogEvent.SPELL_AURA_REMOVED &&
      !spentByPress(pressMs, t) &&
      deathMs.some((d) => d >= t && d - t <= DEATH_STRIP_MAX_MS);
    if (
      lengthS !== undefined &&
      lengthS > 0 &&
      t > lastMs + (lengthS + STACK_AURA_LOST_END_SLACK_S) * 1000
    )
      stacks = 0;
    lastMs = t;
    const before = stacks;
    if (ev === LogEvent.SPELL_AURA_REMOVED) clockMs = -Infinity;
    else if (
      ev === LogEvent.SPELL_AURA_REFRESH ||
      ev === LogEvent.SPELL_AURA_APPLIED_DOSE ||
      (ev === LogEvent.SPELL_AURA_APPLIED && before === 0)
    )
      clockMs = t;
    if (ev === LogEvent.SPELL_AURA_REMOVED) stacks = 0;
    else if (
      ev === LogEvent.SPELL_AURA_APPLIED ||
      ev === LogEvent.SPELL_AURA_REFRESH
    ) {
      if (stacks === 0) stacks = 1;
    } else if (
      (ev === LogEvent.SPELL_AURA_APPLIED_DOSE ||
        ev === LogEvent.SPELL_AURA_REMOVED_DOSE) &&
      typeof row.amount === "number"
    )
      stacks = row.amount;
    if (
      ev === LogEvent.SPELL_AURA_REMOVED ||
      before === 0 ||
      ((ev === LogEvent.SPELL_AURA_APPLIED_DOSE ||
        ev === LogEvent.SPELL_AURA_REMOVED_DOSE) &&
        typeof row.amount === "number")
    )
      prevRow = row;
    return {
      row,
      stacks,
      gained:
        ev === LogEvent.SPELL_AURA_APPLIED_DOSE
          ? // a dose applied is a stack gained, whatever the count before
            // it read (a loss between them the log dropped: codex
            // 85-tk-L5-T309-1d #1, 30846f8e 80.651 s — 2 after a
            // REMOVED_DOSE, then APPLIED_DOSE 2)
            Math.max(1, stacks - before)
          : ev === LogEvent.SPELL_AURA_APPLIED
            ? Math.max(0, stacks - before)
            : 0,
      spent:
        ev === LogEvent.SPELL_AURA_REMOVED
          ? ranOut || taken || stripped
            ? 0
            : Math.max(1, before)
          : ev === LogEvent.SPELL_AURA_REMOVED_DOSE &&
              typeof row.amount === "number"
            ? // a dose removed is a stack lost, whatever the count before
              // it read (codex 85-tk-L9-T338-1 #5: stacks held from before
              // the log's first row)
              Math.max(1, before - stacks)
            : 0,
      prev,
    };
  });
}

/**
 * The stacks of the caster's own `auraId` as the application at `edge` went
 * up: the count after its last row logged before that edge — a REMOVED
 * within `START_STACKS_SPENT_LEAD_MS` before it is read past (the press
 * spending them).
 */
function ownStacksBefore(
  caster: Partial<Pick<ICombatUnit, "id" | "auraEvents">>,
  auraId: string,
  edge: IRunEdge,
): number {
  let stacks = 0;
  for (const w of ownStackWalk(caster, auraId)) {
    if (!loggedBeforeEdge(w.row, edge)) break;
    if (
      w.row.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
      w.row.logLine.timestamp >= edge.ms - START_STACKS_SPENT_LEAD_MS
    )
      continue;
    stacks = w.stacks;
  }
  return stacks;
}

/**
 * Pipeline T309: an aura that grows each time its caster gains another
 * aura of its own (`ITooltipAuraGainDuration` — Combustion under Fired Up:
 * +1 s per Fired Up stack gained) — each stack of the gain aura gained
 * (`ownStackWalk`) inside the (growing) duration adds `addSecondsPerEvent`
 * — plus what a second talent adds at the start for the stacks held then
 * (`startStacks`: Savor the Moment). Each half needs its own talent. Walked
 * on the run the log shows, in log order: a gain logged before its APPLIED
 * or after its REMOVED adds nothing (codex 85-tk-L5-T309-1 #4).
 * T338: the same walk prices a spend (`ITooltipAuraSpendDuration` — Breath
 * of Sindragosa: each Killing Machine / Rime stack lost inside it) and a
 * start alone (`ITooltipStartStacksDuration` — Arcane Surge under Savor the
 * Moment).
 */
function auraGainExtensionSeconds(
  p:
    | ITooltipAuraGainDuration
    | ITooltipAuraSpendDuration
    | ITooltipStartStacksDuration,
  spellId: string,
  caster: Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> &
    Partial<
      Pick<ICombatUnit, "id" | "auraEvents" | "actionIn" | "deathRecords">
    >,
  baseSeconds: number,
  atMs: number,
): number {
  const run = ownAuraRunNear(caster, spellId, atMs);
  let from: IRunEdge = { ms: run?.fromMs ?? atMs, line: run?.fromLine };
  let to: IRunEdge | undefined =
    run?.toMs === undefined ? undefined : { ms: run.toMs, line: run.toLine };
  // Two casts inside one logged run are two applications the log joined
  // (the first REMOVED and the second APPLIED lost — review 80-PIPE-261 #1:
  // one gain credited to both). Each cast's walk is its own: it starts at
  // its cast and stops at the next one, where no logged end is its own.
  const laterCasts = (caster.spellCastEvents ?? [])
    .filter(
      (c) =>
        c.spellId === spellId &&
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        c.logLine.timestamp > from.ms + RUN_SECOND_CAST_AFTER_MS &&
        (to === undefined || c.logLine.timestamp < to.ms),
    )
    .map((c) => c.logLine.timestamp)
    .sort((a, b) => a - b);
  const ownCast = laterCasts
    .filter((t) => t <= atMs + RUN_SECOND_CAST_AFTER_MS / 2)
    .pop();
  if (ownCast !== undefined) from = { ms: ownCast };
  const nextCastMs = laterCasts.find((t) => t > from.ms);
  if (nextCastMs !== undefined) to = undefined;
  const st =
    p.event === "start-stacks"
      ? {
          talentSpellId: p.talentSpellId,
          stackAuraId: p.stackAuraId,
          secondsPerStack: p.addSecondsPerEvent,
          capSeconds: p.capSeconds,
        }
      : p.event === "aura-gain"
        ? p.startStacks
        : undefined;
  const start =
    st && talentModifierOwnershipOf(caster, st.talentSpellId) === "yes"
      ? Math.min(
          st.capSeconds,
          Math.round(
            st.secondsPerStack *
              ownStacksBefore(caster, st.stackAuraId, from) *
              10,
          ) / 10,
        )
      : 0;
  if (
    p.event === "start-stacks" ||
    talentModifierOwnershipOf(caster, p.talentSpellId) !== "yes"
  )
    return start;
  const spend = p.event === "aura-spend";
  // every aura the row reads, merged into one walk in log order
  const steps = (
    spend
      ? Object.entries(p.spendAuras)
      : [[p.gainAuraId, [] as readonly string[]] as const]
  )
    .flatMap(([id, presses]) => ownStackWalk(caster, id, presses))
    .sort(
      (x, y) =>
        x.row.logLine.timestamp - y.row.logLine.timestamp ||
        (x.row.logLine.lineIndex ?? 0) - (y.row.logLine.lineIndex ?? 0),
    );
  let ext = 0;
  for (const w of steps) {
    const counted = spend ? w.spent : w.gained;
    if (counted === 0 || loggedBeforeEdge(w.row, from)) continue;
    if (to && loggedAfterEdge(w.row, to)) break;
    if (nextCastMs !== undefined && w.row.logLine.timestamp >= nextCastMs)
      break;
    // past the end worked out so far the aura is off — unless the log
    // itself shows it up there (its REMOVED comes later: codex
    // 85-tk-L5-T309-1d #3, 1405c83e — a start sphere the log did not count)
    if (
      !to &&
      w.row.logLine.timestamp > from.ms + (baseSeconds + start + ext) * 1000
    )
      break;
    // a DOSE row that raises the count by more than one is that many gains
    // (the log drops the rows between: codex 85-tk-L5-T309-1c, f966f2d1
    // 2 → 4, dac75479 1 → 3) — when the count before it was read inside
    // this run too; from an older reading only this row's own gain is sure
    // (a spend counts every stack it took: held from before the run or
    // not, they were spent inside it)
    const n = spend
      ? w.spent
      : w.gained > 1 && (!w.prev || loggedBeforeEdge(w.prev, from))
        ? 1
        : w.gained;
    ext += n * p.addSecondsPerEvent;
  }
  // 0.8 s steps: whole milliseconds, not float residue
  return Math.round((start + ext) * 1000) / 1000;
}

/**
 * GH #183: a per-crit talent's seconds on one application — each critical
 * tick of the aura's own damage by `caster` on `onUnitId` inside the
 * (growing) duration adds `addSecondsPerEvent`; a fully absorbed crit (an
 * ABSORB miss with its crit flag) counts the same. A crit at the current
 * expiry still extends unless this copy naturally ended in that millisecond
 * (GH #179: 45e12c2b r1 and edd32034 r3).
 */
function perCritExtensionSeconds(
  p: ITooltipPerEventDuration,
  spellId: string,
  caster: Partial<Pick<ICombatUnit, "damageOut" | "missesOut">>,
  baseSeconds: number,
  atMs: number,
  onUnitId: string,
  naturalRemovalMs?: number,
): number {
  const crits = [
    ...(caster.damageOut ?? []).filter((d) => d.crit),
    ...(caster.missesOut ?? []).filter((m) => m.crit),
  ]
    .filter(
      (e) =>
        e.spellId === spellId &&
        e.destUnitId === onUnitId &&
        e.logLine.timestamp > atMs,
    )
    .map((e) => e.logLine.timestamp)
    .sort((a, b) => a - b);
  let ext = 0;
  for (const t of crits) {
    const expiryMs = atMs + (baseSeconds + ext) * 1000;
    if (t > expiryMs || (t === expiryMs && t === naturalRemovalMs)) break;
    ext += p.addSecondsPerEvent;
  }
  return ext;
}

/**
 * T290: a per-hit talent's seconds on one application — each hit of
 * `hitSpellIds` by `caster` on `onUnitId` inside the (growing) duration adds
 * `addSecondsPerEvent` (Painful Punishment: a Penance bolt on the target adds
 * 1.5 s to its Shadow Word: Pain); a fully absorbed hit counts the same.
 *
 * The walk runs on the application the log shows on that unit
 * (`onUnitAuras`): from the caster's APPLIED / REFRESH row of the aura
 * nearest `atMs` to the next row of the aura there (a refresh starts a new
 * length, a REMOVED ends it), by log line inside one millisecond — a bolt
 * logged after the APPLIED in its own millisecond counts, a bolt after the
 * REMOVED never does (codex 85-tk-L8-T290-1 #1: an application removed 6.9 s
 * in read 24.5 s off bolts 10 s after it); a re-broadcast pair
 * (`dropAuraRebroadcasts`) is no row of it, unless the caster's cast of the
 * aura led it: then it is a REFRESH, as the interval builder reads it
 * (T331, `withCasterReapplications`). With no rows given, or no row of
 * the aura near `atMs`, it starts after `atMs` and has no end.
 */
/**
 * The aura rows a per-hit walk and `casterCopiesElsewhere` read: the
 * caster's own re-broadcast pairs its cast of the aura led are a REFRESH,
 * as the interval builder reads them (T331, `withReapplicationRefreshes`);
 * the rest stay for `dropAuraRebroadcasts` to drop. Only the caster's rows
 * are read, so only the caster's casts are asked (WSL bundle B review
 * 80-WSL-BWB-2 #1 / #2: the walk dropped a cast-backed pair, credited a
 * pre-press Penance bolt to the new anchor and ran the anchor before it on
 * past the pair; Dawnlight's copy on another unit vanished at one).
 */
// keyed by both arrays, and re-read when either grows (a reader can append
// rows after a first read: codex 80-WSL-BWB-2 #5's shape)
const reapplicationRowsCache = epochWeakMap<
  object,
  WeakMap<
    object,
    { rows: number; casts: number; out: ICombatUnit["auraEvents"] }
  >
>();
function withCasterReapplications(
  rows: ICombatUnit["auraEvents"],
  casterId: string | undefined,
  casterCasts: ICombatUnit["spellCastEvents"] | undefined,
): ICombatUnit["auraEvents"] {
  if (casterId === undefined || !casterCasts || rows.length === 0) return rows;
  let byCasts = reapplicationRowsCache.get(rows);
  if (!byCasts) reapplicationRowsCache.set(rows, (byCasts = new WeakMap()));
  const hit = byCasts.get(casterCasts);
  if (hit && hit.rows === rows.length && hit.casts === casterCasts.length)
    return hit.out;
  const out = withReapplicationRefreshes(rows, (src) =>
    src === casterId ? casterCasts : undefined,
  ) as ICombatUnit["auraEvents"];
  byCasts.set(casterCasts, {
    rows: rows.length,
    casts: casterCasts.length,
    out,
  });
  return out;
}

function perHitExtensionSeconds(
  p: ITooltipPerHitDuration,
  spellId: string,
  caster: Partial<
    Pick<
      ICombatUnit,
      "id" | "damageOut" | "missesOut" | "spellCastEvents" | "auraEvents"
    >
  >,
  baseSeconds: number,
  atMs: number,
  onUnitId: string,
  onUnitAuras?: ICombatUnit["auraEvents"],
  allUnits?: readonly Pick<ICombatUnit, "id" | "auraEvents">[],
  /** the row's `alsoHits` this caster holds (T473) */
  also: NonNullable<ITooltipPerHitDuration["alsoHits"]> = [],
): number {
  const key = (r: { logLine: { timestamp: number; lineIndex?: number } }) =>
    [r.logLine.timestamp, r.logLine.lineIndex ?? -1] as const;
  const before = (
    a: readonly [number, number],
    b: readonly [number, number],
  ): boolean => (a[0] !== b[0] ? a[0] < b[0] : a[1] < b[1]);
  // the pairs the interval builder reads as one aura (a REMOVED + APPLIED
  // re-broadcast) are not this application's end either (codex
  // 85-tk-L8-T290-1b #1: a3876585 r0, Vampiric Touch's walk stopped at a
  // dropped pair 0.2 s in and missed six apparitions)
  const unitRows = withCasterReapplications(
    onUnitAuras ?? [],
    caster.id,
    caster.spellCastEvents,
  );
  const rows = dropAuraRebroadcasts(unitRows)
    .filter(
      (a) =>
        a.spellId === spellId &&
        a.destUnitId === onUnitId &&
        (caster.id === undefined || a.srcUnitId === caster.id) &&
        PER_HIT_RUN_EVENTS.has(a.logLine.event),
    )
    .sort((x, y) => (before(key(x), key(y)) ? -1 : 1));
  let from = -1;
  rows.forEach((a, k) => {
    if (a.logLine.event === "SPELL_AURA_REMOVED") return;
    const d = Math.abs(a.logLine.timestamp - atMs);
    if (d > OWN_AURA_PAIR_MS) return;
    // a tie (rows of one millisecond) anchors on the last of them by line:
    // a re-press logs REFRESH then the REMOVED + APPLIED pair T331 reads as
    // a second REFRESH, and the run starts at that one (codex
    // 85-tk-L8-T331-bwb2-1 #1: 8f097c74 r5 Vampiric Touch 50.180 s, the
    // first row's run ended at the second and read 21 s off 25 s)
    if (from < 0 || d <= Math.abs(rows[from]!.logLine.timestamp - atMs))
      from = k;
  });
  const fromKey = from < 0 ? ([atMs, Infinity] as const) : key(rows[from]!);
  const startMs = fromKey[0];
  const next = from < 0 ? undefined : rows[from + 1];
  const toKey = next ? key(next) : undefined;
  const inRun = (
    e: {
      spellId?: string | null;
      destUnitId?: string;
      logLine: { timestamp: number; lineIndex?: number };
    },
    ids: ReadonlySet<string> = p.hitSpellIds,
  ): boolean =>
    ids.has(e.spellId ?? "") &&
    e.destUnitId === onUnitId &&
    before(fromKey, key(e)) &&
    (!toKey || before(key(e), toKey));
  const hits: Array<{ t: number; add: number }> = (
    p.hitRows === "aura-applied"
      ? // the trigger aura's own application rows on the unit (T344: Deep
        // Breath's cinders 353759, one APPLIED per flight); the flight that
        // applied this copy logs its row just before it, and one inside
        // `PER_HIT_OPENER_MS` after the opening row is still that flight's
        dropAuraRebroadcasts(unitRows)
          .filter(
            (a) =>
              (a.logLine.event === "SPELL_AURA_APPLIED" ||
                a.logLine.event === "SPELL_AURA_REFRESH") &&
              (caster.id === undefined || a.srcUnitId === caster.id) &&
              inRun(a) &&
              a.logLine.timestamp > startMs + PER_HIT_OPENER_MS,
          )
          .map((a) => a.logLine.timestamp)
      : ((ts: number[]) =>
          // one cast's rows of one millisecond are one hit (`oneHitPerMs`)
          p.oneHitPerMs ? [...new Set(ts)] : ts)(
          perHitLandedRows(caster)
            .filter((e) => inRun(e))
            .map((e) => e.logLine.timestamp),
        )
  ).map((t) => ({ t, add: p.addSecondsPerEvent }));
  for (const h of also)
    for (const e of h.damageOnly
      ? (caster.damageOut ?? [])
      : perHitLandedRows(caster))
      if (h.hitSpellIds.has(e.spellId ?? "") && inRun(e, h.hitSpellIds))
        hits.push({ t: e.logLine.timestamp, add: h.addSecondsPerEvent });
  // the caster's copies of this aura on the round's OTHER units (T345),
  // read once; null without the units or the caster's id, and then the
  // events that need them add nothing
  let others: ICasterCopiesElsewhere | null | undefined;
  const othersOf = () =>
    others !== undefined
      ? others
      : (others =
          allUnits && caster.id !== undefined
            ? casterCopiesElsewhere(
                spellId,
                caster.id,
                onUnitId,
                allUnits,
                caster.spellCastEvents,
                caster,
              )
            : null);
  // Endless Gleam's second sentence (T345): one Divine Storm striking at
  // least `minCopies` of the caster's Dawnlights adds `addSeconds` to each.
  // A strike is a landed attack, a fully absorbed one too (`perHitLandedRows`,
  // the per-hit reading above; WSL bundle B review #1: 05930f7c r2
  // 35.282 s, both targets' Storm hits absorbed whole)
  const m = p.multiStrike;
  if (m) {
    const strikes = perHitLandedRows(caster).filter((x) =>
      m.spellIds.has(x.spellId ?? ""),
    );
    for (const e of strikes) {
      if (!inRun(e)) continue;
      const o = othersOf();
      if (!o) break;
      const t = e.logLine.timestamp;
      const struck = new Set(
        strikes
          .filter(
            (x) =>
              x.destUnitId !== onUnitId &&
              Math.abs(x.logLine.timestamp - t) <= MULTI_STRIKE_MS,
          )
          .map((x) => x.destUnitId),
      );
      const copies =
        1 + [...struck].filter((id) => copyOpenOn(o, id, t)).length;
      if (copies >= m.minCopies) hits.push({ t, add: m.addSeconds });
    }
  }
  // the charge spends (T345: a Holy Power spender that spends a Dawnlight
  // charge on a target already carrying the copy): the caster's casts on
  // the unit, or with no target, inside the run (`chargeSpendCasts`). A
  // targetless cast (Divine Storm) spends it on the caster's current
  // target, which the log does not name: it extends this copy only when
  // the spend is placed here (`targetlessSpendPlacement` "sole"; user
  // ruling 2026-11-30 via the coordinator: a spend that cannot be placed
  // extends none)
  const c = p.chargeSpends;
  if (c)
    for (const e of chargeSpendCasts(c, caster)) {
      const t = e.logLine.timestamp;
      if (
        t <= startMs + c.afterOpenMs ||
        (toKey && !before(key(e), toKey)) ||
        (!isTargetless(e) && e.destUnitId !== onUnitId)
      )
        continue;
      if (isTargetless(e) && targetlessSpendPlacement(othersOf(), t) !== "sole")
        continue;
      hits.push({ t, add: c.addSecondsPerEvent });
    }
  hits.sort((a, b) => a.t - b.t);
  let ext = 0;
  for (const h of hits) {
    if (h.t > startMs + (baseSeconds + ext) * 1000) break;
    ext += h.add;
    if (p.maxExtraSeconds !== undefined && ext >= p.maxExtraSeconds)
      return p.maxExtraSeconds;
  }
  return ext;
}

/** damage rows of one Divine Storm on several units: within this of each
 * other (two casts are a global cooldown apart) */
const MULTI_STRIKE_MS = 100;

/** a charge removal this close to a spender's cast is that cast's spend
 * (T345: Dawnlight's 431522; the same 300 ms the T332 nominee read) */
const CHARGE_SPEND_MS = 300;

/** A caster's landed attacks, the rows a per-hit talent counts: each damage
 * row, and each SPELL_MISSED / ABSORB (a hit a shield ate whole). The
 * shields' SPELL_ABSORBED rows in `damageOut` carry the shield's id, so a
 * hit-id filter never takes them (T290; T345's multi-strike reads the same
 * rows — WSL bundle B review #1). */
export function perHitLandedRows(
  caster: Partial<Pick<ICombatUnit, "damageOut" | "missesOut">>,
): Array<{
  spellId?: string | null;
  destUnitId?: string;
  logLine: { timestamp: number; lineIndex?: number };
}> {
  return [
    ...(caster.damageOut ?? []),
    ...(caster.missesOut ?? []).filter((m) => m.missType === "ABSORB"),
  ];
}

/** T345: where a caster's copies of an aura are, on the units other than
 * the one priced — each unit's open spans (APPLIED / REFRESH → REMOVED,
 * re-broadcast pairs dropped, by log line inside one millisecond) and the
 * instants it was applied there */
export interface ICasterCopiesElsewhere {
  open: Map<string, Array<[number, number]>>;
  applied: number[];
}

/** 2 missed ticks: a periodic copy with no REMOVED of its own has ended
 * once it missed this many ticks in a row, counted on that copy's own tick
 * period (`copyTickPeriodMs`). No seconds constant (coordinator ruling
 * 2026-12-02, T465). */
export const LOST_REMOVED_MISSED_TICKS = 2;

/** The period a copy ticks on, ms: the median interval of its own observed
 * ticks (its caster's haste at the time), or with fewer than two of them
 * the aura's unhasted DB2 period (`PERIODIC_DAMAGE_AURA_PERIOD_MS`).
 * Undefined for a copy with no tick — not a periodic one — and for one tick
 * of an aura DB2 gives no period. */
export function copyTickPeriodMs(
  spellId: string,
  /** the copy's own ticks, ascending */
  ticks: readonly number[],
): number | undefined {
  if (ticks.length === 0) return undefined;
  const gaps: number[] = [];
  for (let i = 1; i < ticks.length; i++)
    if (ticks[i]! > ticks[i - 1]!) gaps.push(ticks[i]! - ticks[i - 1]!);
  if (gaps.length === 0) return PERIODIC_DAMAGE_AURA_PERIOD_MS.get(spellId);
  gaps.sort((x, y) => x - y);
  const mid = gaps.length >> 1;
  return gaps.length % 2 === 1 ? gaps[mid]! : (gaps[mid - 1]! + gaps[mid]!) / 2;
}

/** A tick of an aura: a SPELL_PERIODIC_* row (damage, heal, or a missed one
 * a shield or an immunity ate). A direct hit or miss of the same spell id is
 * not one (85-tk-L5-T465-1b #1: 605 9 | 1215 10 SPELL_MISSED rows of
 * Dawnlight's id on units with no copy). The copy reader and scan5/t465
 * share it. */
export const isPeriodicRow = (e: { logLine: { event: string } }): boolean =>
  e.logLine.event.startsWith("SPELL_PERIODIC_");

export function casterCopiesElsewhere(
  spellId: string,
  casterId: string,
  onUnitId: string | undefined,
  allUnits: readonly Pick<ICombatUnit, "id" | "auraEvents">[],
  /** the caster's cast rows: its cast-backed re-broadcast pairs are a
   * REFRESH of the copy, not its end (T331); without them the caster's
   * own unit is looked up in `allUnits` */
  casterCasts?: ICombatUnit["spellCastEvents"],
  /** the caster's outgoing rows, where the copy's ticks are; without them
   * the caster's own unit is looked up in `allUnits` */
  casterRows?: Partial<
    Pick<ICombatUnit, "damageOut" | "healOut" | "missesOut">
  >,
): ICasterCopiesElsewhere {
  const casts =
    casterCasts ??
    (
      allUnits.find((u) => u.id === casterId) as
        Partial<Pick<ICombatUnit, "spellCastEvents">> | undefined
    )?.spellCastEvents;
  const key = (r: { logLine: { timestamp: number; lineIndex?: number } }) =>
    [r.logLine.timestamp, r.logLine.lineIndex ?? -1] as const;
  const out: ICasterCopiesElsewhere = { open: new Map(), applied: [] };
  // the copy's own ticks, by unit: what a run whose REMOVED the log never
  // wrote is read to (T465). A tick a shield or an immunity ate whole is a
  // SPELL_PERIODIC_MISSED row, in `missesOut` (codex 85-tk-L5-T465-1 #1:
  // 605 e7444643 r6, a copy ticking into an absorb read closed 4.8 s early)
  // each stream from the caller when it has it, else from the caster's
  // unit in `allUnits` (85-tk-L5-T465-1b #2: a caller's caster without its
  // damage rows hid the ticks `allUnits` had)
  const inUnits = allUnits.find((u) => u.id === casterId) as
    | Partial<Pick<ICombatUnit, "damageOut" | "healOut" | "missesOut">>
    | undefined;
  const ticks = new Map<string, number[]>();
  for (const e of [
    ...(casterRows?.damageOut ?? inUnits?.damageOut ?? []),
    ...(casterRows?.healOut ?? inUnits?.healOut ?? []),
    ...(casterRows?.missesOut ?? inUnits?.missesOut ?? []),
  ]) {
    if (e.spellId !== spellId || !isPeriodicRow(e)) continue;
    let l = ticks.get(e.destUnitId);
    if (!l) ticks.set(e.destUnitId, (l = []));
    l.push(e.logLine.timestamp);
  }
  for (const l of ticks.values()) l.sort((x, y) => x - y);
  /** A run with no REMOVED of its own, open since `sinceMs` with its last
   * aura row at `lastRowMs`, read before `beforeMs`: where it ended and how
   * long it may stay silent, when it is a periodic copy — one with ticks of
   * its own. It ended at its last tick or row once
   * `LOST_REMOVED_MISSED_TICKS` of its ticks are missing (GH #256 AU2:
   * 1215, a Dawnlight applied at 2:19, ticking to 2:36, no REMOVED, applied
   * again at 3:37; the copy read open for those 61 s and every targetless
   * spend in them read "shared"). Undefined for a copy with no tick: it
   * stays open as before. */
  const lostRun = (
    unitId: string,
    sinceMs: number,
    lastRowMs: number,
    beforeMs: number,
  ): { endMs: number; silentMs: number } | undefined => {
    const own = (ticks.get(unitId) ?? []).filter(
      (t) => t >= sinceMs && t < beforeMs,
    );
    const period = copyTickPeriodMs(spellId, own);
    if (period === undefined) return undefined;
    return {
      endMs: Math.max(lastRowMs, own[own.length - 1]!),
      silentMs: LOST_REMOVED_MISSED_TICKS * period,
    };
  };
  for (const u of allUnits) {
    if (u.id === onUnitId) continue;
    const spans: Array<[number, number]> = [];
    let since: number | undefined;
    let lastRow = -Infinity;
    for (const a of dropAuraRebroadcasts(
      withCasterReapplications(u.auraEvents ?? [], casterId, casts),
    )
      .filter(
        (r) =>
          r.spellId === spellId &&
          r.srcUnitId === casterId &&
          r.destUnitId === u.id &&
          PER_HIT_RUN_EVENTS.has(r.logLine.event),
      )
      .sort((x, y) => {
        const [p, q] = [key(x), key(y)];
        return p[0] !== q[0] ? p[0] - q[0] : p[1] - q[1];
      })) {
      const t = a.logLine.timestamp;
      if (a.logLine.event === "SPELL_AURA_REMOVED") {
        if (since !== undefined) spans.push([since, t]);
        since = undefined;
      } else {
        out.applied.push(t);
        // an APPLIED on a periodic copy still open, two of its ticks
        // missing before it: the earlier run's REMOVED was lost — it ended
        // at its last tick (a re-application of a live copy follows its
        // ticks without a gap)
        if (since !== undefined && a.logLine.event === "SPELL_AURA_APPLIED") {
          const lost = lostRun(u.id, since, lastRow, t);
          if (lost && t - lost.endMs > lost.silentMs) {
            spans.push([since, lost.endMs]);
            since = undefined;
          }
        }
        since ??= t;
      }
      lastRow = t;
    }
    // no row closes it: a periodic copy is open while it ticks and until
    // two ticks are missing after its last (one up at the round's end ticks
    // to the end); any other copy stays open
    if (since !== undefined) {
      const lost = lostRun(u.id, since, lastRow, Infinity);
      spans.push([since, lost ? lost.endMs + lost.silentMs : Infinity]);
    }
    if (spans.length > 0) out.open.set(u.id, spans);
  }
  return out;
}

/** is the caster's copy open on `unitId` at `t`? */
export function copyOpenOn(
  o: ICasterCopiesElsewhere,
  unitId: string | undefined,
  t: number,
): boolean {
  return (o.open.get(unitId ?? "") ?? []).some(
    ([from, to]) => from <= t && t <= to,
  );
}

/** a cast row with no target (Divine Storm) */
export function isTargetless(e: { destUnitId?: string }): boolean {
  return !e.destUnitId || /^0+$/.test(e.destUnitId);
}

/** T345: the caster's casts that spend a charge — SPELL_CAST_SUCCESS rows of
 * `castSpellIds` with a REMOVED / REMOVED_DOSE of `chargeAuraId` on the
 * caster within `CHARGE_SPEND_MS` */
export function chargeSpendCasts(
  c: { castSpellIds: ReadonlySet<string>; chargeAuraId: string },
  caster: Partial<Pick<ICombatUnit, "spellCastEvents" | "auraEvents">>,
): ICombatUnit["spellCastEvents"] {
  const spent = (caster.auraEvents ?? [])
    .filter(
      (a) =>
        a.spellId === c.chargeAuraId &&
        (a.logLine.event === "SPELL_AURA_REMOVED" ||
          a.logLine.event === "SPELL_AURA_REMOVED_DOSE"),
    )
    .map((a) => a.logLine.timestamp);
  return (caster.spellCastEvents ?? []).filter(
    (e) =>
      e.logLine.event === "SPELL_CAST_SUCCESS" &&
      c.castSpellIds.has(e.spellId ?? "") &&
      spent.some((x) => Math.abs(x - e.logLine.timestamp) <= CHARGE_SPEND_MS),
  );
}

/** T345: where a targetless spend at `t` went, seen from the copy priced —
 * "elsewhere" (the caster applied a copy on another unit within
 * `CHARGE_SPEND_MS`), "shared" (another copy of the caster was open: it
 * cannot be placed), "sole" (this copy was the caster's only one: it went
 * here), "unknown" (no units to tell) */
export function targetlessSpendPlacement(
  o: ICasterCopiesElsewhere | null,
  t: number,
): "sole" | "shared" | "elsewhere" | "unknown" {
  if (!o) return "unknown";
  if (o.applied.some((x) => Math.abs(x - t) <= CHARGE_SPEND_MS))
    return "elsewhere";
  if ([...o.open.keys()].some((id) => copyOpenOn(o, id, t))) return "shared";
  return "sole";
}

/** a trigger-aura row this close after the opening row of the aura it
 * extends is the same flight's (T344: Deep Breath's cinders are logged a
 * few ms before Melt Armor, never a second flight inside 300 ms) */
const PER_HIT_OPENER_MS = 300;

/** the rows that open or close one length of an aura on a unit */
const PER_HIT_RUN_EVENTS: ReadonlySet<string> = new Set([
  "SPELL_AURA_APPLIED",
  "SPELL_AURA_REFRESH",
  "SPELL_AURA_REMOVED",
]);

/**
 * The span a caster's application of this aura can last, for a reader that
 * has no application time (the loadout's `lasts Ns`): `buffFullDurationForCaster`
 * without `atMs`, and — for a holder of a per-event talent — up to that
 * plus its cap (Spiritwalker's Grace `lasts 15–19s`).
 */
export function buffDurationRangeForCaster(
  spellId: string,
  caster:
    | (Pick<ICombatUnit, "spec" | "info" | "spellCastEvents"> & CastParamCaster)
    | undefined,
): { min: number; max: number } | undefined {
  const min = buffFullDurationForCaster(spellId, caster);
  if (min === undefined) return undefined;
  const p = caster ? perEventFor(spellId, caster) : undefined;
  // a per-crit talent, or a per-press / per-hit one with no cap, has no
  // upper end to print and no application here: the base. A capped per-hit
  // one runs up to its cap (codex 85-tk-L8-T344-1 #5: Melt Armor 12–24 s),
  // and a start-stacks row its cap (codex 85-tk-L9-T338-1 #9: Arcane Surge
  // read 15–15 s for a Savor holder)
  return {
    min,
    max:
      p?.event === "press"
        ? min + (p.capSeconds ?? 0)
        : p?.event === "hit-on-target" && p.maxExtraSeconds !== undefined
          ? min + p.maxExtraSeconds
          : p?.event === "start-stacks"
            ? Math.round((min + p.capSeconds) * 1000) / 1000
            : min,
  };
}
