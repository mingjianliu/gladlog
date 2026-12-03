/**
 * What a unit's own non-wall defensive DOES — the label its `[ENEMY DEF]`
 * line prints (user ruling 2026-10-11: "each spell's label says what the
 * spell does — an absorb, a self-heal, a damage reduction, a freedom /
 * movement effect, a spell reflect, an avoidance — never a purpose").
 *
 * The family is `enemyDefensives.SELF_SAVE_IDS`: the presses that used to
 * print `(self-save)`. That word states why the button was pressed, and the
 * log does not show it — on the 605-file capture (`cap605-n9`, 3,520
 * contexts) the unit stood at ≥ 95 % HP at the press on 160 of 292 Spirit
 * Walk lines, 260 of 729 Master's Call, 287 of 862 Nether Ward, 313 of 1,022
 * Alter Time, 424 of 1,543 Dark Pact.
 *
 * ONE function, official data first — in this order, the first that applies:
 *
 * | kind | source | label |
 * |---|---|---|
 * | `reduction` | `talentMitigationGenerated.json`, when the reduction sits on the cast's own aura (no member is a `MITIGATION_TABLE` row — a wall renders from its aura, with the caster's talents). One member: Roar of Sacrifice, evidence at `ownAuraReductionPct` | `(N%, Ts)` — the wall line's form, with its own legend entry (`selfReductionLegend`) |
 * | `absorb` | `abilityProfile.absorbs` (DB2 aura 69) | `(absorb Nk, Ts)` — Feign Death's form |
 * | `heal` | `abilityProfile.healsSelf` / `healsOthers` (DB2 Effect 10 / 136, aura 8 / 20); `+ heal absorb` from `HEAL_ABSORB_SELF_SAVE_IDS` | `(heal)` |
 * | `healing received` | `abilityProfile.healingReceivedPct` (DB2 aura 118 / 259) | `(+N% healing received)` |
 * | `mechanic immunity` | `immunityMechanics` (DB2 aura 77) of the cast or of an aura the log shows it applying (`effectAurasOfCast`) | `(root / snare immunity)` |
 * | `control removal` | the same, for a press in `MECHANIC_IMMUNITY_REMOVAL_ONLY_IDS` (Master's Call: the corpus does not bear out the immunity; user ruling 2026-10-27) | `(removes roots / snares)` |
 * | `movement speed` | `abilityProfile.moveSpeedPct` (DB2 aura 31) | `(+N% movement speed)` |
 * | `dodge` / `spell reflect` / `rewind` | `ENEMY_SELF_DEFENSIVE_HAND_MECHANISMS` — the three the profile has no dimension for, DB2 rows quoted there | the word |
 * | `redirect` / `area` | `ENEMY_REDIRECT_SAVE_IDS` / `ENEMY_AREA_SAVE_IDS` (signed sets) | the word |
 *
 * A label is the ability's; the figures beside it are the log's and are
 * added by the renderer where the log has them (`enemyDefensiveEvents`: what
 * a shield absorbed and how long the caster's own aura was up). No figure is
 * estimated, and no purpose is stated.
 *
 * The writer (`selfDefensiveLabelWords`) and the gate's reader
 * (`statesSelfDefensiveLabel`, `checkEnemyDefSaveEffect`) live here together.
 */
import { abilityProfile } from "../data/abilityProfile";
import { effectAurasOfCast } from "../data/castEffectAuras";
import {
  ENEMY_AREA_SAVE_IDS,
  ENEMY_REDIRECT_SAVE_IDS,
  ENEMY_SELF_DEFENSIVE_HAND_MECHANISMS,
  type EnemySelfDefensiveHandMechanism,
  INVISIBLE_FACT_LINE_IDS,
  MECHANIC_IMMUNITY_REMOVAL_ONLY_IDS,
} from "../data/spellIdLists";
import { immunityMechanics } from "../data/spellSchools";
import talentMitigationGenerated from "../data/talentMitigationGenerated.json";
import { HEAL_ABSORB_SELF_SAVE_IDS } from "./healAbsorbSave";
import { AURA_STILL_UP_AT_ROUND_END } from "./roundEnd";

