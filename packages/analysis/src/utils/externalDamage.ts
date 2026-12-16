/**
 * Damage kept on a target while an ALLY-APPLIED external mitigation is on it
 * — tutorial rule 171 ("swap off a target the moment it receives an external
 * defensive") and the sustained mirror of `burst-into-mitigation`. GH #91,
 * split from #85 by user ruling 2026-09-12 (one local observation, no
 * general primary-target timeline); value gate passed by the user
 * 2026-09-22 ("先通过了看看").
 *
 * This is THE shared predicate for the fact: the timeline's `[ENEMY DEF]`
 * external line carries it as a `| during it:` annotation (the line whose
 * primary fact is the application owns it — the GH #99 item 3 ownership
 * rule), the `burst-into-mitigation` candidate attaches it as a fact when
 * owner, target and this specific application coincide, the eval gate
 * `checkDuringExternalConsistency` re-parses the rendered annotation, and
 * `externalDamageExampleGen.ts` reports with it.
 *
 * Measurement contract (pre-registered on GH #91, codex R1 — change the
 * issue before changing this):
 *   eligible aura   = observed (no inferred endpoint), ally-applied
 *                     (source ≠ target), non-positional. Round 1 (2026-09-12)
 *                     took only all-school percentage entries of
 *                     MITIGATION_TABLE (Pain Suppression, Time Dilation,
 *                     Ironbark on the local library: 400 rounds, 752
 *                     observations). Round 2 (user ruling 2026-09-22
 *                     「开着 做第二轮」, contract amended on the issue first)
 *                     adds school-limited mitigation (Anti-Magic Zone),
 *                     immunities (Blessing of Protection / Spellwarding) and
 *                     the shield Life Cocoon (EXTERNAL_DAMAGE_SHIELD_IDS).
 *                     NO_MITIGATION_IDS transfers / cheat-deaths / HP buffs
 *                     (Guardian Spirit, Blessing of Sacrifice, Rallying Cry,
 *                     Zephyr) and positional walls (Darkness) stay out.
 *   school / immune = for a wall whose mask is not all-school, the ally's
 *                     on-target damage whose school the wall covers is
 *                     reported (`Nk (P%) of it in the wall's school`, from
 *                     each hit's spellSchoolId); the IMMUNE rows of the
 *                     ally and its pets / guardians (T51: the unit its
 *                     damage counts) on the target inside W are reported
 *                     as `N hits immune` and count as seconds in K
 *   qualifying ally = landed a same-target DIRECT hit in the PRE_HIT_S before
 *                     the application (a sampling choice, not a reaction
 *                     standard)
 *   window W        = [apply, remove) — the aura's own logged span (2026-10-21,
 *                     round-3 audit D31: the old render-grid window
 *                     [ceil(apply), floor(remove)) dropped the press second),
 *                     truncated at either combatant's death / round end;
 *                     K / M count the rendered seconds it touches
 *   N = damage on the target inside W · D = damage on all enemy players
 *   inside W · X = 100·N/D (undefined when D = 0) · direct / periodic
 *   reported separately · K/M = 1 s bins with damage / |W| · G = longest
 *   empty gap · legacy damage is NEGATIVE, SPELL_ABSORBED rows POSITIVE and
 *   excluded from N · pets already merged into the owner by mergePetEvents
 *   absorbed (2026-09-22 amendment, recorded on the issue): what the target's
 *   shields ate from this ally inside W — read from the TARGET's victim-keyed
 *   `absorbsIn` (attacker = the ally; the attacker's own damage rows carry only
 *   the health the hit removed — ≈ 0 for a fully absorbed hit — never the
 *   absorbed amount) — is reported SEPARATELY as `(+Ak absorbed)`, and a
 *   second with an absorbed hit counts in K. N is unchanged. Without it a
 *   Feral Druid hitting a shielded Havoc DH under Time Dilation rendered as
 *   `0k on target · damage in 6 of 8 s` (match 83bdf41e), which reads as a
 *   contradiction; the shape recurs under Touch of Karma.
 *   share (fact7 D6 / D29, 2026-10-30, amends the 2026-09-22 note): X asks
 *   where the ally's damage went, so D and X's numerator hold what landed,
 *   what shields ate and what a deferral shield held back. Landed alone
 *   printed 100 % for a paladin with 117k in another enemy's shields
 *   (96fb4d42 0:55, 73 %), and 0 % beside `+70k absorbed` for one whose whole
 *   70k was on the target (163de8f1 1:37). A held-back hit stays in: as for
 *   the per-school reading (`incomingPressureBySchool`), the fact is what was
 *   thrown, and the tick that lands later is self-sourced, so it has no
 *   attacker to be counted under. Signed, so a Fel Armor correction nets out.
 *
 * No accusatory verb anywhere: the line states numbers, the model decides.
 */
