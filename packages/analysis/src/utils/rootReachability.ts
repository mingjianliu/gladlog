/**
 * Root reachability (GH #24, user ruling 2026-08-30).
 *
 * A root has no DR tier in this product (2026-08-18 ruling stands) and does
 * not count as hard CC (a rooted player can still cast). Its value is
 * positional: it matters exactly when the rooted player's abilities cannot
 * reach their targets from where they stand —
 *   melee   : nearest living enemy beyond melee reach (`CLOSE_RANGE_YARDS`)
 *   healer  : an ally who is TAKING DAMAGE during the root is out of cast
 *             range or out of line of sight ("can only heal some of them")
 *   ranged  : no living enemy within cast range and in line of sight
 * counted per whole second on the render grid; an instance is "significant"
 * once `ROOT_UNREACHABLE_MIN_S` such seconds accumulate.
 *
 * Output form is CONTEXT FACTS ONLY (timeline `[ROOT]` inserts, no candidate,
 * no accusation) per the value-gate rule — the real-match example that
 * justified this shape is on GH #24 (Lordaeron 572: the same Mass
 * Entanglement at 0:12 affected nobody, at 1:26 it left the healer unable to
 * reach the melee being trained for 6 s).
 *
 * Predicates are all shared with the product (docs/predicate-index.md):
 * positions/distance/LoS from losAnalysis, `LOS_SWEEP_GAP_MS` and
 * `CC_MAX_CAST_RANGE_YARDS` from positionSampling, melee reach
 * `CLOSE_RANGE_YARDS` from positionAnalysis. The root universe is the
 * OFFICIAL DB2 DiminishType 1 class (`DR_CATEGORIES_GENERATED.root`, 139
 * ids) — not a hand list, so nothing to register in curatedIdRegistry.
 */
import type { ICombatUnit } from "@gladlog/parser-compat";
import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";

import { CARRIER_TAGS } from "../context/promptCarrierGrammar";
import { resolveSummonOwner, summonKindOf } from "../context/timelineHelpers";
import { ROOT_DR_IDS, ROOT_SPELL_IDS } from "../data/rootSpells";
import { getEnglishSpellName } from "../data/spellEffectData";
import { ccSpellIds } from "../data/spellTags";
import { buildAuraIntervals, type IAuraInterval } from "./auraIntervals";
import {
  castBlockingAuraIntervals,
  coveredMsWithin,
} from "./cannotCastIntervals";
import { isNoPressRow, noPressForUnit } from "./castPress";
import { isHealerSpec, isMeleeSpec } from "./cooldowns";
import {
  distanceBetween,
  getUnitPositionAtTime,
  type IPosition,
  losBlockedOnBothReadings,
  losBlockedOnEitherReading,
} from "./losAnalysis";
import { CLOSE_RANGE_YARDS, isDeadAt } from "./positionAnalysis";
import { CC_MAX_CAST_RANGE_YARDS, LOS_SWEEP_GAP_MS } from "./positionSampling";
import { roundEndMs } from "./roundEnd";
import { healerReachToAccuse } from "./spellRange";

export { ROOT_SPELL_IDS } from "../data/rootSpells";

/**
 * The unit's root intervals — the one "could this unit move" root predicate;
 * [ROOT] reachability, the kick run budget (candidates/kickPriority.ts) and
 * the crisis DPS "rooted" gate (crisisDecisionPoints.ts) read it. A
 * root-DR-class aura always counts, whoever the source (a reflected
 * Entangling Roots names the druid as source and target — codex astra
 * review); a root aura outside the DR class counts only when another unit
 * applied it — a guard against self-roots; it also drops a REFLECTED no-DR
 * root (Ice Nova on its own mage), a known exclusion.
 */
export function rootIntervalsOf(
  unit: ICombatUnit,
  combat: { startTime: number; endTime: number },
): IAuraInterval[] {
  return buildAuraIntervals(unit, combat).filter(
    (iv) =>
      ROOT_DR_IDS.has(iv.spellId) ||
      (ROOT_SPELL_IDS.has(iv.spellId) && iv.srcUnitName !== unit.name),
  );
}

/**
 * Whole seconds of "cannot reach" before a root instance is worth a line.
 * User band 3–5 s (2026-08-30); 3 chosen from the 40-log distribution: the
 * 1–2 s mass (108 of 134 melee hits) is one-second-grid rounding on ~1–2 s
 * roots, ≥3 s is the first clean cut (melee 26/521, healer 7/184, ranged
 * 3/249 instances). On a whole-second grid "3" already means three full
 * seconds.
 */
