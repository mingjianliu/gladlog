/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t465.ts — ticket T465 (GH #256 AU1 AU2, GH #252 A7): an application
 * whose own REMOVED the log never wrote, closed by a later application's
 * REMOVED (or kept open for good). One shape, three readers; each check
 * counts the shape in the rows its reader walks, read straight from the log:
 * the unit's rows of that aura from that source, in log order, where an
 * APPLIED arrives while the previous application is still open (no REMOVED
 * since its APPLIED / REFRESH) and has been silent — no row, no tick of its
 * own — for longer than the aura can last. (A second APPLIED alone is no
 * mark: 605 79 of 1,987 | 1215 96 of 2,136 Dawnlight applications are
 * followed by one seconds later; nor is a copy with no aura row for 40 s
 * that ticks throughout.)
 *
 *  - `lostRemovedShieldClose` (AU1, offensiveWindows `kwShieldPressCloseS`):
 *    a self press of an R50 shield (`KW_HOLD_ENDS_AT_REMOVED_IDS`) whose
 *    close (`kwShieldPressCloseS`) lies past a later own APPLIED of the
 *    shield that came at or after press + its official length
 *    (`kwTimedPressLengthS`): the first run was over, its REMOVED lost, and
 *    the close is the later one's (`close past a later application`). A
 *    second APPLIED inside the length with one REMOVED for both (605, once:
 *    the shield was up throughout) is not the shape. Counted: every such
 *    press with a close.
 *  - `lostRemovedCopyOpen` (AU2, buffDuration `casterCopiesElsewhere`): a
 *    Dawnlight (431380, the hostile aura the reader prices) application by
 *    one caster on one unit — players, pets and creatures — that is still
 *    open, with no row for `DAWNLIGHT_MAX_SILENT_S`, when the caster's next
 *    APPLIED lands there (`applied while open`) or when the round ends
 *    (`never closed`) — and that the reader's own spans
 *    (`casterCopiesElsewhere`, `copyOpenOn`) hold open midway through the
 *    silent stretch. Counted: every application.
 *  - `lostRemovedCopyTicking` (the fix's other direction, codex
 *    85-tk-L5-T465-1 #1): a tick row of the caster's Dawnlight on a unit —
 *    damage, heal, or a SPELL_PERIODIC_MISSED a shield or an immunity ate —
 *    at an instant the reader has no open copy there (`tick on a copy read
 *    closed`). Counted: every tick row.
 *  - `lostRemovedCopyNonPeriodic`: a span of the reader on a copy with no
 *    tick that the reader ended itself — no REMOVED row at its end (`copy
 *    with no tick ended by the rule`; the two-missed-ticks rule is a
 *    periodic copy's only). Counted: every span with no tick.
 *  - `lostRemovedCopyRuleClose` (measured): the spans the reader ended by
 *    the rule (`LOST_REMOVED_MISSED_TICKS` on `copyTickPeriodMs`), and of
 *    them the ones whose silence — last tick or row to the next APPLIED or
 *    the round's end — is under `DAWNLIGHT_MAX_SILENT_S` (`ended on a
 *    silence under 30 s`): the closes the 30 s criterion above does not
 *    vouch for, listed to be read.
 *  - `lostRemovedCopyPrice` (measured, an inventory): the priced length
 *    (`buffFullDurationForCaster`) of every application; two runs' rows are
 *    diffed.
 *  - `lostRemovedShapeshift` (A7, creatureType `shapeshiftUpSince`): the same
 *    two kinds, silent for twice its DB2 length, for a shapeshift aura with one
 *    (`SHAPESHIFT_CREATURE_TYPE_BY_AURA`, Lichborne) that the reader
 *    (`playerCreatureTypeAt`) still reads as that type past it. Counted:
 *    every application.
 */
import { SELF_WALL_AURA_TO_CAST_ID } from "@gladlog/analysis/src/data/mitigationData";
import { SHAPESHIFT_CREATURE_TYPE_BY_AURA } from "@gladlog/analysis/src/data/shapeshiftCreatureTypeGenerated";
import { spellEffectData } from "@gladlog/analysis/src/data/spellEffectData";
import {
  buffFullDurationForCaster,
  casterCopiesElsewhere,
  copyOpenOn,
  copyTickPeriodMs,
  isPeriodicRow,
} from "@gladlog/analysis/src/utils/buffDuration";
import { playerCreatureTypeAt } from "@gladlog/analysis/src/utils/creatureType";
import {
  KW_HOLD_ENDS_AT_REMOVED_IDS,
  kwShieldPressCloseS,
  kwTimedPressLengthS,
} from "@gladlog/analysis/src/utils/offensiveWindows";

import {
  APPLIED,
  ev,
  fmtS,
  type IRoundCtx,
  nameOf,
  REFRESH,
  REMOVED,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "lostRemovedShieldClose",
  "lostRemovedCopyOpen",
  "lostRemovedShapeshift",
  "lostRemovedCopyTicking",
  "lostRemovedCopyNonPeriodic",
  "lostRemovedCopyRuleClose",
  "lostRemovedCopyPrice",
] as const;
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "lostRemovedCopyRuleClose",
  "lostRemovedCopyPrice",
]);

const DAWNLIGHT_AURA = "431380";
/** a Dawnlight with no row for this long is not up any more (editorial: 8 s
 * in DB2, lengthened by strikes and spends; a REFRESH restarts the count) */
const DAWNLIGHT_MAX_SILENT_S = 30;

/** a tick this close to a span's edge is that span's (the closing tick is
 * logged in the REMOVED's millisecond, either side of it) */
const TICK_EDGE_MS = 50;

const isNil = (id: unknown): boolean => !id || /^0+$/.test(String(id));

/** the shape, over one unit's rows of one aura from one source */
function lostRemovals(
  rows: any[],
  /** the aura's own tick rows from that source on the unit, ms */
  ticks: number[],
  roundEndMs: number,
  maxSilentS: number,
): Array<{ kind: string; atMs: number; lastMs: number; nextMs: number }> {
  const out: Array<{
    kind: string;
    atMs: number;
    lastMs: number;
    nextMs: number;
  }> = [];
  let open: number | undefined;
  let last = -Infinity;
  /** the last row or tick of the open run before `t` */
  const lastSign = (t: number) =>
    Math.max(last, ...ticks.filter((x) => x > last && x < t));
  for (const r of rows) {
    const e = ev(r);
    const t = tsOf(r);
    if (e === REMOVED) open = undefined;
    else if (e === APPLIED) {
      if (open !== undefined && t - lastSign(t) > maxSilentS * 1000)
        out.push({
          kind: "applied while open",
          atMs: open,
          lastMs: lastSign(t),
          nextMs: t,
        });
      open = t;
    } else if (e === REFRESH) open ??= t;
    else continue;
    last = t;
  }
  if (
    open !== undefined &&
    roundEndMs - lastSign(roundEndMs) > maxSilentS * 1000
  )
    out.push({
      kind: "never closed",
      atMs: open,
      lastMs: lastSign(roundEndMs),
      nextMs: roundEndMs,
    });
  return out;
}

const applications = (rows: any[]): number =>
  rows.filter((r) => ev(r) === APPLIED).length;

export function run(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  // every unit: the reader walks the caster's copies on pets and creatures
  // too (codex 85-tk-L5-T465-1 #2); the shield and the shapeshift checks are
  // players'
  for (const u of ctx.units) {
    const isPlayer = !!u.info;
    const auras = ((u.auraEvents ?? []) as any[])
      .filter((a) => a.destUnitId === u.id)
      .map((a, i) => ({ a, i }))
      .sort((x, y) => tsOf(x.a) - tsOf(y.a) || x.i - y.i)
      .map(({ a }) => a);

    // AU1: the shield press's close against the holder's own applications
    for (const c of isPlayer ? successesOf(u) : []) {
      const id = String(c.spellId);
      if (!KW_HOLD_ENDS_AT_REMOVED_IDS.has(id)) continue;
      if (!(isNil(c.destUnitId) || c.destUnitId === u.id)) continue;
      const castMs = tsOf(c);
      const closeS = kwShieldPressCloseS(u, id, castMs, ctx.start);
      if (closeS === undefined) continue;
      ctx.bump("lostRemovedShieldClose");
      const closeMs = ctx.start + closeS * 1000;
      const officialS = kwTimedPressLengthS(u, id, castMs);
      const castS = (castMs - ctx.start) / 1000;
      const later = auras.find(
        (a) =>
          (SELF_WALL_AURA_TO_CAST_ID[String(a.spellId)] ??
            String(a.spellId)) === id &&
          ev(a) === APPLIED &&
          (a.srcUnitId === u.id || a.srcUnitName === u.name) &&
          officialS !== null &&
          tsOf(a) >= castMs + officialS * 1000 &&
          tsOf(a) < closeMs,
      );
      if (later && officialS !== null)
        ctx.violate(
          "lostRemovedShieldClose",
          "close past a later application",
          Math.round(castMs),
          `${u.id}|${Math.round(castMs)}`,
          `${u.name}'s ${nameOf(id)} at ${fmtS(castS)} (${officialS} s) closes at ${closeS.toFixed(3)} s, ${(closeS - castS).toFixed(3)} s after the press, past its next own application at ${((tsOf(later) - ctx.start) / 1000).toFixed(3)} s`,
        );
    }

    // AU2 / A7: per aura and source on this unit
    const groups = new Map<string, any[]>();
    for (const a of auras) {
      const id = String(a.spellId);
      const shapeshift =
        SHAPESHIFT_CREATURE_TYPE_BY_AURA.has(id) &&
        (spellEffectData[id]?.durationSeconds ?? 0) > 0;
      if (id !== DAWNLIGHT_AURA && !(shapeshift && isPlayer)) continue;
      const k = `${id}|${a.srcUnitId}`;
      let g = groups.get(k);
      if (!g) groups.set(k, (g = []));
      g.push(a);
    }
    for (const [k, rows] of groups) {
      const id = k.split("|")[0]!;
      const check =
        id === DAWNLIGHT_AURA ? "lostRemovedCopyOpen" : "lostRemovedShapeshift";
      ctx.bump(check, applications(rows));
      const dur = spellEffectData[id]?.durationSeconds ?? 0;
      const died = ((u.deathRecords ?? []) as any[]).map((d) => d.timestamp);
      const src = ctx.units.find((x: any) => x.id === rows[0].srcUnitId);
      // the aura's ticks: SPELL_PERIODIC_* rows (`isPeriodicRow`, the
      // reader's own filter — a direct hit or miss of the id is none); one a
      // shield or an immunity ate whole is in `missesOut`
      const ticks = [
        ...(src?.damageOut ?? []),
        ...(src?.healOut ?? []),
        ...(src?.missesOut ?? []),
      ]
        .filter(
          (e: any) =>
            String(e.spellId) === id &&
            e.destUnitId === u.id &&
            isPeriodicRow(e),
        )
        .map((e: any) => tsOf(e))
        .sort((x: number, y: number) => x - y);
      if (id === DAWNLIGHT_AURA) {
        const o = casterCopiesElsewhere(
          id,
          rows[0].srcUnitId,
          undefined,
          ctx.units,
        );
        // the other direction: a tick of the copy says it is up
        ctx.bump("lostRemovedCopyTicking", ticks.length);
        for (const t of ticks) {
          if (
            copyOpenOn(o, u.id, t) ||
            copyOpenOn(o, u.id, t - TICK_EDGE_MS) ||
            copyOpenOn(o, u.id, t + TICK_EDGE_MS)
          )
            continue;
          ctx.violate(
            "lostRemovedCopyTicking",
            "tick on a copy read closed",
            Math.round(t),
            `${u.id}|${k}|${Math.round(t)}`,
            `${rows[0].srcUnitName ?? rows[0].srcUnitId}'s ${nameOf(id)} ticks on ${u.name} at ${((t - ctx.start) / 1000).toFixed(3)} s; the reader has no open copy there`,
          );
        }
        // the reader's spans it ended itself (no REMOVED row at the end):
        // none on a copy with no tick, and how short a silence ended one
        const removedAt = new Set(
          rows.filter((r) => ev(r) === REMOVED).map((r) => tsOf(r)),
        );
        const appliedAt = rows
          .filter((r) => ev(r) === APPLIED)
          .map((r) => tsOf(r));
        const signs = [...ticks, ...rows.map((r) => tsOf(r))];
        const sec = (ms: number) => ((ms - ctx.start) / 1000).toFixed(3);
        for (const [from, to] of o.open.get(u.id) ?? []) {
          const own = ticks.filter((t) => t >= from && t <= to);
          const ruleClosed =
            Number.isFinite(to) && !removedAt.has(to) && to < ctx.end;
          if (own.length === 0) {
            ctx.bump("lostRemovedCopyNonPeriodic");
            if (ruleClosed)
              ctx.violate(
                "lostRemovedCopyNonPeriodic",
                "copy with no tick ended by the rule",
                Math.round(from),
                `${u.id}|${k}|${Math.round(from)}`,
                `${nameOf(id)} on ${u.name}: open ${sec(from)} s, no tick, read closed at ${sec(to)} s with no REMOVED there`,
              );
            continue;
          }
          if (!ruleClosed) continue;
          ctx.bump("lostRemovedCopyRuleClose");
          const lastSign = Math.max(...signs.filter((t) => t <= to));
          const next = Math.min(ctx.end, ...appliedAt.filter((t) => t > from));
          const period = copyTickPeriodMs(id, own);
          if (next - lastSign < DAWNLIGHT_MAX_SILENT_S * 1000)
            ctx.violate(
              "lostRemovedCopyRuleClose",
              "ended on a silence under 30 s",
              Math.round(from),
              `${u.id}|${k}|${Math.round(from)}`,
              `${nameOf(id)} on ${u.name} from ${rows[0].srcUnitName ?? rows[0].srcUnitId}: open ${sec(from)} s, ${own.length} ticks (period ${period} ms), last sign ${sec(lastSign)} s, next ${next === ctx.end ? "the round's end" : "APPLIED"} ${sec(next)} s — ${((next - lastSign) / 1000).toFixed(3)} s silent`,
            );
        }
        // the priced length of each application (measured: the base's and
        // the fix's rows are diffed)
        const caster = ctx.units.find((x: any) => x.id === rows[0].srcUnitId);
        // every row the product prices: an APPLIED and a REFRESH
        const pricedAt = rows
          .filter((r) => ev(r) === APPLIED || ev(r) === REFRESH)
          .map((r) => tsOf(r));
        for (const t of caster ? pricedAt : []) {
          ctx.bump("lostRemovedCopyPrice");
          const full = buffFullDurationForCaster(id, caster, t, {
            onUnitId: u.id,
            onUnitAuras: u.auraEvents,
            allUnits: ctx.units,
          });
          ctx.violate(
            "lostRemovedCopyPrice",
            "priced length",
            Math.round(t),
            `${u.id}|${k}|${Math.round(t)}`,
            `PRICE ${ctx.units.indexOf(u)}|${sec(t)}|${full}`,
          );
        }
      }
      for (const v of lostRemovals(
        rows,
        ticks,
        ctx.end,
        id === DAWNLIGHT_AURA ? DAWNLIGHT_MAX_SILENT_S : 2 * dur,
      )) {
        const lastMs = v.lastMs;
        // Dawnlight: the reader's own spans (`casterCopiesElsewhere`) hold
        // the copy open inside the silent stretch
        if (
          id === DAWNLIGHT_AURA &&
          !copyOpenOn(
            casterCopiesElsewhere(id, rows[0].srcUnitId, undefined, ctx.units),
            u.id,
            (lastMs + DAWNLIGHT_MAX_SILENT_S * 1000 + v.nextMs) / 2,
          )
        )
          continue;
        // a shapeshift: the reader (`playerCreatureTypeAt`) still reads its
        // type past twice its length
        if (
          id !== DAWNLIGHT_AURA &&
          playerCreatureTypeAt(u, lastMs + 2 * dur * 1000 + 1) !==
            SHAPESHIFT_CREATURE_TYPE_BY_AURA.get(id)
        )
          continue;
        ctx.violate(
          check,
          v.kind,
          Math.round(v.atMs),
          `${u.id}|${k}|${Math.round(v.atMs)}`,
          `${nameOf(id)} on ${u.name} from ${rows[0].srcUnitName ?? rows[0].srcUnitId}: open since ${((v.atMs - ctx.start) / 1000).toFixed(3)} s, ${v.kind === "never closed" ? "no row closes it by the round's end" : "applied again at"} ${((v.nextMs - ctx.start) / 1000).toFixed(3)} s${died.some((d) => d >= v.atMs && d <= v.nextMs) ? " (the unit died in between)" : ""}`,
        );
      }
    }
  }
}
