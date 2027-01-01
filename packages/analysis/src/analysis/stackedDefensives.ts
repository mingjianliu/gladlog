/**
 * Stacked major defensives (GH #95 "给重了", 2026-09-17) — a FACT, not a
 * verdict.
 *
 * User ruling 2026-09-16: two MAJOR defensives from two different friendlies
 * up on the same target at the same time ("牧师给了痛苦压制,奶僧给了真气之茧").
 * Small cooldowns never count. The user then withdrew the "one would have
 * been enough" claim ("我们甚至有可能算错了") after the probe showed the second
 * aura keeps blocking after the first expires (702 of 7,492 pairs blocked
 * ≥ 20 % max HP after the overlap) — so this module only STATES the stack:
 * who cast A, who cast B, how long they overlapped, and what B blocked where
 * it can be priced. The card leaves the judgement to the reader.
 *
 * Pricing mirrors the product's mitigation arithmetic (`resolveMitigation`,
 * talent- and carrier-aware; multiplicative stacking, measured 2026-09-13):
 *  - percentage aura: D × b / (1 − b) with D = the damage that reached the
 *    target while both were up, landed plus what its shields then absorbed
 *    (`sumIncomingPressure`: a percentage comes off before an absorb; fact7
 *    D77, 831c3fd5 0:23: 96k landed + 234k into Matted Fur priced ~6 % on the
 *    96k alone), b = pctMin of B; the same over B's full run;
 *  - deferral shield (`DEFERRAL_SHIELD_DAMAGE_IDS`: Time Dilation, Stretch
 *    Time; `isDeferralWall` — not Fortifying Brew, a wall priced by its own
 *    reduction): what the log records it held back (its own SPELL_ABSORBED
 *    rows, `isDeferralAbsorb`) — the 50 % the mitigation table prices Time
 *    Dilation at (user rulings 2026-07-30, kept 2026-10-20), measured
 *    instead of back-computed from damage that includes its own delayed
 *    ticks (fact1215 retest idx 10: `~20%` read the 361029 ticks as damage
 *    Time Dilation then "blocked");
 *  - absorb aura: the absorbs the log credits to B's spell AND B's caster
 *    (codex R2: dropping the caster credited another player's same-spell
 *    shield to B);
 *  - immunity, positional or off-table: unpriced, said so on the card.
 * Only pairs the OWNER took part in (cast A or B, or is the target) are
 * returned — the card is owner-anchored like every other context line.
 */
import type { IAbsorbEvent } from "@gladlog/parser-compat";

import { isNotMajorDefensive } from "../data/abilityProfile";
import { castKeyOfAura } from "../data/castEffectAuras";
import {
  isUnheldMechanic,
  resolveMitigation,
  strongestComponentPct,
} from "../data/mitigationComponents";
import { DEFLECTION_IDS } from "../data/mitigationData";
import { getEnglishSpellName } from "../data/spellEffectData";
import spellIdLists, { isInvisibilityPress } from "../data/spellIdLists";
import { buildAuraIntervals, type IAuraInterval } from "../utils/auraIntervals";
import { withoutImmunityBranchWalls } from "../utils/auraMasteryBranch";
import { isCasterSideLinkAura } from "../utils/brokenRowBreaker";
import { allyCopyPctOf, isLoggedOutsideAuraRows } from "../utils/burstLedger";
import { DefensiveState } from "../utils/defensiveLifecycle";
import {
  DEFERRAL_ROW_ONLY_SHIELD_IDS,
  isDeferralWall,
  sumIncomingPressure,
} from "../utils/incomingPressure";
import { recordProductionFailure } from "../utils/productionDiagnostics";
import { buildRosterSides } from "../utils/rosterSide";
import { roundEndMs } from "../utils/roundEnd";
import { splitSmokeScreenMitigation } from "../utils/survivalOfTheFittest";

/** external ∪ big-personal defensives — the two lists the product already
 * treats as "major"; small cooldowns (Fade, PW:S) are on neither */
