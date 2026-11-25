/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t252.ts — pipeline T252 (ruling R105, user 2026-11-22; GH #225-A1):
 * our team's disarm on an enemy printed only its press line — no line for
 * the disarm on the enemy, and a press the log refused (PARRY / DODGE / MISS
 * …) read as landed.
 *
 *  - `enemyDisarmLine`: every disarm the enemy's own summary holds
 *    (`analyzePlayerCCAndTrinket(...).disarmInstances`, the list the producer
 *    prints from — never a second reading of the aura rows) up to the round's
 *    end of play. Lines and disarms pair off one to one by second, target and
 *    spell. Kinds:
 *    - `noLine`: a disarm with no `[DISARM] <that enemy> ← <spell>` line left
 *      for it in its second;
 *    - `lineNoRow`: such a line on an enemy with no disarm left for it.
 *  - `disarmMissTag`: every SPELL_MISSED row of a disarm id by a player of
 *    our team on an enemy player whose type has a tag word
 *    (`CC_MISS_TAG_WORD`), paired with the press it belongs to (the latest
 *    SUCCESS of that id at or before it, `CAST_MISS_LEAD_MS`). Kinds:
 *    - `noTag`: the press's `[YOU] [CD]` / `[TEAM] [CD]` line of that second
 *      does not carry the word;
 *    - `noPressLine` (out of the total): no such press line in that second.
 */
import { disarmSpellIds } from "@gladlog/analysis/src/data/spellTags";
import {
  CAST_MISS_LEAD_MS,
  CC_MISS_TAG_WORD,
} from "@gladlog/analysis/src/utils/castMissRows";
import { analyzePlayerCCAndTrinket } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { fmtS, type IRoundCtx, nameOf, secOf, successesOf } from "./ctx";

export const CHECKS = ["enemyDisarmLine", "disarmMissTag"] as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  "disarmMissTag|noPressLine",
]);

/** 1 = m:ss, 2 = the disarmed unit's pid, 3 = the spell */
const LINE = /^(\d+:\d\d) {2}\[DISARM\] {3}(\d+)\([^()]*\) ← (.+?) \(by /;

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  const other =
    owner.reaction === CombatUnitReaction.Friendly
      ? CombatUnitReaction.Hostile
      : CombatUnitReaction.Friendly;
  const friends = ctx.players.filter((p: any) => p.reaction === owner.reaction);
  const enemies = ctx.players.filter((p: any) => p.reaction === other);
  const friendIds = new Set(friends.map((f: any) => f.id));
  const friendlyPets = ctx.units.filter(
    (u: any) => u.ownerId && friendIds.has(u.ownerId),
  );
  const enemyPids = new Set(enemies.map((e: any) => ctx.pidOf(e.name)));

  const left = new Map<string, string[]>();
  for (const l of ctx.lines) {
    const m = LINE.exec(l.trim());
    if (!m || !enemyPids.has(m[2])) continue;
    const key = `${secOf(m[1]!)}|${m[2]}|${m[3]}`;
    left.set(key, [...(left.get(key) ?? []), l.trim()]);
  }
  for (const e of enemies) {
    const summary = analyzePlayerCCAndTrinket(
      e,
      friends,
      ctx.legacy as any,
      friendlyPets,
    );
    for (const d of summary.disarmInstances ?? []) {
      const atMs = ctx.start + d.atSeconds * 1000;
      if (d.atSeconds < 0) continue;
      const s = Math.floor(d.atSeconds);
      const lines = left.get(`${s}|${ctx.pidOf(e.name)}|${d.spellName}`);
      // a disarm after the end of play is not asked for a line, but the line
      // the timeline still prints for it is its own (605 45dda1d9 r1 2:14: a
      // Dismantle after the deciding death read as a line with no row)
      if (atMs > ctx.roundEndAt) {
        lines?.shift();
        continue;
      }
      ctx.bump("enemyDisarmLine");
      if (lines?.length) {
        lines.shift();
        continue;
      }
      ctx.violate(
        "enemyDisarmLine",
        "noLine",
        atMs,
        `${e.id}|${d.spellId}|${Math.round(atMs)}`,
        `${d.spellName} (by ${d.sourceName}) on ${e.name} at ${fmtS(s)}, ${d.durationSeconds.toFixed(1)}s: no [DISARM] line`,
      );
    }
  }
  for (const [key, lines] of left)
    for (const line of lines)
      ctx.violate(
        "enemyDisarmLine",
        "lineNoRow",
        ctx.start + Number(key.split("|")[0]) * 1000,
        `${owner.id}|${key}`,
        `[DISARM] line on an enemy with no disarm left for it in its second`,
        line,
      );

  const enemyIds = new Set(enemies.map((e: any) => e.id));
  for (const f of friends) {
    const casts = successesOf(f);
    for (const m of (f.missesOut ?? []) as any[]) {
      const word = m.missType ? CC_MISS_TAG_WORD[m.missType] : undefined;
      if (
        !word ||
        !m.spellId ||
        !disarmSpellIds.has(m.spellId) ||
        !enemyIds.has(m.destUnitId) ||
        m.timestamp < ctx.start ||
        m.timestamp > ctx.roundEndAt
      )
        continue;
      const press = casts
        .filter(
          (c) =>
            c.spellId === m.spellId &&
            c.timestamp <= m.timestamp + CAST_MISS_LEAD_MS,
        )
        .at(-1);
      if (!press) continue;
      ctx.bump("disarmMissTag");
      const s = Math.floor((press.timestamp - ctx.start) / 1000);
      const spell = nameOf(m.spellId, m.spellName ?? "disarm");
      const isOwner = f.id === owner.id;
      const pressLines = ctx.lines
        .map((l) => l.trim())
        .filter(
          (l) =>
            l.startsWith(`${fmtS(s)} `) &&
            (isOwner
              ? l.includes(`[YOU] [CD]   ${spell}`)
              : l.includes(`[TEAM] [CD]   ${ctx.pidOf(f.name)}(`) &&
                l.includes(`): ${spell}`)),
        );
      const tag = `[${word === "MISSED" ? "MISSED on" : word} `;
      if (pressLines.some((l) => l.includes(tag))) continue;
      ctx.violate(
        "disarmMissTag",
        pressLines.length ? "noTag" : "noPressLine",
        m.timestamp,
        `${f.id}|${m.destUnitId}|${m.spellId}|${m.timestamp}`,
        `${f.name}'s ${spell} logged ${m.missType} on ${m.destUnitName} at ${fmtS(Math.floor((m.timestamp - ctx.start) / 1000))} (press ${fmtS(s)})`,
        pressLines[0],
      );
    }
  }
}
