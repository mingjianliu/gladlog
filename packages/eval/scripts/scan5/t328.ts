/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t328.ts — pipeline T328 (user ruling 2026-11-28, narrowing D8): a
 * cheat-death proc whose aura makes its holder unkillable (Kill or Be Killed
 * 1265600, Purgatory's Shroud 116888 — `procSaveLastsItsAura` over
 * `ENEMY_PROC_SAVES`, the table T320 filled) is a save for as long as that
 * aura runs.
 *
 * From the log owner's side, every such proc of an enemy — the producer's
 * own `[ENEMY DEF]` events (`enemyDefensiveEvents`, kind `self-save`) and
 * the aura's run inside the round (the unit's own save-aura interval,
 * `effectSaves`):
 *
 *  - `defenselessOverUnkillable`: checked = the procs. A violation when one
 *    of the product's kill windows on that enemy (`computeOffensiveWindows`,
 *    the `defenseless` spans) overlaps the aura's run by more than
 *    `EDGE_S`. Kind = the talent.
 *  - `defenselessLineOverUnkillable`: the same procs against the CAPTURED
 *    context — a `[KILL WINDOW]` / `[VULNERABLE]` line on that enemy whose
 *    span, or the `defenseless a–b` it names (the gate's own parsers), runs
 *    over the logged aura by more than `EDGE_S`. The rendered half: the
 *    `[ENEMY DEF]` line of such a proc prints no length, so the text gate
 *    `checkNoWindowAcrossOwnSave` cannot see this cut (codex
 *    85-tk-L9-T328-1 #4; efb05ce2 r3 `defenseless 3:01–3:07` under an aura
 *    3:01.1–3:09.1). Kind = the talent.
 *  - `killAttemptOverUnkillable`: checked = the kill attempts
 *    (`extractKillAttempts`) on that enemy that did not kill and whose span
 *    overlaps the aura's run. A violation when the attempt's attribution
 *    does not name the proc among `selfSaved`. Kind = the talent | the
 *    attempt's `primary` reading.
 */
import { ENEMY_PROC_SAVES } from "@gladlog/analysis/src/data/spellIdLists";
import {
  effectSaves,
  enemyDefensiveEvents,
  saveAuraIntervals,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import { extractKillAttempts } from "@gladlog/analysis/src/utils/killAttempts";
import { computeOffensiveWindows } from "@gladlog/analysis/src/utils/offensiveWindows";

import {
  DEFENSELESS_SPAN,
  KILL_WINDOW_SPAN,
  KILL_WINDOW_TARGET,
} from "../../src/quality/promptQualityCheck";
import { fmtS, type IRoundCtx } from "./ctx";

const DS = "defenselessOverUnkillable";
const DL = "defenselessLineOverUnkillable";
const KA = "killAttemptOverUnkillable";
export const CHECKS = [DS, DL, KA] as const;

/** the table's own mark (what `procSaveLastsItsAura` reads): the scan finds
 * these procs whatever the readers do with them */
const lastsItsAura = (spellId: string): boolean =>
  ENEMY_PROC_SAVES[spellId]?.lastsItsAura === true;

/** a span boundary and the aura's own row can sit a rendering second apart */
const EDGE_S = 1;

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  const friends = (ctx.players as any[]).filter(
    (p) => p.reaction === owner.reaction,
  );
  const enemies = (ctx.players as any[]).filter(
    (p) => p.reaction !== owner.reaction,
  );
  const combat = { ...ctx.legacy, startTime: ctx.start, endTime: ctx.end };
  const roundEndS = (ctx.roundEndAt - ctx.start) / 1000;
  let windows: ReturnType<typeof computeOffensiveWindows> | undefined;
  let attempts: ReturnType<typeof extractKillAttempts> | undefined;
  for (const u of enemies) {
    let procs: Array<{ name: string; from: number; to: number }> = [];
    try {
      const lines = enemyDefensiveEvents(
        u,
        enemies,
        combat as never,
        ctx.roundEndAt,
      ).filter((d) => d.kind === "self-save" && lastsItsAura(d.spellId));
      if (lines.length === 0) continue;
      procs = effectSaves(
        u,
        saveAuraIntervals(u, enemies, combat as never),
        ctx.start,
      )
        .filter((s) => s.interval && lastsItsAura(s.spellId))
        .filter((s) => lines.some((d) => d.atSeconds === s.atSeconds))
        .map((s) => ({
          name: s.spellName,
          from: s.interval!.fromS,
          to: Math.min(s.interval!.toS, roundEndS),
        }));
    } catch {
      continue;
    }
    for (const p of procs) {
      const run = `${fmtS(p.from)}–${fmtS(p.to)} (${(p.to - p.from).toFixed(1)}s)`;
      const key = `${ctx.roundKey}|${owner.id}|${u.id}|${p.name}|${Math.round(p.from * 1000)}`;
      const over = (a: number, b: number) =>
        Math.min(b, p.to) - Math.max(a, p.from);
      ctx.bump(DS);
      windows ??= computeOffensiveWindows(
        enemies as never,
        friends as never,
        combat as never,
      );
      const w = windows.find(
        (x) =>
          x.targetUnitId === u.id && over(x.fromSeconds, x.toSeconds) > EDGE_S,
      );
      if (w)
        ctx.violate(
          DS,
          p.name,
          ctx.start + p.from * 1000,
          key,
          `${u.spec} ${p.name} aura ${run}: defenseless ${fmtS(w.fromSeconds)}–${fmtS(w.toSeconds)} runs over ${over(w.fromSeconds, w.toSeconds).toFixed(1)}s of it`,
        );
      ctx.bump(DL);
      for (const line of ctx.lines) {
        const m = KILL_WINDOW_SPAN.exec(line);
        if (!m || KILL_WINDOW_TARGET.exec(line)?.[1] !== u.name) continue;
        const d = DEFENSELESS_SPAN.exec(line);
        const spans = [
          [Number(m[2]) * 60 + Number(m[3]), Number(m[4]) * 60 + Number(m[5])],
          ...(d
            ? [
                [
                  Number(d[1]) * 60 + Number(d[2]),
                  Number(d[3]) * 60 + Number(d[4]),
                ],
              ]
            : []),
        ] as Array<[number, number]>;
        const worst = Math.max(...spans.map(([a, b]) => over(a, b)));
        if (worst > EDGE_S)
          ctx.violate(
            DL,
            p.name,
            ctx.start + p.from * 1000,
            `${key}|${m[2]}:${m[3]}`,
            `${u.spec} ${p.name} aura ${run}: rendered ${line.trim().slice(0, 60)}… runs over ${worst.toFixed(1)}s of it`,
          );
      }
      attempts ??= extractKillAttempts(
        friends as never,
        enemies as never,
        combat as never,
      );
      for (const a of attempts) {
        if (a.targetUnitId !== u.id || a.killed || !a.attribution) continue;
        if (over(a.fromSeconds, a.toSeconds) <= 0) continue;
        ctx.bump(KA);
        if (a.attribution.selfSaved.includes(p.name)) continue;
        ctx.violate(
          KA,
          `${p.name} | ${a.attribution.primary}`,
          ctx.start + a.fromSeconds * 1000,
          `${key}|${Math.round(a.fromSeconds * 1000)}`,
          `${u.spec} ${p.name} aura ${run}: kill attempt ${fmtS(a.fromSeconds)}–${fmtS(a.toSeconds)} (${a.anchor}) reads ${a.attribution.primary}, not self-saved by it`,
        );
      }
    }
  }
}
