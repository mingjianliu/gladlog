/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, actionOut) */
/**
 * scan5/t489.ts — pipeline T489 (GH #258 A3, user ruling R124 2026-12-02
 * 「写出来，不进统计」): a dispel / purge / steal whose target is a summon of a
 * rostered player is printed, naming the summon, and is in no count.
 *
 *  - `summonTargetDispelPrinted`: counted — the round's removals off a
 *    rostered player's summon up to the round's end (`roundEndMs`, the
 *    fold's own cutoff): the product's own
 *    bucket (`IDispelSummary.summonTargetDispels`) and, against it, the log's
 *    rows (SPELL_DISPEL / SPELL_STOLEN by a rostered player or a unit one
 *    owns, on a non-player with a rostered `ownerId`). User ruling
 *    2026-12-03: only a deliberate press is printed
 *    (`summonRemovalIsPrinted`, the fold's own predicate), and a line
 *    holding a High / Critical one drops its `(low-priority, folded)` tail.
 *    A violation when no `[MINOR DISPELS]` line of the remover says a
 *    deliberate removal — the removed effect followed by `(off <owner
 *    pid>(…` (`minorDispelOffSummon`, the printed form); when every line
 *    saying a High / Critical one ends with the tail; or when a passive /
 *    rider one is printed — in the pre-ruling form (`passive: printed`), or
 *    inside a passive part's count (`passive: printed in a part's count`:
 *    the remover's passive parts of that spell count more than the instants
 *    its removals off players make in the product's own
 *    buckets, part by part; the player's own lines only, and an upper
 *    bound — a High / Critical non-rider one is on no fold line).
 *    Kinds: `deliberate` and the target GUID's type; `row not in
 *    the bucket` for a log row the product does not hold. Per effect, not
 *    per row: two removals of one effect off one owner's summons by one
 *    remover are satisfied by one mention (codex 85-tk-L8-T489-1 #4 — the
 *    first form asked only for the owner's pid on any line of the remover).
 *  - `summonTargetDispelShape`: an inventory of the same removals, none a
 *    violation of a rule — `priority <P>` for a High / Critical one,
 *    `passive: <GUID type>` for the ones the ruling leaves out,
 *    `after the round's end` (not printed, codex #7), `no rostered owner:
 *    <GUID type>` for a log row on a non-player no roster player owns (the
 *    upper bound of codex #3's unresolved owner).
 *  - `massDispelFoldCasts`: counted — every `Mass Dispel ×N` fold part. A
 *    violation when N is more than the unit's Mass Dispel presses of the
 *    round (codex #5: one press removing through 32592 and 39897 read ×2;
 *    `DISPEL_EFFECT_PRESS_IDS`).
 */
import {
  DISPEL_EFFECT_PRESS_IDS,
  MINOR_DISPEL_CAST_MERGE_S,
  MINOR_DISPEL_FOLD_TAIL,
  minorDispelOffSummon,
  minorDispelPartTag,
  summonRemovalIsPrinted,
} from "@gladlog/analysis/src/context/timelineSections/minorDispels";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  type IDispelEvent,
  reconstructDispelSummary,
} from "@gladlog/analysis/src/utils/dispelAnalysis";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { LogEvent } from "@gladlog/parser-compat";

import type { IRoundCtx } from "./ctx";

/** an inventory, not a rule (codex 85-tk-L8-T489-1b #2) */
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "summonTargetDispelShape",
]);
export const CHECKS = [
  "summonTargetDispelPrinted",
  "summonTargetDispelShape",
  "massDispelFoldCasts",
] as const;

