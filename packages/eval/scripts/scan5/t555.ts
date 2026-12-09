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
 * (`stillOnAtRoundEnd` against `roundEndMs`).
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
import { spellEffectData } from "@gladlog/analysis/src/data/spellEffectData";
import { dropSupersededAuraBreaks } from "@gladlog/analysis/src/utils/auraRebroadcast";
import {
  roundEndMs,
  stillOnAtRoundEnd,
} from "@gladlog/analysis/src/utils/roundEnd";

import { APPLIED, ev, type IRoundCtx, nameOf, REMOVED, tsOf } from "./ctx";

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
  const enemy = new Set(
    ctx.units
      .filter((u) => u.reaction !== unit.reaction)
      .map((u) => u.id as string),
  );
  const auras = dropSupersededAuraBreaks(
    ((unit.auraEvents ?? []) as any[]).filter((a) => a.destUnitId === unit.id),
  );
  const out: IControl[] = [];
  auras.forEach((a, i) => {
    if (ev(a) !== APPLIED || !enemy.has(a.srcUnitId)) return;
    const id = String(a.spellId ?? "");
    const end = auras
      .slice(i + 1)
      .find(
        (r) =>
          String(r.spellId) === id &&
          ((ev(r) === REMOVED && r.srcUnitId === a.srcUnitId) || BROKEN(ev(r))),
      );
    const lenS = spellEffectData[id]?.durationSeconds;
    if (!end && !lenS) return;
    const to = end ? tsOf(end) : tsOf(a) + lenS! * 1000;
    out.push({
      name: nameOf(id, a.spellName),
      from: tsOf(a),
      to,
      roundEnded: stillOnAtRoundEnd(to, !end, roundEnd),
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
