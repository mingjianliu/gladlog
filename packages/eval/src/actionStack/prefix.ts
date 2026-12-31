/**
 * prefix.ts — "rows logged after the asked place never change the answer":
 * the check the action stack's adapter is accepted on (round 3, 2026-12-31).
 *
 * A question names its place in the log (`Cut`). It is asked of the whole
 * round at that place, and of the round cut there after its last row — parsed
 * anew from the lines written by then (`rawPrefix.ts`) — and the two answers
 * must be the same.
 * Three things the first version of the check could not see are here on
 * purpose: a cut in the middle of a millisecond (by line), an interval's
 * answer against the point answers inside it, and the readers' own entries
 * (`refused`, `beforePress`, `downThrough`) beside the stack's.
 */
import {
  cdReadiness,
  unitCooldownEntry,
  unitCooldownReadiness,
  unitCooldownThroughout,
} from "@gladlog/analysis/src/utils/cooldowns";
import type { RawStreams } from "@gladlog/analysis/src/utils/rawStreams";
import {
  attachStackRound,
  type Readiness,
  type StackAnswer,
  stackHolds,
  stackProvider,
  stackRoundOfUnit,
  STANDING,
} from "@gladlog/analysis/src/utils/stackReadiness";
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

/** The rows a question may read: those before its millisecond, all of that
 * millisecond too, or the ones the log wrote before a given line. */
export type Cut = "before" | "after" | { readonly line: number };

export type Read =
  | "cooldown"
  | "span"
  | "control"
  | "gcd"
  | "life"
  | "reach"
  | "refused"
  | "beforePress"
  | "downThrough";

export interface Question {
  read: Read;
  unitId: string;
  spellId: string;
  ms: number;
  cut: Cut;
  targetId?: string;
  /** the button's own state, whoever it would go to */
  button?: true;
  /** `control`: a press at the unit itself (default) or at another */
  onSelf?: boolean;
  /** `downThrough`: the stretch's other end (its rows are read to there) */
  toMs?: number;
}

type Timed = {
  timestamp?: number;
  logLine?: { timestamp?: number; lineIndex?: number };
};

/** Is a row at `ms` / `line` inside the prefix? A line cut goes by both: a row
 * the log wrote later is later, whatever its clock says. One of the asked
 * millisecond without a line number is outside it: the log does not say.
 * Written out here on its own: the adapter's is under test
 * (`roundPrefix.ts`). */
export function inPrefix(
  at: number,
  line: number | undefined,
  ms: number,
  cut: Cut,
): boolean {
  if (!(at <= ms)) return false;
  if (typeof cut === "string") return at < ms || cut === "after";
  return line === undefined ? at < ms : line < cut.line;
}

function cutUnit(unit: ICombatUnit, ms: number, cut: Cut): ICombatUnit {
  const out: Record<string, unknown> = { ...unit };
  for (const [key, value] of Object.entries(unit)) {
    if (!Array.isArray(value)) continue;
    const kept = (value as Timed[]).filter((row) => {
      const at = row?.logLine?.timestamp ?? row?.timestamp;
      return at === undefined || inPrefix(at, row.logLine?.lineIndex, ms, cut);
    });
    if (kept.length < value.length) out[key] = kept;
  }
  return out as unknown as ICombatUnit;
}

/** The analysed round and its streams as they stood at the cut, for a round
 * built by hand that has no log: it keeps what a parser works out from a whole
 * round (`rawPrefix.ts` does not, and real logs are read there). The round's
 * own bounds stay: where a round ends (a trade, a leave) is known only
 * afterwards and says which questions are asked, never what they answer. */
export function cutRound(
  round: AtomicArenaCombat,
  streams: RawStreams,
  ms: number,
  cut: Cut,
): { round: AtomicArenaCombat; streams: RawStreams } {
  const at = (s: number) => Math.round(round.startTime + s * 1000);
  const lines = streams.roundLines;
  return {
    round: {
      ...round,
      units: Object.fromEntries(
        Object.entries(round.units).map(([id, u]) => [id, cutUnit(u, ms, cut)]),
      ),
      rawLines: [],
    } as unknown as AtomicArenaCombat,
    streams: {
      ...streams,
      castFailed: streams.castFailed.filter((f) =>
        inPrefix(at(f.tSeconds), f.lineIndex, ms, cut),
      ),
      manaSamples: streams.manaSamples.filter((m) =>
        inPrefix(at(m.tSeconds), undefined, ms, cut),
      ),
      // the line numbers stay: a row taken out leaves its place without a time
      ...(lines && {
        roundLines: {
          stamps: lines.stamps.map((t, i) => (inPrefix(t, i, ms, cut) ? t : NaN)),
          rows: lines.rows.filter(([i]) =>
            inPrefix(lines.stamps[i]!, i, ms, cut),
          ),
          // whose a unit is, and what it is, as the rows left said it
          ...(lines.facts && {
            facts: {
              roster: lines.facts.roster.filter(({ line }) =>
                inPrefix(lines.stamps[line]!, line, ms, cut),
              ),
              unsettled: lines.facts.unsettled,
            },
          }),
        },
      }),
    },
  };
}

const spanAt = <S extends { fromMs: number }>(
  spans: readonly S[] | undefined,
  ms: number,
) => spans?.filter((s) => s.fromMs <= ms).at(-1);

