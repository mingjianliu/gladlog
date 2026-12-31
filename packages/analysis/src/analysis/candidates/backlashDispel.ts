/**
 * backlash-dispel / backlash-dispel-window — GH #80, user approval 2026-09-12
 * after the archive cost/benefit model (`backlashDispelOutcomeProbe.ts`,
 * 180k opportunities; numbers quoted in data/backlashDispelPrior.ts).
 *
 * The decision point is a backlash debuff (Unstable Affliction / Vampiric
 * Touch, `DISPEL_PENALTY_SPELLS`) landing on a friendly while a capable
 * friendly dispeller is off cleanse cooldown. Two producers read the points:
 *
 *   backlash-dispel         the OWNER dispelled it in the stratum the corpus
 *                           measured as net-negative and clean:
 *                             UA: ≤ 2 stacks, target ≥ 60 % HP
 *                             VT: target ≥ 80 % HP
 *                           and nothing Critical/High was co-removed by the
 *                           same cast, and the owner was not immune to the
 *                           backlash. (UA at 4+ stacks is an open tradeoff —
 *                           net −150k but the left-on death rate doubles —
 *                           and is never accused; targets < 40 % HP are never
 *                           judged in either direction.)
 *   backlash-dispel-window  the owner COULD have dispelled and did not, in a
 *                           stratum the corpus measured as net-positive:
 *                             "worth":  VT, target 40–60 % HP, ≥ 3 of the
 *                                       caster's DoTs on them (net +65k,
 *                                       death 4.9 % vs 12.0 %)
 *                             "immune": the owner was under a corpus-mined
 *                                       backlash immunity, target ≥ 60 % HP
 *                                       (the CC half of the cost is gone)
 *                           It is an alternative-line suggestion, not a
 *                           mistake claim.
 *
 * Shared predicates (CLAUDE.md): dispel events + backlash landing + the
 * dispeller's 4 s damage window come from `reconstructDispelSummary`
 * (the same object the [DISPEL] context lines render from); cleanse
 * availability replays that summary's `cleanseWasOnCD` rule
 * (`canDefensiveCleanse` × `cleanseRecoveryOf`); the target's HP is
 * `gridHpPct` at the decision instant itself (`t0`'s own ms — CLAUDE.md's
 * fourth signed exception, user ruling 2026-10-22, fact3 D45), every other
 * HP fact at a whole rendered second; incoming CC with DR level is
 * `analyzeOutgoingCCChains` mirrored; hard-CC membership is
 * `HARD_CC_CATEGORIES`. The archive probe imports `backlashDispelDecisionPoints`
 * — never a second implementation.
 */
import {
  backlashImmunityIds,
  type BacklashPriorRef,
  type BacklashWorthRef,
} from "../../data/backlashDispelPrior";
import { getEnglishSpellName } from "../../data/spellEffectData";
import { dropAuraRebroadcasts } from "../../utils/auraIntervals";
import {
  chargeStateAt,
  gridHpPct,
  isHealerSpec,
  playerTalentIdSets,
} from "../../utils/cooldowns";
import {
  canDefensiveCleanse,
  castPricedRemovalBackAtMs,
  cleanseRecoveryOf,
  DISPEL_COOLDOWNS_BY_SPELL,
  DISPEL_PENALTY_SPELLS,
  dispelBacklashAuraId,
  type DispelPriority,
  distinctDispelPressSeconds,
  getDispelType,
  type IDispelEvent,
  isCastPricedRemoval,
  reconstructDispelSummary,
  removalSpellIdsFor,
  reverseMagicIsTheRemoval,
} from "../../utils/dispelAnalysis";
import { isDeliberateDispel } from "../../utils/dispelKind";
import { getDRCategory } from "../../utils/drAnalysis";
import { analyzeOutgoingCCChains } from "../../utils/outgoingCcChains";
import { roundEndMs } from "../../utils/roundEnd";
import {
  backAtMs,
  MAYBE,
  PROVEN,
  type ReturnDate,
  type Say,
  stackOn,
  stackReads,
  STANDING,
} from "../../utils/stackReadiness";
import { accusing } from "../accusedButtons";
import { fmtFactNum as fmt, fmtFactTime } from "../factFormat";
import { type PhrasePart, renderPhraseEn } from "../phraseParts";
import type { AccusedButton, CandidateEvent } from "../types";
import { HARD_CC_CATEGORIES } from "./cooldownTiming";
import { roomFor } from "../../utils/wholeLists";

/** Outcome / benefit window after the decision instant. */
export const BACKLASH_WINDOW_S = 15;
/** The dispel cooldown whose exposure is measured (default cleanse cd). */
export const BACKLASH_CD_WINDOW_S = 8;
/** The dispeller's own before/after window (UA silence length). */
export const BACKLASH_SELF_WINDOW_S = 4;
/** Left-on decision instant = application + this (archive: dispelled median
 * latency 5.4 s — both branches must look at the same lag). */
