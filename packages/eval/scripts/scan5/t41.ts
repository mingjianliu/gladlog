/* eslint-disable @typescript-eslint/no-explicit-any -- scan over raw parse output */
/**
 * scan5/t41.ts — pipeline T41: a `[RES]` row's `enemy:` entry
 * `X/<spec>(Ns left)` whose N is the log's end minus the row's second, not
 * the effect's own end. 52a97230 r0 0:33: `Metamorphosis/Havoc Demon
 * Hunter(3s left)` — the aura went up at 0:32.885 and its REMOVED was logged
 * at 0:39.48, after the analysed slice ended at 0:35.744; its length is 24 s.
 *
 * Check `resEnemyLeftPastLogEnd`. Counted: every `enemy:` entry (the
 * holder's spec unique on the enemy roster) with an aura of the entry's
 * name (English name, `(no press)` stripped) that the holder put on a player
 * at or before the row's second + 1 and that is still up when the log
 * slice ends — the rows the scan reads itself, not the interval builder
 * (which clamps a later REMOVED onto the slice's end). A violation is such
 * an entry of a pressed effect whose own length — `buffFullDurationForCaster`
 * of the aura from its last APPLIED / REFRESH, a lookup — runs past the
 * slice's end and more than `LEFT_SLACK_S` past the printed time left:
 *  - `removed after the log end` — the aura's REMOVED is logged after the
 *    slice's end, later than row + N + slack too: the effect was seen up
 *    longer than the line says it had left;
 *  - `never removed` — no REMOVED at all.
 * Out of the total (the log cannot give the line a better number):
 *  - `outran its length` — an aura still up at the slice's end past its own
 *    length, or of no known length (Void Metamorphosis), removed after it:
 *    the line's end is the slice's, the least the log shows;
 *  - `no press` — a `(no press)` entry: a proc's length is not the aura's.
 *
 * Check `resNoPressExactLeft` (T140): the same occasions' `(no press)`
 * entries — the proc's aura still up when the slice ends, its own length
 * running past it — that print an exact `(Ns left)`: the aura's official end
 * is only an upper bound for a proc's effect, the line owes `(≤Ns left)`.
 * Checked = those entries, exact or bounded.
 *
 * Check `resFloorExactLeft` (T337): a Havoc demon form's entry whose holder's
 * form has no fixed end (`demonFormHasNoFixedEnd`: Shattered Destiny, Fury
 * spent lengthens it and is not logged), the form still up when the slice
 * ends and its floor running past it, that prints an exact `(Ns left)`: the
 * line owes `(≥Ns left)`. Checked = those entries; and a `≥` on an entry of
 * a holder whose form has a fixed end is a violation of its own
 * (`bounded with a fixed end`, counted on every `≥` entry).
 */
import {
  parseResRow,
  splitResList,
} from "@gladlog/analysis/src/context/resRow";
import { HASTE_DURATION_SPELL_IDS } from "@gladlog/analysis/src/data/channeledGenerated";
import { dropAuraRebroadcasts } from "@gladlog/analysis/src/utils/auraRebroadcast";
import { buffDurationOfApplication } from "@gladlog/analysis/src/utils/buffDuration";
import { pressSpentBy } from "@gladlog/analysis/src/utils/cooldowns";
import {
  DEMON_FORM_AURA_ID,
  demonFormHasNoFixedEnd,
} from "@gladlog/analysis/src/utils/demonForm";
import {
  EFFECT_START_AFTER_S,
  EFFECT_START_BEFORE_S,
  ownCompletedRunSeconds,
} from "@gladlog/analysis/src/utils/enemyCDs";
import { LogEvent } from "@gladlog/parser-compat";

import { builderNewApplication } from "../lib/auraRuns";
import {
  APPLIED,
  ev,
  type IRoundCtx,
  nameOf,
  REFRESH,
  REMOVED,
  secOf,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "resEnemyLeftPastLogEnd",
  "resNoPressExactLeft",
  "resFloorExactLeft",
] as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  "resEnemyLeftPastLogEnd|outran its length",
  "resEnemyLeftPastLogEnd|no press",
]);

/** `Math.round` of the time left (0.5) + the row's own second (1) */
export const LEFT_SLACK_S = 1.5;
/** an aura this close to a cast of its name is that press's */
export const PRESS_PAIR_MS = 1500;

