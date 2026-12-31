/**
 * Helpers shared by more than one candidate producer.
 *
 * Split out of `candidateFindings.ts` on 2026-08-16 (mechanical split by
 * theme). Nothing here decides whether a candidate fires — these only format
 * facts once a producer has already decided to emit one.
 */
import { refusalWhy } from "../../context/spellOutcomeLines";
import { pressIdsMatch } from "../../utils/castPress";
import {
  STASIS_RELEASE_SPELL_ID,
  stasisReplayWindows,
} from "../../utils/combatStates";
import type { CastFailedEvent } from "../../utils/rawStreams";
import { settleGcdFree, stackReads } from "../../utils/stackReadiness";

/**
 * Intent guard (BACKLOG #26 Task 2, 意图守护 — "pressed but rejected ≠ never
 * pressed"): formats the `CastFailedEvent`s `castFailedInWindow` returns into
 * the `attempted` fact `cdHoardedEvents` attaches (as did the
 * death-unused-defensive producer until its emitter was deleted 2026-09-24)
 * when the player actually pressed the button and the game rejected the cast (stun/silence/oom/GCD/etc). Aggregated by the localized `reason`
 * string kept verbatim (rawStreams.ts's own rule — never translated or
 * normalized), most-frequent reason first; ties keep first-seen order (`Map`
 * preserves insertion order and `Array.prototype.sort` is stable, so no
 * separate tie-break is needed). `undefined` for zero hits so call sites can
 * spread `...(attempted ? { attempted } : {})` without a second presence
 * check — matches this file's existing `costNorm` optional-fact idiom.
 */
/** The reason-aggregation convention itself (Task 2): group `CastFailedEvent`s
 * by their verbatim `reason` string, most-frequent first (ties keep
 * first-seen order — `Map` preserves insertion order and `Array.prototype.sort`
 * is stable). Factored out of `formatAttemptedFact` so mana-pressure (Task 3)
 * can reuse the exact same aggregation instead of a second copy — the two
 * differ only in wrapper text (Task 2's is a negation-guard sentence, Task
 * 3's is a bare fact), never in HOW reasons get counted/ordered. `undefined`
 * for zero hits, matching this file's existing optional-fact idiom.
 */