export type SelfDefensiveMechanism =
  /** an official percentage of damage reduction on the unit that carries it
   * — a press outside `MITIGATION_TABLE`, so no wall for any predicate */
  | { kind: "reduction"; pct: number }
  /** an absorb shield */
  | { kind: "absorb" }
  /** a heal of the caster; `healAbsorb` = it also puts a heal absorb on them */
  | { kind: "heal"; healAbsorb: boolean }
  /** more healing received, by an official percentage */
  | { kind: "healing received"; pct: number; periodicOnly: boolean }
  /** immunity to the named control mechanics while it is up */
  | {
      kind: "mechanic immunity";
      mechanics: readonly string[];
      /** its label goes on to how long the log shows it up — Aura Mastery
       * under Concentration Aura (`auraMasteryBranch`, ruling R53): the
       * immunity is the press's whole effect, and its aura is logged */
      timed?: true;
    }
  /** the named controls removed at the press, no immunity claimed
   * (`MECHANIC_IMMUNITY_REMOVAL_ONLY_IDS`) */
  | { kind: "control removal"; mechanics: readonly string[] }
  /** more movement speed, by an official percentage */
  | { kind: "movement speed"; pct: number }
  | {
      kind: EnemySelfDefensiveHandMechanism;
      /** a dodge that, on this unit, also takes a percentage off ALL damage
       * — Evasion for an Elusiveness holder (`MITIGATION_TABLE`'s
       * talent-whole row, priced per unit; ruling R52 (b), pipeline T214) */
      allDamagePct?: number;
    }
  /** a grip / a damage redirect (rulings A20 + U3) */
  | { kind: "redirect" }
  /** the unit went unseen — Greater Invisibility (`INVISIBLE_FACT_LINE_IDS`,
   * user rulings R58 / R61): no reduction, no immunity, counted by no wall
   * or immunity reader */
  | { kind: "invisible" }
  /** an area save anchored on its cast (ruling A15) */
  | { kind: "area" };

/**
 * DB2 `SpellMechanic` ids a label can name (aura 77's `MiscValue_0`). A
 * mechanic outside this map is not named — Lichborne's 23 (turned, an
 * NPC-only state), Spirit Walk's 13 — so a label lists only what it can say.
 */
const MECHANIC_NAMES: Readonly<Record<number, string>> = {
  1: "charm",
  5: "fear",
  7: "root",
  10: "sleep",
  11: "snare",
  12: "stun",
};

/**
 * The official percentage a cast's OWN aura takes off its carrier's damage:
 * the generated tooltip table's row for the cast, when the reduction sits on
 * the cast id itself (`auraSpellId`). A row that points at another aura (a
 * talent's, a proc's) is not the press's.
 *
 * One `SELF_SAVE_IDS` member has such a row — Roar of Sacrifice 53480 — and
 * its label prints the number on the Game-Behaviour Rule's three legs (user
 * 2026-10-11: print it if a corpus split supports it; `(redirect)` had
 * replaced an unevidenced `(25%, Ts)` the same day):
 *  (a) DB2 12.1.5.70391, SpellEffect 46148 of 53480: aura 87
 *      (MOD_DAMAGE_PERCENT_TAKEN), −15 × PvpMultiplier 1.66666 = −25;
 *  (b) it is the cast's own aura on its target, MiscValue 127 — every
 *      school, no class mask or label in between — and the log shows aura
 *      53480 on the carrier (354 applications for 350 casts);
 *  (c) corpus split, 605 new-season files (fix-FT/scripts/roar_split.ts →
 *      roar-split-605.txt; 124 files with the spell, 233 observed auras on
 *      the hunter itself): non-crit hits on the carrier, (amount + absorbed +
 *      blocked) / baseAmount, with no `MITIGATION_TABLE` wall or other
 *      listed defensive up. Same attacker and spell, last hit before against
 *      first hit after the aura's edge: APPLIED 717 pairs, median 0.750, IQR
 *      0.748–0.781; REMOVED 596 pairs, median 0.750, IQR 0.745–0.751; the 16
 *      pairs with no other buff edge between the two hits 0.750–0.751 (p10–
 *      p90). Same attacker and spell over the round: 1,112 groups, median
 *      0.750, IQR 0.735–0.788. Against the carrier's own median with nothing
 *      up: 6,741 hits, median 0.750 (physical 0.750, magic 0.750), IQR
 *      0.713–0.804; one median per carrier-round, 135: 0.750, IQR 0.728–0.766.
 *      On an ally (115 auras): edge pairs 418 / 389, median 0.750 / 0.750;
 *      groups 628, median 0.751; hits 3,896, median 0.763. The same three
 *      estimates return the table's walls in the same files (Ironbark 0.800,
 *      Defensive Stance 0.850, Astral Shift 0.600, Dispersion 0.250) and 1.000
 *      for the two rows known not to reduce (Greater Invisibility's FLAG,
 *      Time Dilation's deferral);
 *  (d) 1 − 0.25 = 0.750; tolerance ±0.02 on a median (the PvE 15 % would
 *      read 0.850, a 20 % / 30 % wall 0.800 / 0.700) — every median above is
 *      inside it, the widest the ally hit pool's 0.763.
 * Found beside it, not printed: crits on the carrier do not stop (direct
 * hits 14.3 % crit with the aura up, 13.9 % with it down, same carrier-
 * rounds), and the pet half is spell 67481 — a SPELL_DAMAGE on the hunter's
 * pet, logged with the CARRIER as its source, equal (±1) to half of a hit the
 * carrier just took on 6,824 of 7,154 rows (DB2 row 46149, dummy 50); 57 of
 * the 233 auras have no such row.
 * It stays a signed redirect (`ENEMY_REDIRECT_SAVE_IDS`, rulings A20 + U3)
 * and enters no table that prices or gates on mitigation.
 */