export const ROOT_UNREACHABLE_MIN_S = 3;

/** Roots shorter than this are not evaluated (aura-refresh noise). */
export const ROOT_MIN_DURATION_S = 0.5;

export type RootedRole = "melee" | "healer" | "ranged";

export interface IRootInstance {
  atSeconds: number;
  durationSeconds: number;
  rootedId: string;
  rootedName: string;
  rootedIsFriendly: boolean;
  rootedRole: RootedRole;
  /** raw logged name of the caster unit (kept for consumers keyed on it) */
  sourceName: string;
  /** what the prompt prints for the caster — see `rootSourceLabel` */
  sourceLabel: string;
  /** the player behind the root: the caster, or the summon's owner */
  sourcePlayerName?: string;
  /** set when a summon cast it: pet / totem / guardian */
  sourceKind?: string;
  spellId: string;
  spellName: string;
  /** whole seconds (render grid) in which the rooted player's targets were unreachable */
  unreachableSeconds: number;
  /** seconds with at least one position sample for the rooted player */
  sampledSeconds: number;
  /** healer only: the damaged ally who was unreachable longest, and for how long */
  worstAlly?: { name: string; seconds: number };
  /** `unreachableSeconds >= ROOT_UNREACHABLE_MIN_S` */
  significant: boolean;
  /** A bundled landing proves reach even when no press targeted another unit. */
  bundleLandedOnOther?: true;
  /** Presses targeting another player during the root. */
  castsOnOthers?: Array<{ spellName: string; destId: string }>;
  /**
   * The fact side of the same sweep (triage missed-cleanse F-C5, rulings A40 =
   * B and U7, 2026-09-30); `[ROOT]` / `significant` never read these. Each
   * swept second (≥ 0.5 s of it inside the root) is exactly one of:
   *  - hard-CC: the rooted unit was under enemy hard CC (the cannot-cast
   *    predicate minus silences) for ≥ 0.5 s of it — cleansing the root
   *    would not have freed them (U7);
   *  - proven: melee / ranged — some enemy was reachable; healer — every
   *    damaged ally was (no false, no unknown);
   *  - unreachable (the fact's own count, hard-CC seconds excluded);
   *  - unknown: no position for the rooted unit, or no determinable
   *    counterpart (`canReachTargetAt` → null).
   */
  reachSweep: {
    swept: number;
    hardCc: number;
    proven: number;
    unreachable: number;
    unknown: number;
  };
}

/** `rootReachProvenS=<proven>/<swept>`: written only when no swept second
 *  was unreachable or unknown and at least one was proven — "absent" means
 *  unknown or it mattered, never "harmless" (A40 = B; U7 reading 2026-09-30). */
export function rootReachProvenFact(
  r: Pick<IRootInstance, "reachSweep">,
): string | null {
  const x = r.reachSweep;
  return x.unreachable === 0 && x.unknown === 0 && x.proven > 0
    ? `${x.proven}/${x.swept}`
    : null;
}

function roleOf(unit: ICombatUnit): RootedRole {
  if (isHealerSpec(unit.spec)) return "healer";
  if (isMeleeSpec(unit.spec)) return "melee";
  return "ranged";
}

/**
 * Whether `target` was reachable from position `from` at instant `tMs` with a
 * tool of range `rangeYards` — THE per-second position predicate of the root
 * work, extracted (verbatim semantics) on 2026-09-02 so the burst-window
 * feasibility gate (GH #60 tail: "could the teammate actually deliver it")
 * consumes the same range + LoS decision instead of a copy.
 *
 * Returns `null` = UNKNOWN — the target was dead at `tMs`, or has no position
 * sample within `LOS_SWEEP_GAP_MS` of it. Callers must never turn unknown
 * into a claim: the [ROOT] sweep skips the second, the burst gate treats it
 * as reachable (missing data must not manufacture infeasibility).
 *
 * `checkLoS=false` is melee reach — the rooted-melee branch has no LoS test
 * (a melee swing at `CLOSE_RANGE_YARDS` is not blocked by pillar geometry at
 * that scale). With `checkLoS=true`, LoS **not disproven** counts as
 * reachable (`hasLineOfSight` returns null on an unknown map / no zoneId).
 *
 * `losFromUnit`: the unit standing at `from`. Distance reads the
 * interpolated points; LoS reads BOTH readings of `losAnalysis` — the two
 * units' nearest raw samples and their interpolated points (pipeline T635,
 * user ruling R189, 2026-12-08: the raw-only readers move to the two-reading
 * predicates of R70 / R72, and whichever side is the assertion needs both in
 * support). `true` = no reading says blocked (`losBlockedOnEitherReading`);
 * `false` = both do (`losBlockedOnBothReadings`). Where one reading says
 * blocked and the other does not, neither side is supported: `losDisputed`
 * "unknown" (default) answers null — for a reader that states each side;
 * "unreachable" answers false — for a reader whose only statement is the
 * reach (the burst-window delivery gate, the kill window), which treats
 * null as reachable for missing data. From pipeline T38 until T635 the LoS
 * read the raw pair alone.
 */
