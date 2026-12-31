/**
 * What became of the ranged attacks our side fired at a rogue inside their
 * Evasion 5277 (user ruling C, 2026-12-26; FIX-EVASION-RANGED). A dodge stops
 * ranged attacks as well as melee ones (three of four from the front, a fifth
 * from behind), and the `[ENEMY DEF]` line said nothing of them.
 *
 * A FACT beside the Evasion line, never a verdict: the signed verdict on
 * Evasion for a non-melee attack is `never` (`mitigationVerdicts.ts`), so a
 * ranged attack still never makes an ABILITIES INTO IMMUNITY/DR line, and no
 * candidate reads this. The attacks counted meet that section's own
 * conditions — `buildOffensiveWasteSummary` fills this from its one landing
 * pass — plus one: fired after the aura was up. A Rapid Fire begun before it
 * is no shot at an Evasion.
 *
 * One source for the clause, its legend and the gates that re-parse it.
 */
import { RANGED_SHOT_DAMAGE_IDS } from "../data/castDamageSpells";

/** Evasion, press and aura. */
export const EVASION_SPELL_ID = "5277";

/** The fewest attacks of one player that make the clause — the number the
 * melee reading of the same wall asks for (`WASTE_MIN_CASTS.unconditional`;
 * a test pins the two). */
export const EVASION_RANGED_MIN_CASTS = 2;

/**
 *  - `dodged` / `hit`: the log says so;
 *  - `absorbed`: a shield ate the hit whole — it got past the dodge and took
 *    no health;
 *  - `missed`: any other miss type;
 *  - `unread`: no result row, or several that disagree. A channel (Rapid
 *    Fire, Boomstick) that started is always this: no one projectile is its
 *    press's result. One refused at the press — a miss row of its own id
 *    within `CHANNEL_REFUSAL_MS` and no channel aura — has that result
 *    (full199 round 6, 0:20: cast and DODGE of 257044 in one millisecond, no
 *    257045 after them).
 */
export type RangedShotOutcome =
  "dodged" | "hit" | "absorbed" | "missed" | "unread";

/** How far from its press a channel's refusal is logged. Every Rapid Fire
 * refused in 126 archives has it 0–1 ms after the press (36 of 36); a
 * Boomstick's first projectile can be logged as early as that, under its own
 * id, so the time alone does not tell the two apart. */
export const CHANNEL_REFUSAL_MS = 50;

/** One row a press wrote on its target. */
export interface IShotRow {
  /** the id the log wrote, not the press it is read with */
  spellId: string;
  atMs: number;
  /** absent on a damage row */
  missType?: string;
  /** an aura it put up, on its target or on its caster, no attack: on a
   * channel, that it started */
  aura?: true;
}

const SHOT_OF_DAMAGE_ID: ReadonlyMap<string, string> = new Map(
  [...RANGED_SHOT_DAMAGE_IDS].map(([shot, damage]) => [damage, shot]),
);

/** Which shot a row belongs to: its own spell id, or the press whose result
 * is logged under that id (`RANGED_SHOT_DAMAGE_IDS`). Never the name — Black
 * Arrow's press 466930 hit while 468037, another hit called Black Arrow, was
 * dodged beside it (full10 round 9, 2:37). */
export function rangedShotKey(spellId: string | null | undefined): string {
  return SHOT_OF_DAMAGE_ID.get(spellId ?? "") ?? spellId ?? "";
}

/** `channel`: the press itself, when it is a channel's. */
export function rangedShotOutcome(
  rows: readonly IShotRow[],
  channel?: { spellId: string; atMs: number },
): RangedShotOutcome {
  const attacks = rows.filter((r) => !r.aura);
  if (
    channel &&
    (attacks.length < rows.length ||
      attacks.some(
        (r) =>
          r.missType === undefined ||
          r.spellId !== channel.spellId ||
          Math.abs(r.atMs - channel.atMs) > CHANNEL_REFUSAL_MS,
      ))
  )
    return "unread";
  const kinds = new Set(
    attacks.map((r): RangedShotOutcome =>
      r.missType === undefined
        ? "hit"
        : r.missType === "DODGE"
          ? "dodged"
          : r.missType === "ABSORB"
            ? "absorbed"
            : "missed",
    ),
  );
  return kinds.size === 1 ? [...kinds][0]! : "unread";
}