function ownAuraReductionPct(spellId: string): number | undefined {
  const row = (
    talentMitigationGenerated as {
      entries: Record<string, { pct: number; auraSpellId: string }>;
    }
  ).entries[spellId];
  return row && row.auraSpellId === spellId && row.pct > 0
    ? row.pct
    : undefined;
}

/** What `spellId` does, for a unit that pressed it on itself — or undefined
 * when no source classifies it (`test/selfDefensiveMechanism.test.ts` fails
 * for a live `SELF_SAVE_IDS` member without one). */
export function selfDefensiveMechanism(
  spellId: string,
): SelfDefensiveMechanism | undefined {
  const pct = ownAuraReductionPct(spellId);
  if (pct !== undefined) return { kind: "reduction", pct };
  const profile = abilityProfile(spellId);
  if (profile.absorbs) return { kind: "absorb" };
  if (profile.healsSelf || profile.healsOthers)
    return { kind: "heal", healAbsorb: HEAL_ABSORB_SELF_SAVE_IDS.has(spellId) };
  if (profile.healingReceivedPct !== undefined)
    return {
      kind: "healing received",
      pct: profile.healingReceivedPct,
      periodicOnly: profile.healingReceivedPeriodicOnly,
    };
  // the cast's own aura, or the aura the log shows the cast applying
  // (Master's Call 272682 → 54216 / 62305, 1241871 → 1224810)
  const mechanics = [
    ...new Set(
      [spellId, ...effectAurasOfCast(spellId)].flatMap(
        (id) => immunityMechanics(id) ?? [],
      ),
    ),
  ]
    .sort((a, b) => a - b)
    .flatMap((m) => MECHANIC_NAMES[m] ?? []);
  if (mechanics.length > 0)
    return MECHANIC_IMMUNITY_REMOVAL_ONLY_IDS.has(spellId)
      ? { kind: "control removal", mechanics }
      : { kind: "mechanic immunity", mechanics };
  if (profile.moveSpeedPct !== undefined)
    return { kind: "movement speed", pct: profile.moveSpeedPct };
  const hand = ENEMY_SELF_DEFENSIVE_HAND_MECHANISMS[spellId];
  if (hand) return { kind: hand };
  if (ENEMY_REDIRECT_SAVE_IDS.has(spellId)) return { kind: "redirect" };
  if (ENEMY_AREA_SAVE_IDS.has(spellId)) return { kind: "area" };
  return undefined;
}

/**
 * Whether a grip / redirect save (`ENEMY_REDIRECT_SAVE_IDS`) its caster cast
 * on itself (or on no one) saves the caster: only when what it does on its
 * caster (`selfDefensiveMechanism`) takes damage off or puts health back —
 * a reduction, an absorb, a heal. A redirect on oneself redirects nothing.
 * Roar of Sacrifice (its own 25 % reduction) does; Master's Call (root /
 * snare removal, 1224810's 4 s) does not — pipeline T109 (fact13 D1, ruling
 * R43, 2026-11-14: "拿掉"): cd-hoarded `crisisUnitSaved` listed a hunter's
 * self-cast Master's Call beside Feign Death and Survival of the Fittest.
 * The press line keeps its "(removes roots / snares)" label.
 */