export function canReachTargetAt(
  from: IPosition,
  target: ICombatUnit,
  tMs: number,
  zoneId: string | undefined,
  rangeYards: number,
  checkLoS: boolean,
  losFromUnit: ICombatUnit,
  /** where a line of sight the two readings DISAGREE on goes (see above) */
  losDisputed: "unknown" | "unreachable" = "unknown",
): boolean | null {
  if (isDeadAt(target, tMs)) return null;
  const q = getUnitPositionAtTime(target, tMs, LOS_SWEEP_GAP_MS);
  if (!q) return null;
  const d = distanceBetween(from, q);
  if (d > rangeYards) return false;
  if (!checkLoS || !zoneId) return true;
  // LoS not disproven (no sample pair, unmapped geometry) counts as reachable
  if (
    losBlockedOnEitherReading(
      zoneId,
      losFromUnit,
      target,
      tMs,
      LOS_SWEEP_GAP_MS,
    ) !== true
  )
    return true;
  if (
    losBlockedOnBothReadings(
      zoneId,
      losFromUnit,
      target,
      tMs,
      LOS_SWEEP_GAP_MS,
    ) === true
  )
    return false;
  return losDisputed === "unknown" ? null : false;
}

/**
 * The `(from …)` label of a `[ROOT]` line. A player casts under their own
 * name; a totem / pet casts under a **client-locale** unit name (Earthgrab
 * Totem logs as "陷地图腾" on a zh client — 53 `[ROOT]` lines across 42 of
 * the 309 prompts in the 2026-09-15 Opus baseline), so a summon is labelled
 * through its owner instead: `<owner>'s pet`, or `[pet]` when no owner can
 * be resolved and the name is not ASCII. Same rule as `actorLabel` on the
 * `[CC]` lines (2026-07-17 fuzz, Intimidation ×72).
 */
export function rootSourceLabel(
  srcUnitName: string,
  players: ICombatUnit[],
  allUnits: ICombatUnit[],
  /** Players on the side that could have cast the root (the rooted unit's
   * opponents). Restricts the by-name owner lookup to that side, so a
   * same-named summon on the other team is never credited. */
  sourceSide?: ICombatUnit[],
  /** the aura row's source GUID — see `rootSourceOf` */
  srcUnitId?: string,
): string {
  return rootSourceOf(srcUnitName, players, allUnits, sourceSide, srcUnitId)
    .label;
}

/** `rootSourceLabel` with its parts: the player behind the root (the caster,
 * or the summon's owner) and, for a summon, what kind it is — so the line can
 * print the player's roster label instead of a raw name.
 *
 * `srcUnitId` (the aura row's own source GUID) decides whose summon it was —
 * `resolveSummonOwner`'s id path, GH #99's "a known summon GUID is final".
 * By the NAME alone two shamans on one team are one "Earthgrab Totem", and
 * the first of them in the unit table took every root (fact12 D29,
 * eacff4b7 r0 1:13: the Enhancement shaman's totem credited to the
 * Restoration shaman). */
export function rootSourceOf(
  srcUnitName: string,
  players: ICombatUnit[],
  allUnits: ICombatUnit[],
  sourceSide?: ICombatUnit[],
  srcUnitId?: string,
): { label: string; playerName?: string; kind?: string } {
  if (players.some((p) => p.name === srcUnitName))
    return { label: srcUnitName, playerName: srcUnitName };
  const owner = resolveSummonOwner({
    allUnits,
    friends: sourceSide ?? players,
    name: srcUnitName,
    sourceId: srcUnitId,
    side: "friendly",
  });
  if (owner) {
    const src =
      (srcUnitId ? allUnits.find((u) => u.id === srcUnitId) : undefined) ??
      allUnits.find((u) => u.name === srcUnitName && u.ownerId === owner.id);
    const kind = summonKindOf(src?.id, src);
    return {
      label: `${owner.name.split("-")[0]}'s ${kind}`,
      playerName: owner.name,
      kind,
    };
  }
  const short = srcUnitName.split("-")[0];
  return {
    label: [...short].some((c) => c.charCodeAt(0) > 127) ? "[pet]" : short,
  };
}

