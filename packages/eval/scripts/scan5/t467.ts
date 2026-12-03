/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy parse objects are untyped */
/**
 * scan5/t467.ts — ticket T467 (GH #256 Ctx2–Ctx6): five context-line shapes
 * a deep review constructed, counted on the real captures. Truth is read
 * from the log rows.
 *
 *  - `disarmCutShortRanDiminished` (Ctx2): counted — every `[DISARM]` line
 *    with the `trinket broke this disarm … (cut short — it had not
 *    expired)` tail. Violation: the disarm landed inside the reset window of
 *    an earlier disarm on the same unit (so it is diminished) and ran the
 *    diminished length it had (official × ½ per earlier one, at most two) —
 *    it expired; no press cut it short. Kind = the disarm.
 *  - `ccBookmarkSilenceNoCastInRun` (Ctx5): counted — every `[CC BOOKMARK]`
 *    line of a silence (`OWN_COOLDOWN_SILENCE_IDS`). Violation: the target
 *    has no cast row (start or success) of a spell a silence stops inside
 *    the line's own printed span (`silenceableCastInRun`, the producer's
 *    test). Kind = the silence.
 *  - `stasisControlSameMs` (Ctx6): counted — every `(not cast: under X)` on
 *    a `[STASIS RELEASE]` line. Violation: X's application on the Evoker is
 *    in the release's own millisecond and logged after Stasis' REMOVED row.
 *    Kind = `logged after the release` / `same ms, order unknown`.
 *  - `petNamedLikeTeammate` (Ctx4; an inventory, out of the total): rounds
 *    where a pet or guardian's name equals the bare name of a player of its
 *    own side other than its owner, by whether that pet has an interrupt
 *    row in the round.
 *  - `reflectReturnBreakAndHitSameMs` (Ctx3; an inventory, out of the
 *    total): a unit that takes, in one millisecond, a Spell Reflection
 *    return (23920), a `SPELL_AURA_BROKEN_SPELL` row naming spell S, and a
 *    hit of S from another unit.
 */
import { silenceableCastInRun } from "@gladlog/analysis/src/context/ccUse";
import { OWN_COOLDOWN_SILENCE_IDS } from "@gladlog/analysis/src/data/ownCooldownSilences";
import {
  ccFullDurationSeconds,
  getEnglishSpellName,
} from "@gladlog/analysis/src/data/spellEffectData";
import { disarmSpellIds } from "@gladlog/analysis/src/data/spellTags";
import {
  INTERRUPT_SPELL_IDS,
  kickCastSpellId,
} from "@gladlog/analysis/src/utils/enemyInterrupts";
import { LogEvent } from "@gladlog/parser-compat";

import {
  APPLIED,
  ev,
  type IRoundCtx,
  nameOf,
  REMOVED,
  secOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "disarmCutShortRanDiminished",
  "ccBookmarkSilenceNoCastInRun",
  "stasisControlSameMs",
  "petNamedLikeTeammate",
  "reflectReturnBreakAndHitSameMs",
] as const;
export const outOfTotalKind = (check: string): boolean =>
  check === "petNamedLikeTeammate" ||
  check === "reflectReturnBreakAndHitSameMs";