export const STACKED_DEFENSIVE_MAJOR_IDS: ReadonlySet<string> = new Set<string>(
  [
    ...spellIdLists.externalDefensiveSpellIds.map(String),
    ...spellIdLists.bigDefensiveSpellIds.map(String),
    // an invisibility protects nobody "already" (user ruling R58)
  ].filter((id) => !isInvisibilityPress(id)),
);
/** The `STACKED_DEFENSIVE_MAJOR_IDS` key an aura stands for: its own id, or
 * the cast whose own effect it is (fact2 C10, `castKeyOfAura`: Rallying Cry
 * 97462 runs as 97463, Fortifying Brew 115203 as 120954, Spirit Link Totem
 * 98008 as 325174 — none was ever "already protected"). Pricing reads the key; the line names the aura. */
export function stackedDefensiveKeyOf(auraSpellId: string): string | undefined {
  return castKeyOfAura(auraSpellId, (id) =>
    STACKED_DEFENSIVE_MAJOR_IDS.has(id),
  );
}
/** overlaps shorter than this are aura-refresh noise, not a stack */
export const STACKED_DEFENSIVE_MIN_OVERLAP_S = 0.5;

export interface StackedDefensivePair {
  targetId: string;
  targetName: string;
  targetIsOwner: boolean;
  first: {
    spellId: string;
    spellName: string;
    casterName: string;
    casterIsOwner: boolean;
  };
  second: {
    spellId: string;
    spellName: string;
    casterName: string;
    casterIsOwner: boolean;
  };
  /** whole seconds since round start, on `fmtTime`'s grid */
  overlapFromSec: number;
  overlapToSec: number;
  /** rounded to 1 dp */
  overlapSeconds: number;
  /** how B was priced; `unpriced` carries the reason in `unpricedReason` */
  pricing: "pct" | "absorb" | "deferred" | "unpriced";
  /** `deflection`: a deflection (`DEFLECTION_IDS`, Aspect of the Turtle) —
   * no immunity (fact9 D3) */
  unpricedReason: "immunity" | "deflection" | "positional" | "off-table" | null;
  /** B's extra blocked damage during the overlap, integer % of target max HP */
  blockedOverlapPct: number | null;
  /** B's blocked damage over its full run (from the overlap start to B's
   * end), integer % — only for percentage auras and deferral shields */
  blockedFullPct: number | null;
  /** B's full run length in whole seconds */
  secondRunSeconds: number;
}

/**
 * The protection-evidence record (reliability audit A2, 2026-09-24): every
 * MAJOR defensive (`STACKED_DEFENSIVE_MAJOR_IDS`) a friendly put on `target`,
 * as observed aura intervals — who cast it, when it was up. One source for
 * both consumers: the `[STACKED DEFENSIVES]` fact line below and cd-hoarded's
 * "already protected at the crossing → abstain" (user ruling 2026-09-19
 * "该不该救 = 伤情 × 已有保护一起看"). It states protection, never that the
 * protection was ENOUGH (the 2026-09-16 withdrawal).
 */
export function majorWallIntervals(
  target: any,
  combat: any,
  playersById: ReadonlyMap<string, any>,
  friendNames: ReadonlySet<string>,
  defensiveState = new DefensiveState(),
): IAuraInterval[] {
  // a friendly's summon is the friendly (codex R6C-05 #3: Spirit Link
  // Totem 325174 is sourced by the totem, not the shaman, and fell out): the
  // interval's APPLIED row on the target names the source GUID, its owner
  // decides — and is the caster every reader names (F19 605 diff: the line
  // read "Spirit Link Totem (from Spirit Link Totem)")
  const units = (combat?.units ?? {}) as Record<string, any>;
  const friendlyCasterOf = (iv: IAuraInterval): string | null => {
    if (friendNames.has(iv.srcUnitName)) return iv.srcUnitName;
    const at = (combat?.startTime ?? 0) + iv.fromS * 1000;
    const row = (target.auraEvents ?? []).find(
      (a: any) =>
        a.spellId === iv.spellId &&
        a.logLine?.event === "SPELL_AURA_APPLIED" &&
        Math.abs(a.timestamp - at) <= 5,
    );
    const owner = row?.srcUnitId ? units[row.srcUnitId]?.ownerId : undefined;
    const ownerName: string | undefined = owner
      ? units[owner]?.name
      : undefined;
    return ownerName && friendNames.has(ownerName) ? ownerName : null;
  };
  // an Aura Mastery that took the immunity branch is no defensive in the
  // stack (`withoutImmunityBranchWalls`, ruling R53, pipeline T213)
  const walls = withoutImmunityBranchWalls(
    target,
    splitSmokeScreenMitigation(
      buildAuraIntervals(target, combat, playersById),
      target,
      combat?.startTime ?? 0,
    ),
    combat?.startTime ?? 0,
  )
    .flatMap((iv) => {
      const caster = friendlyCasterOf(iv);
      return caster === null ? [] : [{ ...iv, srcUnitName: caster }];
    })
    .filter(
      (iv) =>
        stackedDefensiveKeyOf(iv.spellId) !== undefined &&
        // a Blessing of Sacrifice's link on its own caster moves damage ONTO
        // them — no protection (fact1215 C4, `isCasterSideLinkAura`)
        !isCasterSideLinkAura(iv.spellId, iv.srcUnitName === target.name) &&
        // an ally's copy of a talent-shared wall priced below the wall floor
        // (Flameshaper Obsidian Scales, 15 %) is no major wall — the floor
        // the burst ledger and KILL ATTEMPTS read it under (`allyCopyPctOf`;
        // pipeline T502, GH #257 c10: 4d4404b9 r0 2:16 "had Obsidian Scales
        // (from <Evoker>) and Ice Block")
        allyCopyPctOf({
          spellId: iv.spellId,
          appliedByOther: iv.srcUnitName !== target.name,
        }) === undefined,
    )
    .sort((x, y) => x.fromS - y.fromS);
  return defensiveState.boundedAuraIntervals(
    target,
    walls,
    units,
    combat.startTime,
  );
}