export const BACKLASH_LEFT_ON_LAG_S = 5;
/** DoTs "on the target" = distinct caster DoT spells ticking in this many
 * seconds before the decision instant. */
export const BACKLASH_DOT_LOOKBACK_S = 5;
/** Accusation strata (archive-measured, see the module header). */
export const BACKLASH_UA_MAX_STACKS = 2;
export const BACKLASH_UA_SAFE_HP_PCT = 60;
export const BACKLASH_VT_SAFE_HP_PCT = 80;
/** "Worth dispelling" window (VT): target HP band and DoT floor. */
export const BACKLASH_WORTH_HP_LO = 40;
export const BACKLASH_WORTH_HP_HI = 60;
export const BACKLASH_WORTH_MIN_DOTS = 3;
/** "Immune window": target HP floor under which nobody is judged. */
export const BACKLASH_IMMUNE_WINDOW_HP_PCT = 60;
export const BACKLASH_DISPEL_CAP = 2;
export const BACKLASH_WINDOW_CAP = 2;
/** Backlash aura pairing on the dispeller (the UA evidence window). */
const BACKLASH_PAIR_MS = 3_000;
/** Same-cast co-removal pairing (one cleanse emits one SPELL_DISPEL per aura). */
const CO_REMOVE_PAIR_S = 0.1;

const UA_ID = "1259790";
const VT_ID = "34914";
/** What the backlash does to the dispeller — the aura the probe found on the
 * dispeller (UA 196364 silence 4 s, VT 87204 Sin and Punishment horror 3 s);
 * the prior table carries the same two values and the gate re-checks them. */
export const BACKLASH_KIND: Readonly<
  Record<string, { kind: "silence" | "horror"; seconds: number }>
> = {
  [UA_ID]: { kind: "silence", seconds: 4 },
  [VT_ID]: { kind: "horror", seconds: 3 },
};

export interface BacklashCcHit {
  targetName: string;
  spellName: string;
  atS: number;
  durationS: number;
  drLevel: string;
  /** F-B1: seconds of the CC during which every capable cleanse was still
   * on cooldown — min(CC end, first cleanse back) − landing. */
  blockedS: number;
  /** with the action stack on: those cleanses, and whether it shows each down */
  cleansesDown?: AccusedButton[];
}

export interface IBacklashDispelPoint {
  spellId: string;
  spellName: string;
  casterId: string;
  targetId: string;
  targetName: string;
  targetHealer: boolean;
  applyS: number;
  auraEndS: number;
  /** ≥ 1 capable friendly dispeller was off cleanse cooldown at application. */
  available: boolean;
  /** ids of the capable dispellers who were off cooldown at application. */
  availableDispellerIds: string[];
  /** with the action stack on: the button each of them had */
  availableButtons?: AccusedButton[];
  dispelled: boolean;
  dispelS: number | null;
  dispellerId: string | null;
  dispellerName: string | null;
  dispellerHealer: boolean | null;
  dispelSpellName: string | null;
  /** The decision instant: the dispel, or application + BACKLASH_LEFT_ON_LAG_S. */
  t0S: number;
  /** Debuff stacks at t0 (1 when no dose event preceded it; VT never stacks). */
  stacks: number;
  coRemoved: Array<{ spellName: string; priority: DispelPriority }>;
  coRemovedCritical: boolean;
  /** `gridHpPct` of the target at t0's own ms — the decision instant, not
   * its second's tick (fourth signed exception, fact3 D45). */
  targetHpPct: number | null;
  /** Dispelled: the backlash aura landed on the dispeller within 3 s. */
  backlashLanded: boolean | null;
  /** Dispelled: buff ids from the corpus immunity set active on the dispeller
   * at t0; left on: the same for the first available dispeller. */
  immuneBuffIds: string[];
  /** The reference dispeller (dispeller when dispelled, else the first
   * available healer/dispeller) and EVERY buff id active on them at t0 — the
   * archive probe mines the immunity set from this; the product only reads
   * `immuneBuffIds`. */
  refDispellerId: string | null;
  refDispellerBuffIds: string[];
  /** Dispelled: damage taken by the dispeller 4 s before / after (summary). */
  dispellerDmgBefore: number | null;
  dispellerDmgAfter: number | null;
  /** Healing output of the dispeller (dispelled) / the reference available
   * dispeller (left on), 4 s before / after t0. */
  healerHealBefore: number;
  healerHealAfter: number;
  /** Distinct caster DoT spells ticking on the target in the 5 s before t0. */
  dotCountPre: number;
  /** All damage from the caster on the target in the 15 s after t0. */
  casterDmgAfter: number;
  /** First dispellable hard CC on ANY friendly inside (t0, t0+8] that no
   * capable dispeller could answer (all on cooldown), or null. */
  cdCcHit: BacklashCcHit | null;
}

