/**
 * The game version a log was recorded under, for a scan that pools rounds
 * across a patch (GH #160 item 3): one cooldown number per spell cannot be
 * right on both sides of a patch that changed it, so a pooled "impossible
 * recast" count or recast-ratio floor mixes two games. Named through the
 * product's own dated-rule question (`logIsFrom`) and go-live instants — a
 * round is on the side of a cutover the product's dated rules put it on.
 */
import type { IDatedCooldownRowRead } from "@gladlog/analysis/src/utils/cooldowns";
import { PATCH_121_GOLIVE_EPOCH_MS } from "@gladlog/analysis/src/utils/drAnalysis";
import {
  logDatedAt,
  logInstantOf,
  logIsFrom,
  PATCH_1215_ZONE_BAND_TAKES,
} from "@gladlog/analysis/src/utils/logEra";
import { PATCH_1215_GOLIVE_EPOCH_MS } from "@gladlog/analysis/src/utils/talents";

export const LOG_ERAS = ["pre-12.1", "12.1.0", "12.1.5"] as const;
export type LogEra = (typeof LOG_ERAS)[number];

/**
 * The era of a round, asked as the product asks it: `match` is the converted
 * match (it carries the clock offset its lines state), `parsedEpochMs` its
 * start. The 12.1.5 side is the product's dated reading (`logDatedAt` on
 * `logInstantOf`, with the go-live's own band side,
 * `PATCH_1215_ZONE_BAND_TAKES` — what `talentsOf` asks); the 12.1 side is
 * `logIsFrom` on the parsed epoch, as `drResetMsAt` asks it. The bare
 * `startTime` alone put a round parsed 6 h past its stated instant on the
 * wrong side of the go-live (codex 80-PIPE-50-B50-v1; T90 measured 125
 * such match-cutover pairs on 605 + wide).
 */
export function logEraOf(
  match: object | null | undefined,
  parsedEpochMs: number,
): LogEra {
  if (
    logDatedAt(
      {
        cutoverEpochMs: PATCH_1215_GOLIVE_EPOCH_MS,
        before: false,
        since: true,
        zoneBandTakes: PATCH_1215_ZONE_BAND_TAKES,
      },
      logInstantOf(match, parsedEpochMs),
    )
  )
    return "12.1.5";
  if (logIsFrom(parsedEpochMs, PATCH_121_GOLIVE_EPOCH_MS)) return "12.1.0";
  return "pre-12.1";
}

/** `counts[era][field] += n`, creating what is missing (an era, or any
 * other bucket key — a hotfix side, `hotfixSideKeys`) */
export function bumpEra<F extends string, K extends string = LogEra>(
  counts: Partial<Record<K, Record<F, number>>>,
  era: K,
  add: Record<F, number>,
): void {
  const row = (counts[era] ??= { ...add, ...zeroOf(add) });
  for (const k of Object.keys(add) as F[]) row[k] += add[k];
}
function zeroOf<F extends string>(add: Record<F, number>): Record<F, number> {
  return Object.fromEntries(Object.keys(add).map((k) => [k, 0])) as Record<
    F,
    number
  >;
}

/**
 * The hotfix eras of one priced cooldown (GH #160 item 3, pipeline T584):
 * for each `DATED_COOLDOWN_VALUES` number the product priced it with
 * (`unitDatedCooldownRowsOf`), `"<talent>[:<spec>]@<cutover day UTC>"` →
 * the side of that cutover the log's date read. A scan buckets its counts
 * by these, so a dated value's two sides are visible apart; a cooldown no
 * dated number touches has none.
 */
export function hotfixSideKeys(
  rows: readonly IDatedCooldownRowRead[],
): Record<string, "before" | "since"> {
  const out: Record<string, "before" | "since"> = {};
  for (const r of rows) {
    const day = new Date(r.cutoverEpochMs).toISOString().slice(0, 10);
    out[`${r.talentSpellId}${r.bySpec ? `:${r.bySpec}` : ""}@${day}`] = r.side;
  }
  return out;
}

/** `counts[key][side][field] += n` for every hotfix side of a record */
export function bumpHotfixSides<F extends string>(
  counts: Record<
    string,
    Partial<Record<"before" | "since", Record<F, number>>>
  >,
  sides: Record<string, "before" | "since">,
  add: Record<F, number>,
): void {
  for (const [key, side] of Object.entries(sides))
    bumpEra((counts[key] ??= {}), side, add);
}