export function aggregateReasonCounts(
  events: CastFailedEvent[],
): string | undefined {
  if (events.length === 0) return undefined;
  // In the prompt's language (user ruling 2026-10-14, Q6-2: "只要和整体的语言
  // 一样就可以了"): the client's own text, in whatever locale it was, read the
  // way kick-eaten's postKick reads it — "not ready yet" for the not-ready
  // family, else `refusalWhy`'s words ("client reason not translated" when it
  // has none). `checkCjkLeak` 7 of the 60 re-eval prompts until then.
  const counts = new Map<string, number>();
  for (const e of events) {
    const why = refusalReasonWords(e.reason, e.obscuredBy);
    counts.set(why, (counts.get(why) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([reason, n]) => `${reason}×${n}`)
    .join("、");
}

export function formatAttemptedFact(
  events: CastFailedEvent[],
): string | undefined {
  const agg = aggregateReasonCounts(events);
  // FT-T15 ⑥a (user ruling 2026-10-10): the wrapper is English, the wording
  // kick-eaten's `postKick` already uses for the same fact (`pressed Nx but
  // rejected (…)`). It was `曾尝试施放被拒(…)` inside an English prompt
  // (53 of 53 `attempted` values on the 605 capture). The reasons inside
  // the brackets are `aggregateReasonCounts`' words, "、"-joined.
  return agg === undefined ? undefined : `pressed but rejected (${agg})`;
}

/**
 * BACKLOG #29 (2026-08-17 rewrite — the original "cross-round CD carryover"
 * premise was REFUTED): user ruling (domain expert, 2026-08-17) is that Solo
 * Shuffle resets ALL cooldowns at every round boundary, and the corpus
 * confirms it three ways — 3df6ccf8 round 1 accepted an Ultimate Penitence
 * CAST_START 140s after the round-0 success (CD 240s: impossible without a
 * reset), n=300 found 4681 cross-boundary same-spell cast pairs with gap <
 * CD, and every one of the 尚未恢复 failures the original #29 read as "still
 * on cooldown" sits within GCD range of the player's own casts. So the
 * ledger's "never cast this round ⇒ ready since t=0" default is CORRECT;
 * what was wrong is the intent guard counting GCD-spam presses as "pressed
 * but rejected" evidence. n=300 classification of the 478 尚未恢复 events
 * inside cd-hoarded guard windows: 81.2% spam-then-cast, 15.7% gcd-locked,
 * 3.1% genuine — 96.9% artifacts, and 125/334 guard-hit candidates (37.4%)
 * carried NOTHING but artifacts, wrongly triggering both the severity
 * downgrade (auditFindings.ts) and the prompt legend's "never phrase this
 * as hoarding" instruction on the single most win-discriminative candidate
 * type (+25.4pp).
 */
/** A failure this many seconds (or less) BEFORE a same-spell successful cast
 * is the mechanical act of finally pressing the button — spam clicks during
 * the GCD immediately preceding the successful press — not blocked intent.
 * 2s matches `extractMajorCooldowns`' own cast-dedup radius (cooldowns.ts:
 * two raw casts within 2s collapse into one ledger cast), not a new number. */
export const INTENT_GUARD_PRE_CAST_EXCLUSION_S = 2;

/** WoW's base global-cooldown ceiling (game constant, 1.5s): a 尚未恢复
 * failure within this window after the player's own successful cast is the
 * game reporting the GCD, not the spell's own cooldown. */
export const INTENT_GUARD_GCD_S = 1.5;

/** The zh-client SPELL_CAST_FAILED reason for "spell is not ready yet"
 * (fires for GCD as well as real cooldowns). Used ONLY to NARROW the
 * gcd-locked exclusion below — matching this string can only ever KEEP a
 * genuinely blocked press (stunned/silenced adjacent to an own cast) from
 * being swallowed. Every locale's text is in `NOT_READY_REASONS` below (until
 * 2026-09-26 only this one was matched, so on other clients the exclusion
 * was a no-op). This is the opposite
 * direction from the locale trap `extendOomTailWithFailedCasts` once had
 * (mana.ts round-1 fix), where string-matching was REQUIRED for a feature
 * to fire at all. */
export const NOT_READY_REASON_ZH = "尚未恢复";

/** SPELL_FAILED_NOT_READY in every client locale the corpus carries.
 * Reliability round 2 (2c6e, 2026-09-26): the gcd-locked exclusion matched
 * only the zh text, so on an English log a Starsurge spam press 0.13 s after
 * a successful Starsurge rendered as "pressed 1x but rejected … inside the
 * lockout". Measured on 60 archive files (every 300th of the 2026-08-28
 * manifest): share of each reason within 1.5 s after the same unit's own
 * SPELL_CAST_SUCCESS — en 16,942 / 94.7 %, zh 2,487 / 96.5 %, ko 1,265 /
 * 96.4 %, de 450 / 91.8 %, pt 225 / 89.8 % (vs 28.9 % for "stunned").
 *
 * Forward check on the wider sample (Curated-List Completeness Rule,
 * 2026-10-01; `SPELL_CAST_FAILED` reasons on 605 S2 files, 291,377 rows, 313
 * distinct texts): four client locales were missing — fr 2,048 rows in 6
 * files, es 1,902 / 2, ru 1,582 / 5, zh-TW 739 / 3 — so on those 16 logs a
 * GCD or own-cooldown press was no "not ready" press anywhere: the
 * gcd-locked exclusion and the key-repeat filter did nothing, and the
 * kick-eaten line printed such presses as "rejected inside the lockout"
 * (30846f8e @68: Shadowmeld "rejected" 0.2–0.75 s after Shadowmeld itself
 * succeeded). `context/spellOutcomeLines.ts` `REJECT_REASONS` already
 * carried all nine locales for its own kinds. */
export const NOT_READY_REASONS: ReadonlySet<string> = new Set([
  NOT_READY_REASON_ZH,
  "Not yet recovered",
  "아직 사용 불가",
  "Noch nicht erholt",
  "Ainda não recuperado",
  "Récupération incomplète",
  "Aún no recuperado",
  "Еще не готово.",
  "尚未恢復",
]);

/** A not-ready reject this soon after a success of the SAME spell is the key
 * repeating, not a second attempt (triage 2026-09-29 kick-eaten F-K7c, user
 * ruling A32 = B, 2026-09-30, the 0.3 s signed): 02c8e3ac — Living Flame
 * succeeded at 10.800 and "not ready" at 10.866, Dragonrage 13.703 / 13.735,
 * and the kick-eaten line counted both as "2x not ready yet". The kick-eaten
 * TEXT drops these; the ranking evidence (`filterIntentGuardEvidence`) is a
 * different, wider filter and is unchanged. */
export const KEY_REPEAT_AFTER_SUCCESS_S = 0.3;

/** `hits` without the key-repeat rejects: a `NOT_READY_REASONS` hit at most
 * `KEY_REPEAT_AFTER_SUCCESS_S` after a success of the same press — the same
 * id or one press under two ids (`pressIdsMatch`; pipeline T561, GH #268
 * J3: Typhoon's button 132469 refused 80 ms after its cast 61391). */
export function dropKeyRepeatRejects(
  hits: CastFailedEvent[],
  ownerCasts: { spellId: string; tSeconds: number }[],
): CastFailedEvent[] {
  return hits.filter(
    (h) =>
      !(
        NOT_READY_REASONS.has(h.reason) &&
        ownerCasts.some(
          (c) =>
            pressIdsMatch(String(h.spellId), c.spellId, h.spellName) &&
            c.tSeconds <= h.tSeconds &&
            // in whole milliseconds, the log's own grid: as float seconds a
            // reject exactly 300 ms after the success was inside the window
            // or outside it depending on the pair (5.137 -> 5.437 gives
            // 0.3000000000000007)
            Math.round((h.tSeconds - c.tSeconds) * 1000) <=
              KEY_REPEAT_AFTER_SUCCESS_S * 1000,
        )
      ),
  );
}

/**
 * Filters `castFailedInWindow` hits down to genuine "pressed but rejected"
 * intent-guard evidence (see the #29 block comment above for the corpus
 * numbers behind each exclusion):
 *
 *  - pre-cast (any reason): drop a hit within
 *    `INTENT_GUARD_PRE_CAST_EXCLUSION_S` before a same-spell successful cast
 *    (`sameSpellCastSeconds` — the builder's own `cd.casts` timeSeconds).
 *    Whatever blocked that instant self-resolved within 2s: the cast went
 *    through.
 *  - gcd-locked (not-ready only): drop a `NOT_READY_REASONS` hit within
 *    `INTENT_GUARD_GCD_S` after any of the player's own successful casts
 *    (`opts.ownCastSuccessSeconds`). Optional — absent means this exclusion
 *    is skipped entirely (graceful degradation, same convention as the
 *    guard's own `rawStreams?` param).
 *    `opts.keepGcdLockedUntilS` (triage F-H12, user ruling 2026-09-30 C1 —
 *    cd-hoarded only): a gcd-locked hit is KEPT when the same spell has no
 *    success in `(hit, keepGcdLockedUntilS]` — the press of a ready
 *    cooldown that the GCD rejected and that was then never cast in the
 *    window is an attempt (64a7a24d @200: Restoral rejected 0.16 / 0.32 s
 *    after Sheilun's Gift, never cast, owner dead at 201.4). The ruling
 *    covers a READY cooldown only, so the caller also passes
 *    `opts.readyAt` (the ledger's `cdAvailableAt` at the press): a hit
 *    whose cooldown was itself still recovering stays dropped. Absent = the
 *    #29 behaviour for every other caller.
 *
 * Known tail (agy flash review, 2026-08-17, accepted): `cd.casts` is the
 * ledger's 2s-DEDUP'D cast list, so a double-charge spell cast twice within
 * 2s keeps only the first timestamp — a failure just before the collapsed
 * second cast is NOT pre-cast-excluded. The miss keeps the evidence
 * (pre-fix behavior), never wrongly drops genuine evidence, so the error
 * direction is conservative; fixing it would need a per-spell un-dedup'd
 * cast list threaded through both builders, complexity that doesn't match
 * the (double-charge ∩ sub-2s double-cast ∩ interleaved failure) tail.
 */
export function filterIntentGuardEvidence(
  hits: CastFailedEvent[],
  sameSpellCastSeconds: number[],
  opts?: {
    ownCastSuccessSeconds?: number[];
    keepGcdLockedUntilS?: number;
    readyAt?: (tSeconds: number, row: CastFailedEvent) => boolean;
    /** the presser's unit: the action stack is asked for its global cooldown */
    presser?: object;
  },
): CastFailedEvent[] {
  const ownCasts = opts?.ownCastSuccessSeconds;
  const keepUntil = opts?.keepGcdLockedUntilS;
  return hits.filter((h) => {
    const preCast = sameSpellCastSeconds.some(
      (ct) =>
        ct >= h.tSeconds &&
        ct <= h.tSeconds + INTENT_GUARD_PRE_CAST_EXCLUSION_S,
    );
    if (preCast) return false;
    if (NOT_READY_REASONS.has(h.reason) && ownCasts) {
      // the stack cannot say: the reject keeps its value as evidence that the
      // player tried (`free`), the side that takes from an accusation
      const free = gcdLockedUntilS(ownCasts, h.tSeconds) === undefined;
      const gcdLocked = !settleGcdFree(
        free,
        opts?.presser,
        String(h.spellId),
        h.tSeconds,
        "free",
        h,
      );
      if (gcdLocked) {
        if (keepUntil === undefined) return false;
        const castLater = sameSpellCastSeconds.some(
          (ct) => ct > h.tSeconds && ct <= keepUntil,
        );
        if (castLater) return false;
        if (opts?.readyAt && !opts.readyAt(h.tSeconds, h)) return false;
      } else if (!free && opts?.readyAt && !opts.readyAt(h.tSeconds, h))
        // only the stack says free this soon after an own cast: the refusal
        // is then the button's own cooldown, a press into it (7545a443 1:16,
        // Lay on Hands again 79 ms after it went out)
        return false;
    }
    return true;
  });
}

/**
 * When the owner's own global cooldown that covers `atS` ends: the latest own
 * successful cast at or before `atS` and within `INTENT_GUARD_GCD_S` of it,
 * plus that ceiling; undefined when none covers it. The intent guard's
 * "GCD-locked" test (`filterIntentGuardEvidence`) and cd-hoarded's
 * `freeAfterAttemptS` start (WO3 #14, r1008-79: two Restoral rejects 0.16 /
 * 0.32 s after a Sheilun's Gift counted their free time from the rejects)
 * read this one function. The ceiling over-states a hasted GCD — fewer
 * free seconds, the side that never adds an accusation.
 */
export function gcdLockedUntilS(
  ownCastSuccessSeconds: readonly number[],
  atS: number,
): number | undefined {
  let last: number | undefined;
  for (const ct of ownCastSuccessSeconds)
    if (
      ct <= atS &&
      ct >= atS - INTENT_GUARD_GCD_S &&
      (last === undefined || ct > last)
    )
      last = ct;
  return last === undefined ? undefined : last + INTENT_GUARD_GCD_S;
}

/** How closely a search for the end of a global cooldown steps. */
export const GCD_PROBE_S = 0.1;

/**
 * `gcdLockedUntilS` for a reader that dates the end: the first instant at or
 * after `atS` the presser was free for this spell, inside the ledger's
 * ceiling; undefined when it was free at `atS`.
 */
export function gcdFreeAgainS(
  ownCastSuccessSeconds: readonly number[],
  atS: number,
  spellId: string,
  presser: object | undefined,
): number | undefined {
  const until = gcdLockedUntilS(ownCastSuccessSeconds, atS);
  if (!presser || !stackReads("gcd")) return until;
  const end = until ?? atS + INTENT_GUARD_GCD_S;
  for (let i = 0; ; i++) {
    const s = atS + i * GCD_PROBE_S;
    if (s >= end) return end;
    const free = gcdLockedUntilS(ownCastSuccessSeconds, s) === undefined;
    if (settleGcdFree(free, presser, spellId, s)) return i ? s : undefined;
  }
}

/** One SPELL_CAST_FAILED reason in the prompt's words: "not ready yet" for
 * the not-ready family (`NOT_READY_REASONS` — a locked school, the spell's
 * own cooldown and the GCD all answer with it), else `refusalWhy`'s. The
 * `attempted` / mana `rejected` counts, msw `refusedInLock` and stayed-in
 * `refusedPresses` all read it (user ruling 2026-10-14). */
export function refusalReasonWords(
  reason: string,
  obscuredBy?: string,
): string {
  return NOT_READY_REASONS.has(reason)
    ? "not ready yet"
    : refusalWhy(reason, obscuredBy);
}

/**
 * The owner's cast rows that are PRESSES: every `spellCastEvents` row but the
 * spells a Stasis release replays (`stasisReplayWindows`). The one "did the
 * player cast it" list for the intent guard's success evidence
 * (`filterIntentGuardEvidence`, `dropKeyRepeatRejects`, `ownCdProven`) —
 * work order 2026-10-15 #3: kick-eaten's post-kick reading dropped the
 * replays in work order 2026-10-14d #4, these readers still saw them.
 */
export function ownerPressEvents<
  T extends { logLine: { timestamp: number } },
>(owner: { spellCastEvents?: T[]; auraEvents?: any[] }): T[] {
  const replays = stasisReplayWindows(owner as any);
  return (owner.spellCastEvents ?? []).filter(
    (e) =>
      // WO6 #5: the release press itself is a press, not a replay
      (e as { spellId?: string }).spellId === STASIS_RELEASE_SPELL_ID ||
      !replays.some(
        (w) => e.logLine.timestamp >= w.from && e.logLine.timestamp <= w.to,
      ),
  );
}