interface UnitLike {
  id: string;
  name: string;
  ownerId: string;
  info?: unknown;
  spec: number;
  auraEvents: any[];
  damageIn: any[];
  healOut: any[];
}

function sumAbs(
  events: Array<{ logLine: { timestamp: number }; effectiveAmount: number }>,
  fromMs: number,
  toMs: number,
): number {
  let s = 0;
  for (const e of events) {
    const t = e.logLine.timestamp;
    if (t >= fromMs && t <= toMs) s += Math.abs(e.effectiveAmount);
  }
  return s;
}

/**
 * fact12 D28 (T21, cf63da4a r0 1:43): which removal of a backlash debuff is a
 * decision to dispel it. Only a deliberate dispel — `dispelKind`, the
 * predicate the [MINOR DISPELS] fold and the cleanse-on-cooldown replay
 * already read. A Fortifying Brew's own SPELL_DISPEL (a rider) or a Cleanse
 * the Weak proc removed it as a side effect: no dispel decision, and when it
 * went before the left-on instant (application + BACKLASH_LEFT_ON_LAG_S) no
 * left-on decision either (`"no-decision"`). `undefined`: left on.
 */
export function backlashRemovalDecision<
  T extends Pick<IDispelEvent, "dispelKind" | "timeSeconds">,
>(removals: readonly T[], applyRel: number): T | undefined | "no-decision" {
  const dispel = removals.find((c) => isDeliberateDispel(c.dispelKind));
  if (dispel) return dispel;
  const side = removals.find((c) => !isDeliberateDispel(c.dispelKind));
  if (side && side.timeSeconds < applyRel + BACKLASH_LEFT_ON_LAG_S)
    return "no-decision";
  return undefined;
}

/**
 * Every backlash-debuff opportunity for ONE team perspective. Pure function of
 * the round; the archive probe and the product menu both consume it.
 */