const MASS_DISPEL = "32375";
const MINOR = /\[MINOR DISPELS\]\s+(\d+)\(/;
const MASS_PART = /Mass Dispel ×(\d+)/g;

type Summary = ReturnType<typeof reconstructDispelSummary>;
const summaries = new WeakMap<object, Map<number, Summary | null>>();
/** the product's dispel summary seen from one side (the call
 * `buildMatchContext` makes) */
function summaryOf(ctx: IRoundCtx, side: number): Summary | null {
  const bySide = summaries.get(ctx.legacy) ?? new Map<number, Summary | null>();
  summaries.set(ctx.legacy, bySide);
  const hit = bySide.get(side);
  if (hit !== undefined) return hit;
  const players = ctx.players as any[];
  const friends = players.filter((u) => u.reaction === side);
  const enemies = players.filter((u) => u.reaction !== side);
  const fIds = new Set(friends.map((u) => u.id));
  const eIds = new Set(enemies.map((u) => u.id));
  const units = Object.values(ctx.legacy.units) as any[];
  let out: Summary | null = null;
  try {
    out = reconstructDispelSummary(
      friends,
      enemies,
      ctx.legacy,
      units.filter((u) => u.ownerId && fIds.has(u.ownerId)),
      units.filter((u) => u.ownerId && eIds.has(u.ownerId)),
    );
  } catch {
    out = null;
  }
  bySide.set(side, out);
  return out;
}
/** the owner's side's bucket (it holds both sides' removals) */
const bucketOf = (ctx: IRoundCtx): IDispelEvent[] =>
  summaryOf(ctx, (ctx.owner as any).reaction as number)?.summonTargetDispels ??
  [];

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const C = "summonTargetDispelPrinted";
  const S = "summonTargetDispelShape";
  const M = "massDispelFoldCasts";
  const playerById = new Map<string, any>(
    (ctx.players as any[]).map((p) => [p.id, p]),
  );
  const unitById = new Map<string, any>(
    (ctx.units as any[]).map((u) => [u.id, u]),
  );
  const minor = ctx.lines.flatMap((l) => {
    const m = MINOR.exec(l);
    return m ? [{ pid: m[1]!, text: l }] : [];
  });
  const typeOf = (id: string | undefined) => String(id ?? "").split("-")[0];
  const secOf = (ms: number) => ((ms - ctx.start) / 1000).toFixed(1);

  // the fold's own cutoff (`roundEndMs`, what the timeline is given): a 3v3
  // round is printed past its first death (codex 85-tk-L8-T489-1b #1,
  // 84e41a13: a 0:49 removal after a 0:35 death is printed, and the playable
  // end read it as late)
  const roundEnd = roundEndMs(ctx.legacy);
  const bucket = bucketOf(ctx);
  /** remover pid + dispelling spell of the passive removals off a summon */
  const passiveOffSummon = new Map<
    string,
    { pid: string; spellId: string; name: string }
  >();
  const inBucket = new Set<string>();
  for (const e of bucket) {
    const atMs = ctx.start + e.timeSeconds * 1000;
    inBucket.add(
      `${Math.round(atMs)}|${e.targetSummonUnitId}|${e.removedSpellId}`,
    );
    ctx.bump(S);
    const key = `${e.sourceName}:${e.targetSummonUnitId}:${e.removedSpellId}:${Math.floor(e.timeSeconds)}`;
    const what = `${e.dispelSpellName} (${e.dispelSpellId}) removed ${e.removedSpellName} from a ${typeOf(e.targetSummonUnitId)} at ${e.timeSeconds.toFixed(1)}s`;
    if (atMs > roundEnd) {
      ctx.violate(S, "after the round's end", atMs, key, what, "");
      continue;
    }
    const high = e.priority === "Critical" || e.priority === "High";
    const printed = summonRemovalIsPrinted(e);
    if (high)
      ctx.violate(
        S,
        `priority ${e.priority}${printed ? "" : " (passive, not printed)"}`,
        atMs,
        key,
        what,
        "",
      );
    ctx.bump(C);
    const removerPid = ctx.pidOf(e.sourceName);
    const ownerPid =
      e.targetOwnerName === undefined
        ? undefined
        : ctx.pidOf(e.targetOwnerName);
    const off = ` ${minorDispelOffSummon(`${ownerPid}(`).slice(0, -1)}`;
    const linesOf = (said: string) =>
      removerPid === undefined || ownerPid === undefined
        ? []
        : minor.filter(
            (l) => l.pid === String(removerPid) && l.text.includes(said),
          );
    if (!printed) {
      // ruling (1) = b: a passive / rider removal off a summon has no line
      ctx.violate(
        S,
        `passive: ${typeOf(e.targetSummonUnitId)}`,
        atMs,
        key,
        what,
        "",
      );
      const stray = linesOf(e.dispelSpellName + off);
      if (stray.length > 0)
        ctx.violate(
          C,
          "passive: printed",
          atMs,
          key,
          what,
          stray[0]!.text.slice(0, 200),
        );
      if (removerPid !== undefined)
        passiveOffSummon.set(`${removerPid}|${e.dispelSpellId}`, {
          pid: String(removerPid),
          spellId: e.dispelSpellId,
          name: e.dispelSpellName,
        });
      continue;
    }
    const said =
      getEnglishSpellName(e.removedSpellId, e.removedSpellName) + off;
    const lines = linesOf(said);
    if (lines.length === 0) {
      ctx.violate(
        C,
        `deliberate: ${typeOf(e.targetSummonUnitId)} target not printed`,
        atMs,
        key,
        `${what} — no [MINOR DISPELS] line of ${removerPid ?? "?"} says \`${said}\``,
        "",
      );
      continue;
    }
    // ruling (3) = b: its line does not call itself low-priority
    if (high && lines.every((l) => l.text.endsWith(MINOR_DISPEL_FOLD_TAIL)))
      ctx.violate(
        C,
        `priority ${e.priority}: its line ends \`(low-priority, folded)\``,
        atMs,
        key,
        what,
        lines[0]!.text.slice(0, 200),
      );
  }

  // a passive part counts instants and names no target, so a passive
  // removal off a summon folded into one shows only as a count: the parts
  // of that spell on the remover's lines against the instants its removals
  // off PLAYERS can make (codex 85-tk-L8-T489-4 #1, 121afd91 r3: with the
  // filter bypassed, `Wilderness Medicine (passive) x6` for six pet
  // removals passed). An upper bound: every player-target row counts.
  for (const { pid, spellId, name } of passiveOffSummon.values()) {
    const remover = ctx.unitOfPid(pid) as any;
    if (!remover) continue;
    const part = new RegExp(
      `${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\((?:passive|side effect of the cast)\\)(?: x(\\d+))?`,
      "g",
    );
    let printed = 0;
    // the player's own lines (`N(Spec): …`, not `N(Spec)'s pet: …`)
    const mine = minor.filter(
      (l) =>
        l.pid === pid && new RegExp(`\\] +${pid}\\([^)]*\\): `).test(l.text),
    );
    for (const l of mine)
      for (const m of l.text.matchAll(part)) printed += m[1] ? +m[1] : 1;
    if (printed === 0) continue;
    // as the fold counts them: the product's own player-target events of
    // that source and spell, one part per tag, each part's instants merged
    // in time order (wsl2 scan T489-5: one merge over the log's rows read
    // 22 instants for a printed 23 — a `(passive)` and a `(side effect of
    // the cast)` part count their instants apart)
    const byTag = new Map<string, number[]>();
    for (const side of new Set((ctx.players as any[]).map((u) => u.reaction))) {
      const sum = summaryOf(ctx, side as number);
      if (!sum) continue;
      for (const e of [
        ...sum.allyCleanse,
        ...sum.ourPurges,
        ...sum.hostilePurges,
      ]) {
        const tag = minorDispelPartTag(e);
        if (tag === undefined || e.dispelSpellId !== spellId) continue;
        if (String(ctx.pidOf(e.sourceName)) !== pid) continue;
        const list = byTag.get(tag) ?? [];
        list.push(e.timeSeconds);
        byTag.set(tag, list);
      }
    }
    let eligible = 0;
    for (const times of byTag.values()) {
      const instants: number[] = [];
      for (const t of [...new Set(times)].sort((x, y) => x - y))
        if (!instants.some((x) => Math.abs(x - t) <= MINOR_DISPEL_CAST_MERGE_S))
          instants.push(t);
      eligible += instants.length;
    }
    if (printed <= eligible) continue;
    ctx.bump(C);
    ctx.violate(
      C,
      "passive: printed in a part's count",
      ctx.start,
      `${ctx.roundKey}|${pid}|${spellId}|count`,
      `${name} (${spellId}) of ${pid}: passive parts count ${printed} for ${eligible} instant(s) off players`,
      mine
        .map((l) => l.text.slice(0, 120))
        .join(" ‖ ")
        .slice(0, 300),
    );
  }

  // the log's own rows, against the bucket
  const seen = new Set<any>();
  for (const u of ctx.units as any[]) {
    const remover = playerById.get(u.id) ?? playerById.get(u.ownerId);
    if (!remover) continue;
    for (const a of (u.actionOut ?? []) as any[]) {
      const ev = a.logLine?.event;
      if (ev !== LogEvent.SPELL_DISPEL && ev !== LogEvent.SPELL_STOLEN)
        continue;
      if (!a.extraSpellId || seen.has(a.logLine)) continue;
      if (playerById.has(a.destUnitId) || a.timestamp > roundEnd) continue;
      seen.add(a.logLine);
      const key = `${u.id}:${a.destUnitId}:${a.extraSpellId}:${Math.floor((a.timestamp - ctx.start) / 1000)}`;
      const what = `${a.spellName} (${a.spellId}) removed ${a.extraSpellName} from a ${typeOf(a.destUnitId)} at ${secOf(a.timestamp)}s`;
      if (!playerById.get(unitById.get(a.destUnitId)?.ownerId)) {
        ctx.bump(S);
        ctx.violate(
          S,
          `no rostered owner: ${typeOf(a.destUnitId)}`,
          a.timestamp,
          key,
          what,
          "",
        );
        continue;
      }
      if (
        inBucket.has(
          `${Math.round(a.timestamp)}|${a.destUnitId}|${a.extraSpellId}`,
        )
      )
        continue;
      ctx.bump(C);
      ctx.violate(C, "row not in the bucket", a.timestamp, key, what, "");
    }
  }

  // `Mass Dispel ×N` against the unit's presses
  for (const l of minor) {
    const unit = ctx.unitOfPid(l.pid) as any;
    if (!unit) continue;
    for (const m of l.text.matchAll(MASS_PART)) {
      ctx.bump(M);
      const presses = ((unit.spellCastEvents ?? []) as any[]).filter(
        (c) =>
          c.logLine?.event === LogEvent.SPELL_CAST_SUCCESS &&
          (c.spellId === MASS_DISPEL ||
            DISPEL_EFFECT_PRESS_IDS[c.spellId] === MASS_DISPEL) &&
          c.logLine.timestamp >= ctx.start &&
          c.logLine.timestamp <= roundEnd,
      ).length;
      if (+m[1]! <= presses) continue;
      ctx.violate(
        M,
        "more casts than presses",
        ctx.start,
        `${ctx.roundKey}|${unit.id}|${m[1]}`,
        `Mass Dispel ×${m[1]} for ${presses} press(es) of ${l.pid}`,
        l.text.slice(0, 200),
      );
    }
  }
}