/** The unit's roots of the round, cut at its end (`roundEndMs`) — the
 * intervals `computeRootReachability` sweeps. */
export function rootIntervalsInRound(
  unit: ICombatUnit,
  combat: { startTime: number; endTime: number },
): IAuraInterval[] {
  const roundEndS = (roundEndMs(combat as never) - combat.startTime) / 1000;
  return rootIntervalsOf(unit, combat)
    .filter((iv) => iv.fromS < roundEndS)
    .map((iv) => ({ ...iv, toS: Math.min(iv.toS, roundEndS) }));
}

/** The render-grid seconds a root's sweep reads: whole seconds [s, s+1) that
 * overlap the root by at least half a second. */
export function rootSweptSeconds(
  iv: Pick<IAuraInterval, "fromS" | "toS">,
): number[] {
  const out: number[] = [];
  for (let s = Math.floor(iv.fromS); s < iv.toS; s++)
    if (Math.min(s + 1, iv.toS) - Math.max(s, iv.fromS) >= 0.5) out.push(s);
  return out;
}

/** T170 keeps the historical targeted landings. A bundled heal that
 * reached a player proves reach even if the spender targeted the caster. */
export function rootedLandingsOnOthers(
  X: Pick<ICombatUnit, "id" | "spellCastEvents"> & Partial<Pick<ICombatUnit, "auraEvents">>,
  players: ReadonlyArray<Pick<ICombatUnit, "id">>,
  fromMs: number,
  toMs: number,
): Array<{ spellName: string; destId: string; atMs: number; bundled?: true }> {
  const rows = X.spellCastEvents ?? [];
  const noPress = noPressForUnit(X, rows);
  return rows
    .filter((e) => !isNoPressRow(e, rows))
    .filter(
      (e) =>
        e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        e.timestamp >= fromMs &&
        e.timestamp <= toMs &&
        !!e.destUnitId &&
        e.destUnitId !== X.id &&
        players.some((p) => p.id === e.destUnitId),
    )
    .map((e) => ({
      spellName: getEnglishSpellName(e.spellId ?? "", e.spellName),
      destId: e.destUnitId,
      atMs: e.timestamp,
      ...(noPress.isBundle(e) ? { bundled: true as const } : {}),
    }));
}

const isRootPress = (c: { bundled?: true }) => !c.bundled;

/** Only presses contribute to the displayed cast count. */
export function rootedCastsOnOthers(
  X: Pick<ICombatUnit, "id" | "spellCastEvents"> & Partial<Pick<ICombatUnit, "auraEvents">>,
  players: ReadonlyArray<Pick<ICombatUnit, "id">>,
  fromMs: number,
  toMs: number,
): Array<{ spellName: string; destId: string; atMs: number }> {
  return rootedLandingsOnOthers(X, players, fromMs, toMs).filter(isRootPress);
}