export function backlashDispelDecisionPoints(
  friends: any[],
  enemies: any[],
  combat: { startTime: number; endTime: number; units?: Record<string, any> },
  friendlyPets: any[] = [],
  enemyPets: any[] = [],
): IBacklashDispelPoint[] {
  const out: IBacklashDispelPoint[] = [];
  const friendPlayers = (friends as UnitLike[]).filter((f) => f.info);
  const enemyPlayers = (enemies as UnitLike[]).filter((e) => e.info);
  if (friendPlayers.length === 0 || enemyPlayers.length === 0) return out;
  const startMs = combat.startTime;
  const rel = (ms: number) => (ms - startMs) / 1000;
  const enemyIds = new Set(enemyPlayers.map((e) => e.id));
  let summary;
  try {
    summary = reconstructDispelSummary(
      friendPlayers as never,
      enemyPlayers as never,
      combat,
      friendlyPets as never,
      enemyPets as never,
    );
  } catch {
    return out;
  }
  const cleanses: IDispelEvent[] = summary.allyCleanse;
  const byName = new Map(friendPlayers.map((f) => [f.name, f]));

  let incoming: Array<{
    targetName: string;
    atSeconds: number;
    durationSeconds: number;
    spellId: string;
    spellName: string;
    drLevel: string;
  }> = [];
  try {
    for (const ch of analyzeOutgoingCCChains(
      enemyPlayers as never,
      friendPlayers as never,
      combat as never,
    ))
      for (const app of ch.applications)
        incoming.push({
          targetName: ch.targetName,
          atSeconds: app.atSeconds,
          durationSeconds: app.durationSeconds,
          spellId: app.spellId,
          spellName: app.spellName,
          drLevel: String(app.drInfo.level),
        });
  } catch {
    incoming = [];
  }
  // Reverse Magic is not a cleanse here: ruling R242 credits it in
  // missed-cleanse only, behind its window gate (cooldown, control, 10 yd),
  // which this round-wide reading cannot ask (codex 85-tk-L11-T679-1 #5:
  // 2 | 2 rows lost the "CC landed with the cleanse on cooldown" facts,
  // 1215 905ef1e0 r0 1:34)
  const capableFor = (dtype: string) =>
    friendPlayers.filter(
      (f) =>
        canDefensiveCleanse(f as never, dtype as never) &&
        !reverseMagicIsTheRemoval(f as never, dtype as never, false),
    );
  // F-B2 (triage missed-cleanse): the cleanse-cooldown fact is
  // `cleanseRecoveryOf`'s — per dispeller, with the PvP-talent +4 s on
  // Cleanse (199330) and Purify's second charge (196439) — not the bare
  // table value; charge-aware through the ledger's `chargeStateAt`.
  // Returns when the dispeller's cleanse is back (≤ atRel = ready now).
  // Per removal the dispeller holds for the type, and the soonest of them
  // (codex 85-tk-L13-T631-1 #3, 823dce18 r3: Purify spent 4.1 s before a
  // Vampiric Touch read "no dispeller available" with Mass Dispel never
  // pressed that round): the ordinary cleanses by their dispel events, as
  // before; a cast-priced removal (Mass Dispel, Singe Magic) by its own
  // press rows, whatever it removed (`castPricedRemovalBackAtMs`).
  // `say`: what an unknown counts as (`stackReadiness.ts`).
  // `backs`: the same per button, "" where the dispeller holds none by name.
  const backs = (
    f: UnitLike,
    atRel: number,
    dtype: string,
    say: Say = STANDING,
    date?: ReturnDate,
  ): Array<readonly [spellId: string, backS: number]> => {
    const held = removalSpellIdsFor(f as never, dtype as never);
    const castPriced = held.filter(isCastPricedRemoval);
    const ordinaryHeld = held.length === 0 || castPriced.length < held.length;
    const atMs = combat.startTime + atRel * 1000;
    const castPricedBack = castPriced.map(
      (id) =>
        [
          id,
          (castPricedRemovalBackAtMs(
            f as never,
            id,
            atMs,
            friendlyPets as never,
            undefined,
            say,
            date,
          ) -
            combat.startTime) /
            1000,
        ] as const,
    );
    const bySpell = new Map<string, number[]>();
    for (const c of cleanses) {
      if (c.sourceName !== f.name || c.timeSeconds >= atRel) continue;
      // a cast-priced removal's dispel rows are its press rows' (above)
      if (isCastPricedRemoval(c.dispelSpellId)) continue;
      bySpell.set(c.dispelSpellId, [
        ...(bySpell.get(c.dispelSpellId) ?? []),
        c.timeSeconds,
      ]);
    }
    let back = -Infinity;
    for (const [spellId, times] of bySpell) {
      const { cooldownSeconds, charges } = cleanseRecoveryOf(
        spellId,
        new Set(
          (
            (f.info as { pvpTalents?: unknown[] } | undefined)?.pvpTalents ?? []
          ).map(String),
        ),
        String(f.spec),
        playerTalentIdSets(f as never),
      );
      if (!(cooldownSeconds > 0)) continue;
      const st = chargeStateAt(
        distinctDispelPressSeconds(times),
        cooldownSeconds,
        charges,
        atRel,
      );
      if (st.charges === 0) back = Math.max(back, st.nextRecharge);
    }
    const ordinary = held.filter((id) => !isCastPricedRemoval(id));
    const ordinaryBack = stackReads("cooldown")
      ? ordinary.map(
          (id) =>
            [
              id,
              DISPEL_COOLDOWNS_BY_SPELL.get(id) === 0
                ? -Infinity
                : (backAtMs(
                    combat.startTime + back * 1000,
                    f as never,
                    id,
                    atMs,
                    undefined,
                    say,
                    date,
                  ) -
                    combat.startTime) /
                  1000,
            ] as const,
        )
      : [];
    return [
      ...(ordinaryBack.length
        ? ordinaryBack
        : ordinaryHeld
          ? [["", back] as const]
          : []),
      ...castPricedBack,
    ];
  };
  const readyAt = (
    f: UnitLike,
    atRel: number,
    dtype: string,
    date?: ReturnDate,
  ): number =>
    Math.min(
      ...backs(f, atRel, dtype, undefined, date).map(([, backS]) => backS),
    );
  const offCd = (f: UnitLike, atRel: number, dtype: string): boolean =>
    readyAt(f, atRel, dtype) <= atRel;
  /** The button of a dispeller who had one: the one the action stack shows,
   * where it shows one. */
  const buttonOf = (
    f: UnitLike,
    atRel: number,
    dtype: string,
    targetId: string,
  ): AccusedButton => {
    const inHand = (say: Say) =>
      backs(f, atRel, dtype, say).find(([, backS]) => backS <= atRel)?.[0];
    const shown = inHand(PROVEN);
    const spellId = shown || inHand(STANDING) || "";
    return {
      holderId: f.id,
      spellId,
      name: getEnglishSpellName(spellId),
      targetId,
      atS: atRel,
      proven: !!shown,
    };
  };
  const activeBuffIds = (u: UnitLike, atMs: number): Set<string> => {
    const on = new Map<string, boolean>();
    for (const b of u.auraEvents ?? []) {
      if (b.auraType !== "BUFF" || !b.spellId) continue;
      if (b.timestamp > atMs) break;
      const ev = b.logLine.event;
      if (
        ev === "SPELL_AURA_APPLIED" ||
        ev === "SPELL_AURA_REFRESH" ||
        ev === "SPELL_AURA_APPLIED_DOSE"
      )
        on.set(b.spellId, true);
      else if (ev === "SPELL_AURA_REMOVED") on.set(b.spellId, false);
    }
    return new Set([...on].filter(([, v]) => v).map(([id]) => id));
  };

  // WO3 Part 2 (readers.json fact 2 / 3): the round's end (a Solo Shuffle
  // round ends at its first death) and one aura re-broadcast is one
  // application — `roundEndMs` / `dropAuraRebroadcasts`, the shared readings
  const roundEnd = roundEndMs(combat);
  const usedDispels: Array<{ sourceName: string; timeSeconds: number }> = [];
  const sameDispelCast = (c: { sourceName: string; timeSeconds: number }) =>
    usedDispels.some(
      (u) =>
        u.sourceName === c.sourceName &&
        Math.abs(u.timeSeconds - c.timeSeconds) <= CO_REMOVE_PAIR_S,
    );
  for (const target of friendPlayers) {
    const auras = dropAuraRebroadcasts(target.auraEvents ?? []);
    for (let i = 0; i < auras.length; i++) {
      const a = auras[i];
      if (a.logLine.event !== "SPELL_AURA_APPLIED" || a.auraType !== "DEBUFF")
        continue;
      const sid: string = a.spellId ?? "";
      if (!DISPEL_PENALTY_SPELLS.has(sid)) continue;
      const casterId: string = a.srcUnitId;
      if (!enemyIds.has(casterId)) continue;
      const applyMs: number = a.timestamp;
      if (applyMs >= roundEnd) continue;
      // fact3 D46 (8888b780 r3 0:56): this caster's application — two
      // warlocks' Unstable Afflictions on one target are two auras, and the
      // second one's APPLIED is no end of the first
      const removed = auras
        .slice(i + 1)
        .find(
          (b: any) =>
            b.spellId === sid &&
            b.srcUnitId === casterId &&
            (b.logLine.event === "SPELL_AURA_REMOVED" ||
              b.logLine.event === "SPELL_AURA_APPLIED"),
        );
      const endMs: number = Math.min(
        removed ? removed.timestamp : combat.endTime,
        roundEnd,
      );
      const applyRel = rel(applyMs);
      const dtype = getDispelType(sid);
      if (!dtype) continue;
      const capable = capableFor(dtype);
      if (capable.length === 0) continue;
      const available = capable.filter((f) => offCd(f, applyRel, dtype));

      const removals = cleanses.filter(
        (c) =>
          c.targetName === target.name &&
          c.removedSpellId === sid &&
          c.timeSeconds >= applyRel - 0.05 &&
          c.timeSeconds <= rel(endMs) + 0.15,
      );
      const pick = backlashRemovalDecision(removals, applyRel);
      if (pick === "no-decision") continue;
      const dispel = pick;
      // one dispel cast that took two applications (two casters' copies) is
      // one decision: the earlier application's, the other copy among what
      // it co-removed
      if (dispel && sameDispelCast(dispel)) continue;
      if (dispel) usedDispels.push(dispel);
      const dispeller = dispel ? byName.get(dispel.sourceName) : undefined;
      const t0S = dispel
        ? dispel.timeSeconds
        : applyRel + BACKLASH_LEFT_ON_LAG_S;
      const t0Ms = startMs + t0S * 1000;
      const refHealer =
        dispeller ??
        available.find((f) => isHealerSpec(f.spec as never)) ??
        available[0] ??
        capable[0];

      let stacks = 1;
      for (const b of auras.slice(i + 1)) {
        if (b.timestamp > Math.min(endMs, t0Ms)) break;
        if (b.spellId !== sid || b.srcUnitId !== casterId) continue;
        const ev = b.logLine.event;
        if (
          ev === "SPELL_AURA_APPLIED_DOSE" ||
          ev === "SPELL_AURA_REMOVED_DOSE"
        ) {
          const amt = Number(
            b.amount ?? b.logLine.parameters?.[b.logLine.parameters.length - 1],
          );
          if (Number.isFinite(amt)) stacks = amt;
        }
      }

      const coRemoved = dispel
        ? cleanses
            .filter(
              (c) =>
                isDeliberateDispel(c.dispelKind) &&
                c.sourceName === dispel.sourceName &&
                Math.abs(c.timeSeconds - dispel.timeSeconds) <=
                  CO_REMOVE_PAIR_S &&
                c !== dispel,
            )
            .map((c) => ({
              spellName: c.removedSpellName,
              priority: c.priority,
            }))
        : [];

      let backlashLanded: boolean | null = null;
      if (dispel && dispeller) {
        const backlashHolder = dispel.isPetDispel
          ? friendlyPets.find((p: UnitLike) => p.id === dispel.summonUnitId)
          : dispeller;
        backlashLanded = Boolean(
          dispel.backlashCcSpellId ||
            dispelBacklashAuraId(backlashHolder, sid, t0Ms, BACKLASH_PAIR_MS),
        );
      }

      const immunity = backlashImmunityIds(sid);
      const refBuffs = refHealer ? [...activeBuffIds(refHealer, t0Ms)] : [];
      const immuneBuffIds = refBuffs.filter((id) => immunity.has(id));

      const dotNames = new Set<string>();
      let casterDmgAfter = 0;
      for (const d of target.damageIn ?? []) {
        if (d.srcUnitId !== casterId) continue;
        const t = d.logLine.timestamp;
        if (
          d.logLine.event === "SPELL_PERIODIC_DAMAGE" &&
          t >= t0Ms - BACKLASH_DOT_LOOKBACK_S * 1000 &&
          t < t0Ms
        )
          dotNames.add(String(d.spellId));
        if (t >= t0Ms && t <= t0Ms + BACKLASH_WINDOW_S * 1000)
          casterDmgAfter += Math.abs(d.effectiveAmount);
      }

      let cdCcHit: BacklashCcHit | null = null;
      for (const app of incoming) {
        if (app.atSeconds <= t0S || app.atSeconds > t0S + BACKLASH_CD_WINDOW_S)
          continue;
        if (!HARD_CC_CATEGORIES.has(getDRCategory(app.spellId))) continue;
        const ct = getDispelType(app.spellId);
        if (!ct) continue;
        const cap = capableFor(ct);
        if (cap.length === 0) continue;
        if (cap.some((f) => offCd(f, app.atSeconds, ct))) continue;
        const cleansesDown = () =>
          cap.flatMap((f) =>
            backs(f, app.atSeconds, ct, MAYBE).map(([spellId, backS]) => ({
              holderId: f.id,
              spellId,
              name: getEnglishSpellName(spellId),
              atS: app.atSeconds,
              proven: backS > app.atSeconds,
            })),
          );
        // F-B1: how long the CC ran with every cleanse still down — "on
        // cooldown at landing" alone hid a cleanse back 0.33 s later
        // (9d899d10: Purify Spirit back 123.467, Coil 123.139 for 3.0 s).
        const back = Math.min(
          ...cap.map((f) => readyAt(f, app.atSeconds, ct, "logged")),
        );
        cdCcHit = {
          targetName: app.targetName,
          spellName: getEnglishSpellName(app.spellId, app.spellName),
          atS: app.atSeconds,
          durationS: app.durationSeconds,
          drLevel: app.drLevel,
          blockedS:
            Math.min(app.atSeconds + app.durationSeconds, back) - app.atSeconds,
          ...(stackOn() && { cleansesDown: cleansesDown() }),
        };
        break;
      }

      const selfMs = BACKLASH_SELF_WINDOW_S * 1000;
      out.push({
        spellId: sid,
        spellName: getEnglishSpellName(sid, a.spellName ?? sid),
        casterId,
        targetId: target.id,
        targetName: target.name,
        targetHealer: isHealerSpec(target.spec as never),
        applyS: applyRel,
        auraEndS: rel(endMs),
        available: available.length > 0,
        availableDispellerIds: available.map((f) => f.id),
        ...(stackOn() && {
          availableButtons: available.map((f) =>
            buttonOf(f, applyRel, dtype, target.id),
          ),
        }),
        dispelled: Boolean(dispel),
        dispelS: dispel ? dispel.timeSeconds : null,
        dispellerId: dispeller?.id ?? null,
        dispellerName: dispeller?.name ?? null,
        dispellerHealer: dispeller
          ? isHealerSpec(dispeller.spec as never)
          : null,
        dispelSpellName: dispel?.dispelSpellName ?? null,
        t0S,
        stacks,
        coRemoved,
        coRemovedCritical: coRemoved.some(
          (c) => c.priority === "Critical" || c.priority === "High",
        ),
        // the target's HP at the decision instant itself — the dispel's ms,
        // or the left-on reading's — not its second's [STATE] tick: user
        // ruling 2026-10-22 (fact3 D45, the fourth signed exception in
        // CLAUDE.md's Shared-Predicate Rule; 8888b780-r3: the tick read 82 %
        // for a dispel at 77 %)
        targetHpPct: gridHpPct(target as never, t0Ms),
        backlashLanded,
        immuneBuffIds,
        refDispellerId: refHealer?.id ?? null,
        refDispellerBuffIds: refBuffs,
        dispellerDmgBefore: dispel?.penaltyDamageBaseline ?? null,
        dispellerDmgAfter: dispel?.penaltyDamageTaken ?? null,
        healerHealBefore: refHealer
          ? sumAbs(refHealer.healOut ?? [], t0Ms - selfMs, t0Ms)
          : 0,
        healerHealAfter: refHealer
          ? sumAbs(refHealer.healOut ?? [], t0Ms, t0Ms + selfMs)
          : 0,
        dotCountPre: dotNames.size,
        casterDmgAfter,
        cdCcHit,
      });
    }
  }
  return out.sort((a, b) => a.t0S - b.t0S);
}