const ROSTER =
  /<unit\s+id="(\d+)"\s+name="[^"]+"\s+spec="([^"]+)"\s+role="enemy"/;
const ENTRY = /^(.*)\/([^/]+?)\([≤≥]?(\d+)s left\)$/;

export interface IOpenAura {
  /** last APPLIED / REFRESH at or before the slice's end */
  lastSeenMs: number;
  appliedMs: number;
  /** every APPLIED / REFRESH of the run since its last APPLIED, at or
   * before the slice's end */
  seenMs: number[];
  /** its REMOVED, logged after the slice's end */
  removedMs?: number;
  spellId: string;
  /** the player wearing it */
  unitId: string;
}

/** `holder`'s auras named `name`, on any player, still up at `endMs` */
export function aurasUpAtLogEnd(
  units: readonly any[],
  holder: any,
  name: string,
  endMs: number,
): IOpenAura[] {
  const out: IOpenAura[] = [];
  const byId: Record<string, any> = {};
  for (const u of units) byId[u.id] = u;
  const isNewOf = new Map<string, ReturnType<typeof builderNewApplication>>();
  const isNew = (id: string) => {
    let f = isNewOf.get(id);
    if (!f) isNewOf.set(id, (f = builderNewApplication(byId, id)));
    return f;
  };
  for (const u of units) {
    // player wearers only (the product's own span reading, FT F13): a copy
    // on a pet or a summoned beast is applied late and loses its REMOVED
    // (Bestial Wrath's 1235388 on a beast summoned 6 s into it: 268 rows)
    if (!String(u.id).startsWith("Player-")) continue;
    // every source's runs of the name, paired in the log's order, the
    // holder's read at the end: a REMOVED the log wrote with no source
    // closes the oldest open run of its id, whoever applied it, as the
    // product's interval builder pairs it (codex 85-tk-G-T41-1 #3) — never
    // the holder's run by default (1b #3: two casters' copies on one unit,
    // the other's source-less REMOVED closed the holder's too)
    const open = new Map<string, Array<IOpenAura & { src: string }>>();
    // each run's duration anchor as the interval builder moves it — a new
    // APPLIED, a REFRESH, an APPLIED_DOSE; a re-statement keeps it (B267,
    // codex 80-WSL-BW57-8 #2: the anchor `builderNewApplication` reads)
    const anchorOf = new Map<object, number>();
    // re-broadcast pairs dropped first, as the product's interval builder
    // and `pressAppliedS` do (codex 85-tk-G-T76-1d #2: a REMOVED + APPLIED
    // 1 ms apart restarted the run's clock — a correct `2s left` flagged —
    // and, far from the press, took the run out of the check)
    for (const a of dropAuraRebroadcasts((u.auraEvents ?? []) as any[])) {
      const e = ev(a);
      const id = String(a.spellId);
      if (nameOf(id, a.spellName) !== name) continue;
      const sourceless = !a.srcUnitId || /^0+$/.test(String(a.srcUnitId));
      const src = String(a.srcUnitId ?? "");
      const t = tsOf(a);
      const runs = open.get(id) ?? [];
      open.set(id, runs);
      if (e === APPLIED || e === REFRESH) {
        if (t > endMs || sourceless) continue;
        const o = runs.find((r) => r.src === src && r.removedMs === undefined);
        // a REFRESH, or an APPLIED on a run still open (the log re-states an
        // aura it never closed), is that run seen again: it keeps its place
        // among the unit's open runs, so a source-less REMOVED still closes
        // the oldest (codex 85-tk-G-T41-1c: moved to the back, the other
        // caster's copy took the REMOVED and this one read never removed)
        // …in its PLACE only: a new application still starts the run's
        // clock (605: every APPLIED read as a mere sighting, 81 rows of real
        // re-applications measured their length from the first one — 45
        // `removed after the log end`, 36 `never removed`)
        // T204: an APPLIED on an open run starts its clock only when the
        // interval builder reads it as a new application (its source
        // pressed the aura there, or it came past the open copy's official
        // length — `builderNewApplication`, the scans' one reading of that
        // split). Any other is the same aura re-sent: the run keeps its
        // start and its sightings, so a run re-broadcast with no press
        // beside it stays the press's (it left the check: its restarted
        // `appliedMs` paired with no press).
        if (o) {
          const isNewRow =
            e === APPLIED && isNew(id)(a, anchorOf.get(o) ?? o.lastSeenMs);
          if (isNewRow) {
            o.appliedMs = t;
            o.seenMs = [];
          }
          if (e === REFRESH || isNewRow) anchorOf.set(o, t);
          o.lastSeenMs = t;
          o.seenMs.push(t);
        } else {
          const run = {
            appliedMs: t,
            lastSeenMs: t,
            seenMs: [t],
            spellId: id,
            unitId: String(u.id),
            src,
          };
          anchorOf.set(run, t);
          runs.push(run);
        }
      } else if (e === (LogEvent.SPELL_AURA_APPLIED_DOSE as string)) {
        const o = runs.find((r) => r.src === src && r.removedMs === undefined);
        if (o && t <= endMs) anchorOf.set(o, t);
      } else if (e === REMOVED) {
        const o = runs.find(
          (r) => r.removedMs === undefined && (sourceless || r.src === src),
        );
        if (!o) continue;
        if (t <= endMs) runs.splice(runs.indexOf(o), 1);
        else o.removedMs = t;
      }
    }
    for (const runs of open.values())
      for (const { src, ...o } of runs) if (src === holder.id) out.push(o);
  }
  return out;
}

/**
 * Where the application the row's `[RES]` entry counts from is, as the
 * product reads it (`pressAppliedS` in enemyCDs.ts): the run's APPLIED /
 * REFRESH inside the start window of the press the row stands for — the
 * last one the row counts as spent (`pressSpentBy`, the renderer's own
 * rule: 1e — a press at exactly 13 s is not the 0:12 row's) — and before
 * the next press of the name.
 * A press that refreshed an aura already up restarts it; a REFRESH no press
 * made does not (codex 85-tk-G-T76-1c: Avatar pressed at 10 s and refreshed
 * at 14 s by the Thunder Blast that extends it was priced from 14 s), and a
 * later press's refresh is not an earlier row's application (1d #1: Soul
 * Immolation pressed at 10 s and again at 14 s, the 12 s row's `3s left`
 * read against 19 s). No sighting in the window: the run's own start, as
 * the product's interval start. No press of the name: the last sighting.
 */
export function applicationAnchorMs(
  o: Pick<IOpenAura, "appliedMs" | "lastSeenMs" | "seenMs">,
  pressesMs: readonly number[],
  rowMs: number,
  startMs: number,
): number {
  if (pressesMs.length === 0) return o.lastSeenMs;
  const sorted = [...pressesMs].sort((a, b) => a - b);
  const before = sorted.filter((p) =>
    pressSpentBy((p - startMs) / 1000, (rowMs - startMs) / 1000),
  );
  const press = before.length > 0 ? before[before.length - 1]! : sorted[0]!;
  const next = sorted.find((p) => p > press) ?? Infinity;
  const paired = o.seenMs.filter(
    (t) =>
      t >= press - EFFECT_START_BEFORE_S * 1000 &&
      t <= press + EFFECT_START_AFTER_S * 1000 &&
      t < next,
  );
  return paired.length > 0 ? Math.max(...paired) : o.appliedMs;
}

/** The cast an application's anchor stands beside (the last press whose
 * start window holds it), or the anchor itself when no press does. */
export function castMsOfAnchor(
  pressesMs: readonly number[],
  anchorMs: number,
): number {
  const beside = pressesMs.filter(
    (p) =>
      anchorMs >= p - EFFECT_START_BEFORE_S * 1000 &&
      anchorMs <= p + EFFECT_START_AFTER_S * 1000,
  );
  return beside.length > 0 ? Math.max(...beside) : anchorMs;
}

export function run(ctx: IRoundCtx): void {
  const lines = ctx.text.split("\n");
  const pidsOfSpec = new Map<string, string[]>();
  for (const l of lines) {
    const r = ROSTER.exec(l);
    if (r) pidsOfSpec.set(r[2]!, [...(pidsOfSpec.get(r[2]!) ?? []), r[1]!]);
  }
  let atS = 0;
  for (const l of lines) {
    const t = /^(\d+:\d{2})\s/.exec(l);
    if (t) atS = secOf(t[1]!);
    const enemy = parseResRow(l)?.enemy;
    if (!enemy) continue;
    for (const entry of splitResList(enemy)) {
      const e = ENTRY.exec(entry.trim());
      if (!e) continue;
      const pids = pidsOfSpec.get(e[2]!) ?? [];
      if (pids.length !== 1) continue;
      const holder = ctx.unitOfPid(pids[0]);
      if (!holder) continue;
      const name = e[1]!.replace(/ \(no press\)$/, "");
      const left = Number(e[3]);
      const rowMs = ctx.start + atS * 1000;
      // the press's own application: an aura that went up beside a cast of
      // that name, or any when the holder logged no cast of the name (a
      // Havoc Metamorphosis) — a same-named aura applied apart from the
      // press (Kingsbane's stacking buff 394095) has another length
      const pressRows = successesOf(holder).filter(
        (c: any) => nameOf(c.spellId, c.spellName) === name,
      );
      const pressesMs = pressRows.map(tsOf);
      const pressIds = new Set<string>(
        pressRows.map((c: any) => String(c.spellId)),
      );
      const upAll = aurasUpAtLogEnd(
        ctx.units as any[],
        holder,
        name,
        ctx.end,
      ).filter((o) => o.appliedMs <= rowMs + 1000);
      const nearPress = (o: IOpenAura) =>
        pressesMs.some((t) => Math.abs(t - o.appliedMs) <= PRESS_PAIR_MS);
      const paired = upAll.filter(
        (o) => pressesMs.length === 0 || nearPress(o),
      );
      // the producer's `castAuraOnHolder` (`observedEffectEnd`): with the
      // cast's own aura up on a unit from the press, a same-named aura of
      // another id there is a side one, whatever length its id reads —
      // Incarnation's 252071 (30 s in DB2) beside 102543, both removed after
      // 20 s every time the log shows it (T204: 2 of the 3 `never removed`
      // facts of the 605 were this id read on its own)
      const up = paired.filter(
        (o) =>
          pressIds.has(o.spellId) ||
          // …inside the start window of the cast both went up beside (codex
          // 85-tk-EVAL-T204-1 #2: the two applications were compared with
          // each other, and a pressed-id aura from before the cast's window
          // took the side one out)
          !paired.some(
            (c) =>
              c.unitId === o.unitId &&
              pressIds.has(c.spellId) &&
              pressesMs.some(
                (p) =>
                  c.appliedMs >= p - EFFECT_START_BEFORE_S * 1000 &&
                  c.appliedMs <= p + EFFECT_START_AFTER_S * 1000 &&
                  Math.abs(p - o.appliedMs) <= PRESS_PAIR_MS,
              ),
          ),
      );
      const rel = (ms: number) => ((ms - ctx.start) / 1000).toFixed(1);
      const noPress = e[1]!.endsWith(" (no press)");
      const bounded = /\(≤\d+s left\)$/.test(entry.trim());
      if (noPress) {
        // the proc's own aura — an application no press of the name sits
        // beside, whatever other presses the holder made (codex
        // 85-tk-CD-T140-1 #3) — its length running past the slice's end
        // …and none taken over by one: a press of the name at its last
        // REFRESH starts the pressed entry there, and the `(no press)`
        // entry's end is that logged press (99-archive run: a Malevolence
        // proc up at 80.0 s, pressed at 83.2 s — `3s left` is the press)
        const takenOver = (o: IOpenAura) =>
          pressesMs.some((t) => Math.abs(t - o.lastSeenMs) <= PRESS_PAIR_MS);
        const open = upAll
          .filter((o) => !nearPress(o) && !takenOver(o))
          .find((o) => {
            const full = buffDurationOfApplication(
              o.spellId,
              holder,
              o.lastSeenMs,
            );
            return full !== undefined && o.lastSeenMs + full * 1000 > ctx.end;
          });
        if (open) {
          ctx.bump("resNoPressExactLeft");
          if (!bounded)
            ctx.violate(
              "resNoPressExactLeft",
              name,
              rowMs,
              `${holder.id}|${name}|${open.appliedMs}`,
              `${name} (no press): applied ${rel(open.lastSeenMs)}s, still up at the log end ${rel(ctx.end)}s; the ${atS}s row prints an exact ${left}s left`,
              l.trim().slice(0, 220),
            );
        }
      }
      const floored = /\(≥\d+s left\)$/.test(entry.trim());
      const noFixedEnd = demonFormHasNoFixedEnd(holder);
      if (floored && !noFixedEnd) {
        ctx.bump("resFloorExactLeft");
        ctx.violate(
          "resFloorExactLeft",
          "bounded with a fixed end",
          rowMs,
          `${holder.id}|${name}|${atS}`,
          `${name}: the ${atS}s row prints ≥${left}s left for a holder whose form has a fixed end`,
          l.trim().slice(0, 220),
        );
      }
      if (noFixedEnd && !noPress) {
        const open = up.find((o) => {
          if (o.spellId !== DEMON_FORM_AURA_ID) return false;
          const anchorMs = applicationAnchorMs(o, pressesMs, rowMs, ctx.start);
          const full = buffDurationOfApplication(o.spellId, holder, anchorMs);
          return full !== undefined && anchorMs + full * 1000 > ctx.end;
        });
        if (open) {
          ctx.bump("resFloorExactLeft");
          if (!floored)
            ctx.violate(
              "resFloorExactLeft",
              name,
              rowMs,
              `${holder.id}|${name}|${open.appliedMs}`,
              `${name}: no fixed end (Shattered Destiny), applied ${rel(open.lastSeenMs)}s, still up at the log end ${rel(ctx.end)}s; the ${atS}s row prints an exact ${left}s left`,
              l.trim().slice(0, 220),
            );
        }
      }
      if (up.length === 0) continue;
      ctx.bump("resEnemyLeftPastLogEnd");
      const dueMs = rowMs + (left + LEFT_SLACK_S) * 1000;
      const judged = up
        .map((o) => {
          // the product's reading: the length of that application, from
          // that application
          const anchorMs = applicationAnchorMs(o, pressesMs, rowMs, ctx.start);
          const official = buffDurationOfApplication(
            o.spellId,
            holder,
            anchorMs,
          );
          // …and, for a length that moves with haste, no longer than the
          // holder's own completed run of it — the producer's reading
          // (`reconstructEnemyCDTimeline`, fact10 D20; T204: a Bladestorm of
          // 4.5 s read at the official 6)
          const ownRun = HASTE_DURATION_SPELL_IDS.has(o.spellId)
            ? ownCompletedRunSeconds(
                holder,
                o.spellId,
                // read at the cast, as the producer does: a run that ended
                // between the cast and its application is no sample yet
                // (codex 85-tk-EVAL-T204-1 #3)
                castMsOfAnchor(pressesMs, anchorMs),
                ctx.legacy as never,
              )
            : undefined;
          const full =
            official !== undefined && ownRun !== undefined
              ? Math.min(official, ownRun)
              : official;
          return {
            o,
            ownEndMs: full === undefined ? undefined : anchorMs + full * 1000,
          };
        })
        // seen, or due, later than the line says
        .filter(
          ({ o, ownEndMs }) =>
            (o.removedMs ?? ownEndMs ?? -Infinity) > dueMs &&
            (o.removedMs !== undefined || (ownEndMs ?? -Infinity) > ctx.end),
        )
        .sort(
          (a, b) =>
            (b.o.removedMs ?? b.ownEndMs ?? 0) -
            (a.o.removedMs ?? a.ownEndMs ?? 0),
        )[0];
      if (!judged) continue;
      const { o, ownEndMs } = judged;
      // the line prints the effect's own end, past the slice's: right, a
      // REMOVED logged later still (a talent's extension) notwithstanding
      if (ownEndMs !== undefined && ownEndMs > ctx.end && ownEndMs <= dueMs)
        continue;
      const ownPastLine =
        ownEndMs !== undefined && ownEndMs > ctx.end && ownEndMs > dueMs;
      ctx.violate(
        "resEnemyLeftPastLogEnd",
        noPress
          ? "no press"
          : !ownPastLine
            ? "outran its length"
            : o.removedMs !== undefined
              ? "removed after the log end"
              : "never removed",
        rowMs,
        `${holder.id}|${name}|${o.appliedMs}`,
        `${name}: applied ${rel(o.lastSeenMs)}s, ${o.removedMs === undefined ? "no REMOVED" : `REMOVED ${rel(o.removedMs)}s`}, own end ${ownEndMs === undefined ? "unknown" : `${rel(ownEndMs)}s`}, log end ${rel(ctx.end)}s; the ${atS}s row prints ${left}s left`,
        l.trim().slice(0, 220),
      );
    }
  }
}
