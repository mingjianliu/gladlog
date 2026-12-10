/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, auraEvents) */
/**
 * scan5/t555.ts — pipeline T555 (GH #268 G3; c8f3c912 r0 1:19): a `[RES]`
 * `cc:` entry printed the seconds to a control's end as the round end cut
 * it — `cc:1/Cyclone-<1s` for a Cyclone with 3.1 s left at the first death
 * of a 3v3 round. A control the round ended on prints
 * `RES_CC_ROUND_END_TEXT` instead.
 *
 * Truth from the log: a control on the unit is an enemy aura, APPLIED to the
 * first REMOVED of it from that caster or a BROKEN line no REMOVED
 * supersedes (`dropSupersededAuraBreaks`), with no end row its official
 * length. It is one the round ended on by the analysis's own predicate
 * (`stillOnAtRoundEnd` against `roundEndMs`). The control's bounds are the
 * analysis's own (T555-1 check: 24 rows, 605 6 and 1215 18, every one
 * this gate's reading): a REMOVED → APPLIED re-send its source did not recast for
 * is one control (`dropAuraRebroadcasts` with `ccRecastSplitsResend` — e7264a66
 * r1 0:25, a Mighty Bash re-sent at 26.208 s and on when the round ended), and
 * a REFRESH its source cast for ends it and opens the next (`ccRecastBetween`,
 * ruling A51 — 869a16c0 r2 1:06, a Polymorph recast at 67.0 s whose first cast
 * printed `-1s` to the recast).
 *
 * A control with no end row runs its caster's full length
 * (`ccFullDurationForCaster`, the analysis's `pendingEnd`; codex
 * 85-tk-L11-T555-1 #2: Kidney Shot has no `spellEffectData` length and went
 * unread), to the combat's end with none, and a re-application of it closes
 * it no later; a control the holder's own row puts on it was reflected back
 * (`isDrHistorySource`, ruling A52; #3: 1215 445c32d4 r4, a reflected
 * Cyclone logged self-applied went unread).
 *
 *  - `resCcRoundEndText`: every hard-CC / root / disarm entry of a `[RES]`
 *    `cc:` (a kick keeps its full lockout and is not read), matched by name
 *    to the unit's controls on it in the row's second. Kind `seconds`: every
 *    such control is one the round ended on, yet the entry prints seconds.
 *    Kind `marker`: the entry prints the round's end and none of them is.
 */
import {
  RES_CC_REMAINING_RE_SRC,
  RES_CC_ROUND_END_TEXT,
} from "@gladlog/analysis/src/context/resLedgerPrune";
import {
  dropAuraRebroadcasts,
  dropSupersededAuraBreaks,
} from "@gladlog/analysis/src/utils/auraRebroadcast";
import { ccFullDurationForCaster } from "@gladlog/analysis/src/utils/ccDuration";
import {
  ccRecastBetween,
  ccRecastSplitsResend,
  isDrHistorySource,
} from "@gladlog/analysis/src/utils/drAnalysis";
import {
  roundEndMs,
  stillOnAtRoundEnd,
} from "@gladlog/analysis/src/utils/roundEnd";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import {
  APPLIED,
  ev,
  type IRoundCtx,
  nameOf,
  REFRESH,
  REMOVED,
  tsOf,
} from "./ctx";

export const CHECKS = ["resCcRoundEndText"] as const;

const TIME_RE = /^\s*(\d+):(\d\d)\s/;
const RES_CC_RE = /\[RES\].*?\s\scc:(\S.*?)(?:\s\s|$)/;
const ENTRY_RE = new RegExp(
  String.raw`^(\d+)\/(.+?)-(${RES_CC_REMAINING_RE_SRC})(?:\[stun\])?(?:\[trinketed\])?(\[root\]|\[disarm\]|\[kick\])?$`,
);
const BROKEN = (e: string) =>
  e === "SPELL_AURA_BROKEN" || e === "SPELL_AURA_BROKEN_SPELL";

interface IControl {
  name: string;
  from: number;
  to: number;
  roundEnded: boolean;
}

