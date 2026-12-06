/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T507 (follow-up of T490; user rulings R125 / R131 / R132): the
 * analysed round ends at `roundOver` — the first death that is no trade, or
 * a leave. Readers that do not go through the two cut entry points still
 * read the round as logged. Per reader, on the round as logged:
 *
 *  - `deathAfterAnalysedEnd`: a player death after the analysed end — a
 *    desktop death card, an explore `overview` death (first owner only);
 *  - `windowPackAfterAnalysedEnd`: the window pack for the span from the
 *    analysed end to the logged end is built (the AI evidence pack of a
 *    user-framed window; the automatic deep dive's lookahead reads the same
 *    rows);
 *  - `roundReadPastAnalysedEnd`: one per cut round — the duration the
 *    explore `overview` and the benchmark collector state (first owner);
 *  - `rowInEndMsAfterEndRow`: a row of the kept round in the end's own
 *    millisecond that is logged after the row that ended it.
 */
import { buildWindowPack } from "@gladlog/analysis/src/analysis/deepDive";
import { resEnemyActiveParts } from "@gladlog/analysis/src/context/resourceSnapshot";
import {
  computeHealingInWindow,
  pressGetsHealingBlock,
  renderHealingBlock,
} from "@gladlog/analysis/src/context/timelineHelpers";
import {
  cutOfRound,
  endRowLine,
  roundOver,
} from "@gladlog/analysis/src/utils/arenaLeave";
import {
  observedCastEndMs,
  pressedBuffSeconds,
  reconstructEnemyCDTimeline,
} from "@gladlog/analysis/src/utils/enemyCDs";
import {
  fmtTime,
  toRenderSecond,
} from "@gladlog/analysis/src/utils/renderGrid";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { LogEvent } from "@gladlog/parser-compat";

import type { IRoundCtx } from "./ctx";

export const CHECKS = [
  "deathAfterAnalysedEnd",
  "windowPackAfterAnalysedEnd",
  "roundReadPastAnalysedEnd",
  "rowInEndMsAfterEndRow",
  "resEnemyPartVsFullLog",
  "healingWindowEndVsFullLog",
] as const;

/** user ruling R163 (2026-12-05, superseding R155): the [HEALING] / [MANA]
 * window ends on the cut round, so a window that differs from the round as
 * logged is by decision — an inventory, not a rule */
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "healingWindowEndVsFullLog",
]);

const DAMPENING = "110310";
const rowMs = (r: any): number | undefined =>
  typeof r?.logLine?.timestamp === "number"
    ? r.logLine.timestamp
    : typeof r?.timestamp === "number"
      ? r.timestamp
      : undefined;
const rowLine = (r: any): number | undefined =>
  typeof r?.logLine?.lineIndex === "number"
    ? r.logLine.lineIndex
    : typeof r?.lineIndex === "number"
      ? r.lineIndex
      : undefined;

/**
 * `resEnemyPartVsFullLog` (user rulings R148 / R154 / R157): a `[RES]` row
 * before the analysed round's end prints what the full log's row prints.
 * Text level, with the product's own renderer (`resEnemyActiveParts`, the
 * row's `enemy:` part): for every second from 0:00 to the end's second, the
 * part rendered from the cut round's enemy timeline against the part
 * rendered from the logged round's, as the prompt builds them for this
 * owner (`reconstructEnemyCDTimeline(enemies, round, owner, friends)`).
 * Per entry (`<effect>/<spec>`) that differs:
 *  - `listed in the cut round only` / `listed in the full log only`;
 *  - `time left differs` (the `Ns left`); `bound differs` (`≤` on one side).
 * Replaces the field-level `resLeftBeforeEndVsFullLog`, which repeated the
 * copy step's own arithmetic and could not see it go wrong (branch review
 * 85-tk-L3-T507-7 #1).
 */
