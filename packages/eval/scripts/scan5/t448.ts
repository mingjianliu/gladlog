/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, missesIn, auraEvents) */
/**
 * scan5/t448.ts — ticket T448 (GH #254 B253 analogue, 605 a70ff89c r0 0:44):
 * Axe Toss's interrupt part 347008 logged IMMUNE on a unit immune to
 * interrupts (Aura Mastery) printed `[CC NOT LANDED] … ← Axe Toss … logged
 * IMMUNE` beside the `[KICK] … missed — IMMUNE` line of the same row — while
 * the stun 89766 landed on that unit 0.8 s later (`[CC ON ENEMY]`).
 *
 *  - `kickPartReadAsControl`: every failed row (`CONTROL_FAILED_MISS_TYPES`,
 *    a direct SPELL_MISSED) on a player of a kick's own part
 *    (`missRowIsKickPart`, the producer's test) from a unit of the other
 *    team or its summon, inside the round. Violation: a `[CC NOT LANDED]`
 *    or `[CC AVOIDED?]` line of THIS row — at its rendered second, naming
 *    the unit, the spell's English name, the caster (`(by <owner pid>(`,
 *    a summon under its owner) and `logged <its miss type>` — with no
 *    failed row of a control proper (`missReportsControl`) of that name,
 *    caster, unit, second and miss type to state it (codex
 *    85-tk-L2-T448-1 #3: a second pet's dodge of the stun in the next
 *    second stood in for, or was charged to, the first pet's row). Kind = the English name. The detail says whether an aura of
 *    that name with a control mechanic landed on the unit within 2.5 s
 *    after the row (the truth the line contradicts). Counted: every such
 *    row, per context.
 */
import {
  CONTROL_FAILED_MISS_TYPES,
  missReportsControl,
  missRowIsKickPart,
} from "@gladlog/analysis/src/utils/castMissRows";
import { ccMechanicOf } from "@gladlog/analysis/src/utils/spellMechanics";

import { APPLIED, ev, fmtS, type IRoundCtx, nameOf, tsOf } from "./ctx";

export const CHECKS = ["kickPartReadAsControl"] as const;

const LINE_AT = /^\s*(\d+):(\d\d)\s/;
const LANDED_WITHIN_MS = 2500;

export function run(ctx: IRoundCtx): void {
  const C = "kickPartReadAsControl";
  const bySec = new Map<number, string[]>();
  for (const l of ctx.lines) {
    if (!l.includes("[CC NOT LANDED]") && !l.includes("[CC AVOIDED?]"))
      continue;
    const m = LINE_AT.exec(l);
    if (!m) continue;
    const s = Number(m[1]) * 60 + Number(m[2]);
    bySec.set(s, [...(bySec.get(s) ?? []), l]);
  }
  const byId = new Map(ctx.units.map((u) => [u.id as string, u]));
  for (const u of ctx.players) {
    const pid = ctx.pidOf(u.name);
    if (!pid) continue;
    const misses = (u.missesIn ?? []) as any[];
    for (const m of misses) {
      const id = String(m.spellId ?? "");
      if (ev(m) !== "SPELL_MISSED" || !id) continue;
      if (!CONTROL_FAILED_MISS_TYPES.has(m.missType)) continue;
      if (!missRowIsKickPart(id)) continue;
      const ts = tsOf(m);
      if (ts < ctx.start || ts > ctx.roundEndAt) continue;
      const src = byId.get(m.srcUnitId);
      const owner = src?.ownerId ? byId.get(src.ownerId) : src;
      if (!owner || owner.reaction === u.reaction) continue;
      ctx.bump(C);
      const name = nameOf(id, m.spellName);
      const opid = ctx.pidOf(owner.name);
      if (!opid) continue;
      const sec = Math.floor((ts - ctx.start) / 1000);
      const ownerOf = (srcId: string) => {
        const s = byId.get(srcId);
        return s?.ownerId ? s.ownerId : srcId;
      };
      // a control proper's own failed row the same line would state
      const ownRow = misses.some(
        (o) =>
          o !== m &&
          ev(o) === "SPELL_MISSED" &&
          o.missType === m.missType &&
          missReportsControl(String(o.spellId ?? "")) &&
          nameOf(String(o.spellId), o.spellName) === name &&
          ownerOf(o.srcUnitId) === owner.id &&
          Math.floor((tsOf(o) - ctx.start) / 1000) === sec,
      );
      if (ownRow) continue;
      const said = (bySec.get(sec) ?? []).filter(
        (l) =>
          l.includes(`(by ${opid}(`) &&
          l.includes(`logged ${m.missType}`) &&
          ((l.includes(`[CC NOT LANDED]   ${pid}(`) &&
            l.includes(`← ${name} (by `)) ||
            (l.includes(`[CC AVOIDED?]   ${pid}(`) &&
              l.includes(`: ${name} (by `))),
      );
      if (said.length === 0) continue;
      const landed = ((u.auraEvents ?? []) as any[]).find(
        (a) =>
          ev(a) === APPLIED &&
          nameOf(String(a.spellId), a.spellName) === name &&
          ccMechanicOf(String(a.spellId)) !== undefined &&
          tsOf(a) >= ts &&
          tsOf(a) - ts <= LANDED_WITHIN_MS,
      );
      ctx.violate(
        C,
        name,
        ts,
        `${ctx.roundKey}|${u.id}|${m.logLine?.lineIndex ?? ts}`,
        `${fmtS(sec)} ${pid}(${u.name}) ← ${name} ${id} logged ${m.missType} (a kick's own part); ${
          landed
            ? `${landed.spellId} landed +${tsOf(landed) - ts} ms`
            : "no control of that name landed within 2.5 s"
        }`,
        said[0],
      );
    }
  }
}