/** What a deferral shield whose wall keeps its price (Fortifying Brew,
 * `DEFERRAL_ROW_ONLY_SHIELD_IDS`) held back on `target` in [fromMs, toMs]:
 * no damage taken yet, but it came after every reduction, so a percentage
 * price adds it to its base (T303 review). One reader for the
 * `[STACKED DEFENSIVES]` card and `saveCdImpactScan`'s wall price (T306). */
export function rowOnlyHeldBetween(
  target: { absorbsIn?: readonly IAbsorbEvent[] },
  fromMs: number,
  toMs: number,
): number {
  return (target.absorbsIn ?? [])
    .filter(
      (e) =>
        e.timestamp >= fromMs &&
        e.timestamp <= toMs &&
        DEFERRAL_ROW_ONLY_SHIELD_IDS.has(String(e.spellId)),
    )
    .reduce((n, e) => n + (e.absorbedAmount ?? 0), 0);
}

/**
 * The walls of `target` a `[STACKED DEFENSIVES]` line can pair, as the
 * intervals the line is built from: cut at the round's end, a refreshed
 * Smoke Screen copy as its two segments (`splitSmokeScreenMitigation`), one
 * press that runs as two auras as one. One reader for the card and for
 * scan5 `stackedWallPrice`, which priced the later wall from its own
 * reading of the aura rows (GH #267, pipeline T536: a copy at 13.50 s and
 * the press refreshing it at 13.76 s — the card prices 25 % from the press,
 * the scan read 12.5 % from the copy).
 */
