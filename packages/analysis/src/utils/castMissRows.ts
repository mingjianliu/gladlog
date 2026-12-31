/**
 * castMissRows.ts — which `SPELL_MISSED` row is a control cast's own, and
 * which miss types say the control did not land. One reading for
 *  - the fail tags of our own control casts (`[IMMUNE …]`, `[MISSED on …]`,
 *    `[REFLECTED by …]` on `[YOU] [CC]` / `[TEAM] [CC]` lines —
 *    `timelineSections/setup.ts`: `ccImmuneTagFor`, `ccMissTagFor`), and
 *  - the `logged <TYPE>` half of a `[CC AVOIDED?]` line (FT-T16 D15 "3c" —
 *    `ccTrinketAnalysis.ts`), whose gate
 *    (`promptQualityCheck.checkCcAvoidedMissType`) re-parses the type.
 *
 * Extracted from `setup.ts` when the second reader arrived (Shared-Predicate
 * Rule); the windows, the attribution rule and the type table are unchanged.
 */
import { LogEvent } from "@gladlog/parser-compat";

import {
  castAndEffectIds,
  effectAuraHitShare,
  effectAurasOfCast,
  effectAuraViaName,
  nominatedEffectAurasOfCast,
} from "../data/castEffectAuras";
import { OWN_COOLDOWN_SILENCE_IDS } from "../data/ownCooldownSilences";
import { PRESS_TRIGGERED_CAST_OVERRIDES } from "../data/pressTriggeredCastOverrides";
import { PRESS_TRIGGERED_CAST_IDS as PRESS_TRIGGERED_CAST_IDS_GENERATED } from "../data/pressTriggeredCastsGenerated";
import { ROOT_SPELL_IDS } from "../data/rootSpells";
import { getEnglishSpellName } from "../data/spellEffectData";
import { ccSpellIds, disarmSpellIds } from "../data/spellTags";
import { toRenderSecond } from "./renderGrid";
import { ownMechanicOf } from "./spellMechanics";

/** How often a cast's control effect must follow the cast for a miss of the
 * cast's own id to stand for that control (`missReportsControl`). */
export const CONTROL_EFFECT_MIN_HIT_SHARE = 0.5;

/**
 * Does a SPELL_MISSED row of this id say a CONTROL did not land? Yes for a
 * control's own id (`ccSpellIds`). For a cast whose control lives on another
 * id (the cast→effect table), only when that control is the cast's usual
 * result — it followed at least half of the corpus's casts. A control the
 * game applies only to some targets is not: Wake of Ashes' stun 255941 takes
 * demons and undead, after 1,240 of 5,228 casts (24 %), and the IMMUNE / MISS
 * row of its damage id 255937 on any other player is a damage miss (fact1215
 * C10, 0f894aee 1:54: 66 `[CC NOT LANDED] … Wake of Ashes` lines on the 605
 * capture). The unconditional pairs sit well above the bar: Holy Word:
 * Chastise → 200200 83 %, Capacitor Totem → 118905 84 %, Sigil of Misery →
 * 207685 72 %, Storm Bolt → 132169 95 %. Never for a kick's own part
 * (`missRowIsKickPart`: Axe Toss's interrupt 347008, T448).
 */
export function missReportsControl(missSpellId: string): boolean {
  return !missRowIsKickPart(missSpellId) && isControlCast(missSpellId);
}

/** DB2 SpellMechanic 26, "interrupt". */
export const INTERRUPT_MECHANIC = 26;

/**
 * Pipeline T448 (GH #254 B253 analogue): is a failed row of this id the
 * refusal of a kick's own part, never of a control? Yes when the missed id's
 * own DB2 mechanic is "interrupt". Axe Toss is one press with two ids: 89766,
 * the stun, and 347008, the interrupt, which DB2 also files under the stun
 * DR category (so `ccSpellIds` holds it). A unit immune to interrupts (Aura
 * Mastery, Obsidian Scales, Unending Resolve) logs 347008 IMMUNE and is
 * stunned all the same: 11 of 11 such rows on the 605 and 1 of 1 on the
 * 12.1.5 files were followed by 89766 landing on that unit within 2.5 s, and
 * a refused stun logs its own 89766 row (7 | 1). The row is the `[KICK] …
 * missed` line's; `[CC NOT LANDED]` / `[CC AVOIDED?]` printed it as a
 * control that did not land beside the stun's `[CC ON …]` line (605
 * a70ff89c r0 0:44). Of every id `missReportsControl` or `ccSpellIds`
 * holds, 347008 is the only one with this mechanic (DB2 12.1.5).
 */
export function missRowIsKickPart(missSpellId: string): boolean {
  // the id's own mechanic, never one inherited through a trigger hop: Solar
  // Beam 78675 reads its triggered interrupt 97547's 26 (codex 85-tk-L2-T448-1 #4)
  return ownMechanicOf(missSpellId) === INTERRUPT_MECHANIC;
}

/**
 * T448 (user ruling 2026-12-02): a kick part that rides a CONTROL press —
 * its own mechanic is interrupt and a control set holds it (Axe Toss's
 * 347008, filed under the stun DR category; the only such id, DB2 12.1.5,
 * `kickPartMissRow.test.ts`). A plain kick (Spell Lock 19647) is not one:
 * its refusals are the kick audit's and T253's.
 */
export function isControlPressKickPart(spellId: string): boolean {
  return (
    missRowIsKickPart(spellId) &&
    (ccSpellIds.has(spellId) || isControlCast(spellId))
  );
}

