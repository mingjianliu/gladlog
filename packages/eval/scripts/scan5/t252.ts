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
 *    - `lineNoRow`: such a line on an enemy with no disarm left for it;
 *    - `roundEndTail`: the line of a disarm the round ended on (the
 *      summary's own `stillOnAtRoundEnd`) says a trinket broke it.
 *    - `friendlyRoundEndTail` (out of the total — the line predates T252):
 *      the same on a `[DISARM]` line of our own team.
 *    - `friendlyNoLine`: a disarm on our team (its own summary's
 *      `disarmInstances`, A54) with no `[DISARM] <that player> ← <spell>`
 *      line left for it in its second — the landing an enemy's disarm press
 *      prints at (listGapPress `disarm/enemy/*`, GH #249 / T430).
 *  - `disarmMissTag`: every SPELL_MISSED row by a player of our team on an
 *    enemy player whose type has a tag word (`CC_MISS_TAG_WORD`; a REFLECT
 *    only when it counts, `isCountedReflectRow`) and that a disarm press of
 *    theirs owns — the latest SUCCESS of a disarm press (`isDisarmPress`)
 *    at or before it (`CAST_MISS_LEAD_MS`) whose cast / effect ids
 *    (`castAndEffectIds`) hold the row's id. Kinds:
 *    - `noTag`: the press's `[YOU] [CD]` / `[TEAM] [CD]` line of that second
 *      does not carry the word;
 *    - `noPressLine` (out of the total): no such press line in that second;
 *    - `effectRowNoPress` (out of the total): a row of a disarm id no press
 *      owns — Sticky Tar Bomb's delayed explosion 407031, which is not an
 *      effect aura of the cast.
 */
import { castAndEffectIds } from "@gladlog/analysis/src/data/castEffectAuras";
import { disarmSpellIds } from "@gladlog/analysis/src/data/spellTags";
import {
  CC_MISS_TAG_WORD,
  isCountedReflectRow,
  isDisarmPress,
  missBelongsToCast,
} from "@gladlog/analysis/src/utils/castMissRows";
import {
  analyzePlayerCCAndTrinket,
  DISARM_TRINKET_BROKE_HEAD,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { fmtS, type IRoundCtx, nameOf, secOf, successesOf } from "./ctx";

export const CHECKS = ["enemyDisarmLine", "disarmMissTag"] as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  "disarmMissTag|noPressLine",
  "disarmMissTag|effectRowNoPress",
  "enemyDisarmLine|friendlyRoundEndTail",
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
  const enemyIdSet = new Set(enemies.map((e: any) => e.id));
  const enemyPets = ctx.units.filter(
    (u: any) => u.ownerId && enemyIdSet.has(u.ownerId),
  );

  const left = new Map<string, string[]>();
  for (const l of ctx.lines) {
    const m = LINE.exec(l.trim());
    if (!m || !enemyPids.has(m[2])) continue;
    const key = `${secOf(m[1]!)}|${m[2]}|${m[3]}`;
    left.set(key, [...(left.get(key) ?? []), l.trim()]);
  }
  const roundEnd = roundEndMs(ctx.legacy as any);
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
      // the summary's own round end (`roundEndMs`, the control windows'
      // end; in 3v3 the match end, past the deciding death): every row it
      // keeps is asked for its line (codex 85-tk-L4-T252-1b #2: 605
      // 45dda1d9 r1 2:14, a Dismantle after the deciding death, went
      // unchecked at the end of play)
      if (atMs >= roundEnd) {
        lines?.shift();
        continue;
      }
      ctx.bump("enemyDisarmLine");
      if (lines?.length) {
        const line = lines.shift()!;
        if (d.stillOnAtRoundEnd && line.includes(DISARM_TRINKET_BROKE_HEAD))
          ctx.violate(
            "enemyDisarmLine",
            "roundEndTail",
            atMs,
            `${e.id}|${d.spellId}|${Math.round(atMs)}`,
            `${d.spellName} on ${e.name} at ${fmtS(s)} was on at the round's end: its line says a trinket broke it`,
            line,
          );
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

  // the same on our own team's lines (the line predates T252: counted, out
  // of the total)
  // …and, in the total, every disarm on our team has its own `[DISARM]`
  // line (A54, `trinketCcOnTeam.ts`, printed from this same summary): GH
  // #249 / T430 takes an enemy's disarm press out of listGapPress's total
  // because its line is this landing's, so the landing's line is asked
  // here (codex 85-tk-L2-T430-1 #2: 605 2bd0747a r1 0:20, a Grapple Weapon
  // line deleted, read by no check in the total)
  const friendLeft = new Map<string, number>();
  for (const l of ctx.lines) {
    const m = LINE.exec(l.trim());
    if (!m) continue;
    const key = `${secOf(m[1]!)}|${m[2]}|${m[3]}`;
    friendLeft.set(key, (friendLeft.get(key) ?? 0) + 1);
  }
  for (const f of friends) {
    const summary = analyzePlayerCCAndTrinket(
      f,
      enemies,
      ctx.legacy as any,
      enemyPets,
    );
    for (const d of summary.disarmInstances ?? []) {
      if (d.atSeconds < 0) continue;
      const atMs = ctx.start + d.atSeconds * 1000;
      if (atMs < roundEnd) {
        ctx.bump("enemyDisarmLine");
        const key = `${Math.floor(d.atSeconds)}|${ctx.pidOf(f.name)}|${d.spellName}`;
        const n = friendLeft.get(key) ?? 0;
        if (n > 0) friendLeft.set(key, n - 1);
        else
          ctx.violate(
            "enemyDisarmLine",
            "friendlyNoLine",
            atMs,
            `${f.id}|${d.spellId}|${Math.round(atMs)}`,
            `${d.spellName} (by ${d.sourceName}) on ${f.name} at ${fmtS(Math.floor(d.atSeconds))}, ${d.durationSeconds.toFixed(1)}s: no [DISARM] line`,
          );
      }
      if (!d.stillOnAtRoundEnd) continue;
      const s = Math.floor(d.atSeconds);
      const line = ctx.lines
        .map((l) => l.trim())
        .find((l) => {
          const m = LINE.exec(l);
          return (
            !!m &&
            secOf(m[1]!) === s &&
            m[2] === ctx.pidOf(f.name) &&
            m[3] === d.spellName &&
            l.includes(DISARM_TRINKET_BROKE_HEAD)
          );
        });
      if (line)
        ctx.violate(
          "enemyDisarmLine",
          "friendlyRoundEndTail",
          ctx.start + d.atSeconds * 1000,
          `${f.id}|${d.spellId}|${Math.round(d.atSeconds * 1000)}`,
          `${d.spellName} on ${f.name} at ${fmtS(s)} was on at the round's end: its line says a trinket broke it`,
          line,
        );
    }
  }

  const enemyIds = new Set(enemies.map((e: any) => e.id));
  for (const f of friends) {
    const casts = successesOf(f).filter((c) => isDisarmPress(c.spellId));
    for (const m of (f.missesOut ?? []) as any[]) {
      const word = m.missType ? CC_MISS_TAG_WORD[m.missType] : undefined;
      if (
        !word ||
        !m.spellId ||
        !enemyIds.has(m.destUnitId) ||
        (m.missType === "REFLECT" && !isCountedReflectRow(m)) ||
        m.timestamp < ctx.start ||
        m.timestamp > ctx.roundEndAt
      )
        continue;
      // the press lines' own attribution (`missBelongsToCast`: the cast's
      // window, no later press of that spell before the row; codex
      // 85-tk-L4-T252-1b #4)
      const press = casts
        .filter(
          (c) =>
            castAndEffectIds(c.spellId).has(m.spellId) &&
            missBelongsToCast(
              casts
                .filter((x) => x.spellId === c.spellId)
                .map((x) => x.timestamp),
              c.timestamp,
              m.timestamp,
            ),
        )
        .at(-1);
      if (!press) {
        if (disarmSpellIds.has(m.spellId))
          ctx.violate(
            "disarmMissTag",
            "effectRowNoPress",
            m.timestamp,
            `${f.id}|${m.destUnitId}|${m.spellId}|${m.timestamp}`,
            `${f.name}'s ${nameOf(m.spellId, m.spellName ?? "disarm")} (${m.spellId}) logged ${m.missType} on ${m.destUnitName} at ${fmtS(Math.floor((m.timestamp - ctx.start) / 1000))}: no press owns the row`,
          );
        continue;
      }
      ctx.bump("disarmMissTag");
      const s = Math.floor((press.timestamp - ctx.start) / 1000);
      const spell = nameOf(press.spellId, m.spellName ?? "disarm");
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
