/**
 * The magic that landed through a Cloak of Shadows 31224 (user ruling
 * 2026-12-26, FIX-CLOAK-SHARE). The press gives about a second of magic
 * immunity; the rest of the aura is −200 % SPELL hit, which an attack that
 * rolls to hit as melee or ranged never asks (`cloakOfShadows.ts`: after the
 * first second 3.3 % of 487 melee-roll and 0 of 71 ranged-roll magic hits
 * missed). KILL ATTEMPTS counted every magic hit under the aura as covered by
 * it — full17 round 8, 3:02: 237k of Black Arrow and its kin that all landed
 * made the Cloak "a full immunity" of the attempt.
 *
 * What leaves the covered numerator is this and no more: a direct hit, landed
 * (a shield may have eaten it), of a spell DB2 classes Melee or Ranged, a
 * second or more after the real press. It stays in the total. The class
 * alone decides: a Melee-class spell that cannot miss leaves too when it
 * landed (Virulent Plague's Erupt 1241167). A periodic tick, a spell of no
 * known class (a cannot-miss one among them), a mixed-school hit (never
 * covered) and what the Cloak refused are read as before.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { CLOAK_OF_SHADOWS_ID } from "../data/cloakOfShadowsLabel";
import { isWeaponClassAttackRow } from "../data/spellDamageClass";
import { CLOAK_FIRST_PART_S } from "./cloakOfShadows";
import { pressMatchesAuraStart } from "./enemyDefensives";
import { SPLIT_ABSORB_LEAD_MS } from "./killingBlow";

/** The longest one press keeps the aura up: DB2 5 s, and Ethereal Cloak's
 * 2 s. An aura row that starts later than this after a press is not its. */
export const CLOAK_LONGEST_S = 7;

/** The absorb row of a hit and the hit's own row are this close (the hit
 * pairing's log-clock slack; full17 round 8: 1 ms). */
const ABSORB_TO_HIT_SLACK_MS = SPLIT_ABSORB_LEAD_MS;

const isPeriodic = (row: { logLine: { event: string } }): boolean =>
  row.logLine.event.includes("PERIODIC");

/**
 * The press behind a Cloak aura that starts at `auraStartMs`: the latest
 * logged cast it can be from. An aura applied again inside one press keeps
 * that press, so it opens no second immunity of its own. Undefined when the
 * log shows no such cast — nothing is inferred then.
 */
export function cloakPressMs(
  rogue: Pick<ICombatUnit, "spellCastEvents">,
  auraStartMs: number,
): number | undefined {
  let press: number | undefined;
  for (const c of rogue.spellCastEvents ?? []) {
    if (
      c.spellId !== CLOAK_OF_SHADOWS_ID ||
      c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS
    )
      continue;
    const ms = c.logLine.timestamp;
    const lateMs = auraStartMs - ms;
    if (
      pressMatchesAuraStart(ms / 1000, auraStartMs / 1000) ||
      (lateMs >= 0 && lateMs <= CLOAK_LONGEST_S * 1000)
    )
      press = Math.max(press ?? -Infinity, ms);
  }
  return press;
}

type AbsorbRow = ICombatUnit["absorbsIn"][number];

/** One hit a shield ate from: the amount its own row states, and whether the
 * hit is one that landed through the Cloak. */
interface IAbsorbedHit {
  ms: number;
  /** the hit row's place in the log; absent in an old stored document */
  line?: number;
  absorbed: number;
  through: boolean;
}

/** Give up on a knot of rows after this many steps; its rows stay covered. */
const PAIRING_MAX_STEPS = 5_000;

/**
 * Of one attacker's one spell, the absorb rows that are certainly part of a
 * hit that landed through. A `SPELL_ABSORBED` row says neither whether its hit
 * was a tick nor when the hit landed (its stamp can be a millisecond off the
 * hit's: full17 round 8), so the hit's own row answers both. The game writes a
 * hit's absorb rows just before the hit (`nilAttackerAbsorbs.ts`; 16 archives,
 * 2026-12-31: they add up there for 125,495 hits, only after it for 2, only
 * across another hit of the spell for 3), so a row can only be of the next hit
 * in the log. A hit takes rows whose amounts add up to
 * exactly what it states was absorbed — one per shield — and a row goes to one
 * hit. Every way to explain the most hits is tried; a row that some of them
 * leave out, or give to a hit that was not through, stays covered.
 */
