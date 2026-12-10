/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (spellCastEvents) */
/**
 * scan5/t561.ts — pipeline T561 (GH #268 J3; c3b9a3ae r1 D1): a stayed-in
 * row's `refusedPresses` listed "Typhoon +6.8s (not ready yet)" — the
 * button id 132469 refused 80 ms after Typhoon went out as 61391. The fact
 * lists only spells that did not go out at all in the span.
 *
 *  - `refusedPressWentOut`: every item of a position-mistake row's
 *    `facts.refusedPresses` (`Name×k +a/+bs`, offsets after `facts.t`,
 *    floored to 0.1 s). Its presses are the owner's SPELL_CAST_FAILED rows
 *    of that English name at those offsets. Kind `went out`: an owner
 *    SPELL_CAST_SUCCESS of the same press (`pressIdsMatch`, the product's
 *    reading) lies inside the span for sure — at or after `t + 1` (the span
 *    starts in its floored second) and at or before the row's last listed
 *    press (the span holds every press it lists — codex
 *    85-tk-L11-T561-1 #3: Typhoon refused 62, Dash 65, Typhoon out 63).
 *  - `kickEatenRefusalWentOut` (T561-1 check: refusedPressWentOut read 84 |
 *    38 rows with none found, and the fix's whole effect was 11 kick-eaten
 *    rows' refusal lists, 605 3 and 1215 8, which it did not read): every
 *    item of every kick-eaten list — `pressed Nx but rejected (…) inside the
 *    lockout` and each `not ready yet — … (…)` (`Name×k +a/+bs`). Its
 *    presses are the owner's not-ready SPELL_CAST_FAILED rows of that
 *    English name whose offset, floored to 0.1 s from the kick's own
 *    SPELL_INTERRUPT (the renderer's reading), is printed. Against the
 *    owner's successes less Stasis replays, the product's two exclusions:
 *    kind `went out` — a success of the same press (`pressIdsMatch`) at most
 *    `KEY_REPEAT_AFTER_SUCCESS_S` before it (any list); kind `went out in
 *    the lock` — on the lockout list, one inside the lock (`lockout=`)
 *    before it (`wentOutInLockS`). A success after the lock ended is
 *    neither (codex 85-tk-L11-T561-1b #1).
 */
import {
  KEY_REPEAT_AFTER_SUCCESS_S,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { pressIdsMatch } from "@gladlog/analysis/src/utils/castPress";
import { stasisReplayWindows } from "@gladlog/analysis/src/utils/combatStates";

import { ev, type IRoundCtx, nameOf, successesOf, tsOf } from "./ctx";

export const CHECKS = [
  "refusedPressWentOut",
  "kickEatenRefusalWentOut",
] as const;

const KICK_ROW = /type=kick-eaten t=([\d.]+)s /;
const KICK_LISTS = [
  /pressed \d+x but rejected \((.*?)\) inside the lockout/g,
  /not ready yet — its own cooldown or the GCD \((.*?)\)(?:[,;}]|$)/g,
];

const ROW =
  /type=position-mistake t=(\d+)s .*?refusedPresses=([^}]*?)(?:, \w+=|\})/;

export function run(ctx: IRoundCtx): void {
  const C = "refusedPressWentOut";
  const owner: any = ctx.owner;
  if (!owner) return;
  const kicks = ctx.menu.includes("type=kick-eaten");
  if (!kicks && !ctx.menu.includes("refusedPresses=")) return;
  const rs = ctx.rawStreams();
  if (!rs.available) return;
  const failed = rs.castFailed.filter((f) => f.unitGuid === owner.id);
  const wentOut = successesOf(owner).map((c) => ({
    id: String(c.spellId),
    name: String(c.spellName ?? ""),
    s: (tsOf(c) - ctx.start) / 1000,
  }));
  for (const line of ctx.menu.split("\n")) {
    const m = ROW.exec(line);
    if (!m) continue;
    const t = +m[1]!;
    const listed: { name: string; presses: typeof failed }[] = [];
    for (const group of m[2]!.split("; ")) {
      const cut = group.lastIndexOf(" (");
      const items = (cut > 0 ? group.slice(0, cut) : group).split("、");
      for (const item of items) {
        const im = /^(.+?)(?:×\d+)? ((?:\+[\d.]+\/?)+)s$/.exec(item);
        if (!im) continue;
        const name = im[1]!;
        const offs = im[2]!.split("/").map((o) => +o.slice(1));
        listed.push({
          name,
          presses: failed.filter(
            (f) =>
              nameOf(f.spellId, f.spellName) === name &&
              offs.some(
                (o) =>
                  (Math.floor((f.tSeconds - t) * 10 + 1e-6) / 10).toFixed(1) ===
                  o.toFixed(1),
              ),
          ),
        });
      }
    }
    const lastS = Math.max(
      -Infinity,
      ...listed.flatMap((x) => x.presses.map((f) => f.tSeconds)),
    );
    for (const { name, presses } of listed) {
      ctx.bump(C);
      const hit = presses
        .map((f) => ({
          f,
          c: wentOut.find(
            (c) =>
              c.s >= t + 1 &&
              c.s <= lastS &&
              pressIdsMatch(String(f.spellId), c.id, f.spellName, c.name),
          ),
        }))
        .find((x) => x.c);
      if (!hit) continue;
      ctx.violate(
        C,
        "went out",
        ctx.start + hit.f.tSeconds * 1000,
        `${owner.id}#${t}#${name}`,
        `${name} refused at ${hit.f.tSeconds.toFixed(3)} (${hit.f.spellId}) with ${hit.c!.id} out at ${hit.c!.s.toFixed(3)} inside the span`,
        line.slice(0, 300),
      );
    }
  }
  if (kicks) kickEatenPass(ctx, owner, failed, wentOut);
}

