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
 *    quarters when it logged none) under the kind `… (unresolved)`. On a
 *    capture from before the fix these are the tags a shadowed own-effect
 *    aura alone kept up — 394095 running on after the 385627 aura ended.
 *    Counted: every tagged line.
 *  - `shadowedOwnEffectAura` (an inventory, not a defect count: the same
 *    on a capture from before and after; every player, once per round): the own-effect auras `hasOffensiveSpellActive` leaves
 *    to the cast's own aura on that unit (`shadowedOwnEffectAuraRows`), by
 *    cooldown and aura id — which casts the rule fires for.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { analyzePlayerCCAndTrinket } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  friendlyOffensiveCdActiveAt,
  offensiveCdOfAura,
  shadowedOwnEffectAuraRows,
} from "@gladlog/analysis/src/utils/cooldowns";
import {
  enemyDefensiveEvents,
  immunityPressesWithoutAura,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  auraOffensiveOccurrences,
  NO_PRESS_SUFFIX,
} from "@gladlog/analysis/src/utils/offensiveAuraOccurrences";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import {
  APPLIED,
  ev,
  fmtS,
  type IRoundCtx,
  secOf,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "pressOwnEffectNoPress",
  "offensiveTagNoCooldownUp",
  "shadowedOwnEffectAura",
  "selfDebuffOffensive",
] as const;
const TAG = "[friendly offensive CD active]";
/** 1 = m:ss, 2 = the pid of the unit the line is about, when it leads */
const TAG_LINE = /^(\d+:\d\d) {2}\[[A-Z ]+\](?: {3}(\d+)\()?/;

const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function run(ctx: IRoundCtx): void {
  const C = "pressOwnEffectNoPress";
  const bounds = { startTime: ctx.start, endTime: roundEndMs(ctx.legacy) };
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
  const round = { startTime: ctx.start, endTime: ctx.end };
  const seenKeys = new Map<string, number>();
  for (const raw of ctx.lines) {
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
    const resolved: number[] = [];
    if (unit) {
      const inSecond = (sec: number) => Math.floor(sec) === s;
      const msOf = (sec: number) => ctx.start + Math.round(sec * 1000);
      try {
        if (line.includes("[ENEMY TRINKET]")) {
          const opponents = (ctx.players as any[]).filter(
            (o) => o.reaction !== unit.reaction,
          );
          const oppIds = new Set(opponents.map((o) => o.id));
          const summary = analyzePlayerCCAndTrinket(
            unit,
            opponents,
            ctx.legacy as any,
            (ctx.units as any[]).filter(
              (u) => u.ownerId && oppIds.has(u.ownerId),
            ),
          );
          // the press the line names: the trinket's, or the break
          // ability's (codex 85-tk-L4-T255-1d #3, 1dda8246 r4: a Medallion
          // and a Blink in one second)
          if (line.includes(" used PvP trinket"))
            for (const t of summary.trinketUseTimes)
              if (inSecond(t)) resolved.push(msOf(t));
          for (const b of summary.breakAbilityUses ?? [])
            if (inSecond(b.atSeconds) && line.includes(` used ${b.name}`))
              resolved.push(msOf(b.atSeconds));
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
          const events = enemyDefensiveEvents(
            unit,
            team,
            span,
            roundEndMs(legacy),
          );
          for (const d of events)
            if (inSecond(d.atSeconds) && line.includes(`: ${d.spellName}`))
              resolved.push(msOf(d.pressSeconds ?? d.atSeconds));
          for (const p of immunityPressesWithoutAura(
            unit,
            events,
            span,
            roundEndMs(legacy),
          ))
            if (inSecond(p.atSeconds) && line.includes(`: ${p.spellName}`))
              resolved.push(msOf(p.atSeconds));
        }
      } catch {
        // an unresolved line falls back below
      }
    }
    // two lines of one kind in one second (codex 85-tk-L4-T255-1d #3,
    // b2219b52 r3: two Survival of the Fittest lines, events at 138.178 and
    // 138.990 s): the k-th such line is the k-th event, in log order
    resolved.sort((a, b) => a - b);
    const sameKey = `${s}|${m[2] ?? ""}|${line
      .replace(/^\S+\s+/, "")
      .replace(/ \[friendly offensive CD active\].*$/, "")
      .replace(/\(target at .*$/, "")}`;
    const k = seenKeys.get(sameKey) ?? 0;
    seenKeys.set(sameKey, k + 1);
    if (resolved.length > 1 && k < resolved.length)
      resolved.splice(0, resolved.length, resolved[k]!);
    const instants = resolved.length
      ? resolved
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
        `${/\[(ENEMY DEF|ENEMY TRINKET|ENEMY CD)\]/.exec(line)?.[1] ?? "other line"}${resolved.length ? "" : " (unresolved)"}`,
        ctx.start + s * 1000,
        `${(ctx.owner as any).id}|${line.slice(0, 60)}`,
        `tagged at ${fmtS(s)} with no spent friendly cooldown up at ${resolved.length ? `the line's own event (${resolved.map((t) => ((t - ctx.start) / 1000).toFixed(3)).join(", ")} s)` : instants.length ? `any of the unit's ${instants.length} logged instants of the second` : "any quarter of the second"}`,
        line,
      );
  }

  if (!ctx.firstOwnerOfRound) return;
  // the self-sourced DEBUFF rows the active reader leaves out as a cast
  // reflected back (codex 85-tk-L4-T255-1d #1): inventory, by aura id, out
  // of the total — a real self-debuff cooldown would show here
  for (const u of ctx.players) {
    const ids = new Map<string, number>();
    for (const a of (u.auraEvents ?? []) as any[])
      if (
        ev(a) === APPLIED &&
        a.auraType === "DEBUFF" &&
        a.srcUnitId === u.id &&
        a.spellId &&
        offensiveCdOfAura(String(a.spellId)) !== undefined
      )
        ids.set(String(a.spellId), (ids.get(String(a.spellId)) ?? 0) + 1);
    for (const [id, n] of ids) {
      ctx.bump("selfDebuffOffensive");
      ctx.violate(
        "selfDebuffOffensive",
        `${getEnglishSpellName(offensiveCdOfAura(id)!, "")} ${offensiveCdOfAura(id)} ← ${id}`,
        ctx.start,
        `${u.id}|${id}`,
        `${u.name}: ${n} self-applied DEBUFF ${id}`,
      );
    }
  }
  for (const u of ctx.players) {
    const pairs = new Map<
      string,
      { cdId: string; auraId: string; n: number }
    >();
    for (const r of shadowedOwnEffectAuraRows(u)) {
      if (ev(r.aura) !== APPLIED) continue;
      const k = `${r.cdId}|${r.spellId}`;
      const p = pairs.get(k) ?? { cdId: r.cdId, auraId: r.spellId, n: 0 };
      p.n++;
      pairs.set(k, p);
    }
    for (const p of pairs.values()) {
      ctx.bump("shadowedOwnEffectAura");
      ctx.violate(
        "shadowedOwnEffectAura",
        `${getEnglishSpellName(p.cdId, "")} ${p.cdId} ← ${p.auraId}`,
        ctx.start,
        `${u.id}|${p.cdId}|${p.auraId}`,
        `${u.name}: ${p.n} applications of ${p.auraId} beside the cast's own ${p.cdId} aura`,
      );
    }
  }
}