/**
 * fact2 C10 (2026-10-20): is this CAST id a control — the one answer for every
 * reader that holds a press and asks the aura-keyed hard-CC set
 * (`ccSpellIds` lists Ring of Frost by its 82691, Freezing Trap by 3355,
 * Intimidation by 24394, Song of Chi-Ji by 198909, Sigil of Misery by 207685,
 * Lightning Lasso by 305485 …): the `[YOU] [CC]` / `[TEAM]` line kind,
 * cc-held, the team's control cooldowns, peel options, the healer's CC
 * counts, the crisis control answers, the miss rows above. Yes for a
 * control's own id; for a cast whose control lives on another id, when that
 * control is the cast's own effect — DB2 names it after the cast (`via`
 * "name") — and its usual result (`CONTROL_EFFECT_MIN_HIT_SHARE` of the
 * casts). Not Wake of Ashes' demon-and-undead stun (24 %), not Summon
 * Infernal's Infernal Awakening (a triggered spell of another name: the
 * press is the offensive cooldown, the stun is what its summon does on
 * landing).
 */
export function isControlCast(castSpellId: string): boolean {
  return castControlsIn(castSpellId, ccSpellIds);
}

/**
 * Does a cooldown line print this press as a control — `[YOU] [CC]` /
 * `[TEAM] [CC]`, with its target, DR and miss tags? A control cast
 * (`isControlCast`), or a silence with a cooldown of its own
 * (`OWN_COOLDOWN_SILENCE_IDS`; pipeline T254, user ruling 2026-11-29 on
 * R107: 「印成 [CC]」 — as `[CD]` a teammate's Silence named no target, and a
 * silence logged IMMUNE lost the enemy's name with its `[CC NOT LANDED]`
 * line). The line kind only: the hard-CC readers keep `isControlCast`.
 */
export function printsAsControlPress(castSpellId: string): boolean {
  return (
    isControlCast(castSpellId) || OWN_COOLDOWN_SILENCE_IDS.has(castSpellId)
  );
}

/**
 * Control ids whose control the game never puts on a PLAYER (fact6 D19 /
 * D20, 2026-10-28): the press reaches players with its damage or another
 * effect, and its control aura lands on NPCs only. The aura stays a control
 * (`ccSpellIds` keeps it: a stunned pet is stunned — DR, dispel priority and
 * `isCastBlockingAuraType` read the aura); a PRESS or a MISS ROW of one is no
 * control aimed at a player (`castControlsIn`, `controlReachesPlayers`).
 * Game-Behaviour evidence per entry:
 *  - 200166 Metamorphosis (Havoc landing). DB2 `Spell.Description_lang` of
 *    191427 (12.1.5.70391): "…并使其昏迷$200166d。如果是玩家则改为眩晕
 *    $247121d。" — players are Dazed (247121, mechanic 11) instead. The
 *    SpellEffect rows (aura 12 stun, targets 22/15) carry no player
 *    exclusion; the tooltip is the official statement. Corpus (605
 *    every-30, 155 files): 200166 applied on players 0, on NPCs 36; its
 *    SPELL_DAMAGE on players 72. Before: a400c9d8 2:26 / cb851d66 0:38
 *    `[CC AVOIDED?] … Metamorphosis … logged IMMUNE` (the damage and daze
 *    bouncing off Ice Block / Cyclone), and friendly DHs' `[CC NOT LANDED]
 *    … Metamorphosis — logged MISS`.
 * Not listed: Wake of Ashes' 255941 ("demons and undead"; no player row in
 * the 155 files — its cast 255937 already fails the hit-share rule).
 * Completeness: `controlNoPlayerEffect`'s forward inventory
 * (`packages/eval/scripts/scan5/ccLanded.ts`).
 */
export const NO_PLAYER_CONTROL_IDS: ReadonlySet<string> = new Set(["200166"]);

/** Can a press / miss row of this id be a control on a player? */
export function controlReachesPlayers(spellId: string): boolean {
  return !NO_PLAYER_CONTROL_IDS.has(spellId);
}

/** `isControlCast` over another aura-keyed control set (the crisis answers'
 * hard CC ∪ roots ∪ interrupts): the cast's own id is in it, or its own
 * same-named effect aura is, after at least `CONTROL_EFFECT_MIN_HIT_SHARE`
 * of its casts. */
export function castControlsIn(
  castSpellId: string,
  auraIds: ReadonlySet<string>,
): boolean {
  if (!controlReachesPlayers(castSpellId)) return false;
  if (auraIds.has(castSpellId)) return true;
  return effectAurasOfCast(castSpellId).some(
    (aura) =>
      auraIds.has(aura) &&
      effectAuraViaName(castSpellId, aura) &&
      (effectAuraHitShare(castSpellId, aura) ?? 0) >=
        CONTROL_EFFECT_MIN_HIT_SHARE,
  );
}

/** A miss row can precede its cast's SPELL_CAST_SUCCESS by this much (same
 * instant, logged in either order). */
export const CAST_MISS_LEAD_MS = 100;
/** SPELL_CAST_SUCCESS rows of one spell this close are one press, not a
 * later cast. */
export const SAME_PRESS_ROWS_MS = 5;
/** … and follow it by this much: an instant control misses on the same
 * instant, a Polymorph projectile lands up to ~1.5 s later. */
export const CAST_MISS_WINDOW_MS = 2500;

/**
 * T252 (ruling R105): whether a press is a disarm — its cast id or an effect
 * aura of it (`castAndEffectIds`) is a disarm. Sticky Tar Bomb is pressed as
 * 407028 and disarms through 407032; asked of the cast id alone, its presses
 * never carried a refusal tag. One test for the press lines (`ownerCd.ts`,
 * `teamCd.ts`) and the scan that re-reads them (scan5/t252 `disarmMissTag`).
 */
export function isDisarmPress(castSpellId: string): boolean {
  for (const id of castAndEffectIds(castSpellId))
    if (disarmSpellIds.has(id)) return true;
  return false;
}

/** The fields of a `SPELL_MISSED` row the twin test asks. */
export interface IMissTwinRow {
  timestamp: number;
  spellId?: string;
  spellName?: string;
  missType?: string;
}