function resEnemyPartVsFullLog(ctx: IRoundCtx): void {
  const cut: any = ctx.legacy;
  const logged: any = ctx.logged;
  if (!cutOfRound(cut)) return;
  const owner: any = (ctx as any).owner;
  if (!owner?.info) return;
  const players = (Object.values(cut.units ?? {}) as any[]).filter(
    (u) => u.info,
  );
  const friends = players.filter((u) => u.reaction === owner.reaction);
  const enemies = players.filter((u) => u.reaction !== owner.reaction);
  const inLogged = (u: any) => logged.units?.[u.id] ?? u;
  const tlCut = reconstructEnemyCDTimeline(enemies, cut, owner, friends);
  const tlFull = reconstructEnemyCDTimeline(
    enemies.map(inLogged),
    logged,
    inLogged(owner),
    friends.map(inLogged),
  );
  const endS = (cut.endTime - cut.startTime) / 1000;
  const endSec = toRenderSecond(endS);
  // the full log's presses up to the end only: a press in the end's second
  // after its instant is past the analysed round and listed by no cut row
  // (the row lists a press from its rendered second, `pressSpentBy`)
  const upToEnd = (cds: any[] | undefined) =>
    cds?.filter((c) => c.castTimeSeconds <= endS);
  const fullUpToEnd = {
    ...tlFull,
    players: tlFull.players.map((p: any) => ({
      ...p,
      offensiveCDs: upToEnd(p.offensiveCDs),
      offensiveFacts: upToEnd(p.offensiveFacts),
    })),
  };
  const ENTRY_RE = /^(.*)\((≤?)(\d+)s left\)$/;
  const entries = (parts: string[]) =>
    new Map(
      parts.map((x) => {
        const m = ENTRY_RE.exec(x);
        return [m ? m[1]! : x, m ? { bound: m[2]!, left: m[3]! } : undefined];
      }),
    );
  for (let t = 0; t <= endSec; t++) {
    ctx.bump("resEnemyPartVsFullLog");
    const a = resEnemyActiveParts(tlCut, t, cut.startTime, owner);
    const b = resEnemyActiveParts(
      fullUpToEnd,
      t,
      logged.startTime,
      inLogged(owner),
    );
    if (a.join(",") === b.join(",")) continue;
    const ea = entries(a);
    const eb = entries(b);
    for (const name of new Set([...ea.keys(), ...eb.keys()])) {
      const x = ea.get(name);
      const y = eb.get(name);
      const kind = !eb.has(name)
        ? "listed in the cut round only"
        : !ea.has(name)
          ? "listed in the full log only"
          : x?.left !== y?.left
            ? "time left differs"
            : x?.bound !== y?.bound
              ? "bound differs"
              : undefined;
      if (!kind) continue;
      ctx.violate(
        "resEnemyPartVsFullLog",
        kind,
        cut.startTime + t * 1000,
        `${t}:${name}`,
        `${fmtTime(t)} [RES] enemy:, round over ${((cut.endTime - cut.startTime) / 1000).toFixed(3)}s: cut ${a.join(",") || "—"} | full log ${b.join(",") || "—"}`,
      );
    }
  }
}

/**
 * `healingWindowEndVsFullLog` — an INVENTORY (measured only): user ruling
 * R163 (2026-12-05, superseding R155 — pipeline T516) keeps the window's
 * end on the cut round; first a count for a recorded review finding
 * (85-tk-L3-T507-4 #3): the owner's `[HEALING]` block reads the
 * window `press → the buff's observed end, else its official length`
 * (`observedCastEndMs`). In a cut round the closing row can lie after the
 * end, so the window falls back to the official length. Per owner press of
 * a healing cooldown in a cut round: the window's end on the cut round
 * against the round as logged, and whether the block's bucket text — over
 * the cut round's heals, as the product reads them — differs between the
 * two windows and is on the page.
 */