import {
  foldsIntoOwner,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { abilityProfile } from "../data/abilityProfile";
import { castKeyOfAura } from "../data/castEffectAuras";
import { MITIGATION_TABLE, NO_MITIGATION_IDS } from "../data/mitigationData";
import { getEnglishSpellName } from "../data/spellEffectData";
import { buildAuraIntervals, type IAuraInterval } from "./auraIntervals";
import {
  hitSchoolId,
  isAttackerSideAbsorb,
  isDeferralAbsorb,
  logSchoolMask,
} from "./incomingPressure";

/** Seconds before the application in which a hit on the target makes an ally
 *  "qualifying". Direct or periodic (user ruling 2026-09-30, A30 / triage
 *  enemy-def F-E14): a DoT ticking on the target is the ally hitting it —
 *  d4634bf1's owner had 5 periodic rows (20k) and 0 direct in the 3 s before
 *  a Pain Suppression, then 117k absorbed inside it, and was left out. */
export const EXTERNAL_DAMAGE_PRE_HIT_S = 3;
/** K/M at or above this = the ally kept hitting through the external ("continues"). */
export const EXTERNAL_DAMAGE_CONTINUES_SHARE = 0.5;
/**
 * A hit counts as "a second with damage" (K) only at or above this effective
 * amount. A fully absorbed hit leaves a damage row of ≈ 0 (the health it
 * removed) in the attacker's damageOut; when the absorb cannot be matched back to the ally
 * (a pet's hit is merged into the owner, but the victim's absorb names the
 * pet as attacker) that residual would otherwise render as `0k on target ·
 * damage in 1 of 8 s`. N still sums every hit.
 */
export const EXTERNAL_DAMAGE_BIN_MIN_HIT = 100;

const DIRECT_EVENTS = new Set<string>([
  LogEvent.SPELL_DAMAGE,
  LogEvent.SWING_DAMAGE,
  // A swing the log wrote only its victim-side line for (parser swingTwins.ts).
  LogEvent.SWING_DAMAGE_LANDED,
  LogEvent.RANGE_DAMAGE,
]);
const PERIODIC_EVENT = LogEvent.SPELL_PERIODIC_DAMAGE as string;
export const ALL_SCHOOLS_MASK = 0x7f;

/**
 * Ally-applied absorb shields the contract admits (round 2). A hand list —
 * registered in `curatedIdRegistry` — because the official table records
 * Life Cocoon under NO_MITIGATION_IDS ("pure absorb, no percentage") and no
 * generated set names external shields; the one member is the only shield in
 * `EXTERNAL_DEF_IDS`.
 */
export const EXTERNAL_DAMAGE_SHIELD_IDS: ReadonlySet<string> = new Set([
  "116849", // Life Cocoon
]);

export type ExternalWallKind = "mitigation" | "immunity" | "shield";

/** Contract eligibility for the aura itself (ally-applied is checked per interval). */
export function eligibleExternalMitigation(
  spellId: string,
): { pct: number; schoolMask: number; kind: ExternalWallKind } | null {
  if (EXTERNAL_DAMAGE_SHIELD_IDS.has(spellId))
    return { pct: 0, schoolMask: ALL_SCHOOLS_MASK, kind: "shield" };
  if (NO_MITIGATION_IDS.has(spellId)) return null;
  const e = MITIGATION_TABLE[spellId];
  if (!e) return null;
  // a talent's whole reduction (Blessing of Sacrifice → Echoing Blessings,
  // GH #126 row 170) is a reduction only on its holder's aura; this reads the
  // id alone, so it stays out as it was
  if (e.wholeReductionTalentId !== undefined) return null;
  if (e.positional) return null;
  if (e.pct >= 100) return { pct: 100, schoolMask: e.schoolMask, kind: "immunity" };
  return { pct: e.pct, schoolMask: e.schoolMask, kind: "mitigation" };
}

export type ExternalDamageKind = "continues" | "stops" | "periodic-only" | "empty";

export interface IExternalDamageObservation {
  allyId: string;
  allyName: string;
  targetId: string;
  targetName: string;
  spellId: string;
  /** English mitigation name. */
  mitName: string;
  mitPct: number;
  wallKind: ExternalWallKind;
  /** The wall's school mask (0x7f = all schools). */
  wallSchoolMask: number;
  /** On-target effective damage whose school the wall covers (equals the
   * on-target total for an all-school wall). */
  inSchool: number;
  /** The damaging IMMUNE rows (`isImmuneHitRow`) of the ally and its pets /
   * guardians on the target inside W. */
  immuneHits: number;
  /** Who applied the external (log source name). */
  srcName: string;
  applyS: number;
  removeS: number;
  /** Window bounds on the render grid: [wFrom, wTo). */
  wFrom: number;
  wTo: number;
  /** |W| in whole seconds. */
  M: number;
  /** 1 s bins inside W with damage on the target. */
  K: number;
  /** Longest run of empty bins. */
  G: number;
  nDirect: number;
  nPeriodic: number;
  /** The ally's damage on ALL enemy players inside W: landed, absorbed and
   * held back by a deferral shield. */
  dAll: number;
  /** SPELL_ABSORBED amounts the ally put on the target inside W (not in N). */
  absorbed: number;
  /** The part a deferral shield (Time Dilation, Stretch Time) only DELAYED —
   * it lands later as the target's own deferred damage, so it is not
   * "absorbed" (`isDeferralAbsorb`, FT-T02b). Not in N or `absorbed`. */
  deferred: number;
  /** 100·(nDirect+nPeriodic+absorbed+deferred)/dAll, null when dAll = 0. */
  X: number | null;
  /** Direct damage on the target in the PRE_HIT_S before the application. */
  preDirect: number;
  /** Periodic damage on the target in the same PRE_HIT_S (F-E14). */
  prePeriodic: number;
  kind: ExternalDamageKind;
}

/**
 * fact9 D15 (409d2e4e r0 0:21): one row of `N hits immune` — an IMMUNE row
 * of a spell that deals damage (DB2 `dealsDamage`). A control the target
 * refused is no hit: Binding Shot's stun 117526 into Icebound Fortitude
 * printed `1 hit immune` on an Ironbark line; nor is a spell's damage-less
 * trigger row (Shadowy Apparition 341263 beside its hit 148859). A melee
 * swing's IMMUNE row always is. Shared with the class check.
 */
export function isImmuneHitRow(m: {
  missType?: string;
  spellId?: string;
  logLine?: { event?: string };
}): boolean {
  if (m.missType !== "IMMUNE") return false;
  // a melee swing is a hit; its SWING_MISSED row carries no spell (spellId
  // "0") — codex 20-F24-14, 409d2e4e r2 1:45: an immune swing into Time
  // Dilation was dropped with the spell filter
  if (m.logLine?.event === LogEvent.SWING_MISSED) return true;
  return !!m.spellId && abilityProfile(m.spellId).dealsDamage;
}

export function classifyExternalDamage(
  o: Pick<
    IExternalDamageObservation,
    "nDirect" | "nPeriodic" | "K" | "M" | "absorbed" | "immuneHits"
  > & { deferred?: number },
): ExternalDamageKind {
  // Round 2: an absorbed, delayed or immune hit is still the ally attacking
  // the target.
  const attacked =
    o.nDirect > 0 ||
    o.absorbed > 0 ||
    (o.deferred ?? 0) > 0 ||
    o.immuneHits > 0;
  if (!attacked && o.nPeriodic === 0) return "empty";
  if (!attacked) return "periodic-only";
  return o.K / Math.max(o.M, 1) >= EXTERNAL_DAMAGE_CONTINUES_SHARE
    ? "continues"
    : "stops";
}

const deathSecondOf = (
  u: ICombatUnit,
  startMs: number,
): number | null => {
  const d = u.deathRecords?.[0]?.timestamp;
  return d ? (d - startMs) / 1000 : null;
};

/**
 * One application (an eligible, observed, ally-applied aura interval on
 * `target`) → one observation per qualifying friendly attacker. Returns []
 * when the interval is not eligible or nobody qualifies.
 */
export function externalDamageForApplication(
  iv: Pick<
    IAuraInterval,
    "spellId" | "spellName" | "srcUnitName" | "fromS" | "toS" | "inferredStart" | "inferredEnd"
  > &
    Partial<Pick<IAuraInterval, "toRow">>,
  target: ICombatUnit,
  friends: readonly ICombatUnit[],
  enemies: readonly ICombatUnit[],
  combat: { startTime: number; endTime: number },
  /** Every unit of the round: an ally's pets / guardians are found here
   * (`foldsIntoOwner`), for the rows parser-compat does not fold into the
   * owner — their misses. */
  units: readonly ICombatUnit[],
): IExternalDamageObservation[] {
  // an external's own aura under another id prices as its cast (fact2 C10:
  // Spirit Link Totem 98008 runs as 325174)
  const mit = eligibleExternalMitigation(
    castKeyOfAura(iv.spellId, (id) => eligibleExternalMitigation(id) !== null) ??
      iv.spellId,
  );
  if (!mit) return [];
  if (iv.inferredStart || iv.inferredEnd) return [];
  if (iv.srcUnitName === target.name) return []; // self-applied → not an external
  const startMs = combat.startTime;
  const endS = (combat.endTime - startMs) / 1000;
  const enemyIds = new Set(enemies.map((e) => e.id));
  const tDeath = deathSecondOf(target, startMs);
  // the aura's own logged span (round-3 audit, 2026-10-21, a call the user
  // left to us: fact3 D31 — the grid window [ceil(apply), floor(remove))
  // dropped the press second, where half of a Pain Suppression's absorbs
  // landed); the seconds it touches are the K / M bins
  const wToTarget = Math.min(iv.toS, endS, tDeath ?? Infinity);
  const wFrom = iv.fromS;
  if (wToTarget <= wFrom) return [];
  const out: IExternalDamageObservation[] = [];
  for (const ally of friends) {
    if (!ally.damageOut) continue;
    const aDeath = deathSecondOf(ally, startMs);
    // Per-ally truncation (the ally's own death); the target-side bound stays.
    const wTo = Math.min(wToTarget, aDeath ?? Infinity);
    if (wTo <= wFrom) continue;
    let preDirect = 0;
    let prePeriodic = 0;
    let nDirect = 0;
    let nPeriodic = 0;
    let dAll = 0;
    let absorbed = 0;
    let sentEatenOnAttacker = 0;
    let deferred = 0;
    let inSchool = 0;
    let immuneHits = 0;
    const bins = new Set<number>();
    // fact9 D2 (03cba5ac 2:01 Time Dilation): a row logged in the closing
    // row's millisecond but before it happened under the aura — the end is
    // the REMOVED row in log order, not its timestamp. Only when the window
    // ends there (not at a death or the round's end), and only when the row
    // IS that end: a builder that clamps `toS` (the combat's end) or a
    // re-press split that shortens it keeps a later row (codex 20-F24-15 #2).
    const closeRow =
      wTo === iv.toS &&
      iv.toRow !== undefined &&
      Math.abs(iv.toRow.ms - (startMs + iv.toS * 1000)) < 0.5
        ? iv.toRow
        : undefined;
    const inWindow = (tS: number, ll: { timestamp: number; lineIndex?: number }) =>
      (tS >= wFrom && tS < wTo) ||
      (closeRow !== undefined &&
        ll.timestamp === closeRow.ms &&
        ll.lineIndex !== undefined &&
        ll.lineIndex < closeRow.lineIndex);
    const binOf = (tS: number) => Math.min(Math.floor(tS), Math.ceil(wTo) - 1);
    // the ally and its pets / guardians — ONE attacker unit for the whole
    // line. parser-compat folds a summon's landed rows into the owner's
    // `damageOut` (`foldsIntoOwner`), not its misses and not the victim-keyed
    // absorbs, so those two read the same units here: the absorbed part
    // (fact5 cxa 8d0ed9e9 0:25: a hunter's pets' 218k absorbed under Pain
    // Suppression dropped beside their landed 134k) and the immune hits
    // (T51, 65d7e61a 2:13: `4 hits immune` for a hunter whose pets logged 14
    // more IMMUNE rows into the Blessing of Protection).
    const summons = units.filter((u) => foldsIntoOwner(u, ally));
    const attackers = new Set<string>([ally.id, ...summons.map((u) => u.id)]);
    for (const d of ally.damageOut) if (d.srcUnitId) attackers.add(d.srcUnitId);
    for (const u of [ally, ...summons]) {
      for (const m of u.missesOut ?? []) {
        if (!isImmuneHitRow(m) || m.destUnitId !== target.id) continue;
        const tS = (m.logLine.timestamp - startMs) / 1000;
        if (!inWindow(tS, m.logLine)) continue;
        immuneHits++;
        bins.add(binOf(tS));
      }
    }
    for (const a of target.absorbsIn ?? []) {
      if (!a.attackerId || !attackers.has(a.attackerId)) continue;
      const tS = (a.logLine.timestamp - startMs) / 1000;
      if (!inWindow(tS, a.logLine)) continue;
      // an absorb that sat on the attacker is not the target's shield
      // (T160): out of `absorbed`, kept for the share — the ally SENT it
      // there (R87)
      if (isAttackerSideAbsorb(a)) {
        sentEatenOnAttacker += a.absorbedAmount;
        continue;
      }
      if (isDeferralAbsorb(a)) deferred += a.absorbedAmount;
      else absorbed += a.absorbedAmount;
      bins.add(binOf(tS));
    }
    // what shields ate or held back on the other enemies, for the share
    let absorbedElsewhere = 0;
    for (const e of enemies) {
      if (e.id === target.id) continue;
      for (const a of e.absorbsIn ?? []) {
        if (!a.attackerId || !attackers.has(a.attackerId)) continue;
        const tS = (a.logLine.timestamp - startMs) / 1000;
        if (inWindow(tS, a.logLine)) absorbedElsewhere += a.absorbedAmount;
      }
    }
    for (const d of ally.damageOut) {
      const ev = d.logLine.event as string;
      if (!enemyIds.has(d.destUnitId)) continue;
      const tS = (d.logLine.timestamp - startMs) / 1000;
      if (ev === LogEvent.SPELL_ABSORBED || d.effectiveAmount >= 0) continue;
      const amt = -d.effectiveAmount;
      const onTarget = d.destUnitId === target.id;
      if (
        onTarget &&
        tS >= iv.fromS - EXTERNAL_DAMAGE_PRE_HIT_S &&
        tS < iv.fromS
      ) {
        if (DIRECT_EVENTS.has(ev)) preDirect += amt;
        else if (ev === PERIODIC_EVENT) prePeriodic += amt;
      }
      if (!inWindow(tS, d.logLine)) continue;
      dAll += amt;
      if (!onTarget) continue;
      if (DIRECT_EVENTS.has(ev)) nDirect += amt;
      else if (ev === PERIODIC_EVENT) nPeriodic += amt;
      else continue;
      if ((logSchoolMask(hitSchoolId(d)) & mit.schoolMask) !== 0)
        inSchool += amt;
      if (amt >= EXTERNAL_DAMAGE_BIN_MIN_HIT) bins.add(binOf(tS));
    }
    if (preDirect + prePeriodic <= 0) continue; // not a qualifying ally
    // the rendered seconds the window touches
    const firstSec = Math.floor(wFrom);
    const lastSec = Math.ceil(wTo) - 1;
    const M = lastSec - firstSec + 1;
    let G = 0;
    let run = 0;
    for (let s = firstSec; s <= lastSec; s++) {
      if (bins.has(s)) run = 0;
      else G = Math.max(G, ++run);
    }
    // a Fel Armor correction nets out inside `deferred`; nothing below zero
    // the share is of what the ally sent: its hits at the target that an
    // aura on the ally itself ate count on both sides of it (R87)
    const dealtOnTarget =
      Math.max(0, nDirect + nPeriodic + absorbed + deferred) +
      sentEatenOnAttacker;
    dAll += absorbed + deferred + absorbedElsewhere + sentEatenOnAttacker;
    const base = {
      allyId: ally.id,
      allyName: ally.name,
      targetId: target.id,
      targetName: target.name,
      spellId: iv.spellId,
      mitName: getEnglishSpellName(iv.spellId, iv.spellName),
      mitPct: mit.pct,
      wallKind: mit.kind,
      wallSchoolMask: mit.schoolMask,
      inSchool,
      immuneHits,
      srcName: iv.srcUnitName,
      applyS: iv.fromS,
      removeS: iv.toS,
      wFrom,
      wTo,
      M,
      K: bins.size,
      G,
      nDirect,
      nPeriodic,
      dAll,
      absorbed,
      deferred,
      X: dAll > 0 ? Math.min(100, (100 * dealtOnTarget) / dAll) : null,
      preDirect,
      prePeriodic,
    };
    out.push({ ...base, kind: classifyExternalDamage(base) });
  }
  return out;
}

/** Every eligible application on `target` this round → all observations. */
export function externalDamageObservations(
  target: ICombatUnit,
  friends: readonly ICombatUnit[],
  enemies: readonly ICombatUnit[],
  combat: { startTime: number; endTime: number },
  units: readonly ICombatUnit[],
): IExternalDamageObservation[] {
  const out: IExternalDamageObservation[] = [];
  for (const iv of buildAuraIntervals(target, combat))
    out.push(
      ...externalDamageForApplication(iv, target, friends, enemies, combat, units),
    );
  return out;
}

const k = (x: number): string => `${Math.round(x / 1000)}k`;
/** `(+Ak absorbed)` when the target's shields ate a material amount;
 * `+Dk deferred` for what a deferral shield only delayed. */
const absorbedTag = (o: IExternalDamageObservation): string => {
  const parts: string[] = [];
  if (o.absorbed >= 500) parts.push(`+${k(o.absorbed)} absorbed`);
  if (o.deferred >= 500) parts.push(`+${k(o.deferred)} deferred`);
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
};
/** `absorbedTag` as the gate reads it back (`DURING_SEG` in
 * promptQualityCheck.ts): the three forms above, or none. FT-T02b added the
 * `deferred` part to the writer and left the gate's own pattern at
 * `(+Ak absorbed)` — 580 unparsable `during it:` segments on the 605-file
 * capture until the pattern moved here, next to what it reads. */
export const DURING_ABSORBED_TAG_RE_SRC = String.raw`(?: \((?:\+\d+k absorbed(?:, \+\d+k deferred)?|\+\d+k deferred)\))?`;
/** Round-2 fields: the in-school share for a school-limited wall, and immune hits. */
const round2Tags = (o: IExternalDamageObservation): string => {
  let s = "";
  if (o.wallKind === "mitigation" && o.wallSchoolMask !== ALL_SCHOOLS_MASK) {
    const onTarget = o.nDirect + o.nPeriodic;
    const pct = onTarget > 0 ? Math.round((100 * o.inSchool) / onTarget) : 0;
    s += ` · ${k(o.inSchool)} (${pct}%) of it in the wall's school`;
  }
  if (o.immuneHits > 0)
    s += ` · ${o.immuneHits} hit${o.immuneHits === 1 ? "" : "s"} immune`;
  return s;
};
const isEmpty = (o: IExternalDamageObservation): boolean =>
  o.dAll <= 0 && o.absorbed <= 0 && o.deferred <= 0 && o.immuneHits === 0;
/** The share field. A unit with nothing dealt has no share (fact7 D29: only
 * immune hits printed `0%`); the gate reads this form back (`DURING_SEG`). */
export const DURING_NO_SHARE = "no enemy-player damage";
const shareField = (o: IExternalDamageObservation, whose: string): string =>
  o.X === null
    ? DURING_NO_SHARE
    : `${Math.round(o.X)}% of ${whose} enemy-player damage`;

export const DURING_ATTACK_ACTIVITY = "attack activity in";
export const DURING_LONGEST_ATTACK_GAP = "longest attack gap";

/**
 * The rendered fact for one observation, appended to the `[ENEMY DEF]`
 * external line as `| during it: …`. Separators inside are ` · ` on purpose:
 * the candidate facts block forbids `, ` inside a value
 * (`checkFactsBlockIntegrity`), and one format serves both places.
 *   `1(AWarrior) 138k on target · 100% of their enemy-player damage · direct 101k / periodic 37k · attack activity in 11 of 11 s · longest attack gap 0 s`
 *   `1(AWarrior) 0k on target · no damage on any enemy player · 0 of 11 s`
 */
export function formatDuringExternal(
  o: IExternalDamageObservation,
  label: (allyName: string) => string,
): string {
  const who = label(o.allyName);
  const onTarget = o.nDirect + o.nPeriodic;
  if (isEmpty(o))
    return `${who} 0k on target · no damage on any enemy player · 0 of ${o.M} s`;
  return `${who} ${k(onTarget)} on target${absorbedTag(o)} · ${shareField(o, "their")} · direct ${k(o.nDirect)} / periodic ${k(o.nPeriodic)}${round2Tags(o)} · ${DURING_ATTACK_ACTIVITY} ${o.K} of ${o.M} s · ${DURING_LONGEST_ATTACK_GAP} ${o.G} s`;
}

/** Same fact from the OWNER's own point of view (the candidate facts block). */
export function formatDuringExternalForOwner(
  o: IExternalDamageObservation,
): string {
  const onTarget = o.nDirect + o.nPeriodic;
  if (isEmpty(o))
    return `0k on target · no damage on any enemy player · 0 of ${o.M} s`;
  return `${k(onTarget)} on target${absorbedTag(o)} · ${shareField(o, "your")} · direct ${k(o.nDirect)} / periodic ${k(o.nPeriodic)}${round2Tags(o)} · ${DURING_ATTACK_ACTIVITY} ${o.K} of ${o.M} s`;
}