export function redirectSavesItsCaster(spellId: string): boolean {
  if (!ENEMY_REDIRECT_SAVE_IDS.has(spellId)) return false;
  const kind = selfDefensiveMechanism(spellId)?.kind;
  return kind === "reduction" || kind === "absorb" || kind === "heal";
}

/**
 * Pipeline T182 (user ruling A6, 2026-11-17, extending R43): a grip /
 * redirect save its caster cast on itself (or on no one) that does not save
 * it (`redirectSavesItsCaster` — Master's Call's root / snare freedom) is
 * no answer anywhere: not cd-hoarded's `spent` (`ownerRedirectSaves`), not a
 * slow-defensive-response answer or a `[BURST ANSWERED]` credit
 * (`BURST_EXTRA_ANSWER_IDS`), not a kill attempt's `popped X` (the
 * `SELF_SAVE_IDS` reader `selfSaveCasts` feeds). One reading for the three.
 * The press lines (`[YOU]` / `[TEAM]` / `[ENEMY DEF]`, "(removes roots /
 * snares)") stay; the same press on an ALLY is untouched.
 */
export function selfCastRedirectIsNoSave(
  spellId: string,
  casterId: string,
  destUnitId: string | null | undefined,
): boolean {
  if (!ENEMY_REDIRECT_SAVE_IDS.has(spellId) || redirectSavesItsCaster(spellId))
    return false;
  return !destUnitId || /^0+$/.test(destUnitId) || destUnitId === casterId;
}

/**
 * The words a mechanism's label opens with — the whole label for every kind
 * but two: an `absorb` goes on to what the shield absorbed and how long it
 * was up (`enemySaveEffectNote`), a `reduction` to how long its aura was.
 */
export function selfDefensiveLabelWords(m: SelfDefensiveMechanism): string {
  switch (m.kind) {
    case "reduction":
      return `${m.pct}%`;
    case "heal":
      return m.healAbsorb ? "heal + heal absorb" : "heal";
    case "healing received":
      return `+${m.pct}% ${m.periodicOnly ? "periodic " : ""}healing received`;
    case "mechanic immunity":
      return `${m.mechanics.join(" / ")} immunity`;
    case "control removal":
      return `removes ${m.mechanics.map((x) => `${x}s`).join(" / ")}`;
    case "movement speed":
      return `+${m.pct}% movement speed`;
    default:
      return "allDamagePct" in m && m.allDamagePct !== undefined
        ? `${m.kind}, ${m.allDamagePct}% all damage`
        : m.kind;
  }
}

/** The `[ENEMY DEF]` note of a stealth-kind immunity an aimed hit ended
 * (`IEnemyDefensiveEvent.endedByHit`). */
export const ENEMY_DEF_ENDED_BY_HIT = "ended by a hit";
/** The end clause, or its tail, when a dispel of the spell is logged at the
 * aura's end but the log does not say which copy it took (`takeUnclear`). */
export const ENEMY_DEF_DISPEL_UNCLEAR =
  "a dispel of this spell is logged at that moment, not which copy it took";

/**
 * Pipeline T480 (GH #258 A7): the early-end clause an `[ENEMY DEF]` line
 * carries when the aura came off before its length or was still up at the
 * round's end (`— dispelled by …`, `— removed early`, `— still up when the
 * round ended` …) — after the label's words on a kind whose label prints no
 * length (spell reflect, a proc note, a control removal), after the length
 * on the others; a taker's roster label (`2(RShaman)'s Greater Purge`) is
 * the one parenthesis inside it. One source for the gate's readers of the
 * parenthesis (`enemySaveEffectOfNote`, `statesSelfDefensiveLabel`).
 */
export const ENEMY_DEF_EARLY_CLAUSE_RE_SRC = (() => {
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const unclear = esc(ENEMY_DEF_DISPEL_UNCLEAR);
  // exactly the forms `enemyDef.ts`' `earlyNote` writes — any other text
  // after ` — ` is no clause (a wrong label such as `(spell reflect — 60%)`
  // must still fail the readers)
  // …the unclear-dispel tail only where `earlyNote` writes it: after a
  // death or a shield eaten through (codex 85-tk-L6-T480-1b #3)
  return String.raw` — (?:(?:dispelled|stolen) by (?:[^()]|\([^()]*\))+?|(?:its target died|ended at death|used up(?:, absorbed \d+k)?)(?:; ${unclear})?|removed early|${esc(AURA_STILL_UP_AT_ROUND_END)}|${esc(ENEMY_DEF_ENDED_BY_HIT)}|${unclear})`;
})();