function kickEatenPass(
  ctx: IRoundCtx,
  owner: any,
  failed: {
    tSeconds: number;
    spellId: number;
    spellName: string;
    reason: string;
  }[],
  wentOut: { id: string; name: string; s: number }[],
): void {
  const C = "kickEatenRefusalWentOut";
  const ms = (s: number) => Math.round(s * 1000);
  // a Stasis replay is no press of the owner's (codex 85-tk-L11-T561-1b #3:
  // 1215 82e9c56d r1, Verdant Embrace replayed 57 ms before the owner's own
  // refusal) — the product's `isReplay`
  const replays = stasisReplayWindows(owner);
  const presses = wentOut.filter(
    (c) =>
      !replays.some(
        (w) =>
          ctx.start + c.s * 1000 >= w.from && ctx.start + c.s * 1000 <= w.to,
      ),
  );
  for (const line of ctx.menu.split("\n")) {
    const k = KICK_ROW.exec(line);
    if (!k) continue;
    const t = +k[1]!;
    // the kick's own instant: the offsets are floored from it, not from the
    // printed `t` (codex -1b #2: 605 197491d6 r1, kick 99.886, `Lifebloom
    // +3.4s` is the refusal at 103.342, not the repeat at 103.192)
    const kickS = kickInstantS(ctx, owner, t);
    const lockS = +(/lockout=([\d.]+)/.exec(line)?.[1] ?? 0);
    for (const [li, re] of KICK_LISTS.entries()) {
      // every list of the row: a row can hold two own-cooldown lists
      // (outside the school, lock-exempt — codex -1b #5)
      for (const l of line.matchAll(re)) {
        for (const item of l[1]!.split("、")) {
          const im = /^(.+?)(?:×\d+)? ((?:\+[\d.]+\/?)+)s$/.exec(item);
          if (!im) continue;
          ctx.bump(C);
          const name = im[1]!;
          const offs = im[2]!.split("/").map((o) => o.slice(1));
          for (const f of failed) {
            if (!NOT_READY_REASONS.has(f.reason)) continue;
            if (nameOf(f.spellId, f.spellName) !== name) continue;
            if (!(f.tSeconds > kickS)) continue;
            const off = (
              Math.floor((f.tSeconds - kickS) * 10 + 1e-9) / 10
            ).toFixed(1);
            if (!offs.includes(off)) continue;
            const same = (c: { id: string }) =>
              pressIdsMatch(String(f.spellId), c.id, f.spellName);
            // the product's two exclusions (codex -1b #1: a success after
            // the lock ended, 415 ms before the refusal, is neither):
            // a key repeat (`dropKeyRepeatRejects`), on every list …
            const repeat = presses.find(
              (c) =>
                same(c) &&
                ms(c.s) <= ms(f.tSeconds) &&
                ms(f.tSeconds) - ms(c.s) <= KEY_REPEAT_AFTER_SUCCESS_S * 1000,
            );
            // … and, on the "inside the lockout" list, a spell that had
            // itself gone out inside this lock before it (`wentOutInLockS`)
            const inLock =
              li === 0
                ? presses.find(
                    (c) =>
                      same(c) &&
                      c.s > kickS &&
                      c.s < kickS + lockS &&
                      ms(c.s) <= ms(f.tSeconds),
                  )
                : undefined;
            const c = repeat ?? inLock;
            if (!c) continue;
            ctx.violate(
              C,
              repeat ? "went out" : "went out in the lock",
              ctx.start + f.tSeconds * 1000,
              `${owner.id}#${t}#${name}#${f.tSeconds}`,
              `kick-eaten t=${t}: ${name} refused at ${f.tSeconds.toFixed(3)} (${f.spellId}) after ${c.id} went out at ${c.s.toFixed(3)}`,
              line.slice(0, 300),
            );
          }
        }
      }
    }
  }
}

/** The owner's SPELL_INTERRUPT closest to the row's printed `t` (within
 * 0.1 s), in seconds after the start; the printed `t` when the log has none. */
function kickInstantS(ctx: IRoundCtx, owner: any, t: number): number {
  const near = ((owner.actionIn ?? []) as any[])
    .filter((x) => ev(x) === "SPELL_INTERRUPT")
    .map((x) => (tsOf(x) - ctx.start) / 1000)
    .filter((s) => Math.abs(s - t) < 0.1 + 1e-6)
    .sort((a, b) => Math.abs(a - t) - Math.abs(b - t));
  return near[0] ?? t;
}