export function computeRootReachability(
  combat: {
    startTime: number;
    endTime: number;
    startInfo?: { zoneId?: string };
  },
  players: ICombatUnit[],
  /** every unit of the match (summons included) — for `rootSourceLabel`;
   * defaults to `players`, which labels an unowned summon `[pet]`. */
  allUnits: ICombatUnit[] = players,
  /** Readings switched OFF, for the cause split of
   * `packages/eval/scripts/scan5/t170.ts` (`rootReachCauseSplit`) only —
   * production passes none. `flatHealerReach`: the healer branch reads the
   * flat `CC_MAX_CAST_RANGE_YARDS` every healer had before T170;
   * `noLandedCasts`: a landed targeted cast proves no second. */
  without: { flatHealerReach?: boolean; noLandedCasts?: boolean } = {},
): IRootInstance[] {
  const zoneId = combat.startInfo?.zoneId;
  const out: IRootInstance[] = [];
  for (const X of players) {
    const allies = players.filter(
      (u) => u.reaction === X.reaction && u.id !== X.id,
    );
    const enemies = players.filter((u) => u.reaction !== X.reaction);
    const role = roleOf(X);
    // the round's roots only, cut at its end (`roundEndMs` — codex
    // 62-POSTHOC-13g #2, c6710c8b: a Void Tendrils printed 4.0 s, 2.6 s of
    // it in the Shuffle round)
    const intervals = rootIntervalsInRound(X, combat);
    // U7: enemy hard CC on the rooted unit — the cannot-cast predicate's
    // auras filtered to the official hard-CC set (silences out).
    const hardCc = intervals.length
      ? castBlockingAuraIntervals(
          X,
          new Set(
            allUnits.filter((u) => u.reaction !== X.reaction).map((u) => u.id),
          ),
        ).filter((a) => ccSpellIds.has(a.spellId))
      : [];
    for (const iv of intervals) {
      const dur = iv.toS - iv.fromS;
      if (dur < ROOT_MIN_DURATION_S) continue;
      const fromMs = combat.startTime + iv.fromS * 1000;
      const toMs = combat.startTime + iv.toS * 1000;
      // healer: only allies taking damage inside the root window need reaching
      const hitAllies =
        role === "healer"
          ? allies.filter((a) =>
              a.damageIn.some(
                (e) => e.timestamp >= fromMs && e.timestamp <= toMs,
              ),
            )
          : [];
      // The rooted unit's own targeted casts that landed on another player
      // inside the root, including bundled heals omitted from the press count.
      // A second in which one landed on a unit is a second that unit was
      // reached: the log's own verdict outranks the position samples (T170,
      // round 14 D11, 5fc73da2 r0 0:36: an Unholy Death Knight `could not
      // attack` for 3 s while Scourge Strike and two Necrotic Coils landed
      // on the Evoker 13–15 yd away, one in each of those seconds).
      const landed = rootedLandingsOnOthers(X, players, fromMs, toMs);
      const casts = landed.filter(isRootPress);
      const castOnAt = (unitId: string, s: number): boolean =>
        !without.noLandedCasts &&
        landed.some(
          (c) =>
            c.destId === unitId &&
            Math.floor((c.atMs - combat.startTime) / 1000) === s,
        );
      // a healer's reach is their own: the spec's heals with the range
      // talents they hold (or may hold) plus the hitbox slack — and never
      // under the flat bound every healer had before T170: a Preservation
      // Evoker's core heals reach 30 yd, its Rewind 40 (codex
      // 85-tk-CC-T170-1 #1, 27a5cf94 r0 2:13: an ally at 38 yd `could not
      // be healed` for 3 s with Rewind ready), so the shorter core range
      // may not add a claim the 40 yd reading did not make
      const ownReach = role === "healer" ? healerReachToAccuse(X) : null;
      const healRange =
        role === "healer" && without.flatHealerReach
          ? CC_MAX_CAST_RANGE_YARDS
          : ownReach === null
            ? null
            : Math.max(ownReach, CC_MAX_CAST_RANGE_YARDS);
      const allyBad = new Map<string, number>();
      let sampled = 0;
      let unreachable = 0;
      const sweep = {
        swept: 0,
        hardCc: 0,
        proven: 0,
        unreachable: 0,
        unknown: 0,
      };
      // Render grid: whole seconds [s, s+1) that overlap the root by at least
      // half a second, so the count can never exceed the rendered duration
      // (a 6.0 s root sweeps 6 seconds, not 7).
      for (const s of rootSweptSeconds(iv)) {
        const lo = Math.max(s, iv.fromS);
        const hi = Math.min(s + 1, iv.toS);
        sweep.swept++;
        const a0 = combat.startTime + lo * 1000;
        const a1 = combat.startTime + hi * 1000;
        // union, not sum: a stun inside another hard CC must not count
        // its overlap twice (codex review)
        const inHardCc = coveredMsWithin(hardCc, a0, a1) >= 500;
        if (inHardCc) sweep.hardCc++;
        const t = combat.startTime + s * 1000;
        const p = getUnitPositionAtTime(X, t, LOS_SWEEP_GAP_MS);
        if (!p) {
          if (!inHardCc) sweep.unknown++;
          continue;
        }
        sampled++;
        const inReach = (T: ICombatUnit): boolean | null => {
          if (castOnAt(T.id, s)) return true;
          if (role === "melee")
            return canReachTargetAt(
              p,
              T,
              t,
              zoneId,
              CLOSE_RANGE_YARDS,
              false,
              X,
            );
          if (role === "healer") {
            // out of reach only beyond the healer's own range; with that
            // range unknown, only a disproven line of sight says so
            const r = canReachTargetAt(
              p,
              T,
              t,
              zoneId,
              healRange ?? Number.POSITIVE_INFINITY,
              true,
              X,
            );
            return healRange === null && r === true ? null : r;
          }
          return canReachTargetAt(
            p,
            T,
            t,
            zoneId,
            CC_MAX_CAST_RANGE_YARDS,
            true,
            X,
          );
        };
        if (role === "healer") {
          let bad = false;
          let allTrue = true;
          for (const a of hitAllies) {
            const r = inReach(a);
            if (r !== true) allTrue = false;
            if (r === false) {
              bad = true;
              allyBad.set(a.name, (allyBad.get(a.name) ?? 0) + 1);
            }
          }
          if (bad) unreachable++;
          if (!inHardCc) {
            if (bad) sweep.unreachable++;
            else if (allTrue) sweep.proven++;
            else sweep.unknown++;
          }
        } else {
          // an enemy whose reach is unknown keeps the second unknown — "could
          // not reach any" needs every one of them read out of reach (codex
          // 62-POSTHOC-13g #1, 818c7c41 0:52: one unknown position turned a
          // second into "could not attack"), the healer branch's reading
          const results = enemies.map(inReach);
          const bad = results.length > 0 && results.every((r) => r === false);
          if (bad) unreachable++;
          if (!inHardCc) {
            if (bad) sweep.unreachable++;
            else if (results.some((r) => r === true)) sweep.proven++;
            else sweep.unknown++;
          }
        }
      }
      const worst = [...allyBad.entries()].sort((a, b) => b[1] - a[1])[0];
      out.push({
        atSeconds: Math.floor(iv.fromS),
        durationSeconds: dur,
        rootedId: X.id,
        rootedName: X.name,
        rootedIsFriendly: X.reaction === CombatUnitReaction.Friendly,
        rootedRole: role,
        sourceName: iv.srcUnitName,
        ...(() => {
          const src = rootSourceOf(
            iv.srcUnitName,
            players,
            allUnits,
            enemies,
            iv.srcUnitId,
          );
          return {
            sourceLabel: src.label,
            sourcePlayerName: src.playerName,
            sourceKind: src.kind,
          };
        })(),
        spellId: iv.spellId,
        spellName: getEnglishSpellName(iv.spellId, iv.spellName),
        unreachableSeconds: unreachable,
        sampledSeconds: sampled,
        worstAlly: worst ? { name: worst[0], seconds: worst[1] } : undefined,
        significant: unreachable >= ROOT_UNREACHABLE_MIN_S,
        reachSweep: sweep,
        // cc-dr F-RT1: casts at another player inside the root
        ...(landed.length > casts.length ? { bundleLandedOnOther: true as const } : {}),
        ...(casts.length
          ? {
              castsOnOthers: casts.map((c) => ({
                spellName: c.spellName,
                destId: c.destId,
              })),
            }
          : {}),
      });
    }
  }
  return out.sort((a, b) => a.atSeconds - b.atSeconds);
}