const EARLY_CLAUSE_THEN_CLOSE_RE = new RegExp(
  String.raw`^${ENEMY_DEF_EARLY_CLAUSE_RE_SRC}\)`,
);

/** The kinds whose label carries figures from the log after its words. */
function carriesFigures(m: SelfDefensiveMechanism): boolean {
  return (
    m.kind === "absorb" ||
    m.kind === "reduction" ||
    m.kind === "invisible" ||
    (m.kind === "mechanic immunity" && m.timed === true)
  );
}

export { INVISIBLE_FACT_LINE_IDS };
/** The mechanism of an `INVISIBLE_FACT_LINE_IDS` press. */
export const INVISIBLE_MECHANISM: SelfDefensiveMechanism = {
  kind: "invisible",
};
/** A rendered line carries the `(invisible, …)` label. */
export const INVISIBLE_LABEL_RE = / \(invisible, /;
/** The legend sentence of that label (R61's text), printed only when a line
 * carries it. */
export const INVISIBLE_LEGEND =
  "`(invisible, …)` = the unit went unseen; NOT one of the walls and no immunity; kill windows and KILL ATTEMPTS do not count it; `ended at once` = the log took the invisibility off the same instant it went up;";
/** The length slot of an invisibility whose aura the log removes in the
 * instant it applies it (user ruling R64, 2026-11-18: 5 presses on the 605
 * files, each applied and removed in one millisecond, printed `0.0s`). */
export const INVISIBLE_ENDED_AT_ONCE = "ended at once";
/** The length slot of an `(invisible, …)` label from the length the line
 * would print (`N.Ns`): a length that prints `0.0s` is `ended at once`, so no
 * line states a zero length (R64). One predicate with the gate, which re-reads
 * the rendered text: the rendering grid, not the raw milliseconds. */
export function invisibleLengthWords(renderedLength: string): string {
  return renderedLength === "0.0s" ? INVISIBLE_ENDED_AT_ONCE : renderedLength;
}
/**
 * Does a rendered `[ENEMY DEF]` parenthesis — the text that follows the
 * ability's name, from its `(` — state this mechanism? The gate's reader of
 * what the renderer wrote with `selfDefensiveLabelWords`: the words, then
 * the parenthesis closes — or, for an absorb / a reduction, the log's
 * figures follow (` 64k`, `, 2.0s …`).
 */
export function statesSelfDefensiveLabel(
  parenthesis: string,
  m: SelfDefensiveMechanism,
): boolean {
  const open = `(${selfDefensiveLabelWords(m)}`;
  if (!parenthesis.startsWith(open)) return false;
  const rest = parenthesis.slice(open.length);
  if (rest.startsWith(")")) return true;
  // the early-end clause, on any kind (T480: Nether Ward `(spell reflect —
  // dispelled by …)`)
  if (EARLY_CLAUSE_THEN_CLOSE_RE.test(rest)) return true;
  // a dodge that also takes a percentage off all damage on its unit (the
  // text does not carry the unit's talents: either form is the dodge's)
  if (m.kind === "dodge") return DODGE_ALL_DAMAGE_REST_RE.test(rest);
  if (!carriesFigures(m)) return false;
  return m.kind === "absorb"
    ? /^(?: (?:\d+|<1)k)?(?:, |\))/.test(rest)
    : rest.startsWith(", ");
}

/** The label a line must NOT carry any more: a purpose, not a mechanism. */
export const SELF_SAVE_PURPOSE_LABEL = "(self-save)";

/**
 * The legend entry for a pressed self defensive whose label is a percentage
 * (`reduction`) — by the name its line prints. The line has a wall's form,
 * `X (N%, Ts)`, and the general legend reads that form as a wall's; this
 * entry says what differs, and nothing else in the prompt changes with it:
 * the press is in no mitigation table, so `defenseless` spans, PRIME and the
 * kill-attempt order treat it as before — KILL ATTEMPTS still names it in the
 * slot of the target's own other defensives (`attributeFailure`: after a
 * wall and an external), which is the one place a reader would otherwise
 * take `popped X` + a percentage for "a wall".
 * Worded for the one member that has it, Roar of Sacrifice (the pet half is
 * the log's spell 67481, see `ownAuraReductionPct`); the family's labels are
 * pinned by id in `test/selfDefensiveMechanism.test.ts`, so a second member
 * cannot take this sentence unseen.
 */