export type RangedShotTally = Record<RangedShotOutcome, number>;

export function tallyRangedShots(
  outcomes: readonly RangedShotOutcome[],
): RangedShotTally {
  const t: RangedShotTally = {
    dodged: 0,
    hit: 0,
    absorbed: 0,
    missed: 0,
    unread: 0,
  };
  for (const o of outcomes) t[o]++;
  return t;
}

/** One player's ranged attacks into one Evasion. */
export interface IRangedIntoEvasion {
  casterName: string;
  targetId: string;
  /** the aura's start, as its `[ENEMY DEF]` line has it (`atSeconds`) */
  fromSeconds: number;
  casts: Array<{
    spellId: string;
    /** when it was fired, seconds from the round's start */
    firedAtSeconds: number;
    outcome: RangedShotOutcome;
  }>;
}

/** Words of each outcome, in the order the clause lists them. */
const OUTCOME_WORDS: ReadonlyArray<[RangedShotOutcome, string]> = [
  ["dodged", "dodged"],
  ["hit", "hit"],
  ["absorbed", "absorbed whole"],
  ["missed", "missed otherwise"],
  ["unread", "with no single result logged"],
];

export const RANGED_INTO_EVASION_WORDS = "ranged attacks fired into it by";

/** ` | 4 ranged attacks fired into it by 2(MHunter): 3 dodged, 1 hit`; ""
 * when nobody fired enough of them. */
export function rangedIntoEvasionClause(
  shots: readonly IRangedIntoEvasion[],
  pid: (name: string) => string,
): string {
  if (shots.length === 0) return "";
  return ` | ${shots
    .map((s) => {
      const t = tallyRangedShots(s.casts.map((c) => c.outcome));
      const parts = OUTCOME_WORDS.filter(([k]) => t[k] > 0).map(
        ([k, words]) => `${t[k]} ${words}`,
      );
      return `${s.casts.length} ${RANGED_INTO_EVASION_WORDS} ${pid(s.casterName)}: ${parts.join(", ")}`;
    })
    .join("; ")}`;
}

export const RANGED_INTO_EVASION_LEGEND: readonly string[] = [
  `    \`N ${RANGED_INTO_EVASION_WORDS} X: …\` on an Evasion line = what the log shows became of X's aimed ranged attacks fired and landed`,
  `    while it was up — only abilities that each made at least 5% of X's damage this round, from ${EVASION_RANGED_MIN_CASTS} of them; other attacks are not`,
  "    counted. `absorbed whole` = a shield took all of it; `with no single result logged` = a multi-hit ability, or no result row.",
  "    A record of outcomes, not a judgement: a ranged attack into Evasion can hit, and firing them is not called a mistake here;",
];

/** One player's clause on a rendered line, in numbers. */
export interface IRenderedRangedIntoEvasion {
  /** the shooter's printed id, `2(MHunter)` */
  who: string;
  counts: RangedShotTally;
  total: number;
  /** the counts listed behind it, added up; NaN on a word none of ours */
  listed: number;
}

/** Every clause of a rendered line (none: []). */
export function readRangedIntoEvasionClauses(
  line: string,
): IRenderedRangedIntoEvasion[] {
  const outcomeOf = new Map(OUTCOME_WORDS.map(([k, words]) => [words, k]));
  return [
    ...line.matchAll(
      new RegExp(
        String.raw`(\d+) ${RANGED_INTO_EVASION_WORDS} ([^:;|]+): ([^;|]+)`,
        "g",
      ),
    ),
  ].map((m) => {
    const counts = tallyRangedShots([]);
    let listed = 0;
    for (const part of m[3]!.trim().split(", ")) {
      const p = /^(\d+) (.+)$/.exec(part);
      const outcome = p && outcomeOf.get(p[2]!);
      if (outcome) counts[outcome] += Number(p[1]);
      listed += outcome ? Number(p[1]) : NaN;
    }
    return { who: m[2]!, counts, total: Number(m[1]), listed };
  });
}