export const ROOT_ENTRY_TAG = CARRIER_TAGS.root + "   ";

/**
 * How a `[ROOT]` line states its reach count (user ruling 2026-12-27,
 * question 20, option B: every line stays, the count is said as what it is).
 * The count is sample cells, not a duration: `rootSweptSeconds` takes every
 * whole second that overlaps the root by half a second or more and
 * `computeRootReachability` reads the positions at each one's start — so a
 * 2.2 s root can hold three cells (383f093b r0 6:16 printed `for 2.2s — …
 * out of range/LoS for 3s`; 28 of the corpus's 333 lines had a count above
 * the root's length), the first cell can be read before the root landed,
 * and nothing says the cells were one stretch or that no cast was possible.
 * Display only: the listing rule (`ROOT_UNREACHABLE_MIN_S` cells) and the
 * sweep are unchanged.
 */
export function rootSampledSecondsPhrase(cells: number): string {
  return `in ${cells} sampled second${cells === 1 ? "" : "s"}`;
}
/** The pattern for `rootSampledSecondsPhrase` (group 1 = the count): the
 * prompt gate's (`checkRootSampledSeconds`), strict. */
export const ROOT_SAMPLED_SECONDS_RE_SRC = String.raw`in (\d+) sampled seconds?`;

/** The same count in either wording (group 1): `in N sampled seconds`, or
 * the `for Ns` a prompt rendered before 2026-12-27 carries. For the audit
 * readers that are also run over historical output (roundState's pinned
 * reference commit, the regression library's positive controls): scan5/t170,
 * roundState/controlReview and reconcile build theirs from it (codex review
 * 11 round 3, #1 — with the strict pattern they checked nothing there). */