export interface Said {
  state: string;
  code?: string;
  readyMs?: number;
  /** through a reader's entry: what a rule that lets the ledger speak for an
   * unknown (`STANDING`) makes of it */
  taken?: "ready" | "down" | "neither";
}
const said = (a: StackAnswer | undefined): Said =>
  a
    ? {
        state: a.state,
        code: a.code,
        ...(a.readyMs !== undefined && { readyMs: a.readyMs }),
      }
    : { state: "none" };
/** …through a reader's entry: the stack's word, and what comes of it with the
 * ledger's beside it. */
const read = (r: Readiness | undefined): Said =>
  r
    ? {
        state: r.said,
        code: r.code,
        taken: STANDING.ready(r)
          ? "ready"
          : STANDING.down(r)
            ? "down"
            : "neither",
      }
    : { state: "none" };

/** The answer as the code under test gives it. */
export function answer(round: AtomicArenaCombat, q: Question): Said {
  const unit = round.units[q.unitId];
  // no row had named it by then
  if (!unit) return { state: "unknown", code: "not-listed-yet" };
  const held = stackRoundOfUnit(unit);
  if (!held) throw new Error("round not attached");
  const p = stackProvider();
  const s = (q.ms - round.startTime) / 1000;
  const { unitId, spellId, ms } = q;
  const target = q.targetId ?? unitId;
  switch (q.read) {
    case "cooldown":
      return said(
        p.cooldown(
          held,
          unitId,
          spellId,
          ms,
          q.button ? undefined : target,
          q.cut,
        ),
      );
    case "gcd":
      return said(p.gcd(held, unitId, spellId, ms, q.cut));
    case "life":
      return said(p.life(held, unitId, ms, q.cut));
    case "reach":
      return said(p.reach(held, unitId, spellId, target, ms, q.cut));
    case "control":
      return said(p.control(held, unitId, spellId, q.onSelf ?? true, ms, q.cut));
    case "span":
      return said(
        spanAt(stackHolds(held, unitId, spellId, q.onSelf ?? true), ms),
      );
    case "refused": {
      const entry = unitCooldownEntry(unit, round, spellId);
      if (!entry) return { state: "none" };
      const row = { lineIndex: typeof q.cut === "string" ? undefined : q.cut.line };
      return read(cdReadiness(entry, s, { target, row }));
    }
    case "beforePress":
      return read(
        unitCooldownReadiness(unit, round, spellId, s, {
          before: true,
          target,
        }),
      );
    case "downThrough":
      return read(
        unitCooldownThroughout(
          unit,
          round,
          spellId,
          s,
          (q.toMs! - round.startTime) / 1000,
        ),
      );
  }
}

export interface Mismatch {
  /** `decision`: the stack says the same and a refused press is still taken
   * another way — its ledger is the one of the row's own place, so a later row
   * got in. `ledger`: the same at a question that is not about a logged row,
   * where the ledger beside an unknown is the whole round's, as every reader
   * has it today: counted, no violation. */
  kind: "state" | "decision" | "ledger" | "code" | "readyMs";
  whole: Said;
  cut: Said;
}

/** What the rows after the question's place changed, or undefined. */
export function prefixMismatch(
  whole: AtomicArenaCombat,
  streams: RawStreams,
  q: Question,
  /** the cut round, when the caller keeps it for the next question */
  prefix = (() => {
    const c = cutRound(whole, streams, q.toMs ?? q.ms, q.cut);
    attachStackRound(c.round, c.streams);
    return c.round;
  })(),
): Mismatch | undefined {
  // In the cut round every row left is past, so it is asked after all of them:
  // a row the asked place includes and the adapter overlooks is a difference
  // too (both rounds would miss it alike if both were asked the same way).
  const [a, b] = [
    answer(whole, q),
    answer(prefix, q.read === "refused" ? q : { ...q, cut: "after" }),
  ];
  const kind =
    a.state !== b.state
      ? "state"
      : a.taken !== b.taken
        ? q.read === "refused"
          ? "decision"
          : "ledger"
        : a.code !== b.code
        ? "code"
        : a.readyMs !== b.readyMs
          ? "readyMs"
          : undefined;
  return kind && { kind, whole: a, cut: b };
}

/** An interval's answer against the point answers inside it: what a span says
 * of `ms`, and "down all through" against every tenth of a second of it. */
export function pointIntervalMismatch(
  round: AtomicArenaCombat,
  q: Question,
): { ms: number; interval: Said; point: Said } | undefined {
  // a span is the button's own state, whoever it would go to; "down all
  // through" is asked at the presser
  const point = (ms: number) =>
    answer(round, {
      ...q,
      read: q.read === "span" ? "control" : "cooldown",
      ms,
      cut: "after",
    });
  const interval = answer(round, q);
  if (q.read === "span") {
    const at = point(q.ms);
    return at.state === interval.state
      ? undefined
      : { ms: q.ms, interval, point: at };
  }
  if (q.read !== "downThrough" || interval.state !== "down") return undefined;
  for (let ms = q.ms; ms <= q.toMs!; ms += 100) {
    const at = point(ms);
    if (at.state !== "down") return { ms, interval, point: at };
  }
  return undefined;
}