export function selfReductionLegend(spellName: string): string {
  return `\`${spellName} (N%, Ts)\` = NOT one of the walls — a damage redirect the unit pressed on itself: it takes N% less damage while the aura is up (official figure, OBSERVED duration) and its pet, when one is out, is damaged in turn. KILL ATTEMPTS names it among the target's own other defensives, after a wall and an external;`;
}

/** Does this `[ENEMY DEF]` line print `spellName` as a unit's own press with
 * a percentage label — `…: Roar of Sacrifice (25%…`, never the external form
 * `Roar of Sacrifice → unit`? */
export function carriesSelfReductionLabel(
  enemyDefLine: string,
  spellName: string,
): boolean {
  const at = enemyDefLine.indexOf(`: ${spellName} (`);
  return (
    at >= 0 && /^\d+%[,)]/.test(enemyDefLine.slice(at + spellName.length + 4))
  );
}

/**
 * What the `[ENEMY DEF]` legend says of each label this module writes — one
 * entry per label form, emitted only when a line carries it. `(absorb …)`
 * and `(area)` are the legend's own existing lines; a percentage on a
 * pressed self defensive has `selfReductionLegend`. The legend
 * states the mechanism the label names, nothing about when to press it.
 */
const PLAIN_IMMUNITY_LABEL_RE = / \([a-z]+(?: \/ [a-z]+)* immunity\)/;
const PLAIN_IMMUNITY_LEGEND =
  "`(charm / fear / sleep immunity)` (or another list of controls) = the unit cannot be put under those controls while it is up, and one already on it is removed — no damage is reduced;";
/** The timed immunity label — `Aura Mastery (silence / interrupt immunity,
 * 8.0s)`, a press under Concentration Aura (`auraMasteryBranch`, ruling
 * R53) — and its legend sentence, the user's (ruling R56, 2026-11-18; the
 * closing `;` is this list's own separator). The plain entry's key ends at
 * the parenthesis, so its "one already on it is removed" never prints for
 * this label. */