/** The accusation stratum — one predicate, shared by the producer, the probe
 * and the tests. Never reads outcome. */
export function isAccusableBacklashDispel(p: IBacklashDispelPoint): boolean {
  if (!p.dispelled || p.coRemovedCritical || p.immuneBuffIds.length > 0)
    return false;
  // A dispel whose backlash did NOT land, by a dispeller in no mined immunity,
  // is a case we cannot explain (an unmined immunity, a pet dispel, a log
  // gap) — the sentence would list a cost of zero. Never accuse it.
  if (p.backlashLanded !== true) return false;
  if (p.targetHpPct == null) return false;
  if (p.spellId === UA_ID)
    return (
      p.stacks <= BACKLASH_UA_MAX_STACKS &&
      p.targetHpPct >= BACKLASH_UA_SAFE_HP_PCT
    );
  if (p.spellId === VT_ID) return p.targetHpPct >= BACKLASH_VT_SAFE_HP_PCT;
  return false;
}

/** The "worth dispelling" stratum (VT only — the UA cell never went net
 * positive at any stack count). */
export function isWorthWindow(p: IBacklashDispelPoint): boolean {
  return (
    !p.dispelled &&
    p.available &&
    p.spellId === VT_ID &&
    p.targetHpPct != null &&
    p.targetHpPct >= BACKLASH_WORTH_HP_LO &&
    p.targetHpPct < BACKLASH_WORTH_HP_HI &&
    p.dotCountPre >= BACKLASH_WORTH_MIN_DOTS
  );
}