export function stackedWallIntervals(
  target: Parameters<typeof majorWallIntervals>[0],
  combat: Parameters<typeof majorWallIntervals>[1],
  byId: Parameters<typeof majorWallIntervals>[2],
  friendNames: ReadonlySet<string>,
  defensiveState?: DefensiveState,
): IAuraInterval[] {
  // the round's end (`roundEndMs`): an aura still up at a Solo Shuffle
  // round's deciding death is cut there, and the hits after it are not the
  // round's (codex 62-POSTHOC-13a #1, 402b1816 r3: Scales + Pain
  // Suppression "0:16–0:20 (4s)" and 36 % blocked counted post-death hits;
  // the round ended at 18.3 s)
  const roundEndS = (roundEndMs(combat) - combat.startTime) / 1000;
  const inRound = (iv: IAuraInterval): IAuraInterval => ({
    ...iv,
    toS: Math.min(iv.toS, roundEndS),
  });
  const ivs = majorWallIntervals(target, combat, byId, friendNames, defensiveState)
    // fact9 D17 (user ruling 2026-11-03): a heal is no major defensive
    // of a stack — but it stays in `majorWallIntervals`, the protection
    // record cd-hoarded abstains on: narrowing that set raised new rows
    // (k3 recheck: 28c39eb1 r1 @157, a Desperate Prayer up on the crisis
    // unit)
    .filter(
      (iv) => !isNotMajorDefensive(stackedDefensiveKeyOf(iv.spellId) ?? ""),
    )
    .filter((iv) => iv.fromS < roundEndS)
    .map(inRound);
  // pipeline T194 (GH #207 item 9): one press that runs as two auras on
  // the unit — Touch of Karma's 10 s marker 122470 and its absorb 125174,
  // both the key 122470 — is one defensive of the stack. Left as two
  // intervals it printed the same `[STACKED DEFENSIVES]` line twice (605
  // + 12.1.5 captures: 14 line facts, every one a Touch of Karma). Two
  // overlapping runs of one key from one source are one interval: up no
  // longer than the aura of it that ended first, and under the KEY's own
  // id when one of the two carries it — the log's absorb rows name the
  // cast (122470), and the price of a later Karma is read by that id
  // (review 85-tk-L5-T194-1 #1: kept under 125174 it read "not priced").
  const one: IAuraInterval[] = [];
  for (const iv of ivs) {
    const key = stackedDefensiveKeyOf(iv.spellId);
    const at = one.findIndex(
      (o) =>
        stackedDefensiveKeyOf(o.spellId) === key &&
        o.srcUnitName === iv.srcUnitName &&
        o.fromS < iv.toS &&
        iv.fromS < o.toS,
    );
    if (at < 0) {
      one.push(iv);
      continue;
    }
    const o = one[at]!;
    const named = iv.spellId === key && o.spellId !== key ? iv : o;
    one[at] = {
      ...named,
      fromS: Math.min(o.fromS, iv.fromS),
      toS: Math.min(o.toS, iv.toS),
    };
  }
  return one.sort((a, b) => a.fromS - b.fromS);
}