/**
 * One failure of one press, logged twice — under the cast id and under its
 * control effect's id (95127ab4: Maim 22570 and its stun 203123, 4 ms apart;
 * fact12 D30, ee79ddb7 r0 0:45: Intimidation 474421 and its stun 24394 in one
 * millisecond), or as two parts of one control in one rendered second (wide
 * 197-3 2:33: Binding Shot's tether 117405 and its stun 117526, 315 ms
 * apart): the same miss type, and within `CAST_MISS_LEAD_MS` of each other or
 * the same English name in the same rendered second — or, whatever the miss
 * types, the same English name within `CAST_MISS_LEAD_MS` (GH #205: two
 * effects of one press, each refused its own way). Whose rows they are (the
 * caster, its summon) and on whom is the caller's to ask. Readers:
 * `[CC NOT LANDED]` (`missStatedOnAnotherLine`) and the ENEMY CC KIT's
 * `aimed at … N×` (`aimedControlsForKit`), which counts presses.
 */
export function isTwinMissRow(
  a: IMissTwinRow,
  b: IMissTwinRow,
  matchStartMs: number,
): boolean {
  const nameOf = (x: IMissTwinRow) =>
    getEnglishSpellName(x.spellId ?? "", x.spellName ?? "");
  const sameName = nameOf(a) !== "" && nameOf(a) === nameOf(b);
  const together = Math.abs(a.timestamp - b.timestamp) <= CAST_MISS_LEAD_MS;
  // GH #205 (T37): two effects of one press can each be refused its own way
  // — Holy Word: Chastise's stun 200200 IMMUNE and its damage 88625 MISS,
  // 1 ms apart, read "aimed at them 2×" for one press. Rows of one name in
  // one instant are one press, whatever each row's miss type.
  if (sameName && together) return true;
  if (a.missType !== b.missType) return false;
  if (together) return true;
  const secondOf = (x: IMissTwinRow) =>
    toRenderSecond((x.timestamp - matchStartMs) / 1000);
  return sameName && secondOf(a) === secondOf(b);
}

/** Is `miss` stated by another line of the timeline: one of the rows those
 * lines `stated`, or the twin (`isTwinMissRow`) of one from the same unit on
 * the same target? `[CC NOT LANDED]` leaves such a row out before it takes
 * the first row of a second; its gate asks the same of the rows the prompt's
 * cast lines state. */
export function missRowStatedBy<
  T extends IMissTwinRow & { srcUnitId?: string; destUnitId?: string },
>(stated: Iterable<T>, miss: T, matchStartMs: number): boolean {
  for (const x of stated)
    if (
      x === miss ||
      (x.srcUnitId === miss.srcUnitId &&
        x.destUnitId === miss.destUnitId &&
        isTwinMissRow(x, miss, matchStartMs))
    )
      return true;
  return false;
}

/**
 * How many presses a set of failed-control rows of one caster, one target
 * and one control is: the rows in time order (the stored order between rows
 * of one millisecond), a row that is the twin (`isTwinMissRow`) of the FIRST
 * row of an earlier press being that press. One function for the producer
 * (`aimedControlsForKit`) and its scan (scan5 `kitAimedCount`), so the count
 * cannot depend on the order the rows were handed in (codex 85-tk-H-T37-1:
 * a row logged 1 ms out of order read 2× where the sorted rows read 1×).
 * A row is never matched against a row that itself joined a press — that
 * chained two presses into one (codex 85-tk-H-T37-1b: two Fears reflected
 * 1 s apart, each logged under the aura id and 1 ms later under the cast id
 * — 29.999 / 30.000 and 30.999 / 31.000 — joined through the 30.000 row's
 * rendered second and read 1×).
 */
export function missPressCount(
  rows: readonly IMissTwinRow[],
  matchStartMs: number,
): number {
  const sorted = [...rows].sort((x, y) => x.timestamp - y.timestamp);
  const firstRows: IMissTwinRow[] = [];
  for (const m of sorted)
    if (!firstRows.some((r) => isTwinMissRow(r, m, matchStartMs)))
      firstRows.push(m);
  return firstRows.length;
}

/**
 * The miss falls in the cast's window AND no later cast of the same spell by
 * the same caster happened at or before it — it belongs to the latest cast
 * before it (codex astra 2026-09-25: with only a window, a Polymorph reflected
 * at 31.55 s tagged the landed 30.0 s cast and left the reflected 31.5 s cast
 * bare).
 *
 * @param sameSpellCastMs every SPELL_CAST_SUCCESS time of that spell by that
 *   caster (the cast itself may be among them).
 * @param afterMs how long after the cast the miss may come — a control that
 *   lands seconds after its cast is asked with its own landing delay.
 */
export function missBelongsToCast(
  sameSpellCastMs: readonly number[],
  castMs: number,
  missMs: number,
  afterMs: number = CAST_MISS_WINDOW_MS,
): boolean {
  if (missMs < castMs - CAST_MISS_LEAD_MS || missMs > castMs + afterMs)
    return false;
  return !sameSpellCastMs.some(
    (t) => t > castMs + SAME_PRESS_ROWS_MS && t <= missMs + CAST_MISS_LEAD_MS,
  );
}

/** The `SPELL_CAST_SUCCESS` a miss row of the same caster belongs to, by
 * `missBelongsToCast`, when one is logged. */
export function pressOfMissRow<
  T extends {
    spellId?: string | null;
    timestamp: number;
    logLine?: { event?: unknown };
  },
>(
  casts: readonly T[] | undefined,
  miss: { spellId?: string | null; timestamp: number },
): T | undefined {
  const success = (casts ?? []).filter(
    (c) => c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS && !!c.spellId,
  );
  return success.find(
    (c) =>
      !!miss.spellId &&
      castAndEffectIds(c.spellId!).has(miss.spellId) &&
      missBelongsToCast(
        success.filter((x) => x.spellId === c.spellId).map((x) => x.timestamp),
        c.timestamp,
        miss.timestamp,
      ),
  );
}