export const ROOT_REACH_COUNT_ANY_WORDING_RE_SRC = String.raw`(?:in|for) (\d+)(?: sampled seconds?|s)`;

/** Printed under the `[ROOT]` legend when a `[ROOT]` line is rendered. */
export const ROOT_SAMPLED_SECONDS_LEGEND =
  "    `in N sampled seconds` on a [ROOT] line = N whole seconds, each overlapping the root by half a second or more and read from the positions at its start. N is a count of samples, not a duration: it can exceed the root's printed length, its first second can be read just before the root landed, and it is neither one continuous stretch nor proof that no cast was possible. On a healer's line N is the named ally's count; the root is listed on the count over all damaged allies together, which can be higher.";

/** Timeline inserts — significant instances only, one line each. */
export function formatRootReachabilityEntries(
  instances: IRootInstance[],
  ownerId: string,
  /** roster label for a unit id (cc-dr F-RT1's cast targets); absent = the
   * raw id */
  labelOf: (unitId: string) => string = (id) => id,
  /** roster label for a player NAME (FT board item, user ruling 2026-10-09:
   * the line printed raw character names — `(from Yuihorie's pet) rooted
   * enemy Fluxxy-Tichondrius-US`); absent = the names as they are */
  labelOfName?: (name: string) => string,
  describeMovementRestriction = false,
): Array<{ atSeconds: number; line: string }> {
  return instances
    .filter((r) => r.significant)
    .map((r) => {
      const rooted = labelOfName ? labelOfName(r.rootedName) : r.rootedName;
      const who = r.rootedId === ownerId ? `[YOU] ${rooted}` : rooted;
      const side = r.rootedIsFriendly ? "friendly" : "enemy";
      const from =
        labelOfName && r.sourcePlayerName
          ? `${labelOfName(r.sourcePlayerName)}${r.sourceKind ? `'s ${r.sourceKind}` : ""}`
          : r.sourceLabel;
      const head = `${r.spellName} (from ${from}) rooted ${side} ${who} (${r.rootedRole}) for ${r.durationSeconds.toFixed(1)}s`;
      // cc-dr F-RT1: a rooted unit that cast on others meanwhile was not
      // locked out — say what it did instead of "worked like hard CC"
      const acted = r.castsOnOthers?.length
        ? `cast ${r.castsOnOthers.length} spell${r.castsOnOthers.length === 1 ? "" : "s"} on others meanwhile (${r.castsOnOthers.map((c) => `${c.spellName} → ${labelOf(c.destId)}`).join(", ")})`
        : undefined;
      const ally = r.worstAlly
        ? labelOfName
          ? labelOfName(r.worstAlly.name)
          : r.worstAlly.name
        : "a damaged ally";
      const position =
        r.rootedRole === "melee"
          ? `nearest enemy beyond ${CLOSE_RANGE_YARDS}yd ${rootSampledSecondsPhrase(r.unreachableSeconds)}`
          : r.rootedRole === "healer"
            ? `${ally} (taking damage) out of range/LoS ${rootSampledSecondsPhrase(r.worstAlly?.seconds ?? r.unreachableSeconds)}`
            : `no enemy in range/LoS ${rootSampledSecondsPhrase(r.unreachableSeconds)}`;
      let why: string;
      if (describeMovementRestriction)
        why = `${position} — position-based reach estimate${acted ? ` — ${acted}` : ""}`;
      else if (r.bundleLandedOnOther && !acted)
        why = position;
      else if (r.rootedRole === "melee")
        why = `${position} — could not attack; ${acted ?? "this stretch worked like hard CC"}`;
      else if (r.rootedRole === "healer")
        why = `${position} — could not be healed; ${acted ?? "this stretch worked like hard CC on the healer"}`;
      else why = `${position} — could not attack`;
      return {
        atSeconds: r.atSeconds,
        line: `${ROOT_ENTRY_TAG}${head} — ${why}`,
      };
    });
}
