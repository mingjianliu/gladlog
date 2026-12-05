/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects */
/**
 * scan5/t519.ts — pipeline T519 (follow-up of T492): an area control our side
 * pressed whose first stun lands in a later rendered second than the press.
 * The cast line folds a landing of its own second only (unless the spell has a
 * window in `AOE_CC_LANDING_WINDOW_S` / `AOE_CC_FOLD_WINDOW_S`), so such a
 * landing prints a `[CC CAST]` line of its own beside a cast line with no
 * target. 605 e20c35b2 r5: War Stomp SUCCESS at 0:15.99, its stun 25 ms later
 * at 0:16.02 — `[YOU] [CC]   War Stomp` at 0:15, `[CC CAST]   War Stomp (by
 * 1(RPaladin)) → 5(AWarrior)` at 0:16 (wsl2 check T492-5).
 *
 * Truth from the log rows: every SPELL_CAST_SUCCESS by a friendly player
 * inside the round of a cast the cooldown line prints as a control
 * (`printsAsControlPress`) with an area-control aura of its name, and the
 * first APPLIED / REFRESH of such an aura from that player on an enemy
 * player within `LANDING_LOOK_MS`.
 *
 *  - `aoeControlLandsNextSecond` (measured only): counted — every such press
 *    with a landing; listed — the ones whose landing's whole second is later
 *    than the press's. Kind: the spell.
 *  - `aoeControlLandingSplit`: counted — the presses the first check lists. A
 *    violation when the timeline prints a `[CC CAST]` line of the spell by
 *    the presser (not its summon) in the landing's second. Kind: the spell.
 *  - `aoeControlLandingSplitPastLatency` (measured only): counted — the
 *    listed presses whose first landing lies past the span the fold takes
 *    for the cast (its `AOE_CC_LANDING_WINDOW_S` / `AOE_CC_FOLD_WINDOW_S`
 *    window, else `AOE_CC_FOLD_LATENCY_MS`); listed — those printed split, a
 *    landing the cast line does not take by design (Chaos Nova 47867c33 r3
 *    +779 ms). Such a press is not counted in `aoeControlLandingSplit`'s
 *    violations.
 *
 * A cast is paired with the `AOE_CC_SPELL_IDS` auras of its own English name,
 * as the fold pairs them (Shockwave 46968 -> 132168); a landing past the
 * round's end is none (the product drops it).
 */
import { printsAsControlPress } from "@gladlog/analysis/src/utils/castMissRows";
import {
  AOE_CC_FOLD_LATENCY_MS,
  AOE_CC_FOLD_WINDOW_S,
  AOE_CC_LANDING_WINDOW_S,
  AOE_CC_SPELL_IDS,
} from "@gladlog/analysis/src/utils/drAnalysis";
import { LogEvent } from "@gladlog/parser-compat";

import { type IRoundCtx, nameOf } from "./ctx";

export const CHECKS = [
  "aoeControlLandsNextSecond",
  "aoeControlLandingSplit",
  "aoeControlLandingSplitPastLatency",
] as const;

export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "aoeControlLandsNextSecond",
  "aoeControlLandingSplitPastLatency",
]);

/** the area-control aura ids by English name: the fold's own pairing of a
 * cast with its landings */
const AOE_AURA_IDS_BY_NAME = (() => {
  const m = new Map<string, Set<string>>();
  for (const id of AOE_CC_SPELL_IDS) {
    const n = nameOf(id, "");
    if (!n) continue;
    const set = m.get(n) ?? new Set<string>();
    set.add(id);
    m.set(n, set);
  }
  return m;
})();

/** how far after the press its first landing is looked for */
const LANDING_LOOK_MS = 2000;

const LINE_AT = /^\s*(\d+):(\d\d)\s+(.*)$/;
/** `[CC CAST]   <spell> (by N(Spec)) →` — a summon's line reads `(by
 * N(Spec)'s guardian)` and does not match */
const CC_CAST_BY = /\[CC CAST\]\s+(.+?) \(by (\d+)\([^)]*\)\) →/;