/** What a `[CC NOT LANDED]` line calls the refused control: the press it
 * belongs to (`pressOfMissRow`) — unless DB2 links the control to that press
 * only through a talent of its class (`nominatedEffectAurasOfCast` leaves
 * those out): Terror of the Skies keeps its own name, not the Deep Breath it
 * rode in on (F20 dr residual). */
export function missRowName(
  press: { spellId?: string | null; spellName?: string | null } | undefined,
  miss: { spellId?: string | null; spellName?: string | null },
): string {
  const named =
    press &&
    (press.spellId === miss.spellId ||
      nominatedEffectAurasOfCast(press.spellId!).includes(miss.spellId!))
      ? press
      : undefined;
  return getEnglishSpellName(
    named?.spellId ?? miss.spellId!,
    named?.spellName ?? miss.spellName ?? "",
  );
}

/** The fields of a `SPELL_MISSED` row the press-refused reading asks. */
export interface IPressMissRow {
  spellId?: string;
  missType: string;
  destUnitId?: string;
  timestamp: number;
  logLine?: { event?: unknown };
}

/**
 * The IMMUNE rows that are ONE press's own refusal: a non-periodic
 * `missType IMMUNE` row of the cast's id or one of its effect auras
 * (`castAndEffectIds` — Storm Bolt's IMMUNE is logged under its stun 132169)
 * that belongs to the press by the cast window (`missBelongsToCast`). A later
 * DoT tick's IMMUNE is not the press going into an immunity (fact2,
 * 2026-10-20, 15c06404 1:54: Kingsbane's own hit landed; its ticks at +2.0 s
 * met a Spellwarding thrown 1.7 s later).
 *
 * The one "did the game refuse this press" reading (fact6 D14, F20): the cast
 * line's `[IMMUNE …]` tag (`setup.ts ccImmuneTagFor`), the KILL ATTEMPTS burst
 * anchor (`killAttempts.ts anchorNameOf` — a press refused on the target is
 * not the burst that hit it: 2b3fba97-r0 2:27 Deathmark into Time Stop), and
 * the buff-fade estimate's "this press put no buff anywhere"
 * (`timelineHelpers.ts`, fact4 D1).
 *
 * @param misses the caster's `missesOut`.
 * @param sameSpellCastMs every SPELL_CAST_SUCCESS time of that spell by that
 *   caster (`missBelongsToCast`).
 * @param followUp the caster's cast rows and the press's target: the IMMUNE
 *   rows of the press's follow-up impact rows count too
 *   (`pressFollowUpCastRows` — The Hunt's 1246169).
 */
export function pressImmuneMissRows<T extends IPressMissRow>(
  misses: readonly T[] | undefined,
  spellId: string,
  sameSpellCastMs: readonly number[],
  castMs: number,
  followUp?: IPressFollowUp,
  /** the caster's damage and heal rows (`damageOut` + `healOut`): an IMMUNE
   * on a unit a non-control press landed on anyway is one component refused,
   * not the press (`pressLandedOn`, fact11 D10); so is one whose own
   * component had landed there earlier (`refusedComponentLandedBefore`) */
  landed?: readonly IPressHitRow[],
  /** the caster's aura applications on other units and itself
   * (`pressAuraLandedOn`, pipeline T216): an IMMUNE on a unit the press's
   * own aura had already gone up on is a later application refused — a
   * bounce, a jump — not the press; for a control press, only
   * when the refused aura is the one that had gone up there
   * (`sameAuraLandedBefore`, T494) */
  applied?: readonly IPressAuraRow[],
): T[] {
  if (!misses || misses.length === 0) return [];
  const all = pressImmuneMissRowsAll(
    misses,
    spellId,
    sameSpellCastMs,
    castMs,
    followUp,
  );
  const out =
    // a control keeps its refusal whatever else of the press went up — by
    // the cast (`isControlCast`: Binding Shot's tether 117405 goes up, its
    // stun 117526 is refused; codex 85-tk-KICK-T216-1 #1), not only by the
    // aura-keyed set
    applied && !ccSpellIds.has(spellId) && !isControlCast(spellId)
      ? all.filter(
          (m) =>
            !m.destUnitId ||
            !pressAuraLandedOn(
              applied,
              spellId,
              sameSpellCastMs,
              castMs,
              m.destUnitId,
              m.timestamp,
            ),
        )
      : applied
        ? // …but not the refusal of the very aura the press had already put
          // on that unit (pipeline T494, ruling R129: `sameAuraLandedBefore`)
          all.filter(
            (m) =>
              !m.destUnitId ||
              !m.spellId ||
              !sameAuraLandedBefore(
                applied,
                m.spellId,
                sameSpellCastMs,
                castMs,
                m.destUnitId,
                m.timestamp,
              ),
          )
        : all;
  // a control's refused control is the refusal whatever else of it landed
  // (Storm Bolt's damage into a stun immunity: the stun 132169 IMMUNE is the
  // press refused) — the landed reading is for a press whose purpose is not
  // the component the immunity stopped
  if (!landed || ccSpellIds.has(spellId)) return out;
  // the press and the cast rows its effect triggers (`pressFollowUpCastRows`:
  // Predator's Wake 1259431 lands as The Hunt 1246169 — be1686eb 0:34, the
  // root 370970 IMMUNE and the impact's damage in one millisecond)
  const ids = [
    spellId,
    ...(followUp
      ? pressFollowUpCastRows(
          followUp.casts,
          spellId,
          sameSpellCastMs,
          castMs,
          followUp.destUnitId,
        ).map((r) => r.spellId!)
      : []),
  ];
  return out.filter(
    (m) =>
      !m.destUnitId ||
      !(
        ids.some((id) =>
          pressLandedOn(
            landed,
            id,
            getEnglishSpellName(id, ""),
            sameSpellCastMs,
            castMs,
            m.destUnitId!,
            m.timestamp,
          ),
        ) ||
        // the refused component itself had landed there before (T281)
        (!!m.spellId &&
          refusedComponentLandedBefore(
            landed,
            m.spellId,
            sameSpellCastMs,
            castMs,
            m.destUnitId,
            m.timestamp,
          ))
      ),
  );
}