/** The "cheap dispel" stratum: the reference dispeller was immune. */
export function isImmuneWindow(p: IBacklashDispelPoint): boolean {
  return (
    !p.dispelled &&
    p.available &&
    p.immuneBuffIds.length > 0 &&
    p.targetHpPct != null &&
    p.targetHpPct >= BACKLASH_IMMUNE_WINDOW_HP_PCT
  );
}

const joinNames = (xs: string[]) => xs.join("; ");
/** What the row says of the control nobody could take off (`cdCcHit`). */
const CD_CC_FACTS = [
  "cdCcTarget",
  "cdCcSpell",
  "cdCcT",
  "cdCcDurationS",
  "cdCcBlockedS",
  "cdCcDr",
];
const k = (x: number) => String(Math.round(x / 1000));
/** "rose 181k -> 222k" / "fell 280k -> 164k" / "flat at 40k": the direction is
 * rendered by the producer so the model copies it instead of guessing. */
const trendPart = (before: number, after: number): PhrasePart => {
  const b = k(before);
  const a = k(after);
  return {
    kind: "trend",
    params: {
      dir: b === a ? "flat" : after > before ? "rose" : "fell",
      beforeK: b,
      afterK: a,
    },
  };
};
/** `silence 4s` / `horror 3s` / `unknown`: what the dispel brought back on
 * the dispeller (`BACKLASH_KIND`), as a part. */