function controlsOf(ctx: IRoundCtx, unit: any, roundEnd: number): IControl[] {
  const endTime = Number(ctx.legacy?.endTime ?? roundEnd);
  const enemy = new Set(
    ctx.units
      .filter((u) => u.reaction !== unit.reaction)
      .map((u) => u.id as string),
  );
  const byId = new Map(ctx.units.map((u) => [u.id as string, u]));
  const own = ((unit.auraEvents ?? []) as any[]).filter(
    (a) => a.destUnitId === unit.id,
  );
  const auras = dropSupersededAuraBreaks(
    dropAuraRebroadcasts(
      own,
      ccRecastSplitsResend(unit.id, own, (id) => byId.get(id)),
    ),
  );
  // a REFRESH from the control's own source that the source cast for
  const recastAt = (src: string, id: string, fromMs: number, atMs: number) => {
    const s = byId.get(src);
    const owner = s?.ownerId ? byId.get(s.ownerId) : undefined;
    return ccRecastBetween([s, owner], id, unit.id, fromMs, atMs);
  };
  const out: IControl[] = [];
  auras.forEach((a, i) => {
    const id = String(a.spellId ?? "");
    const reflected =
      a.srcUnitId === unit.id &&
      unit.reaction === CombatUnitReaction.Friendly &&
      isDrHistorySource(unit.id, a.srcUnitId, id, a.auraType);
    if (ev(a) !== APPLIED || (!enemy.has(a.srcUnitId) && !reflected)) return;
    const full = ccFullDurationForCaster(id, byId.get(a.srcUnitId));
    const endOf = (fromMs: number) =>
      full === undefined ? endTime : Math.min(endTime, fromMs + full * 1000);
    let from = tsOf(a);
    for (const r of auras.slice(i + 1)) {
      if (String(r.spellId) !== id) continue;
      const sameSrc = r.srcUnitId === a.srcUnitId;
      if (ev(r) === APPLIED && sameSrc) {
        // re-applied with no end row between: the first closes no later
        const to = Math.min(tsOf(r), endOf(from));
        out.push({
          name: nameOf(id, a.spellName),
          from,
          to,
          roundEnded: stillOnAtRoundEnd(to, true, roundEnd),
        });
        return;
      }
      if (
        ev(r) === REFRESH &&
        sameSrc &&
        recastAt(a.srcUnitId, id, from, tsOf(r))
      ) {
        out.push({
          name: nameOf(id, a.spellName),
          from,
          to: tsOf(r),
          roundEnded: stillOnAtRoundEnd(tsOf(r), false, roundEnd),
        });
        from = tsOf(r);
        continue;
      }
      if ((ev(r) === REMOVED && sameSrc) || BROKEN(ev(r))) {
        out.push({
          name: nameOf(id, a.spellName),
          from,
          to: tsOf(r),
          roundEnded: stillOnAtRoundEnd(tsOf(r), false, roundEnd),
        });
        return;
      }
    }
    const to = endOf(from);
    out.push({
      name: nameOf(id, a.spellName),
      from,
      to,
      roundEnded: stillOnAtRoundEnd(to, true, roundEnd),
    });
  });
  return out;
}

export function run(ctx: IRoundCtx): void {
  const C = "resCcRoundEndText";
  const roundEnd = roundEndMs(ctx.legacy as never);
  if (!Number.isFinite(roundEnd)) return;
  const cache = new Map<string, IControl[]>();
  let sec: number | undefined;
  for (const line of ctx.lines) {
    const tm = TIME_RE.exec(line);
    if (tm) sec = Number(tm[1]) * 60 + Number(tm[2]);
    const m = RES_CC_RE.exec(line);
    if (!m || sec === undefined) continue;
    const ms = ctx.start + sec * 1000;
    for (const raw of m[1]!.split(",")) {
      const e = ENTRY_RE.exec(raw.trim());
      if (!e || e[4] === "[kick]") continue;
      const unit = ctx.unitOfPid(e[1]!);
      if (!unit) continue;
      let cs = cache.get(unit.id);
      if (!cs) cache.set(unit.id, (cs = controlsOf(ctx, unit, roundEnd)));
      // on the unit in the row's second, before the round's end
      const on = cs.filter(
        (c) =>
          c.name === e[2] &&
          c.from < ms + 1000 &&
          c.to > ms &&
          c.from < roundEnd,
      );
      if (on.length === 0) continue;
      ctx.bump(C);
      const marker = e[3] === RES_CC_ROUND_END_TEXT;
      const kind =
        !marker && on.every((c) => c.roundEnded)
          ? "seconds"
          : marker && !on.some((c) => c.roundEnded)
            ? "marker"
            : null;
      if (!kind) continue;
      ctx.violate(
        C,
        kind,
        ms,
        `${unit.id}#${e[2]}#${on[0]!.from}`,
        `${e[1]}/${e[2]} at ${sec}s prints ${e[3]}; its log end ${((on[0]!.to - ctx.start) / 1000).toFixed(1)}s, the round's ${((roundEnd - ctx.start) / 1000).toFixed(1)}s`,
        line.trim(),
      );
    }
  }
}
