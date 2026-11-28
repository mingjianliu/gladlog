/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, casts, aura rows) */
/**
 * scan5/t335.ts — pipeline T335 / T336: which ledger presses of two
 * cooldowns have a cast row of their own, and what stands beside the ones
 * the model has impossible. A count, step 1 of both tickets; nothing here is
 * a product error and every kind is out of the total.
 *
 *  - Soul Immolation 1241937 (T335). Undying Embers 1272405 ("Soul
 *    Immolation has a 25 % chance to reignite after it expires, reapplying
 *    its effect") is the candidate for a row read as a press.
 *  - Guardian Spirit 47788 (T336). Divine Hymn 64843 ("You gain Guardian
 *    Spirit while channeling Divine Hymn") is the candidate.
 *
 * `pressRow`, once per round, per ledger press (`extractMajorCooldowns`) of
 * the two: kind = `<spell> | <possible | impossible>, <cast row | no cast
 * row>`. `impossible` is the product's own reading, as scan5/t316 takes it:
 * a press after the entry's first, not a free one, that `cdAvailableAt` and
 * `cdMaybeAvailableAt` both deny. `cast row` = a SPELL_CAST_SUCCESS of the
 * spell by the unit within `ROW_S` of the ledger's time.
 *
 * The detail of an impossible press, and of one with no cast row, carries:
 *  - Soul Immolation — whether the unit holds Undying Embers
 *    (COMBATANT_INFO), the unit's own aura rows of the spell from the press
 *    before to the press (event and second), whether the aura was up just
 *    before the press, and the seconds from its last REMOVED to the press;
 *  - Guardian Spirit — the cast row's target against the aura's, the unit's
 *    Divine Hymn cast rows and own Divine Hymn aura rows in the `HYMN_S`
 *    around the press, relative to it.
 *
 * What the passes found (wsl2 base capture, 605 | the 12.1.5 files):
 *  - Soul Immolation (job T335-1): presses 225 | 414, every one with a cast
 *    row bar 1; the 7 | 4 impossible ones are real cast rows 4.5–14.1 s
 *    after another. The reignite is a different row — an application with
 *    no cast row in the second the aura left, 60 | 102 among holders, 0 | 0
 *    among the others — and the ledger does not read it. The hypothesis is
 *    struck; no mechanism for the 11 (T335 stays a FLAG).
 *  - Guardian Spirit (jobs T335-1 → T336-2): presses 1,238 | 346, with no
 *    cast row 4 | 0, impossible 3 | 0 — each on a Divine Hymn cast row.
 *    With `CAST_BORNE_AURA_IDS` (T336): no cast row 1 | 0 (an entry's first
 *    press, the aura on another unit, no Hymn), impossible 0 | 0.
 *
 * `report()` adds, for Soul Immolation by Undying Embers held / not: the
 * presses, the impossible ones, and every own application of the aura
 * (APPLIED / REFRESH) split by a cast row beside it or none, the ones with
 * none by the whole seconds since the aura last left — a reignite "after it
 * expires" lands in second 0.
 */