const DISARM =
  /^\s*(\d+:\d\d)\s+\[DISARM\]\s+(\d+)\([^)]*\) ← (.+?) \(by .*\| trinket broke this disarm after \d+s \(cut short/;
const BOOKMARK =
  /^\s*(\d+:\d\d)–(\d+:\d\d)\s+\[CC BOOKMARK\]\s+(.+?) → (\d+)\(/;
const STASIS = /^\s*(\d+:\d\d)\s+\[YOU\] \[STASIS RELEASE\] → (.+)$/;
const UNDER = /\(not cast: under ([^)]+)\)/g;
/** the release is the READY aura coming off (370562), not the storing aura
 * 370537 (branch review 85-tk-L3-T467-1 #2: the check found no release row
 * for any of the 30 | 82 annotations and skipped the order test) */
const STASIS_ID = "370562";
const REFLECT_ID = "23920";
/** the widest reset window the game has used (12.1: 20 s) plus its tick */
const DR_RESET_MAX_MS = 20_400;
const RAN_OUT_TOLERANCE_S = 0.25;
const SILENCE_NAMES = new Set(
  [...OWN_COOLDOWN_SILENCE_IDS].map((id) => getEnglishSpellName(id, id)),
);

export function run(ctx: IRoundCtx): void {
  const text: string[] = ctx.text.split("\n");
  // Ctx2
  const A = "disarmCutShortRanDiminished";
  for (const l of text) {
    const m = DISARM.exec(l);
    if (!m) continue;
    ctx.bump(A);
    const unit = ctx.unitOfPid(m[2]);
    if (!unit) continue;
    const sec = secOf(m[1]!);
    const rows = ((unit.auraEvents ?? []) as any[]).filter((a) =>
      disarmSpellIds.has(String(a.spellId)),
    );
    const applied = rows.find(
      (a) =>
        ev(a) === APPLIED &&
        nameOf(a.spellId, a.spellName) === m[3] &&
        Math.floor((tsOf(a) - ctx.start) / 1000) === sec,
    );
    if (!applied) continue;
    const removed = rows.find(
      (a) =>
        ev(a) === REMOVED &&
        a.spellId === applied.spellId &&
        a.srcUnitId === applied.srcUnitId &&
        tsOf(a) >= tsOf(applied),
    );
    const official = ccFullDurationSeconds(String(applied.spellId));
    if (!removed || official === undefined) continue;
    // earlier disarms on the unit whose end is inside the reset window
    let earlier = 0;
    let cursor = tsOf(applied);
    for (const r of rows
      .filter((a) => ev(a) === REMOVED && tsOf(a) <= tsOf(applied))
      .sort((x, y) => tsOf(y) - tsOf(x))) {
      if (cursor - tsOf(r) > DR_RESET_MAX_MS) break;
      earlier += 1;
      cursor = tsOf(r);
    }
    if (earlier === 0) continue;
    const expected = official / 2 ** Math.min(earlier, 2);
    const ran = (tsOf(removed) - tsOf(applied)) / 1000;
    if (ran < expected - RAN_OUT_TOLERANCE_S) continue;
    ctx.violate(
      A,
      m[3]!,
      tsOf(applied),
      `${unit.id}:${tsOf(applied)}`,
      `${m[3]} on ${m[2]} ran ${ran.toFixed(2)}s of a diminished ${expected.toFixed(2)}s (${earlier} earlier disarm(s) inside the reset window, official ${official}s): it expired, the line says a trinket cut it short`,
      l.trim().slice(0, 240),
    );
  }
  // Ctx5
  const B = "ccBookmarkSilenceNoCastInRun";
  for (const l of text) {
    const m = BOOKMARK.exec(l);
    if (!m || !SILENCE_NAMES.has(m[3]!)) continue;
    ctx.bump(B);
    const target = ctx.unitOfPid(m[4]);
    if (!target) continue;
    const from = secOf(m[1]!);
    const to = secOf(m[2]!);
    const cast = silenceableCastInRun(target, ctx.start, from, to);
    if (cast) continue;
    ctx.violate(
      B,
      m[3]!,
      ctx.start + from * 1000,
      `${ctx.owner?.id}:${target.id}:${from}`,
      `${m[3]} bookmarked on ${m[4]} for ${m[1]}–${m[2]}: no cast a silence stops by the target inside that span`,
      l.trim().slice(0, 240),
    );
  }
  // Ctx6
  const C = "stasisControlSameMs";
  if (ctx.owner)
    for (const l of ctx.lines) {
      const m = STASIS.exec(l);
      if (!m) continue;
      const sec = secOf(m[1]!);
      const auras = (ctx.owner.auraEvents ?? []) as any[];
      const release = auras.find(
        (a) =>
          String(a.spellId) === STASIS_ID &&
          ev(a) === REMOVED &&
          Math.floor((tsOf(a) - ctx.start) / 1000) === sec,
      );
      for (const u of m[2]!.matchAll(UNDER)) {
        ctx.bump(C);
        if (!release) continue;
        const control = auras.find(
          (a) =>
            ev(a) === APPLIED &&
            nameOf(a.spellId, a.spellName) === u[1] &&
            tsOf(a) === tsOf(release),
        );
        if (!control) continue;
        const ri = release.logLine?.lineIndex;
        const ci = control.logLine?.lineIndex;
        if (ri !== undefined && ci !== undefined && ci < ri) continue;
        ctx.violate(
          C,
          ri !== undefined && ci !== undefined
            ? "logged after the release"
            : "same ms, order unknown",
          tsOf(release),
          `${ctx.owner.id}:${tsOf(release)}:${u[1]}`,
          `Stasis released at ${((tsOf(release) - ctx.start) / 1000).toFixed(3)}s; ${u[1]} applied in the same millisecond (rows ${ri} / ${ci})`,
          l.trim().slice(0, 240),
        );
      }
    }
  if (!ctx.firstOwnerOfRound) return;
  // Ctx4 (inventory)
  const D = "petNamedLikeTeammate";
  const players = ctx.players as any[];
  const bare = (n: string) => String(n ?? "").split("-")[0]!;
  for (const u of ctx.units as any[]) {
    if (u.info || !u.ownerId || /^0+$/.test(String(u.ownerId))) continue;
    const owner = players.find((p) => p.id === u.ownerId);
    if (!owner) continue;
    const twin = players.find(
      (p) =>
        p.id !== owner.id &&
        p.reaction === owner.reaction &&
        bare(p.name) === bare(u.name),
    );
    if (!twin) continue;
    // a landed interrupt is an `actionOut` row; any outgoing miss (an
    // absorbed Claw) is no interrupt evidence (branch review -1 #3)
    const kicks = ((u.actionOut ?? []) as any[]).some(
      (c) => ev(c) === (LogEvent.SPELL_INTERRUPT as string),
    );
    // …but a recognised interrupt of the pet's that the target was immune
    // to is one (branch review -2: an IMMUNE Spell Lock)
    const missed = ((u.missesOut ?? []) as any[]).some(
      (m) =>
        m.missType === "IMMUNE" &&
        INTERRUPT_SPELL_IDS.includes(kickCastSpellId(String(m.spellId))),
    );
    ctx.violate(
      D,
      kicks || missed ? "with rows of its own" : "no rows of its own",
      ctx.start,
      `${ctx.roundKey}|${u.id}`,
      `a ${owner.spec} player's pet is named like a teammate (${twin.spec})`,
      "",
    );
  }
  // Ctx3 (inventory)
  const E = "reflectReturnBreakAndHitSameMs";
  for (const u of players) {
    for (const b of (u.auraEvents ?? []) as any[]) {
      if (ev(b) !== (LogEvent.SPELL_AURA_BROKEN_SPELL as string)) continue;
      const breaker = String(b.logLine?.parameters?.[11] ?? "");
      if (!breaker) continue;
      const at = tsOf(b);
      const hits = ((u.damageIn ?? []) as any[]).filter((h) => tsOf(h) === at);
      if (!hits.some((h) => String(h.spellId) === REFLECT_ID)) continue;
      const other = hits.find(
        (h) => String(h.spellId) === breaker && h.srcUnitId !== u.id,
      );
      if (!other) continue;
      ctx.violate(
        E,
        nameOf(breaker, breaker),
        at,
        `${ctx.roundKey}|${u.id}|${at}`,
        `a reflected return, a break "by ${nameOf(breaker, breaker)}" and another unit's ${nameOf(breaker, breaker)} hit on one unit at ${((at - ctx.start) / 1000).toFixed(3)}s`,
        "",
      );
    }
  }
}