export function stackedDefensivePairs(
  owner: any,
  combat: any,
  defensiveState = new DefensiveState(),
): StackedDefensivePair[] {
  if (!owner?.info) return [];
  const players = (Object.values(combat?.units ?? {}) as any[]).filter(
    (u) => u.info,
  );
  const byName = new Map<string, any>(players.map((u) => [u.name, u]));
  const byId = new Map<string, any>(players.map((u) => [u.id, u]));
  const nameOf = (id: string) => getEnglishSpellName(id, "") || id;
  const sides = buildRosterSides(Object.values(combat?.units ?? {}) as any[]);
  const out: StackedDefensivePair[] = [];
  for (const target of players.filter((u) => u.reaction === owner.reaction)) {
    const friendNames = new Set(
      players.filter((u) => u.reaction === target.reaction).map((u) => u.name),
    );
    const maxHp = Math.max(
      1,
      ...((target.advancedActions ?? []) as any[]).map(
        (x) => x.advancedActorMaxHp ?? 0,
      ),
    );
    let ivs;
    try {
      ivs = stackedWallIntervals(target, combat, byId, friendNames, defensiveState);
    } catch {
      recordProductionFailure("stackedDefensives.wallIntervals");
      continue;
    }
    for (let i = 0; i < ivs.length; i++) {
      for (let j = i + 1; j < ivs.length; j++) {
        const first = ivs[i]!;
        const second = ivs[j]!;
        if (second.fromS >= first.toS) break;
        if (second.srcUnitName === first.srcUnitName) continue;
        const oFrom = second.fromS;
        const oTo = Math.min(first.toS, second.toS);
        if (oTo - oFrom < STACKED_DEFENSIVE_MIN_OVERLAP_S) continue;
        const involvesOwner =
          target.id === owner.id ||
          first.srcUnitName === owner.name ||
          second.srcUnitName === owner.name;
        if (!involvesOwner) continue;
        const caster2 =
          byId.get(second.srcUnitId ?? "") ?? byName.get(second.srcUnitName);
        const res = resolveMitigation(stackedDefensiveKeyOf(second.spellId)!, {
          carrierIsCaster: second.srcUnitName === target.name,
          caster: caster2,
          atMs: combat.startTime + second.fromS * 1000,
          application: { sourceId: second.srcUnitId, targetId: target.id },
        });
        const pct = res
          ? strongestComponentPct(res, { includeImmunity: true })
          : undefined;
        const fromMs = combat.startTime + oFrom * 1000;
        const toMs = combat.startTime + oTo * 1000;
        const bEndMs = combat.startTime + second.toS * 1000;
        const dmgBetween = (a: number, b: number) =>
          sumIncomingPressure(target, a, b, sides);
        // The shield's own absorb row establishes that it absorbed, even
        // if the game logs its depletion first. Another aura's close is
        // evidence about the overlap that the absorb row cannot establish.
        const overlapClose =
          first.toRow?.ms === Math.round(toMs) ? first.toRow : undefined;
        const absorbedBetween = (
          a: number,
          b: number,
          close: IAuraInterval["toRow"],
        ) =>
          ((target.absorbsIn ?? []) as IAbsorbEvent[])
            .filter(
              (e) =>
                e.timestamp >= a &&
                e.timestamp <= b &&
                String(e.spellId) === second.spellId &&
                (e.srcUnitId
                  ? e.srcUnitId === second.srcUnitId ||
                    e.srcUnitId === caster2?.id
                  : e.srcUnitName === second.srcUnitName) &&
                (!close ||
                  !e.logLine ||
                  !isLoggedOutsideAuraRows(e, undefined, close)),
            )
            .reduce((n, e) => n + (e.absorbedAmount ?? 0), 0);
        const absorbed = absorbedBetween(fromMs, toMs, overlapClose);
        let pricing: StackedDefensivePair["pricing"] = "unpriced";
        let unpricedReason: StackedDefensivePair["unpricedReason"] = null;
        let blockedOverlapPct: number | null = null;
        let blockedFullPct: number | null = null;
        if (isDeferralWall(second.spellId)) {
          pricing = "deferred";
          blockedOverlapPct = Math.round((absorbed / maxHp) * 100);
          blockedFullPct = Math.round(
            (absorbedBetween(fromMs, bEndMs, undefined) / maxHp) * 100,
          );
        } else if (res && res.positional) unpricedReason = "positional";
        else if (pct && pct.pctMin >= 100)
          unpricedReason = DEFLECTION_IDS.has(second.spellId)
            ? "deflection"
            : "immunity";
        else if (res && pct && pct.pctMin > 0) {
          const b = pct.pctMin / 100;
          pricing = "pct";
          // a wall prices the hit as it reached it: a Fortifying Brew's held
          // part (`DEFERRAL_ROW_ONLY_SHIELD_IDS`) is no damage taken yet but
          // came after every reduction — the brew's own 20 % and the other
          // wall's alike — so it is added back to the base, whichever of the
          // two walls is the brew (T303 review: 64k landed + 16k held priced
          // the brew 16 %, not 20 %; Pain Suppression after a brew 26 %, not
          // 32 %)
          const base = (a: number, z: number) =>
            dmgBetween(a, z) + rowOnlyHeldBetween(target, a, z);
          blockedOverlapPct = Math.round(
            ((base(fromMs, toMs) * b) / (1 - b) / maxHp) * 100,
          );
          blockedFullPct = Math.round(
            ((base(fromMs, bEndMs) * b) / (1 - b) / maxHp) * 100,
          );
        } else if (absorbed > 0) {
          pricing = "absorb";
          blockedOverlapPct = Math.round((absorbed / maxHp) * 100);
        } else if (
          !res ||
          isUnheldMechanic(stackedDefensiveKeyOf(second.spellId)!, res)
        )
          unpricedReason = "off-table";
        else unpricedReason = "positional";
        out.push({
          targetId: target.id,
          targetName: target.name,
          targetIsOwner: target.id === owner.id,
          first: {
            spellId: first.spellId,
            spellName: nameOf(first.spellId),
            casterName: first.srcUnitName,
            casterIsOwner: first.srcUnitName === owner.name,
          },
          second: {
            spellId: second.spellId,
            spellName: nameOf(second.spellId),
            casterName: second.srcUnitName,
            casterIsOwner: second.srcUnitName === owner.name,
          },
          overlapFromSec: Math.floor(oFrom),
          overlapToSec: Math.floor(oTo),
          overlapSeconds: Math.round((oTo - oFrom) * 10) / 10,
          pricing,
          unpricedReason,
          blockedOverlapPct,
          blockedFullPct,
          secondRunSeconds: Math.round(second.toS - second.fromS),
        });
      }
    }
  }
  return out.sort((a, b) => a.overlapFromSec - b.overlapFromSec);
}