function healingWindowEndVsFullLog(ctx: IRoundCtx): void {
  const cut: any = ctx.legacy;
  const logged: any = ctx.logged;
  if (!cutOfRound(cut)) return;
  const owner: any =
    (ctx as any).owner ?? (ctx as any).byName?.get(ctx.ownerName);
  const full: any = owner && logged.units?.[owner.id];
  if (!owner || !full) return;
  const playersOf = (c: any) =>
    (Object.values(c.units ?? {}) as any[]).filter((u) => u.info);
  const cutPlayers = playersOf(cut);
  const fullPlayers = playersOf(logged);
  // the block's text as the product renders it (`renderHealingBlock`),
  // the window cut at the round's end (R164, `ownerBuffWindow`) — review
  // 85-tk-L3-T516-4 #4
  const roundEnd = roundEndMs(
    { endTime: cut.endTime, startInfo: { bracket: cut.startInfo?.bracket } },
    cutPlayers,
  );
  const text = (toMs: number, fromMs: number) =>
    renderHealingBlock(
      computeHealingInWindow(owner.healOut, fromMs, Math.min(toMs, roundEnd)),
      toMs > roundEnd,
    );
  for (const e of owner.spellCastEvents ?? []) {
    if (e.logLine?.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    if (!pressGetsHealingBlock(e.spellId, owner)) continue;
    const duration = pressedBuffSeconds(e.spellId, owner);
    if (!duration) continue;
    const fromMs: number = e.timestamp;
    ctx.bump("healingWindowEndVsFullLog");
    const a =
      observedCastEndMs(
        owner,
        e.spellId,
        fromMs,
        cutPlayers,
        cut.startTime,
        cut.endTime,
      ) ?? fromMs + duration * 1000;
    const b =
      observedCastEndMs(
        full,
        e.spellId,
        fromMs,
        fullPlayers,
        logged.startTime,
        logged.endTime,
      ) ?? fromMs + duration * 1000;
    if (a === b) continue;
    const ta = text(a, fromMs);
    const tb = text(b, fromMs);
    const printed = ctx.lines.some((l) => l.includes(`[HEALING]    ${ta}`));
    ctx.violate(
      "healingWindowEndVsFullLog",
      ta === tb
        ? "window differs, same text"
        : printed
          ? "window differs, printed line differs"
          : "window differs, text differs, not printed",
      fromMs,
      `${owner.id}:${e.spellId}:${fromMs}`,
      `${e.spellName ?? e.spellId} pressed ${((fromMs - cut.startTime) / 1000).toFixed(2)}s: window to ${((a - cut.startTime) / 1000).toFixed(2)}s on the cut round, ${((b - cut.startTime) / 1000).toFixed(2)}s on the full log | cut: ${ta} | full: ${tb}`,
    );
  }
}

export function run(ctx: IRoundCtx): void {
  const logged: any = ctx.logged;
  const over = roundOver(logged);
  const bracket = String(logged.startInfo?.bracket ?? "?")
    .replace(/^Rated /, "")
    .trim();
  // a Solo Shuffle round's ending death does not cut the round (R131)
  if (!over || (over.why === "death" && bracket === "Solo Shuffle")) return;
  if (over.atMs >= logged.endTime) return;
  const sec = (ms: number) => ((ms - ctx.start) / 1000).toFixed(2);
  const players = (Object.values(logged.units ?? {}) as any[]).filter(
    (u) => u.info,
  );
  const first = ctx.firstOwnerOfRound;
  resEnemyPartVsFullLog(ctx);
  healingWindowEndVsFullLog(ctx);

  if (first) {
    ctx.bump("roundReadPastAnalysedEnd");
    ctx.violate(
      "roundReadPastAnalysedEnd",
      `${bracket}, ended by a ${over.why}`,
      over.atMs,
      "round#end",
      `analysed to ${sec(over.atMs)}s; logged to ${sec(logged.endTime)}s`,
    );
    for (const u of players)
      for (const d of (u.deathRecords ?? []) as any[]) {
        if (typeof d.timestamp !== "number" || d.timestamp < ctx.start)
          continue;
        ctx.bump("deathAfterAnalysedEnd");
        if (d.timestamp <= over.atMs) continue;
        ctx.violate(
          "deathAfterAnalysedEnd",
          `${bracket}, ${u.reaction === ctx.owner?.reaction ? "friendly" : "enemy"}`,
          d.timestamp,
          `${u.id}#death`,
          `death at ${sec(d.timestamp)}s; analysed to ${sec(over.atMs)}s`,
        );
      }
  }

  // the window pack of the span past the analysed end, for this owner
  if (ctx.owner) {
    ctx.bump("windowPackAfterAnalysedEnd");
    let pack: unknown = null;
    try {
      pack = buildWindowPack(
        logged,
        (over.atMs + 1 - ctx.start) / 1000,
        (logged.endTime - ctx.start) / 1000,
        // a user-framed window needs no candidate: the pack is built from
        // the round's own rows
        [],
        ctx.owner.name,
        "en",
      );
    } catch {
      pack = null;
    }
    if (pack)
      ctx.violate(
        "windowPackAfterAnalysedEnd",
        `${bracket}, ended by a ${over.why}`,
        over.atMs,
        `${ctx.owner.id}#pack`,
        `a pack for ${sec(over.atMs)}s–${sec(logged.endTime)}s`,
      );
  }

  // rows of the kept round in the end's millisecond, logged after its row
  if (first && cutOfRound(ctx.legacy as any)) {
    // the ending row, from the producer's own predicate (`endRowLine`)
    const endLine = endRowLine(logged as any, over);
    if (endLine === undefined) return;
    for (const u of Object.values((ctx.legacy as any).units ?? {}) as any[])
      for (const [k, v] of Object.entries(u))
        if (Array.isArray(v))
          for (const r of v) {
            if (rowMs(r) !== over.atMs) continue;
            // the arena's own Dampening rows stay past the end by rule
            if (String((r as any).spellId) === DAMPENING) continue;
            const li = rowLine(r);
            if (li === undefined) continue;
            ctx.bump("rowInEndMsAfterEndRow");
            if (li <= endLine) continue;
            ctx.violate(
              "rowInEndMsAfterEndRow",
              `${bracket}, ended by a ${over.why} | ${k}`,
              over.atMs,
              `${u.id}#${k}#${li}`,
              `line ${li} after the end's line ${endLine} at ${sec(over.atMs)}s`,
            );
          }
  }
}
