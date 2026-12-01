/* eslint-disable @typescript-eslint/no-explicit-any -- the checks walk the untyped legacy parse objects (match.units, damageIn, absorbsIn) by the hundred */
/**
 * scan5/ctx.ts — what `corpusFactScan5.ts` hands each class module per
 * captured owner context (one round as one owner saw it), and the small
 * shared readers every module uses. A module exports `CHECKS` (its check
 * names) and `run(ctx)`; it derives truth from the log rows directly, never
 * through the analysis predicate it audits (lookups — names, DB2 tables,
 * category maps — are fine).
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { firstDeathMs } from "@gladlog/analysis/src/utils/unitDeath";
import { LogEvent } from "@gladlog/parser-compat";

import type { MergeRule } from "../verify/merge";
import type { IContext } from "../verify/rounds";

/** where a violation was seen, kept for one that is judged after the walk */
export interface IViolationRef {
  where: string;
  archive: string;
  round: number;
  roundKey: string;
  start: number;
}
export type RecordViolation = (
  ref: IViolationRef,
  check: string,
  kind: string,
  atMs: number,
  factId: string,
  detail: string,
  line?: string,
) => void;

export interface IRoundCtx extends IContext {
  ref: IViolationRef;
  violate: (
    check: string,
    kind: string,
    atMs: number,
    factId: string,
    detail: string,
    line?: string,
  ) => void;
  bump: (check: string, n?: number) => void;
  /** first-seen-per-round guard for once-per-round work (inventories) */
  firstOwnerOfRound: boolean;
}

export const nameOf = (
  id: string | number | undefined,
  fallback = "",
): string =>
  id === undefined || id === ""
    ? fallback
    : getEnglishSpellName(String(id), fallback);
export const fmtS = (sec: number): string => {
  const t = Math.max(0, Math.floor(sec));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};
export const secOf = (mss: string): number => {
  const [m, s] = mss.split(":");
  return Number(m) * 60 + Number(s);
};
/**
 * `m:ss  [REFLECTED]   <caster pid>'s X reflected[ ×N] by <reflector pid>[
 * (came back for Nk)]` — the one reading of the line for every scan of it
 * (GH #203: scan5/fact9 and scan5/pets could not read `reflected ×N by`
 * after the producer began printing the count, and judged those lines as
 * absent).
 */
const REFLECTED_LINE_RE =
  /^\s*(\d+:\d\d)\s+\[REFLECTED\]\s+(\d+)\([^)]*\)'s (.+?) reflected(?: ×(\d+))? by (\d+)\([^)]*\)(?: \(came back for (\d+)k\))?/;
/** the `reflected[ ×N] by` joint, for a scan whose caster is not a pid label */
export const REFLECTED_BY_SRC = String.raw`reflected(?: ×\d+)? by`;
export function parseReflectedLine(l: string): {
  sec: number;
  casterPid: string;
  spell: string;
  /** the printed `×N`, 1 when the line has none */
  count: number;
  reflectorPid: string;
  /** `came back for Nk`, null when the line has none */
  backK: number | null;
} | null {
  const m = REFLECTED_LINE_RE.exec(l);
  if (!m) return null;
  return {
    sec: secOf(m[1]!),
    casterPid: m[2]!,
    spell: m[3]!,
    count: m[4] !== undefined ? Number(m[4]) : 1,
    reflectorPid: m[5]!,
    backK: m[6] !== undefined ? Number(m[6]) : null,
  };
}
export const ev = (a: any): string => a.logLine?.event;
export const tsOf = (a: any): number => a.logLine?.timestamp ?? a.timestamp;
export const APPLIED = LogEvent.SPELL_AURA_APPLIED as string;
export const REMOVED = LogEvent.SPELL_AURA_REMOVED as string;
export const REFRESH = LogEvent.SPELL_AURA_REFRESH as string;
export const SUCCESS = LogEvent.SPELL_CAST_SUCCESS as string;
export const ABSORBED = LogEvent.SPELL_ABSORBED as string;
export const successesOf = (u: any): any[] =>
  ((u.spellCastEvents ?? []) as any[]).filter((c) => ev(c) === SUCCESS);
/** a unit's first death (the product's `firstDeathMs`) */
export const deathMs = (u: any): number => firstDeathMs(u);
/** "0.87M" / "110k" / "950" → its value and half its last printed digit */
export function amountOf(s: string): { v: number; half: number } | undefined {
  const m = /^([\d.]+)([kM]?)$/.exec(s);
  if (!m) return undefined;
  const mul = m[2] === "M" ? 1e6 : m[2] === "k" ? 1e3 : 1;
  const dec = m[1]!.includes(".") ? m[1]!.split(".")[1]!.length : 0;
  return { v: Number(m[1]) * mul, half: (mul / 10 ** dec) * 0.5 };
}

export interface IScanModule {
  CHECKS: readonly string[];
  /** the raw DB2 tables a check reads from the datagen cache (`db2Cache.ts`),
   * by check: a selected check whose table is missing stops the run */
  DB2_TABLES?: Readonly<Record<string, readonly string[]>>;
  /** kinds counted but kept out of a check's total, as `${check}|${kind}` */
  OUT_OF_TOTAL?: ReadonlySet<string>;
  /** kinds kept out of the total that no fixed list can name (the kind is
   * built from the row: a spell name, a length) — asked of every kind */
  outOfTotalKind?: (check: string, kind: string) => boolean;
  /** whole checks kept out of the total (T314): an inventory, an occasion,
   * a measurement or another check's rows split again — by the check's own
   * definition no row of it says a rendered line is false. Every kind of
   * such a check prints `[not in the total]`. Names must be in `CHECKS`. */
  MEASURED_ONLY?: ReadonlySet<string>;
  /** whole checks that count a gap in the product's model which no rendered
   * line states (T314): reported in their own section, and in or out of the
   * total by the one switch `MODEL_GAPS_IN_TOTAL` (corpusFactScan5.ts).
   * Names must be in `CHECKS`. */
  MODEL_GAP?: ReadonlySet<string>;
  run: (ctx: IRoundCtx) => void;
  /** optional lines printed after the checks (inventories) */
  report?: () => string[];
  /** the accumulators `report` and `finalize` read, across processes */
  state?: () => object;
  load?: (s: never) => void;
  merge?: Record<string, MergeRule>;
  /** violations that need the whole run: judged once, on the merged state */
  finalize?: (record: RecordViolation) => void;
}