export const TIMED_IMMUNITY_LABEL_RE = / \([a-z]+(?: \/ [a-z]+)* immunity, /;
export const TIMED_IMMUNITY_LEGEND =
  "`(silence / interrupt immunity, Ts)` = immune to silences and interrupts while it is up; it reduces no damage and is not one of the walls;";

/**
 * Pipeline T214 (fact14 D39 / D40, user ruling R52, 2026-11-18). Elusiveness
 * 79008 gives a rogue's Feint a 20 % reduction of non-area damage and its
 * Evasion a 20 % reduction of all damage (`MITIGATION_TABLE` rows 1966 /
 * 5277, `wholeReductionTalentId`; 605 corpus split: holder 0.800, non-holder
 * 1.000 for both).
 *  (a) a holder's Feint prints a FACT line, `Feint (20%, 6.0s)`, that no wall
 *      reader counts — no `defenseless` cut, no `popped Feint`, no `gated`;
 *  (b) a holder's Evasion prints `Evasion (dodge, 20% all damage)`.
 * The names whose `X (N%, Ts)` line is such a fact line, and what the legend
 * says of each form.
 */
export const TALENT_REDUCTION_FACT_LINE_NAMES: readonly string[] = ["Feint"];
const TALENT_REDUCTION_FACT_LINE_RE = new RegExp(
  String.raw`: (?:${TALENT_REDUCTION_FACT_LINE_NAMES.join("|")}) \(\d+%[,)]`,
);
/** Does an `[ENEMY DEF]` line carry a talent-reduction fact label
 * (`: Feint (20%, …)`)? The gate's and the scans' reading of the line. */
export const carriesTalentReductionFactLine = (enemyDefLine: string): boolean =>
  TALENT_REDUCTION_FACT_LINE_RE.test(enemyDefLine);
/** Is the text after such a line's spell name the reduction form
 * (`(N%, …)` / `(N%)`)? */
export const statesTalentReductionFactLabel = (afterName: string): boolean =>
  /^\(\d+%[,)]/.test(afterName);
/** The two legend sentences are the user's (ruling R56, 2026-11-18); the
 * closing `;` is this legend list's own separator. */
export const TALENT_REDUCTION_FACT_LEGEND =
  "`Feint (N%, Ts)` = NOT one of the walls: N% less non-area damage on the unit while it is up; kill windows and KILL ATTEMPTS do not count it;";
// …its early-end clause may follow the figure (T480, codex 85-tk-L6-T480-1
// #2: 05b762f1 r6 2:52 `(dodge, 20% all damage — still up when the round
// ended)`)
const DODGE_ALL_DAMAGE_REST_RE = new RegExp(
  String.raw`^, \d+% all damage(?:${ENEMY_DEF_EARLY_CLAUSE_RE_SRC})?\)`,
);
/** Does an `[ENEMY DEF]` line carry the `(dodge, N% all damage)` label
 * (read without its early-end clause)? */
export const carriesDodgeAllDamageLabel = (enemyDefLine: string): boolean =>
  / \(dodge, \d+% all damage\)/.test(withoutEarlyClause(enemyDefLine));
/** The N of a line's `(dodge, N% all damage)` label; undefined without one. */
export function dodgeAllDamagePctOf(enemyDefLine: string): number | undefined {
  // read without its early-end clause (codex 85-tk-L6-T480-1b #2: 05b762f1
  // r6 2:52 `(dodge, 20% all damage — still up when the round ended)`)
  const m = / \(dodge, (\d+)% all damage\)/.exec(
    withoutEarlyClause(enemyDefLine),
  );
  return m ? Number(m[1]) : undefined;
}
export const DODGE_ALL_DAMAGE_LEGEND =
  "`(dodge, N% all damage)` = a dodge-chance buff that also takes N% off all damage on this unit (its Elusiveness talent) while it is up;";

/** The `(heal Nk)` label of a heal fact press (Impending Victory, GH #225
 * A7) as a regex source — `enemyDefHealLabel`'s forms; one source for its
 * legend's carrier and the prompt-quality gate. */
export const ENEMY_DEF_HEAL_LABEL_RE_SRC = String.raw`heal (?:<1|\d+)k`;
/** User ruling 2026-12-02 (pipeline T443, from T437): the legend sentence
 * of the heal fact line — printed only beside a line that carries it. */
export const HEAL_FACT_LEGEND =
  "`(heal Nk)` = Impending Victory's own heal (overheal left out) — a fact only: KILL ATTEMPTS never names it;";

const LABEL_LEGENDS: ReadonlyArray<{
  carried: { test(line: string): boolean };
  legend: string;
}> = [
  {
    carried: / \(heal\)/,
    legend:
      "`(heal)` = it heals the unit that pressed it, at once or over a few seconds — no damage is reduced;",
  },
  {
    carried: / \(heal \+ heal absorb\)/,
    legend:
      "`(heal + heal absorb)` = a heal, then a debuff that swallows the next healing aimed at the unit;",
  },
  {
    carried: / \(\+\d+% (?:periodic )?healing received\)/,
    legend:
      "`(+N% healing received)` = the unit takes that much more healing while it is up (Guardian Spirit also refuses one killing blow — `| save triggered` says when it did);",
  },
  {
    carried: PLAIN_IMMUNITY_LABEL_RE,
    legend: PLAIN_IMMUNITY_LEGEND,
  },
  {
    carried: TIMED_IMMUNITY_LABEL_RE,
    legend: TIMED_IMMUNITY_LEGEND,
  },
  {
    carried: / \(removes [a-z]+s(?: \/ [a-z]+s)*\)/,
    legend:
      "`(removes roots / snares)` = those controls already on the unit are removed at the press; it does not say the unit stayed free of new ones afterwards — no damage is reduced;",
  },
  {
    carried: / \(\+\d+% movement speed\)/,
    legend: "`(+N% movement speed)` = the unit only moves faster;",
  },
  {
    carried: / \(dodge\)/,
    legend:
      "`(dodge)` = a dodge-chance buff: attacks that can be dodged are dodged while it is up — no other damage is reduced;",
  },
  {
    // ruling R52 (b) + R56, pipeline T214: the plain `(dodge)` entry above
    // says "no other damage is reduced", which is not this unit's Evasion —
    // its key does not match this label, so it never prints for it
    carried: { test: carriesDodgeAllDamageLabel },
    legend: DODGE_ALL_DAMAGE_LEGEND,
  },
  {
    carried: TALENT_REDUCTION_FACT_LINE_RE,
    legend: TALENT_REDUCTION_FACT_LEGEND,
  },
  {
    carried: / \(spell reflect\)/,
    legend:
      "`(spell reflect)` = harmful spells cast at the unit are reflected while it is up;",
  },
  {
    carried: / \(rewind\)/,
    legend:
      "`(rewind)` = pressed again, or when it runs out, the unit goes back to where it stood at this press and returns to the health it had then (up or down);",
  },
  {
    carried: / \(redirect\)/,
    legend: "`(redirect)` = a grip or a damage redirect;",
  },
  { carried: INVISIBLE_LABEL_RE, legend: INVISIBLE_LEGEND },
  {
    carried: new RegExp(String.raw` \(${ENEMY_DEF_HEAL_LABEL_RE_SRC}\)`),
    legend: HEAL_FACT_LEGEND,
  },
];

/** A line with its early-end clauses taken out of their parentheses
 * (`ENEMY_DEF_EARLY_CLAUSE_RE_SRC`): `(rewind — dispelled by …)` carries the
 * `(rewind)` label (T480). The label legends and their gate read lines
 * through it. */
// …closing the parenthesis, or before a wall's `; also on …` (codex
// 85-tk-L6-T480-1: f966f2d1 r2 0:11 `— ended by a hit; also on 6(HPriest)`)
const EARLY_CLAUSE_IN_PARENS_RE = new RegExp(
  String.raw`${ENEMY_DEF_EARLY_CLAUSE_RE_SRC}(?=\)|; also on )`,
  "g",
);
export function withoutEarlyClause(line: string): string {
  return line.replace(EARLY_CLAUSE_IN_PARENS_RE, "");
}

/** The legend entries for the labels these `[ENEMY DEF]` lines carry, in the
 * table's order; empty when none does. `reductionNames` = the printed names
 * of the pressed self defensives whose label is a percentage
 * (`enemyDefensives.selfSaveReductionNames`); each one a line carries gets
 * its `selfReductionLegend`, ahead of the table's entries. */
export function selfDefensiveLabelLegends(
  enemyDefLines: readonly string[],
  reductionNames: readonly string[] = [],
): string[] {
  return [
    ...reductionNames
      .filter((name) =>
        enemyDefLines.some((l) => carriesSelfReductionLabel(l, name)),
      )
      .map(selfReductionLegend),
    ...LABEL_LEGENDS.filter(({ carried }) =>
      enemyDefLines.some((l) => carried.test(withoutEarlyClause(l))),
    ).map(({ legend }) => legend),
  ];
}

/**
 * The label legends a prompt prints with no `[ENEMY DEF]` line carrying
 * their label — the gate's reading of `selfDefensiveLabelLegends`' own rule
 * ("emitted only when a line carries it"). It is what keeps a sentence from
 * standing beside a label it does not describe: the plain `(dodge)` entry
 * ("no other damage is reduced") must not print for a prompt whose only
 * Evasion line is `(dodge, N% all damage)` (pipeline T214).
 */
export function labelLegendsWithoutCarrier(lines: readonly string[]): string[] {
  const defLines = lines.filter((l) => l.includes("[ENEMY DEF]"));
  const printed = new Set(lines.map((l) => l.trim()));
  return LABEL_LEGENDS.filter(
    ({ carried, legend }) =>
      printed.has(legend) &&
      !defLines.some((l) => carried.test(withoutEarlyClause(l))),
  ).map(({ legend }) => legend);
}

/** The two immunity legends among them — the plain list and the timed label
 * (pipeline T213, ruling R56: the plain sentence does not print beside the
 * timed label alone). One carrier rule, `labelLegendsWithoutCarrier`; this
 * names the two entries its timed-immunity gate reports. */
export function immunityLegendsWithoutCarrier(
  lines: readonly string[],
): string[] {
  const immunity: readonly string[] = [
    PLAIN_IMMUNITY_LEGEND,
    TIMED_IMMUNITY_LEGEND,
  ];
  return labelLegendsWithoutCarrier(lines).filter((l) => immunity.includes(l));
}