const backlashPart = (
  kind: { kind: "silence" | "horror"; seconds: number } | undefined,
): PhrasePart => ({
  kind: "backlash",
  params: kind ? { effect: kind.kind, s: kind.seconds } : { effect: "unknown" },
});

/**
 * backlash-dispel: the owner dispelled a backlash debuff in the net-negative
 * stratum. Facts are the round's own numbers plus the corpus reference.
 */
export function backlashDispelEvents(
  points: IBacklashDispelPoint[],
  owner: { id: string; name: string },
  probes: { lookup: (spellId: string) => BacklashPriorRef | null },
  overrides?: { cap?: number },
): CandidateEvent[] {
  const cap = overrides?.cap ?? roomFor(BACKLASH_DISPEL_CAP);
  const mine = points.filter(
    (p) => p.dispellerId === owner.id && isAccusableBacklashDispel(p),
  );
  const out: CandidateEvent[] = [];
  for (const p of mine) {
    const ref = probes.lookup(p.spellId);
    if (!ref) continue; // no baseline → no accusation
    const kind = BACKLASH_KIND[p.spellId];
    const parts = {
      backlash: backlashPart(kind),
      healTrend: trendPart(p.healerHealBefore, p.healerHealAfter),
      selfDmgTrend: trendPart(
        p.dispellerDmgBefore ?? 0,
        p.dispellerDmgAfter ?? 0,
      ),
    };
    out.push({
      id: `backlash-dispel:${owner.id}:${Math.round(p.t0S)}`,
      type: "backlash-dispel",
      t: p.t0S,
      unitNames: [p.targetName],
      spell: p.spellName,
      spellId: p.spellId,
      facts: {
        t: fmtFactTime(p.t0S),
        target: p.targetName,
        debuff: p.spellName,
        stacks: String(p.stacks),
        targetHpPct: String(p.targetHpPct),
        backlash: renderPhraseEn(parts.backlash),
        backlashLanded: p.backlashLanded ? "yes" : "no",
        // Direction pre-worded (n=78 A/B, 2026-09-12): 2 of 20 backlash
        // citations called a 181k->222k / 189k->278k healing change a
        // "drop" — the model inferred a direction the numbers contradict.
        // The raw before/after numbers are NOT rendered separately any more
        // (user ruling 2026-09-15): the trend string carries both, and every
        // extra number on this line is another audited claim — healer
        // responses in the A/B carried 2.37 audited claims per finding vs
        // 1.83 in control, on the same old-line error rate.
        healTrend: renderPhraseEn(parts.healTrend),
        selfDmgTrend: renderPhraseEn(parts.selfDmgTrend),
        coRemoved: p.coRemoved.length
          ? joinNames(p.coRemoved.map((c) => c.spellName))
          : "none",
        ...(p.cdCcHit
          ? {
              cdCcTarget: p.cdCcHit.targetName,
              cdCcSpell: p.cdCcHit.spellName,
              cdCcT: fmtFactTime(p.cdCcHit.atS),
              cdCcDurationS: fmt(p.cdCcHit.durationS),
              cdCcBlockedS: fmt(p.cdCcHit.blockedS),
              cdCcDr: p.cdCcHit.drLevel,
            }
          : {}),
        refKey: ref.spellId,
        refN: String(ref.n),
        refRemovedK: String(ref.removedK),
        refHealLostK: String(ref.healLostK),
        refBacklashDmgK: String(ref.backlashDmgK),
        refCcExposureS: fmt(ref.ccExposureS),
      },
      factParts: parts,
      // what came of it: nobody could take the next control off
      ...(p.cdCcHit?.cleansesDown && {
        handClaims: [
          { facts: CD_CC_FACTS, buttons: p.cdCcHit.cleansesDown },
        ],
      }),
    });
  }
  // rank: no co-removal is already required; prefer the higher-HP target
  // (the clearer case), then time. Emit in time order.
  return out
    .sort(
      (a, b) =>
        Number(b.facts.targetHpPct) - Number(a.facts.targetHpPct) || a.t - b.t,
    )
    .slice(0, cap)
    .sort((a, b) => a.t - b.t);
}