const LANDED = new Set<string>([
  LogEvent.SPELL_AURA_APPLIED,
  LogEvent.SPELL_AURA_REFRESH,
]);

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const A = "aoeControlLandsNextSecond";
  const B = "aoeControlLandingSplit";
  const P = "aoeControlLandingSplitPastLatency";
  const side = (ctx.owner as any).reaction;
  const players = ctx.players as any[];
  const friendly = players.filter((u) => u.reaction === side);
  const enemies = players.filter((u) => u.reaction !== side);
  const enemyIds = new Set(enemies.map((u) => u.id));
  const ccCast = ctx.lines
    .map((l) => {
      const m = LINE_AT.exec(l);
      if (!m) return undefined;
      const c = CC_CAST_BY.exec(m[3]!);
      return c
        ? { sec: +m[1]! * 60 + +m[2]!, spell: c[1]!, by: c[2]! }
        : undefined;
    })
    .filter(
      (x): x is { sec: number; spell: string; by: string } => x !== undefined,
    );
  for (const unit of friendly) {
    const pid = ctx.pidOf(unit.name);
    for (const c of (unit.spellCastEvents ?? []) as any[]) {
      if (c.logLine?.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
      // the fold pairs a cast with the area-control auras of its own
      // English name (`findAndConsumeAoeCC`: Shockwave pressed as 46968
      // lands as 132168 — codex 85-tk-L8-T519-1 #1, c97f4842 r1 0:25.999)
      // only a cast the cooldown line prints as a control reaches the fold
      // (codex 85-tk-L8-T519-1b #1: Earthquake 462620 lands 77505 by name,
      // ea013a89 r3 0:37.904, and is no control press)
      if (!printsAsControlPress(c.spellId)) continue;
      const name = nameOf(c.spellId, c.spellName ?? c.spellId);
      const auraIds = AOE_AURA_IDS_BY_NAME.get(name);
      if (!auraIds) continue;
      const castMs: number = c.logLine.timestamp;
      if (castMs < ctx.start || castMs > ctx.roundEndAt) continue;
      let firstMs = Infinity;
      for (const e of enemies)
        for (const a of (e.auraEvents ?? []) as any[]) {
          if (!auraIds.has(a.spellId) || a.srcUnitId !== unit.id) continue;
          if (!enemyIds.has(a.destUnitId)) continue;
          if (!LANDED.has(a.logLine?.event)) continue;
          const t: number = a.logLine.timestamp;
          if (
            t >= castMs &&
            t <= castMs + LANDING_LOOK_MS &&
            // the product drops an application past the round's end
            // (codex 85-tk-L8-T519-1 #6)
            t <= ctx.roundEndAt &&
            t < firstMs
          )
            firstMs = t;
        }
      if (firstMs === Infinity) continue;
      ctx.bump(A);
      const castSec = Math.floor((castMs - ctx.start) / 1000);
      const landSec = Math.floor((firstMs - ctx.start) / 1000);
      if (landSec <= castSec) continue;
      const fact = `${ctx.roundKey}|${unit.id}|${c.spellId}|${castMs}`;
      const detail = `${name} by ${pid ?? "?"}: press ${((castMs - ctx.start) / 1000).toFixed(3)}s, first landing +${firstMs - castMs} ms`;
      ctx.violate(A, name, firstMs, fact, detail);
      ctx.bump(B);
      const line = ccCast.find(
        (l) => l.sec === landSec && l.spell === name && l.by === pid,
      );
      // the span the fold takes for this cast: its own landing / fold window
      // when it has one (Bull Rush 1.5 s — codex -1b #2), else the latency
      const win =
        AOE_CC_LANDING_WINDOW_S[c.spellId] ?? AOE_CC_FOLD_WINDOW_S[c.spellId];
      const pastBound =
        firstMs - castMs > (win ? win.toS * 1000 : AOE_CC_FOLD_LATENCY_MS);
      // the measured-only check counts what it reads (codex -1b #3)
      if (pastBound) ctx.bump(P);
      if (line)
        ctx.violate(
          pastBound ? P : B,
          name,
          firstMs,
          fact,
          detail,
          `${landSec}s [CC CAST] ${line.spell} (by ${line.by})`,
        );
    }
  }
}