import {
  cdAvailableAt,
  cdMaybeAvailableAt,
  cdSecondsUntilReady,
  extractMajorCooldowns,
  type IMajorCooldownInfo,
} from "@gladlog/analysis/src/utils/cooldowns";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import {
  getPlayerTalentRanks,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";

import {
  APPLIED,
  ev,
  type IRoundCtx,
  REFRESH,
  REMOVED,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = ["pressRow"] as const;

const SOUL_IMMOLATION = "1241937";
const GUARDIAN_SPIRIT = "47788";
const UNDYING_EMBERS = "1272405";
const DIVINE_HYMN = "64843";
const TARGETS: Readonly<Record<string, string>> = {
  [SOUL_IMMOLATION]: "Soul Immolation",
  [GUARDIAN_SPIRIT]: "Guardian Spirit",
};
const READINGS = [
  "possible, cast row",
  "possible, no cast row",
  "impossible, cast row",
  "impossible, no cast row",
] as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set(
  Object.values(TARGETS).flatMap((n) =>
    READINGS.map((r) => `pressRow|${n} | ${r}`),
  ),
);

/** a cast row this close to the ledger's time is the press's own */
const ROW_S = 0.3;
const HYMN_S = 10;

interface IEmbers {
  units: number;
  presses: number;
  impossible: number;
  /** own applications of the aura with / without a cast row beside them */
  appliedWithRow: number;
  appliedNoRow: number;
  /** the ones without, by whole seconds since the aura last left (`first`
   * when it had not been up before) */
  noRowSinceOff: Record<string, number>;
}
let embers: Record<string, IEmbers> = {};
const embersOf = (k: string): IEmbers =>
  (embers[k] ??= {
    units: 0,
    presses: 0,
    impossible: 0,
    appliedWithRow: 0,
    appliedNoRow: 0,
    noRowSinceOff: {},
  });

function before(cd: IMajorCooldownInfo, t: number): IMajorCooldownInfo {
  const keep = (c: { timeSeconds: number }) => c.timeSeconds < t;
  return {
    ...cd,
    casts: cd.casts.filter(keep),
    ...(cd.sharedCasts ? { sharedCasts: cd.sharedCasts.filter(keep) } : {}),
  };
}

function holds(u: any, talent: string): boolean | undefined {
  const specId = parseInt(u?.spec ?? "", 10);
  const talents = u ? talentsOf(u) : undefined;
  if (Number.isNaN(specId) || !talents?.length) return undefined;
  const ranks = getPlayerTalentRanks(specId, talents);
  if (!ranks) return undefined;
  for (const [id, rank] of ranks) if (String(id) === talent) return rank > 0;
  return false;
}

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const sec = (ms: number) => (ms - ctx.legacy.startTime) / 1000;
  const rel = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`;
  for (const u of ctx.players as any[]) {
    let entries: IMajorCooldownInfo[];
    try {
      entries = extractMajorCooldowns(u, ctx.legacy);
    } catch {
      continue;
    }
    const casts = successesOf(u);
    const rowsOf = (id: string): any[] =>
      casts.filter((c) => String(c.spellId) === id);
    const ownAura = (id: string): any[] =>
      ((u.auraEvents ?? []) as any[])
        .filter(
          (r) =>
            String(r.spellId) === id &&
            r.destUnitId === u.id &&
            (r.srcUnitId === undefined || r.srcUnitId === u.id),
        )
        .sort(
          (a, b) =>
            tsOf(a) - tsOf(b) ||
            (a.logLine?.lineIndex ?? 0) - (b.logLine?.lineIndex ?? 0),
        );
    for (const cd of entries) {
      const name = TARGETS[cd.spellId];
      if (!name || cd.isProcOnly) continue;
      const own = rowsOf(cd.spellId).map((c) => sec(tsOf(c)));
      const hasRow = (t: number) => own.some((x) => Math.abs(x - t) <= ROW_S);
      const isSoul = cd.spellId === SOUL_IMMOLATION;
      const held = isSoul ? holds(u, UNDYING_EMBERS) : undefined;
      const heldKey =
        held === undefined ? "talents unread" : held ? "held" : "not held";
      const aura = isSoul ? ownAura(SOUL_IMMOLATION) : [];
      if (isSoul) {
        const e = embersOf(heldKey);
        e.units += 1;
        let lastOff: number | undefined;
        let everUp = false;
        // the ledger's own bound (`roundEndMs`, not the scan context's
        // tighter playable end): a row after the round's end is in no
        // round (codex 85-tk-L8-T336-1 #3: two reignites 0.2 / 3.9 s past
        // it were counted). A row before the start stays, as the ledger
        // keeps a press made there.
        const endS = (roundEndMs(ctx.legacy) - ctx.legacy.startTime) / 1000;
        for (const r of aura) {
          const at = sec(tsOf(r));
          if (at > endS) continue;
          const e0 = ev(r);
          if (e0 === REMOVED) lastOff = at;
          if (e0 !== APPLIED && e0 !== REFRESH) continue;
          if (hasRow(at)) e.appliedWithRow += 1;
          else {
            e.appliedNoRow += 1;
            const k =
              e0 === REFRESH
                ? "refresh"
                : !everUp || lastOff === undefined
                  ? "first"
                  : String(Math.floor(at - lastOff));
            e.noRowSinceOff[k] = (e.noRowSinceOff[k] ?? 0) + 1;
          }
          everUp = true;
        }
      }
      for (const [i, c] of cd.casts.entries()) {
        const t = c.timeSeconds;
        const prior = before(cd, t);
        const impossible =
          i > 0 &&
          !c.freeRecast &&
          !cdAvailableAt(prior, t) &&
          !cdMaybeAvailableAt(prior, t);
        const row = hasRow(t);
        if (isSoul) {
          const e = embersOf(heldKey);
          e.presses += 1;
          if (impossible) e.impossible += 1;
        }
        ctx.bump("pressRow");
        let more = "";
        if (impossible || !row) {
          // an entry's first press has none before it
          const prev = prior.casts[prior.casts.length - 1] ?? c;
          const head =
            prev === c
              ? "the entry's first press"
              : `${(t - prev.timeSeconds).toFixed(1)}s after the press before (${hasRow(prev.timeSeconds) ? "cast row" : "no cast row"}), model ${cd.cooldownSeconds}s x${cd.charges ?? 1}${impossible ? `, ${cdSecondsUntilReady(prior, t).toFixed(1)}s short` : ""}`;
          if (isSoul) {
            const rows = aura
              .filter((r) => {
                const at = sec(tsOf(r));
                return at >= prev.timeSeconds - 0.5 && at <= t + 0.5;
              })
              .map(
                (r) =>
                  `${ev(r).replace("SPELL_AURA_", "")} ${rel(sec(tsOf(r)) - t)}`,
              );
            let up = false;
            let off: number | undefined;
            for (const r of aura) {
              const at = sec(tsOf(r));
              if (at >= t - ROW_S) break;
              if (ev(r) === APPLIED || ev(r) === REFRESH) up = true;
              else if (ev(r) === REMOVED) {
                up = false;
                off = at;
              }
            }
            const castRows = own
              .filter((x) => x > prev.timeSeconds - 0.5 && x < t + 0.5)
              .map((x) => rel(x - t));
            more = `${head}; Undying Embers ${heldKey}; aura ${up ? "up" : "down"} just before the press${off === undefined ? "" : `, last left ${(t - off).toFixed(1)}s before`}; own aura rows from the press before [${rows.join(", ")}]; cast rows [${castRows.join(", ")}]`;
          } else {
            const cast = rowsOf(GUARDIAN_SPIRIT).find(
              (x) => Math.abs(sec(tsOf(x)) - t) <= ROW_S,
            );
            let auraDest: string | undefined;
            for (const d of ctx.units as any[])
              for (const r of (d.auraEvents ?? []) as any[])
                if (
                  String(r.spellId) === GUARDIAN_SPIRIT &&
                  r.srcUnitId === u.id &&
                  ev(r) === APPLIED &&
                  Math.abs(sec(tsOf(r)) - t) <= ROW_S
                )
                  auraDest = d.id as string;
            const who = (id: string | undefined) =>
              id === undefined ? "none" : id === u.id ? "self" : "another unit";
            const hymnCasts = rowsOf(DIVINE_HYMN)
              .map((x) => sec(tsOf(x)) - t)
              .filter((x) => Math.abs(x) <= HYMN_S)
              .map(rel);
            const hymnAura = ownAura(DIVINE_HYMN)
              .filter((r) => Math.abs(sec(tsOf(r)) - t) <= HYMN_S)
              .map(
                (r) =>
                  `${ev(r).replace("SPELL_AURA_", "")} ${rel(sec(tsOf(r)) - t)}`,
              );
            more = `${head}; cast row target ${who(cast?.destUnitId)}, aura went up on ${who(auraDest)}; Divine Hymn cast rows [${hymnCasts.join(", ")}], own Divine Hymn aura rows [${hymnAura.join(", ")}]`;
          }
        }
        ctx.violate(
          "pressRow",
          `${name} | ${impossible ? "impossible" : "possible"}, ${row ? "cast row" : "no cast row"}`,
          ctx.start + t * 1000,
          `${ctx.roundKey}|${u.id}|${cd.spellId}|${Math.floor(t * 10)}`,
          `${u.spec} ${name} ${cd.spellId} at ${t.toFixed(1)}s${more ? `: ${more}` : ""}`,
        );
      }
    }
  }
}

export function report(): string[] {
  const out = [
    "t335 — Soul Immolation by Undying Embers 1272405 held / not: entries, ledger presses, impossible ones; own applications of the aura with a cast row beside them / with none, and the ones with none by whole seconds since the aura last left:",
  ];
  for (const [k, e] of Object.entries(embers).sort())
    out.push(
      `  ${k}: entries ${e.units}, presses ${e.presses}, impossible ${e.impossible}; applications with a cast row ${e.appliedWithRow}, with none ${e.appliedNoRow} (${
        Object.entries(e.noRowSinceOff)
          .sort((a, b) =>
            a[0].localeCompare(b[0], undefined, { numeric: true }),
          )
          .map(([s, n]) => `${s}:${n}`)
          .join(" ") || "-"
      })`,
    );
  return out;
}

export const state = () => ({ embers });
export const load = (s: ReturnType<typeof state>): void => {
  ({ embers } = s);
};