/**
 * backlash-dispel-window: the owner could have dispelled and did not, in a
 * stratum the corpus measured as worth it ("worth") or cheap ("immune").
 * An alternative-line suggestion — the legend forbids accusatory phrasing.
 */
export function backlashDispelWindowEvents(
  points: IBacklashDispelPoint[],
  owner: { id: string; name: string },
  probes: {
    lookup: (spellId: string) => BacklashPriorRef | null;
    lookupWorth: (
      spellId: string,
      kind: "worth" | "immune",
    ) => BacklashWorthRef | null;
  },
  overrides?: { cap?: number },
): CandidateEvent[] {
  const cap = overrides?.cap ?? roomFor(BACKLASH_WINDOW_CAP);
  const out: CandidateEvent[] = [];
  for (const p of points) {
    if (!p.availableDispellerIds.includes(owner.id)) continue;
    const worth = isWorthWindow(p);
    const immune = !worth && isImmuneWindow(p);
    if (!worth && !immune) continue;
    const ref = probes.lookup(p.spellId);
    if (!ref) continue;
    // both forms need their own corpus cell to say "net positive here" —
    // no cell (or a cell the guard rejects) → the window never fires
    const worthRef = probes.lookupWorth(p.spellId, worth ? "worth" : "immune");
    if (!worthRef) continue;
    const kind = BACKLASH_KIND[p.spellId];
    out.push({
      id: `backlash-dispel-window:${owner.id}:${Math.round(p.t0S)}`,
      type: "backlash-dispel-window",
      t: p.t0S,
      unitNames: [p.targetName],
      ...accusing(() =>
        (p.availableButtons ?? []).filter((b) => b.holderId === owner.id),
      ),
      spell: p.spellName,
      spellId: p.spellId,
      facts: {
        t: fmtFactTime(p.t0S),
        target: p.targetName,
        debuff: p.spellName,
        stacks: String(p.stacks),
        targetHpPct: String(p.targetHpPct),
        dots: String(p.dotCountPre),
        reason: worth ? "worth" : "immune",
        backlash: renderPhraseEn(backlashPart(kind)),
        ...(immune
          ? {
              immuneBuff: joinNames(
                p.immuneBuffIds.map((id) => getEnglishSpellName(id, id)),
              ),
            }
          : {}),
        casterDmgAfterK: k(p.casterDmgAfter),
        refKey: `${ref.spellId}:${worth ? "worth" : "immune"}`,
        refND: String(worthRef.nD),
        refNL: String(worthRef.nL),
        refDeathDispelled: String(worthRef.deathDPct),
        refDeathLeft: String(worthRef.deathLPct),
        refNetK: String(worthRef.netK),
      },
    });
  }
  return out
    .sort((a, b) => Number(b.facts.dots) - Number(a.facts.dots) || a.t - b.t)
    .slice(0, cap)
    .sort((a, b) => a.t - b.t);
}
