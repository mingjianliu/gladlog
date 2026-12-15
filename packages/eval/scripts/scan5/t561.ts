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
 *    `KEY_REPEAT_AFTER_SUCCESS_S` before it; kind `went out in the lock` —
 *    one inside the lock (`lockout=`) before it (`wentOutInLockS`), on any
 *    list. A success after the lock ended is neither (codex
 *    85-tk-L11-T561-1b #1). An offset printed n times is a violation only
 *    when fewer than n of its refusals are clean (codex -1c #1).
 */
import {
  KEY_REPEAT_AFTER_SUCCESS_S,
  NOT_READY_REASONS,
} from "@gladlog/analysis/src/analysis/candidates/shared";
import { ENEMY_ONLY_SAVE_IDS } from "@gladlog/analysis/src/data/spellIdLists";
import { pressIdsMatch } from "@gladlog/analysis/src/utils/castPress";
import {
  STASIS_RELEASE_SPELL_ID,
  stasisReplayWindows,
} from "@gladlog/analysis/src/utils/combatStates";
import { petPressedSaveRows } from "@gladlog/analysis/src/utils/petPressedSaves";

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
  // refusedPresses: a save the owner's pet pressed as its own spell went out
  // as the owner's (`refusedNeverWentOut`, T549 / batch review 80-WSL-B294-1
  // #4: 605 bdce91c4 3:46.535)
  const refusedWentOut = [
    ...wentOut,
    ...petPressedSaveRows(owner, ENEMY_ONLY_SAVE_IDS).map((c) => ({
      id: String(c.spellId),
      name: String(c.spellName ?? ""),
      s: (tsOf(c) - ctx.start) / 1000,
    })),
  ];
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
          c: refusedWentOut.find(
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
  // refusal) — the product's `isReplay`, which keeps the release itself
  // (codex -1c #5)
  const replays = stasisReplayWindows(owner);
  const presses = wentOut.filter(
    (c) =>
      c.id === STASIS_RELEASE_SPELL_ID ||
      !replays.some(
        (w) =>
          ctx.start + c.s * 1000 >= w.from && ctx.start + c.s * 1000 <= w.to,
      ),
  );
  for (const raw of ctx.menu.split("\n")) {
    // the facts serializer writes a name's ", " as ",\u00a0" (codex -1c #4:
    // Invoke Chi-Ji, the Red Crane)
    const line = raw.replace(/\u00a0/g, " ");
    const k = KICK_ROW.exec(line);
    if (!k) continue;
    const t = +k[1]!;
    // the kick's own instant: the offsets are floored from it, not from the
    // printed `t` (codex -1b #2: 605 197491d6 r1, kick 99.886, `Lifebloom
    // +3.4s` is the refusal at 103.342, not the repeat at 103.192) — the
    // interrupt of the spell the row names (codex -1c #2: 1215 fddc9b24 r1,
    // Rebuke on Fear 90.825 and Pummel on Chaos Bolt 90.850 both print 90.8)
    const interrupted = /interrupted=(.+?), kick=/.exec(line)?.[1];
    const kickS = kickInstantS(ctx, owner, t, interrupted);
    const lockS = +(/lockout=([\d.]+)/.exec(line)?.[1] ?? 0);
    // every list of the row: a row can hold two own-cooldown lists
    // (outside the school, lock-exempt — codex -1b #5)
    for (const re of KICK_LISTS)
      for (const l of line.matchAll(re)) {
        for (const item of l[1]!.split("、")) {
          const im = /^(.+?)(?:×\d+)? ((?:\+[\d.]+\/?)+)s$/.exec(item);
          if (!im) continue;
          ctx.bump(C);
          const name = im[1]!;
          // how many times each offset is printed: two refusals can share
          // one, and the product lists only those it kept (codex -1c #1:
          // 1215 a66ce65f r4, 103.356 a 258 ms repeat and 103.409 kept, both
          // `+0.1s`, printed once)
          const printed = new Map<string, number>();
          for (const o of im[2]!.split("/"))
            printed.set(o.slice(1), (printed.get(o.slice(1)) ?? 0) + 1);
          const byOff = new Map<
            string,
            {
              f: (typeof failed)[number];
              c?: (typeof presses)[number];
              kind: string;
            }[]
          >();
          for (const f of failed) {
            if (!NOT_READY_REASONS.has(f.reason)) continue;
            if (nameOf(f.spellId, f.spellName) !== name) continue;
            if (!(f.tSeconds > kickS)) continue;
            const off = (
              Math.floor((f.tSeconds - kickS) * 10 + 1e-9) / 10
            ).toFixed(1);
            if (!printed.has(off)) continue;
            const same = (c: { id: string }) =>
              pressIdsMatch(String(f.spellId), c.id, f.spellName);
            // the product's two exclusions (codex -1b #1: a success after
            // the lock ended, 415 ms before the refusal, is neither):
            // a key repeat (`dropKeyRepeatRejects`) …
            const repeat = presses.find(
              (c) =>
                same(c) &&
                ms(c.s) <= ms(f.tSeconds) &&
                ms(f.tSeconds) - ms(c.s) <= KEY_REPEAT_AFTER_SUCCESS_S * 1000,
            );
            // … and a spell that had itself gone out inside this lock before
            // it (`wentOutInLockS`), on every list: the product drops it
            // before it splits them (codex -1c #3: 605 33f98dfd r4, Power
            // Word: Shield after Void Shield went out in the lock)
            const inLock = presses.find(
              (c) =>
                same(c) &&
                c.s > kickS &&
                c.s < kickS + lockS &&
                ms(c.s) <= ms(f.tSeconds),
            );
            const list = byOff.get(off) ?? [];
            list.push({
              f,
              c: repeat ?? inLock,
              kind: repeat ? "went out" : "went out in the lock",
            });
            byOff.set(off, list);
          }
          for (const [off, n] of printed) {
            const rows = byOff.get(off) ?? [];
            if (rows.filter((r) => !r.c).length >= n) continue;
            const bad = rows.find((r) => r.c);
            if (!bad) continue;
            ctx.violate(
              C,
              bad.kind,
              ctx.start + bad.f.tSeconds * 1000,
              `${owner.id}#${t}#${name}#${bad.f.tSeconds}`,
              `kick-eaten t=${t}: ${name} +${off}s refused at ${bad.f.tSeconds.toFixed(3)} (${bad.f.spellId}) after ${bad.c!.id} went out at ${bad.c!.s.toFixed(3)}`,
              line.slice(0, 300),
            );
          }
        }
      }
  }
}

/** The owner's SPELL_INTERRUPT within 0.1 s of the row's printed `t` — of
 * the spell the row names when it names one, the closest of them — in
 * seconds after the start; the printed `t` when the log has none. */
function kickInstantS(
  ctx: IRoundCtx,
  owner: any,
  t: number,
  interrupted: string | undefined,
): number {
  const all = ((owner.actionIn ?? []) as any[])
    .filter((x) => ev(x) === "SPELL_INTERRUPT")
    .filter((x) => Math.abs((tsOf(x) - ctx.start) / 1000 - t) < 0.1 + 1e-6);
  const named = all.filter(
    (x) =>
      interrupted !== undefined &&
      nameOf(x.extraSpellId, x.extraSpellName) === interrupted,
  );
  const near = (named.length > 0 ? named : all)
    .map((x) => (tsOf(x) - ctx.start) / 1000)
    .sort((a, b) => Math.abs(a - t) - Math.abs(b - t));
  return near[0] ?? t;
}