/** The fields of an aura row the aura-landed reading asks. */
export interface IPressAuraRow {
  spellId?: string;
  destUnitId?: string;
  logLine: { timestamp: number; event?: unknown };
}

/**
 * Pipeline T216 (fact14 D35, 3c8cd2a3 r0 1:34): had the press's own aura —
 * its cast id or an effect aura of it (`castAndEffectIds`) — already gone up
 * on `destUnitId` when the IMMUNE row was written? An APPLIED / REFRESH of
 * it on that unit that belongs to the press by the cast window
 * (`missBelongsToCast`) and is logged BEFORE the refusal's own instant
 * (`PRESS_LANDED_SAME_INSTANT_MS`: an application in the refusal's
 * millisecond is not proof — a re-application can be written beside the
 * refusal of another component). Prayer of Mending pressed 94.70, its 41635
 * up on the target at 95.572, Cyclone on that target at 95.586, and the
 * IMMUNE at 95.968 was the next bounce coming back: the line read
 * `[IMMUNE — Cyclone was up]` for a press that landed. `rows` are the
 * caster's applications (the reader filters them by source).
 */
export function pressAuraLandedOn(
  rows: readonly IPressAuraRow[],
  spellId: string,
  sameSpellCastMs: readonly number[],
  castMs: number,
  destUnitId: string,
  refusedAtMs: number,
): boolean {
  const ids = castAndEffectIds(spellId);
  return rows.some(
    (r) =>
      r.destUnitId === destUnitId &&
      !!r.spellId &&
      ids.has(r.spellId) &&
      (r.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        r.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
      r.logLine.timestamp < refusedAtMs - PRESS_LANDED_SAME_INSTANT_MS &&
      missBelongsToCast(sameSpellCastMs, castMs, r.logLine.timestamp),
  );
}

/**
 * Pipeline T494 (GH #258 C3, user ruling R129; ed0ed230 r0 0:43): had the
 * refused aura ITSELF — the IMMUNE row's own id, not any aura of the press —
 * already gone up on `destUnitId` from this press when the refusal was
 * written? A control whose aura landed on a unit and was then refused there
 * again (Snowdrift's pulses, Song of Chi-Ji's) is a later application
 * refused, not the press: the press line carries no `[IMMUNE …]` for it. A
 * DIFFERENT control component of the press refused on a unit another
 * component reached (Binding Shot's stun 117526 where its tether 117405 went
 * up) stays the press's refusal — T216's control exception, kept by asking
 * the row's own id here and not `castAndEffectIds`. The window and the
 * same-instant rule are `pressAuraLandedOn`'s; an application inside the
 * same-instant span counts when its own REMOVED lies between it and the
 * refusal. `rows` may carry the REMOVED rows (the timeline hands in every
 * aura row the caster wrote).
 */
export function sameAuraLandedBefore(
  rows: readonly IPressAuraRow[],
  refusedAuraId: string,
  sameSpellCastMs: readonly number[],
  castMs: number,
  destUnitId: string,
  refusedAtMs: number,
): boolean {
  const ofAura = rows.filter(
    (r) => r.destUnitId === destUnitId && r.spellId === refusedAuraId,
  );
  return ofAura.some(
    (r) =>
      (r.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        r.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
      missBelongsToCast(sameSpellCastMs, castMs, r.logLine.timestamp) &&
      (r.logLine.timestamp < refusedAtMs - PRESS_LANDED_SAME_INSTANT_MS ||
        // inside the same-instant span, its own REMOVED between the two
        // says the application was a contact of its own and over (codex
        // 85-tk-L1-T494-1 #2, 2e45d523 4:07: Snowdrift's 389823 on at
        // +80 ms, off at +142 ms, refused again at +168 ms)
        (r.logLine.timestamp < refusedAtMs &&
          ofAura.some(
            (x) =>
              x.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
              x.logLine.timestamp >= r.logLine.timestamp &&
              x.logLine.timestamp <= refusedAtMs,
          ))),
  );
}

/**
 * The IMMUNE rows of a control press that `sameAuraLandedBefore` takes off
 * the press (T494) — for the cast-line emitter, which keeps them stated so
 * the `[CC NOT LANDED]` lines stay as they were. Empty for a non-control
 * press.
 */
export function pressImmuneRowsLandedAgain<T extends IPressMissRow>(
  misses: readonly T[] | undefined,
  spellId: string,
  sameSpellCastMs: readonly number[],
  castMs: number,
  followUp: IPressFollowUp | undefined,
  applied: readonly IPressAuraRow[],
): T[] {
  if (!misses || misses.length === 0) return [];
  if (!ccSpellIds.has(spellId) && !isControlCast(spellId)) return [];
  return pressImmuneMissRowsAll(
    misses,
    spellId,
    sameSpellCastMs,
    castMs,
    followUp,
  ).filter(
    (m) =>
      !!m.destUnitId &&
      !!m.spellId &&
      sameAuraLandedBefore(
        applied,
        m.spellId,
        sameSpellCastMs,
        castMs,
        m.destUnitId,
        m.timestamp,
      ),
  );
}

/** The fields of a damage / heal row the landed reading asks: the hit's own
 * id, or — on a SPELL_ABSORBED row — the attack's (`attackSpellId`). */
export interface IPressHitRow {
  spellId?: string;
  spellName?: string;
  attackSpellId?: string;
  attackSpellName?: string;
  destUnitId?: string;
  logLine: { timestamp: number; event?: string };
}

/** Is this damage / heal row a hit of the press `spellId` — its id or an
 * effect aura's (`castAndEffectIds`), or a row of the same English name
 * (the damage under another id: Execute 281000 → 260798; The Hunt's impact
 * 370966)? A SPELL_ABSORBED row is the attack's (`attackSpellId`). The one
 * reading of "a hit of this press": `pressLandedOn` and the KILL ATTEMPTS
 * burst anchor (`killAttempts.ts`). */
export function isPressHitRow(
  spellId: string,
  spellName: string,
  row: IPressHitRow,
): boolean {
  const id = row.attackSpellId ?? row.spellId;
  if (!id) return false;
  if (castAndEffectIds(spellId).has(id)) return true;
  const rowName = row.attackSpellId ? row.attackSpellName : row.spellName;
  const a = getEnglishSpellName(id, rowName ?? "") || id;
  const b = getEnglishSpellName(spellId, spellName) || spellId;
  return a === b;
}

/**
 * Did the press land on `destUnitId` anyway — a hit of it (`isPressHitRow`)
 * on that unit inside the press's cast window (`missBelongsToCast`)? fact11
 * D10 (16bc5861 1:10 / 3:14 / 4:31): The Hunt's root 370970 met Blessing of
 * Freedom IMMUNE, its impact 370966 and DoT 370969 landed in the same
 * millisecond — three `[IMMUNE — Blessing of Freedom was up]` read as the
 * whole cooldown refused.
 */
export function pressLandedOn(
  rows: readonly IPressHitRow[],
  spellId: string,
  spellName: string,
  sameSpellCastMs: readonly number[],
  castMs: number,
  destUnitId: string,
  /** the refusal row's own ms: a hit counts only in its instant
   * (`PRESS_LANDED_SAME_INSTANT_MS`) */
  refusedAtMs?: number,
): boolean {
  return rows.some(
    (r) =>
      r.destUnitId === destUnitId &&
      // a periodic row is a tick of an application already running, not
      // the new press landing (GH #192: an old Flame Shock's tick in the
      // instant a new one met IMMUNE)
      !r.logLine.event?.startsWith("SPELL_PERIODIC_") &&
      missBelongsToCast(sameSpellCastMs, castMs, r.logLine.timestamp) &&
      (refusedAtMs === undefined ||
        Math.abs(r.logLine.timestamp - refusedAtMs) <=
          PRESS_LANDED_SAME_INSTANT_MS) &&
      isPressHitRow(spellId, spellName, r),
  );
}

/** A hit of the press is the press landing through a refused component only
 * in the refusal's own instant — The Hunt's impact and its root's IMMUNE share
 * a millisecond (fact11 D10). A same-named hit seconds later is a separate
 * trigger landing once the immunity is gone: Arcane Surge 365350 IMMUNE into
 * Ice Block, its 453326 "Arcane Surge" 2.4 s later on the unblocked mage. */
export const PRESS_LANDED_SAME_INSTANT_MS = CAST_MISS_LEAD_MS;

/**
 * Pipeline T281 (audit-1215 17 D1, 0d211b8b r1 1:32): had the very component
 * the IMMUNE row refuses already landed on that unit from this press — a
 * damage or heal row of the refused row's OWN id, on `destUnitId`, from the
 * cast's own millisecond on, logged before the refusal's instant
 * (`PRESS_LANDED_SAME_INSTANT_MS`), inside the cast's window
 * (`missBelongsToCast`)? Then the press landed there, at least in part, and
 * the row is a later pulse of it refused — not the press refused.
 * Merithra's Blessing 1256581 healed its target at 1:33.125, Cyclone landed
 * there at 1:33.189, the next 1256581 pulse logged IMMUNE at 1:33.880, and
 * the line read `[IMMUNE — Cyclone was up]`. It does not say when the
 * immunity began: the first pulses can be logged just after the control's
 * own row (2c8867a8 r4: Cyclone +132 ms, two heals +172 ms, the refusals
 * from +536 ms; 11 of 26 such rows on the 285 12.1.5 files).
 *
 * Narrow on purpose (codex 85-tk-L6-T281-1 / -2):
 *  - the same id, not the press's family: Eviscerate's Shadow part 328082
 *    hit under a Blessing of Protection that was already up and its physical
 *    196819 was refused 139 ms later — one press, two components, one
 *    refused; Judgment's damage 20271 lands and its debuff 197277 is refused;
 *  - no lead before the cast: a row before the cast row is the previous
 *    press's (a Throw Glaive in flight hit 81 ms before the next cast);
 *  - no row an earlier press of the spell can own (its `CAST_MISS_WINDOW_MS`
 *    still open at the row): the same glaive landing just after the next
 *    cast (bf679e40: casts 440 ms apart);
 *  - no SPELL_ABSORBED row and no periodic row: an absorbed tick writes a
 *    SPELL_ABSORBED the log does not mark periodic (Deep Breath).
 */
export function refusedComponentLandedBefore(
  rows: readonly IPressHitRow[],
  refusedSpellId: string,
  sameSpellCastMs: readonly number[],
  castMs: number,
  destUnitId: string,
  refusedAtMs: number,
): boolean {
  return rows.some(
    (r) =>
      r.destUnitId === destUnitId &&
      r.spellId === refusedSpellId &&
      r.logLine.event !== LogEvent.SPELL_ABSORBED &&
      !r.logLine.event?.startsWith("SPELL_PERIODIC_") &&
      r.logLine.timestamp >= castMs &&
      r.logLine.timestamp < refusedAtMs - PRESS_LANDED_SAME_INSTANT_MS &&
      missBelongsToCast(sameSpellCastMs, castMs, r.logLine.timestamp) &&
      // …and no earlier press of the spell can own it: a projectile of the
      // press before, still in flight when this cast went off
      !sameSpellCastMs.some(
        (t) => t < castMs - 5 && r.logLine.timestamp - t <= CAST_MISS_WINDOW_MS,
      ),
  );
}

function pressImmuneMissRowsAll<T extends IPressMissRow>(
  misses: readonly T[],
  spellId: string,
  sameSpellCastMs: readonly number[],
  castMs: number,
  followUp?: IPressFollowUp,
): T[] {
  const ownRows = (id: string, castTimes: readonly number[], atMs: number) => {
    const family = castAndEffectIds(id);
    return misses.filter(
      (m) =>
        m.missType === "IMMUNE" &&
        m.spellId !== undefined &&
        family.has(m.spellId) &&
        m.logLine?.event !== LogEvent.SPELL_PERIODIC_MISSED &&
        missBelongsToCast(castTimes, atMs, m.timestamp),
    );
  };
  const out = ownRows(spellId, sameSpellCastMs, castMs);
  if (!followUp) return out;
  for (const row of pressFollowUpCastRows(
    followUp.casts,
    spellId,
    sameSpellCastMs,
    castMs,
    followUp.destUnitId,
  )) {
    const id = row.spellId!;
    const times = followUp.casts
      .filter(
        (c) =>
          c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS && c.spellId === id,
      )
      .map((c) => c.timestamp);
    for (const m of ownRows(id, times, row.timestamp))
      if (!out.includes(m)) out.push(m);
  }
  return out;
}

/** The fields of a `SPELL_CAST_SUCCESS` row the follow-up reading asks. */
export interface IPressCastRow {
  spellId?: string;
  spellName?: string;
  destUnitId?: string;
  timestamp: number;
  logLine?: { event?: unknown; lineIndex?: number };
}

/** The caster's cast rows and the unit its press was aimed at, for
 * `pressImmuneMissRows`' follow-up rows. */
export interface IPressFollowUp {
  casts: readonly IPressCastRow[];
  destUnitId: string;
}

/**
 * Press id → the ids its own effect triggers as a second `SPELL_CAST_SUCCESS`
 * at the press's target: every DB2 charge effect (SpellEffect Effect 96
 * CHARGE / 149 CHARGE_DEST) with an EffectTriggerSpell — the impact — whose
 * two ends are both observed ids (`observedSpellIdsGenerated.json`):
 *  - The Hunt 370965 → 370966, 1246167 → 1246169 (row 1247652);
 *  - Predator's Wake 1259431 → 1246169 (row 1268534);
 *  - Charge 432113 → Wicked Cleave 432120; Interpose 1244088 → 1244091.
 * The DB2 link is the evidence a row is the press's impact and not a press of
 * its own; a shared English name is not (codex 20-F20-28: Moonfire 8921 and
 * Lunar Inspiration's Moonfire 155625 share the name and no link).
 * Generated from that DB2 query (`genPressTriggeredCasts.ts` →
 * `data/pressTriggeredCastsGenerated.ts`; GH #167.21 — it was a hand copy,
 * and a hand pick had missed 370965, codex 20-F20-33). Why the charge effect
 * is the rule: of the 437 SpellEffect trigger edges between observed ids
 * (12.1.5.70575), read against the 605 files' casts — a triggered id cast by
 * the presser at the press's target within 2.5 s — exactly these are
 * impacts: 370965 → 370966 followed 457 of 477 presses (100 % of 370966's
 * rows), 1259431 → 1246169 118 / 123, 1246167 → 1246169 74 / 74, 1244088 →
 * 1244091 6 / 7; the other followed edges are effect 64 / 6 procs and ticks
 * (Mutilate's off-hand, Throw Glaive's bounce, Odyn's Fury's hits, Divine
 * Hymn). Registered in curatedIdRegistry (a renumbered end drops out of the
 * observed universe, and the rot scan reads the table's ids).
 * Plus the hand edges DB2 cannot give (`PRESS_TRIGGERED_CAST_OVERRIDES`,
 * T475: Charge 100 → 126664, whose charge effect sits on an unlogged
 * script-cast variant) — this map is what every reader and gate imports.
 */
export const PRESS_TRIGGERED_CAST_IDS: ReadonlyMap<string, readonly string[]> =
  (() => {
    const m = new Map<string, readonly string[]>(
      PRESS_TRIGGERED_CAST_IDS_GENERATED,
    );
    for (const [k, v] of PRESS_TRIGGERED_CAST_OVERRIDES)
      m.set(k, [...new Set([...(m.get(k) ?? []), ...v])]);
    return m;
  })();

/**
 * A press whose impact is logged as a SECOND `SPELL_CAST_SUCCESS` of an id
 * its effect triggers (`PRESS_TRIGGERED_CAST_IDS`), at the same target (F20
 * wide residual, 0373256a r1 2:14: The Hunt is pressed as 1246167 and lands
 * as 1246169; the impact's IMMUNE row on a Blessing of Spellwarding paladin
 * was the press's refusal, and the line said nothing). The follow-up rows:
 * the caster's casts of a triggered id, aimed at the press's target, in
 * (cast, cast + `CAST_MISS_WINDOW_MS`], with no other press between the two
 * that could own the row — the press's own id, an id of its English name, or
 * another press that triggers the same id.
 */
export function pressFollowUpCastRows<T extends IPressCastRow>(
  casts: readonly T[],
  spellId: string,
  sameSpellCastMs: readonly number[],
  castMs: number,
  destUnitId: string,
): T[] {
  const triggered = PRESS_TRIGGERED_CAST_IDS.get(spellId);
  if (!triggered) return [];
  const name = getEnglishSpellName(spellId, "");
  const nextOwn = Math.min(
    Infinity,
    ...sameSpellCastMs.filter((t) => t > castMs + 5),
  );
  const success = casts.filter(
    (c) => c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS && !!c.spellId,
  );
  // another press between the two that could own a row of `id`
  const ownerBetween = (id: string, from: number, to: number) =>
    success.some(
      (c) =>
        c.timestamp > from + 5 &&
        c.timestamp < to &&
        !triggered.includes(c.spellId!) &&
        (c.spellId === spellId ||
          (!!name &&
            getEnglishSpellName(c.spellId!, c.spellName ?? "") === name) ||
          !!PRESS_TRIGGERED_CAST_IDS.get(c.spellId!)?.includes(id)),
    );
  // an impact in the press's own millisecond is the press's when it is
  // logged after the press's row (T475, codex 85-tk-L6-T475-1 #2: 2a2e57bf
  // r3 0:06, Charge 100 and its 126664 on consecutive rows of one ms; The
  // Hunt's 370965 → 370966 in one ms 30 | 16 times on 605 | 1215)
  const pressLines = success
    .filter((c) => c.spellId === spellId && c.timestamp === castMs)
    .map((c) => c.logLine?.lineIndex)
    .filter((i): i is number => i !== undefined);
  const pressLine = pressLines.length ? Math.min(...pressLines) : undefined;
  const after = (c: T) =>
    c.timestamp > castMs ||
    (c.timestamp === castMs &&
      pressLine !== undefined &&
      c.logLine?.lineIndex !== undefined &&
      c.logLine.lineIndex > pressLine);
  return success.filter(
    (c) =>
      triggered.includes(c.spellId!) &&
      c.destUnitId === destUnitId &&
      after(c) &&
      c.timestamp <= castMs + CAST_MISS_WINDOW_MS &&
      c.timestamp < nextOwn &&
      !ownerBetween(c.spellId!, castMs, c.timestamp),
  );
}

/** Was this press refused as IMMUNE on `destId` (`pressImmuneMissRows` with
 * a miss on that unit)? */
export function pressRefusedImmuneOn(
  misses: readonly IPressMissRow[] | undefined,
  spellId: string,
  sameSpellCastMs: readonly number[],
  castMs: number,
  destId: string,
  /** the caster's cast rows: a follow-up impact row's IMMUNE counts
   * (`pressFollowUpCastRows`) */
  casts?: readonly IPressCastRow[],
  /** the caster's damage and heal rows (`pressImmuneMissRows`' `landed`) */
  landed?: readonly IPressHitRow[],
  /** the caster's aura applications (`pressImmuneMissRows`' `applied`) */
  applied?: readonly IPressAuraRow[],
): boolean {
  return pressImmuneMissRows(
    misses,
    spellId,
    sameSpellCastMs,
    castMs,
    casts ? { casts, destUnitId: destId } : undefined,
    landed,
    applied,
  ).some((m) => m.destUnitId === destId);
}

/**
 * The miss types, other than IMMUNE, that say a control did not land on the
 * unit, with the word the cast-line tag prints (2026-09-25). Season sample
 * (1 file in 60): MISS 397, REFLECT 60, PARRY / DODGE 17 against IMMUNE
 * 1,866; after one of them the caster's CC aura appeared on that target
 * within 0.5 s 0 / 474 times. ABSORB is not here on purpose: it reports the
 * control's damage part, and the aura followed it 957 / 1,072 times (89 %).
 */
export const CC_MISS_TAG_WORD: Readonly<Record<string, string>> = {
  MISS: "MISSED",
  REFLECT: "REFLECTED by",
  PARRY: "PARRIED by",
  DODGE: "DODGED by",
  EVADE: "EVADED by",
  DEFLECT: "DEFLECTED by",
};

/** Every miss type that establishes a failed control: IMMUNE and the types
 * of `CC_MISS_TAG_WORD`. */
export const CONTROL_FAILED_MISS_TYPES: ReadonlySet<string> = new Set([
  "IMMUNE",
  ...Object.keys(CC_MISS_TAG_WORD),
]);

/** A control: the official hard-CC set or a root ("控制要写"). */
export function isControlSpell(spellId: string): boolean {
  // a kick's own part is none (T448; codex 85-tk-L2-T448-1 #7: Axe Toss's
  // 347008 grounded or reflected read as a control)
  if (missRowIsKickPart(spellId)) return false;
  // a press's control under its effect aura's id counts (fact2 C10:
  // `isControlCast`, the one cast→control reading)
  return isControlCast(spellId) || castControlsIn(spellId, ROOT_SPELL_IDS);
}

/** A REFLECT row this reflect reader counts: not one whose target is its own
 * caster. 4eea3cc5 r1 1:11: two warlocks with Nether Ward up; the log wrote
 * `SPELL_MISSED Cybermooke→Cybermooke 445474 REFLECT` in the same ms as the
 * enemy's real reflect of that Wither, the self row's chain took the return
 * and the prompt read "6(DWarlock)'s Wither reflected by 6(DWarlock) (came
 * back for 166k)" while the real 172k reflect printed nothing (F20 wide
 * residual, 4 facts). A unit cannot reflect its own spell at itself; the
 * row is the copy's bounce, not a reflect of a spell it aimed. */
export function isCountedReflectRow(m: {
  missType?: string;
  spellId?: string;
  srcUnitId?: string;
  destUnitId?: string;
}): boolean {
  return (
    m.missType === "REFLECT" &&
    !!m.spellId &&
    !(m.srcUnitId && m.srcUnitId === m.destUnitId)
  );
}

/** A REFLECT row whose `[REFLECTED]` line always prints: a counted reflect
 * (`isCountedReflectRow`) of a control — the line's own door
 * (`reflectedSpells`: a control always, any other spell only when enough
 * damage came back). Pipeline T120: such a row needs no `[CC AVOIDED?]`
 * line; a reflected silence (not a control here) keeps its own (codex
 * 85-tk-L-T120-2 #1). */
export function reflectRowStatedAsControl(m: {
  missType?: string;
  spellId?: string;
  srcUnitId?: string;
  destUnitId?: string;
}): boolean {
  return isCountedReflectRow(m) && isControlSpell(m.spellId!);
}
