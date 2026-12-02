/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy parse objects are untyped */
/**
 * scan5/t255.ts — pipeline T255 (ruling R108, user 2026-11-22; GH #225-A6):
 * Kingsbane's press 385627 and the stacking buff it leaves, 394095, are one
 * ability, joined through the cast→effect table. The buff goes up with the
 * first poison application after the press — up to 13 s later — and an
 * application past the 1 s press pairing printed as a second, cast-less
 * `Kingsbane (no press)` (0a7730e7 r6 0:46, the press at 0:40).
 *
 * THIS SCAN RE-RUNS THE PRODUCER: the applications are the producer's own
 * selection (`auraOffensiveOccurrences(…).pressOwnEffects`, the rows
 * `pressRunOwningEffectAt` gives to a running press), every player, with
 * the timeline's bounds.
 *
 *  - `pressOwnEffectNoPress`, kind = the cooldown's name: such an
 *    application with an `X (no press)` line of that player in its second —
 *    `[ENEMY CD]`, `[TEAM] [PROC]` or `[YOU] [PROC]`. Counted: every such
 *    application.
 *  - `offensiveTagNoCooldownUp` (codex 85-tk-L4-T255-1 #1, 18e3feae r4
 *    0:57): a line that carries `[friendly offensive CD active]` in a second
 *    in which the tag's own predicate (`friendlyOffensiveCdActiveAt`, the
 *    capture's sides) does not hold at the instant the producer read it
 *    for that line — its own event's (codex 85-tk-L4-T255-1c #3: asked at
 *    every instant the unit logged in the second, an unrelated aura row
 *    0.75 s before the trinket kept a2541aff r1 2:46 clean): an
 *    `[ENEMY TRINKET]` line's press or break ability
 *    (`analyzePlayerCCAndTrinket(…).trinketUseTimes` / `breakAbilityUses`),
 *    an `[ENEMY DEF]` / `[ENEMY CD]` line's defensive event of the spell
 *    the line names (`enemyDefensiveEvents`: `pressSeconds ?? atSeconds`;
 *    `immunityPressesWithoutAura`). A line whose event the scan cannot
 *    resolve falls back to the unit's logged instants of the second (the
 *    quarters when it logged none) under the kind `… (unresolved)`.
 *    On a capture from before T340 these are the tags a press's own
 *    effect alone kept up — 394095 running on after the 385627 press's life
 *    ended (`ownedEffectLivesOf`, the timeline's lives). Counted: every
 *    tagged line.
 *  - `ownedEffectLife` (an inventory, not a defect count; every player,
 *    once per round): the lives the tag leaves to a press
 *    (`ownedEffectLivesOf` on the timeline's bounds — the producer's own
 *    selection), by cooldown and aura id; the kind says whether the life
 *    outlived its press's own life by over a second (`runs past the press`
 *    — where the reading from before T340 kept the cooldown up) or not.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { offensiveReadBounds } from "@gladlog/analysis/src/utils/auraSurelyUp";
import { analyzePlayerCCAndTrinket } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import { friendlyOffensiveCdActiveAt } from "@gladlog/analysis/src/utils/cooldowns";
import {
  enemyDefensiveEvents,
  immunityPressesWithoutAura,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  auraOffensiveOccurrences,
  NO_PRESS_SUFFIX,
  ownedEffectLivesOf,
} from "@gladlog/analysis/src/utils/offensiveAuraOccurrences";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { fmtS, type IRoundCtx, secOf, successesOf, tsOf } from "./ctx";
import { perRound } from "./perRound";

export const CHECKS = [
  "pressOwnEffectNoPress",
  "offensiveTagNoCooldownUp",
  "ownedEffectLife",
] as const;
const PAST = "runs past the press";
const WITHIN = "ends with the press";
/** the inventory is no defect count */
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `ownedEffectLife|${PAST}`,
  `ownedEffectLife|${WITHIN}`,
]);
const TAG = "[friendly offensive CD active]";
/** 1 = m:ss, 2 = the pid of the unit the line is about, when it leads */
const TAG_LINE = /^(\d+:\d\d) {2}\[[A-Z ]+\](?: {3}(\d+)\()?/;

const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function run(ctx: IRoundCtx): void {
  const C = "pressOwnEffectNoPress";
  // the timeline's own bounds, with the round's players and bracket
  // (`offensiveReadBounds`, setup.ts `roundBounds`, the bounds
  // reconstructEnemyCDTimeline reads): T308's run-on reads only on bounds
  // that carry the units (sol 80-WSL-BW57-6 #2, rule 7)
  const bounds = offensiveReadBounds(
    ctx.start,
    ctx.end,
    ctx.players,
    (ctx.legacy as any)?.startInfo?.bracket,
  );
  for (const u of ctx.players) {
    let own: ReturnType<typeof auraOffensiveOccurrences>["pressOwnEffects"];
    try {
      own = auraOffensiveOccurrences(u, bounds).pressOwnEffects;
    } catch {
      continue;
    }
    const pid = ctx.pidOf(u.name);
    for (const o of own) {
      ctx.bump(C);
      const name = getEnglishSpellName(o.cooldownId, "");
      const s = Math.floor((o.startMs - ctx.start) / 1000);
      const tail = `${reEscape(name)}${reEscape(NO_PRESS_SUFFIX)}`;
      const re =
        u.id === (ctx.owner as any).id
          ? new RegExp(String.raw`^${fmtS(s)} {2}\[YOU\] \[PROC\] {3}${tail}`)
          : new RegExp(
              String.raw`^${fmtS(s)} {2}(?:\[ENEMY CD\]|\[TEAM\] \[PROC\]) {3}${pid}\([^()]*\) \([^()]*\): ${tail}`,
            );
      const line = ctx.lines.find((l) => re.test(l.trim()));
      if (line)
        ctx.violate(
          C,
          name,
          o.startMs,
          `${u.id}|${o.auraId}|${o.startMs}`,
          `${u.name}: ${o.auraId} up at ${fmtS(s)}, ${((o.startMs - o.pressMs) / 1000).toFixed(2)} s after the ${o.cooldownId} press whose aura is still running`,
          line,
        );
    }
  }

  // the tag against its own predicate, with the capture's sides
  const side = (ctx.owner as any).reaction;
  const other =
    side === CombatUnitReaction.Friendly
      ? CombatUnitReaction.Hostile
      : CombatUnitReaction.Friendly;
  const friends = ctx.players.filter((p: any) => p.reaction === side);
  const enemies = ctx.players.filter((p: any) => p.reaction === other);
  const friendlyIds = new Set<string>(friends.map((f: any) => f.id));
  // …the same bounds the tag reads (sol 80-WSL-BW57-6 #2: Breath of
  // Sindragosa ran on to a hit at 22 s past its 10 s, and the scan, on bounds
  // without the units, read Divine Shield's tag at 21.5 s as no burst up)
  const round = bounds;
  // each line's place among the lines of its tag, unit and spell in its
  // second, untagged ones included
  const ordinal = new Map<number, number>();
  {
    const seen = new Map<string, number>();
    for (const [i, raw] of ctx.lines.entries()) {
      const line = raw.trim();
      const m = TAG_LINE.exec(line);
      const tag = /^\S+ {2}\[(ENEMY DEF|ENEMY CD|ENEMY TRINKET)\]/.exec(
        line,
      )?.[1];
      if (!m || !tag) continue;
      const spell =
        tag === "ENEMY TRINKET"
          ? / used (.+?)(?= out of | \(| \[|$)/.exec(line)?.[1]
          : // a self-save and its external line share the spell (codex
            // 85-tk-L4-T255-1f #4, c1dd6341 r1: Blessing of Sacrifice
            // `→ 5(AWarrior)`)
            /\): ([^([→]+?)(?= \(| \[| →|$)/.exec(line)?.[1];
      const key = `${m[1]}|${m[2] ?? ""}|${tag}|${spell ?? ""}`;
      const n = seen.get(key) ?? 0;
      seen.set(key, n + 1);
      ordinal.set(i, n);
    }
  }
  for (const [i, raw] of ctx.lines.entries()) {
    const line = raw.trim();
    if (!line.includes(TAG)) continue;
    const m = TAG_LINE.exec(line);
    if (!m) continue;
    const T = "offensiveTagNoCooldownUp";
    ctx.bump(T);
    const s = secOf(m[1]!);
    const from = ctx.start + s * 1000;
    // the tag is a fact of the press instant (codex 85-tk-L4-T255-1b #2,
    // a2541aff r1 2:46: Bestial Wrath ended 166.437 s, the trinket fired
    // 166.957 s — up at a quarter of the second, not at the press): asked
    // at the instants the line's unit logged a cast or an aura change in
    // that second; the quarters only when it logged none
    const unit = m[2] ? ctx.unitOfPid(m[2]) : undefined;
    // the producer's own event behind the line: its instant, as the
    // producer rounds it
    // [order, ms]: order = the producer's own sort key for its lines
    const resolved: Array<[number, number]> = [];
    if (unit) {
      const inSecond = (sec: number) => Math.floor(sec) === s;
      const msOf = (sec: number) => ctx.start + Math.round(sec * 1000);
      try {
        if (line.includes("[ENEMY TRINKET]")) {
          // once per unit and round, not per tagged line (pipeline T404)
          const summary = perRound(
            ctx.legacy,
            `t255|ccTrinket|${unit.id}`,
            () => {
              const opponents = (ctx.players as any[]).filter(
                (o) => o.reaction !== unit.reaction,
              );
              const oppIds = new Set(opponents.map((o) => o.id));
              return analyzePlayerCCAndTrinket(
                unit,
                opponents,
                ctx.legacy as any,
                (ctx.units as any[]).filter(
                  (u) => u.ownerId && oppIds.has(u.ownerId),
                ),
              );
            },
          );
          // the press the line names: the trinket's, or the break
          // ability's (codex 85-tk-L4-T255-1d #3, 1dda8246 r4: a Medallion
          // and a Blink in one second)
          if (line.includes(" used PvP trinket"))
            for (const t of summary.trinketUseTimes)
              if (inSecond(t)) resolved.push([t, msOf(t)]);
          for (const b of summary.breakAbilityUses ?? [])
            if (inSecond(b.atSeconds) && line.includes(` used ${b.name}`))
              resolved.push([b.atSeconds, msOf(b.atSeconds)]);
        } else if (/\[ENEMY (?:DEF|CD)\]/.test(line)) {
          const legacy: any = ctx.legacy;
          const team = (ctx.players as any[]).filter(
            (p) => p.reaction === unit.reaction,
          );
          const span = {
            startTime: ctx.start,
            endTime: legacy.endTime,
            units: legacy.units ?? {},
          } as any;
          // once per unit and round, not per tagged line (pipeline T404)
          const events = perRound(legacy, `t255|enemyDef|${unit.id}`, () =>
            enemyDefensiveEvents(unit, team, span, roundEndMs(legacy)),
          );
          for (const d of events)
            if (inSecond(d.atSeconds) && line.includes(`: ${d.spellName}`))
              resolved.push([d.atSeconds, msOf(d.pressSeconds ?? d.atSeconds)]);
          for (const p of perRound(
            legacy,
            `t255|immunityNoAura|${unit.id}`,
            () =>
              immunityPressesWithoutAura(
                unit,
                events,
                span,
                roundEndMs(legacy),
              ),
          ))
            if (inSecond(p.atSeconds) && line.includes(`: ${p.spellName}`))
              resolved.push([p.atSeconds, msOf(p.atSeconds)]);
        }
      } catch {
        // an unresolved line falls back below
      }
    }
    // two lines of one spell in one second (codex 85-tk-L4-T255-1d #3 /
    // 1e #5, b2219b52 r3: two Survival of the Fittest lines, events at
    // 138.178 and 138.990 s): the k-th such line, tagged or not, is the
    // k-th event in the producer's order (`atSeconds`, ties kept in event
    // order — a stable sort; codex 85-tk-L4-T255-1f #5)
    resolved.sort((a, b) => a[0] - b[0]);
    const k = ordinal.get(i) ?? 0;
    const picked =
      resolved.length > 1 && k < resolved.length
        ? [resolved[k]![1]]
        : resolved.map((r) => r[1]);
    const instants = picked.length
      ? picked
      : unit
        ? [
            ...successesOf(unit).map(tsOf),
            ...((unit.auraEvents ?? []) as any[]).map(tsOf),
          ].filter((t) => t >= from && t < from + 1000)
        : [];
    const probes = instants.length
      ? instants
      : [0, 250, 500, 750, 999].map((q) => from + q);
    const up = probes.some((t) =>
      friendlyOffensiveCdActiveAt(friends, enemies, friendlyIds, t, round),
    );
    if (!up)
      ctx.violate(
        T,
        `${/\[(ENEMY DEF|ENEMY TRINKET|ENEMY CD)\]/.exec(line)?.[1] ?? "other line"}${picked.length ? "" : " (unresolved)"}`,
        ctx.start + s * 1000,
        `${(ctx.owner as any).id}|${line.slice(0, 60)}`,
        `tagged at ${fmtS(s)} with no spent friendly cooldown up at ${picked.length ? `the line's own event (${picked.map((t) => ((t - ctx.start) / 1000).toFixed(3)).join(", ")} s)` : instants.length ? `any of the unit's ${instants.length} logged instants of the second` : "any quarter of the second"}`,
        line,
      );
  }

  if (!ctx.firstOwnerOfRound) return;
  for (const u of ctx.players) {
    let lives: ReturnType<typeof ownedEffectLivesOf>;
    try {
      lives = ownedEffectLivesOf(u, bounds);
    } catch {
      continue;
    }
    for (const l of lives) {
      ctx.bump("ownedEffectLife");
      ctx.violate(
        "ownedEffectLife",
        // past the press's own life, only the effect is left
        l.endMs > l.ownerEndMs + 1000 ? PAST : WITHIN,
        l.startMs,
        `${u.id}|${l.auraId}|${l.startMs}`,
        `${getEnglishSpellName(l.cooldownId, "")} ${l.cooldownId} ← ${l.auraId}: ${u.name}, up ${fmtS(Math.floor((l.startMs - ctx.start) / 1000))}–${fmtS(Math.floor((l.endMs - ctx.start) / 1000))}, the press at ${fmtS(Math.floor((l.pressMs - ctx.start) / 1000))}`,
      );
    }
  }
}