function rowsOfHitsThrough(
  rows: readonly AbsorbRow[],
  /** every hit of that spell, the ones no shield touched too */
  everyHit: readonly IAbsorbedHit[],
): AbsorbRow[] {
  const at = (a: AbsorbRow) => a.logLine.timestamp;
  const hits = everyHit.filter((h) => h.absorbed > 0);
  const inOrder = everyHit.every((h) => h.line !== undefined);
  /** Can this row be a shield's part of this hit? Without the log lines the
   * stamps are all there is: not later than the hit. */
  const canBeOf = (r: AbsorbRow, hit: IAbsorbedHit): boolean => {
    if (Math.abs(at(r) - hit.ms) > ABSORB_TO_HIT_SLACK_MS) return false;
    const line = r.logLine.lineIndex;
    if (line === undefined || !inOrder) return at(r) <= hit.ms;
    return (
      line < hit.line! &&
      !everyHit.some((h) => line < h.line! && h.line! < hit.line!)
    );
  };
  const amount = (a: AbsorbRow) => Math.abs(Number(a.absorbedAmount) || 0);
  const out: AbsorbRow[] = [];
  // knots: rows and hits chained by gaps no longer than the slack
  const all = [
    ...rows.map((row) => ({ ms: at(row), row, hit: undefined })),
    ...hits.map((hit) => ({ ms: hit.ms, row: undefined, hit })),
  ].sort((a, b) => a.ms - b.ms);
  for (let i = 0; i < all.length;) {
    let j = i + 1;
    while (
      j < all.length &&
      all[j]!.ms - all[j - 1]!.ms <= ABSORB_TO_HIT_SLACK_MS
    )
      j++;
    const knot = all.slice(i, j);
    i = j;
    const its = knot.flatMap((k) => (k.row ? [k.row] : []));
    const eaten = knot.flatMap((k) => (k.hit ? [k.hit] : []));
    if (its.length === 0 || !eaten.some((h) => h.through)) continue;

    let steps = 0;
    let best = 0;
    /** rows through in every best explanation so far */
    let sure = new Set<AbsorbRow>();
    const taken = new Map<AbsorbRow, IAbsorbedHit>();
    const explain = (n: number, explained: number): void => {
      if (explained + eaten.length - n < best || steps > PAIRING_MAX_STEPS)
        return;
      const hit = eaten[n];
      if (!hit) {
        const through = its.filter((r) => taken.get(r)?.through);
        sure = new Set(
          explained > best ? through : through.filter((r) => sure.has(r)),
        );
        best = explained;
        return;
      }
      const near = its.filter((r) => canBeOf(r, hit));
      const pick = (k: number, left: number): void => {
        if (++steps > PAIRING_MAX_STEPS) return;
        if (left === 0) return explain(n + 1, explained + 1);
        for (let q = k; q < near.length; q++) {
          const r = near[q]!;
          if (taken.has(r) || amount(r) === 0 || amount(r) > left) continue;
          taken.set(r, hit);
          pick(q + 1, left - amount(r));
          taken.delete(r);
        }
      };
      pick(0, hit.absorbed);
      explain(n + 1, explained);
    };
    explain(0, 0);
    if (steps <= PAIRING_MAX_STEPS) out.push(...sure);
  }
  return out;
}

/**
 * The target's rows that landed through its Cloak, to be read by the same
 * damage reader as the whole (`killAttemptDamageBySchool`), so the two agree
 * on what counts. A hit is one instant, its own row's: what a shield ate of it
 * leaves with the rest of it, or stays with it. Undefined with no press to
 * count the second from.
 */
export function cloakLandedThroughRows(
  /** the target with the rows the share counts */
  target: Pick<ICombatUnit, "spellCastEvents" | "damageIn" | "absorbsIn">,
  auraStartMs: number,
  /** the target with every row of the round: a hit's own row can lie past
   * the edge its absorb row is inside of */
  round: Pick<ICombatUnit, "damageIn" | "missesIn">,
): Pick<ICombatUnit, "damageIn" | "absorbsIn"> | undefined {
  const press = cloakPressMs(target, auraStartMs);
  if (press === undefined) return undefined;
  const afterMs = press + CLOAK_FIRST_PART_S * 1000;
  const isThrough = (h: {
    spellId?: string | null;
    logLine: { event: string; timestamp: number; lineIndex?: number };
  }): boolean =>
    h.logLine.timestamp >= afterMs &&
    !isPeriodic(h) &&
    isWeaponClassAttackRow(h.logLine.event, h.spellId);
  const damageIn = (target.damageIn ?? []).filter(isThrough);

  const keyOf = (attackerId: string | undefined, spellId: string) =>
    `${attackerId ?? ""}|${spellId}`;
  const rowsOf = new Map<string, AbsorbRow[]>();
  for (const a of target.absorbsIn ?? []) {
    if (!a.attackSpellId || !isWeaponClassAttackRow("", a.attackSpellId))
      continue;
    const k = keyOf(a.attackerId, a.attackSpellId);
    rowsOf.set(k, [...(rowsOf.get(k) ?? []), a]);
  }
  const hitsOf = new Map<string, IAbsorbedHit[]>();
  const addHit = (
    h: Parameters<typeof isThrough>[0] & { srcUnitId?: string },
    absorbed: number,
  ): void => {
    const k = keyOf(h.srcUnitId, h.spellId ?? "");
    if (!rowsOf.has(k)) return;
    hitsOf.set(k, [
      ...(hitsOf.get(k) ?? []),
      {
        ms: h.logLine.timestamp,
        line: h.logLine.lineIndex,
        absorbed,
        through: isThrough(h),
      },
    ]);
  };
  for (const d of round.damageIn ?? []) addHit(d, d.absorbed ?? 0);
  for (const m of round.missesIn ?? [])
    if (m.missType === "ABSORB") addHit(m, m.amount);
  const absorbsIn = [...rowsOf].flatMap(([k, rows]) =>
    rowsOfHitsThrough(rows, hitsOf.get(k) ?? []),
  );
  return { damageIn, absorbsIn };
}
