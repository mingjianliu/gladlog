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
 *    item of a kick-eaten row's `pressed Nx but rejected (…) inside the
 *    lockout` / `not ready yet — … (…)` list (`Name×k +a/+bs`, offsets after
 *    `facts.t`). Its presses are the owner's not-ready SPELL_CAST_FAILED
 *    rows of that English name within 0.1 s of those offsets. Kind `went
 *    out`: a success of the same press (`pressIdsMatch`) lies after the
 *    kick for sure (`t + 0.1`) and at or before the press — the key
 *    repeating, or a spell that had gone out in the lock (Power Word:
 *    Shield refused after it went out as Void Shield).
 */
import { NOT_READY_REASONS } from "@gladlog/analysis/src/analysis/candidates/shared";
import { pressIdsMatch } from "@gladlog/analysis/src/utils/castPress";

import { type IRoundCtx, nameOf, successesOf, tsOf } from "./ctx";

export const CHECKS = [
  "refusedPressWentOut",
  "kickEatenRefusalWentOut",
] as const;

const KICK_ROW = /type=kick-eaten t=([\d.]+)s /;
const KICK_LISTS = [
  /pressed \d+x but rejected \((.*?)\) inside the lockout/,
  /not ready yet — its own cooldown or the GCD \((.*?)\)(?:[,;}]|$)/,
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
  for (const line of ctx.menu.split("\n")) {
    const k = KICK_ROW.exec(line);
    if (!k) continue;
    const t = +k[1]!;
    for (const re of KICK_LISTS) {
      const l = re.exec(line);
      if (!l) continue;
      for (const item of l[1]!.split("、")) {
        const im = /^(.+?)(?:×\d+)? ((?:\+[\d.]+\/?)+)s$/.exec(item);
        if (!im) continue;
        ctx.bump(C);
        const name = im[1]!;
        const offs = im[2]!.split("/").map((o) => +o.slice(1));
        const hit = failed
          .filter(
            (f) =>
              NOT_READY_REASONS.has(f.reason) &&
              nameOf(f.spellId, f.spellName) === name &&
              offs.some((o) => Math.abs(f.tSeconds - t - o) <= 0.1 + 1e-6),
          )
          .map((f) => ({
            f,
            c: wentOut.find(
              (c) =>
                c.s >= t + 0.1 &&
                c.s <= f.tSeconds &&
                pressIdsMatch(String(f.spellId), c.id, f.spellName, c.name),
            ),
          }))
          .find((x) => x.c);
        if (!hit) continue;
        ctx.violate(
          C,
          "went out",
          ctx.start + hit.f.tSeconds * 1000,
          `${owner.id}#${t}#${name}#${hit.f.tSeconds}`,
          `kick-eaten t=${t}: ${name} refused at ${hit.f.tSeconds.toFixed(3)} (${hit.f.spellId}) after ${hit.c!.id} went out at ${hit.c!.s.toFixed(3)}`,
          line.slice(0, 300),
        );
      }
    }
  }
}
