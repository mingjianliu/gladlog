import type { ICombatUnit } from "@gladlog/parser-compat";
import { LogEvent } from "@gladlog/parser-compat";

import {
  castsOfEffectAura,
  castsOfTalentEffectAura,
  effectSpanIdsOfCast,
} from "../data/castEffectAuras";
import { getEnglishSpellName } from "../data/spellEffectData";
import { appliedRestatesRun, officialDurationS } from "./auraIntervals";
import { dropAuraRebroadcasts } from "./auraRebroadcast";
import { COPY_CAST_IDS } from "./castPress";
import { isVariantPress } from "./cooldowns";

/** T308: how far past an aura's official end its life must show before
 * the log counts as saying it was still up (a row in the cap's own second
 * is the cap's) */
export const AURA_SURELY_UP_PAST_MS = 1000;

/** T308: a damage / heal row this close before the caster's next press of
 * the spell can be that press's own effect (its rows can lead its aura and
 * its cast row — `EFFECT_START_BEFORE_S`, enemyCDs.ts) */
export const AURA_SURELY_UP_NEXT_PRESS_LEAD_MS = 500;

/** T308: a cast row of a button that grants the aura more than this after
 * a life's start is the caster's NEXT press (a press's own rows log within
 * `EFFECT_START_AFTER_S`, 2 s, of it) */
export const AURA_NEXT_PRESS_AFTER_MS = 2000;

/** T308: every button that puts `auraId` up — the aura's own id, its press,
 * the casts it is the effect of (Ascendance → Doom Winds, codex
 * 85-tk-L5-T308-1b #3 / 1c #1) and the talent casts that grant it. One set
 * for every reader of a life's next press. */
export function auraGrantingCastIds(
  auraId: string,
  pressId?: string,
): ReadonlySet<string> {
  return new Set([
    auraId,
    ...(pressId !== undefined ? [pressId] : []),
    ...castsOfEffectAura(auraId),
    ...castsOfTalentEffectAura(auraId),
  ]);
}

/** T308: the caster's next press of `auraId` after a life that started at
 * `startMs` — its first SUCCESS of a granting button
 * (`auraGrantingCastIds`), or of a spell with the aura's or the press's
 * English name, more than `AURA_NEXT_PRESS_AFTER_MS` after the start;
 * Infinity when none. The burst timeline, the burst ledger, the threat /
 * friendly-CD readers and scan5/t308 read it here. */
export function nextAuraPressMs(
  caster: Pick<ICombatUnit, "spellCastEvents">,
  auraId: string,
  pressId: string | undefined,
  startMs: number,
): number {
  const granting = auraGrantingCastIds(auraId, pressId);
  const names = new Set(
    [auraId, pressId]
      .filter((x): x is string => x !== undefined)
      .map((id) => getEnglishSpellName(id, ""))
      .filter((n) => n !== ""),
  );
  let next = Infinity;
  for (const c of caster.spellCastEvents ?? []) {
    const t = c.logLine.timestamp;
    if (
      c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      !c.spellId ||
      t <= startMs + AURA_NEXT_PRESS_AFTER_MS ||
      t >= next
    )
      continue;
    // a same-named id is a press only when it is one of its own — a
    // cooldown of its own and no copy (`isVariantPress`, `COPY_CAST_IDS`,
    // the ledger's press reading): Doom Winds' pulse 469270 is not (codex
    // 85-tk-L5-T308-1d #1, 42059a52 r1: the pulse at 11.0 s read as the
    // press after 9.0 s)
    if (
      granting.has(c.spellId) ||
      (names.has(getEnglishSpellName(c.spellId, c.spellName ?? "")) &&
        isVariantPress(c.spellId) &&
        !COPY_CAST_IDS.has(c.spellId))
    )
      next = t;
  }
  return next;
}

/** T308: the press's effect auras other than `auraId` — a row of one of
 * them is no evidence of this one (`auraSurelyUpPastMs`'s `otherAuraIds`) */
export function otherEffectAurasOf(
  pressId: string | undefined,
  auraId: string,
): ReadonlySet<string> {
  const ids = new Set(
    pressId !== undefined ? effectSpanIdsOfCast(pressId) : [],
  );
  ids.delete(auraId);
  return ids;
}

/**
 * T308: the APPLIED rows of one caster's aura on one holder (`rows`,
 * re-broadcast pairs already dropped, time order) that are the aura
 * re-sent, not a new life — the interval builder's reading: a second
 * APPLIED while the life is open, inside the official length from the
 * life's last REFRESH / DOSE / real APPLIED (a re-sent row moves no anchor —
 * codex 85-tk-L5-T308-1e #3), with no press of it near
 * (`sourcePressedAuraNear`). Shared by the evidence predicate and
 * scan5/t308's life pairing (1e #2: an Avatar re-sent 2.7 s in, removed at
 * its 20 s, read as a lost life).
 */
export function resentAuraApplications<
  R extends {
    logLine: { event: string; timestamp: number };
    srcUnitId?: string;
  },
>(
  caster: Partial<Pick<ICombatUnit, "spec" | "info" | "spellCastEvents">>,
  rows: readonly R[],
  auraId: string,
  /** the unit the rows sit on: its ticks carry a run re-stated past its
   * length (pipeline T193 × T308, `appliedRestatesRun`; codex
   * 80-WSL-BW57-7 #2). Without it, only the re-sends inside the length. */
  holder?: Partial<
    Pick<ICombatUnit, "id" | "auraEvents" | "damageIn" | "missesIn">
  >,
): ReadonlySet<R> {
  const out = new Set<R>();
  let lastSeenMs: number | undefined;
  for (const a of rows) {
    const ev = a.logLine.event;
    const t = a.logLine.timestamp;
    if (ev === LogEvent.SPELL_AURA_APPLIED) {
      if (lastSeenMs !== undefined) {
        const d = officialDurationS(auraId, caster as never, lastSeenMs);
        if (
          appliedRestatesRun(
            caster.spellCastEvents ?? [],
            holder,
            auraId,
            a.srcUnitId,
            t,
            lastSeenMs,
            d,
          )
        ) {
          out.add(a);
          continue;
        }
      }
      lastSeenMs = t;
    } else if (
      // the builder's anchor: a REFRESH or a stack; a stack falling off
      // (REMOVED_DOSE) moves no cap (B267, codex 80-WSL-BW57-8 #2)
      ev === LogEvent.SPELL_AURA_REFRESH ||
      ev === LogEvent.SPELL_AURA_APPLIED_DOSE
    ) {
      lastSeenMs = t;
    } else if (
      ev === LogEvent.SPELL_AURA_REMOVED ||
      ev === LogEvent.SPELL_AURA_BROKEN ||
      ev === LogEvent.SPELL_AURA_BROKEN_SPELL
    ) {
      lastSeenMs = undefined;
    }
  }
  return out;
}

/**
 * T308: the press a life without a REMOVED answers for at its end — a button
 * that grants the aura pressed INSIDE the life's official span, its aura
 * logging no new application, carries the same life on from its own press
 * (90c01e7f r6: Doom Winds at 9.2 s, Ascendance at 12.5 s, its strikes on to
 * the kill at 33.2 s — codex 85-tk-L5-T308-1e #1); one pressed after the
 * span is the life's next press (1b #3: an Ascendance 22 s past it). From
 * the press at `startMs` capped at `capMs`, each such press re-caps the life
 * at its own official length (`durationAtS`). Returns the life's cap and
 * its next press (Infinity when none).
 */
export function auraLifeLastPress(
  caster: Pick<ICombatUnit, "spellCastEvents">,
  auraId: string,
  pressId: string | undefined,
  startMs: number,
  capMs: number,
  durationAtS: (atMs: number) => number | undefined,
): { pressMs: number; capMs: number; nextPressMs: number } {
  let pressMs = startMs;
  let cap = capMs;
  for (;;) {
    const q = nextAuraPressMs(caster, auraId, pressId, pressMs);
    if (!(q < cap)) return { pressMs, capMs: cap, nextPressMs: q };
    pressMs = q;
    const d = durationAtS(q);
    if (d !== undefined) cap = Math.max(cap, q + d * 1000);
  }
}

/**
 * T308 (user 2026-11-27): does the log show `auraId` (the caster's, on
 * `holder`) still up more than `AURA_SURELY_UP_PAST_MS` past `capMs` — the
 * official end of a life with no REMOVED — and before `untilMs` (the round's
 * end, or the caster's next press `nextPressMs`)? Positive evidence only:
 * - the aura's own REFRESH / APPLIED_DOSE / REMOVED_DOSE on the holder by the
 *   caster, up to `untilMs` (a REFRESH by the next press says the aura was
 *   still up for it to refresh — an ended one is APPLIED);
 * - the caster's own damage / heal rows under the aura's or the press's
 *   English name, before `nextPressMs − AURA_SURELY_UP_NEXT_PRESS_LEAD_MS`
 *   (codex 85-tk-L5-T308-1 #1), and ON the holder when the holder is not the
 *   caster — a target's debuff is read off its own hits, not another copy's
 *   (#2: Temporal Wound on a pet); an absorbed melee swing names the
 *   victim's shield, not an ability of the attacker, and is no row of it (#8).
 * A re-APPLIED of the aura (re-broadcast pairs dropped, as the interval
 * builder does — #7) is a lost end, not evidence. Shared with scan5/t308
 * `burstAuraPastSpan`.
 */
export function auraSurelyUpEndMs(
  caster: Pick<ICombatUnit, "id" | "damageOut" | "healOut"> &
    Partial<Pick<ICombatUnit, "spec" | "info" | "spellCastEvents">>,
  holder: Pick<ICombatUnit, "id" | "auraEvents"> &
    Partial<Pick<ICombatUnit, "damageIn" | "missesIn">>,
  auraId: string,
  castSpellId: string,
  capMs: number,
  untilMs: number,
  opts: {
    /** the caster's next press of the spell (Infinity when none) */
    nextPressMs?: number;
    /** the press's OTHER effect auras — each has a life of its own, and a
     * row of one of them says nothing of this one, whatever its name
     * (codex 85-tk-L5-T308-1b #1: Feral Frenzy's bleed 274838 ticking
     * past the caster's own 1 s 274837, both named "Feral Frenzy") */
    otherAuraIds?: ReadonlySet<string>;
    /** the life's start: its own REFRESH / DOSE rows from here on renew the
     * deadline (codex 85-tk-L5-T308-1h #2); unset, only rows past `capMs` */
    lifeStartMs?: number;
    /** the log line `untilMs` stands for (the next life's APPLIED row): a
     * row in that millisecond is this life's only when logged before it
     * (codex 80-PIPE-259: a hit of the new life in its APPLIED's own
     * millisecond read as the old one up) */
    untilLine?: number;
  } = {},
): number | undefined {
  const nextPressMs = opts.nextPressMs ?? Infinity;
  const pastUntil = (r: {
    logLine: { timestamp: number; lineIndex?: number };
  }) =>
    r.logLine.timestamp > untilMs ||
    (opts.untilLine !== undefined &&
      r.logLine.timestamp === untilMs &&
      (r.logLine.lineIndex ?? -1) >= opts.untilLine);
  const fromMs = capMs + AURA_SURELY_UP_PAST_MS;
  if (!(untilMs > fromMs)) return undefined;
  // a re-broadcast REMOVED + APPLIED pair is one aura, not a lost end
  // (`dropAuraRebroadcasts`, as the interval builder reads it)
  const own = dropAuraRebroadcasts(
    (holder.auraEvents ?? []).filter(
      (a) => a.spellId === auraId && a.srcUnitId === caster.id,
    ),
  );
  // …before `untilMs`: an APPLIED at it is the next life that bounds this
  // one, not a lost end of it (codex 85-tk-L5-T308-1i #1, 63d890de r5: an
  // Ignite tick at 69.3 s, past its 67.3 s, read off by the 71.0 s
  // application that ends the window)
  const rows = own.filter(
    (a) => a.logLine.timestamp > capMs && a.logLine.timestamp < untilMs,
  );
  // a lost end: applied again with nothing closing the life before it —
  // unless it is the aura re-sent, as the interval builder reads one
  // (`resentAuraApplications`; codex 85-tk-L5-T308-1d #3)
  const resent = resentAuraApplications(caster, own, auraId, holder);
  if (
    rows.some(
      (a) => a.logLine.event === LogEvent.SPELL_AURA_APPLIED && !resent.has(a),
    )
  )
    return undefined;
  // the deadline runs with the life's own refreshes: a REFRESH / DOSE inside
  // the life's current length renews it from there (the builder's cap) and
  // proves nothing past it; one logged more than the slack past that
  // deadline is the aura up after it was due off — the evidence (codex
  // 85-tk-L5-T308-1 #4: a refresh 5 s past an 8 s Doom Winds; 1h #2:
  // a52e5d1d r1's Ignite, refreshed to 185.3 s, its 9 s due off at 194.3 s,
  // had read up to the round's end off its own routine refreshes)
  const renewing = (ev: string) =>
    ev === LogEvent.SPELL_AURA_REFRESH ||
    ev === LogEvent.SPELL_AURA_APPLIED_DOSE ||
    ev === LogEvent.SPELL_AURA_REMOVED_DOSE;
  const lifeStartMs = opts.lifeStartMs ?? capMs;
  /** [row ms, deadline from that row on] */
  const deadlines: [number, number][] = [];
  let deadline = capMs;
  let surely = false;
  /** the life's last row of its own (REFRESH / DOSE) up to `untilMs` */
  let lastOwnMs = -Infinity;
  for (const a of own) {
    const t = a.logLine.timestamp;
    // …a re-statement of the life (`resent`) is the aura up at its row and
    // renews nothing: the builder keeps its cap where it was (T193)
    const restated =
      a.logLine.event === LogEvent.SPELL_AURA_APPLIED && resent.has(a);
    if (t < lifeStartMs || pastUntil(a)) continue;
    if (!renewing(a.logLine.event) && !restated) continue;
    lastOwnMs = t;
    if (t > deadline + AURA_SURELY_UP_PAST_MS) surely = true;
    if (restated) continue;
    const d = officialDurationS(auraId, caster as never, t);
    if (d !== null && t + d * 1000 > deadline) {
      deadline = t + d * 1000;
      deadlines.push([t, deadline]);
    }
  }
  const deadlineAt = (t: number): number => {
    let at = capMs;
    for (const [r, dl] of deadlines) if (r <= t) at = dl;
    return at;
  };
  const names = new Set([
    getEnglishSpellName(auraId, ""),
    getEnglishSpellName(castSpellId, ""),
  ]);
  names.delete("");
  const rowsUntilMs = Math.min(
    untilMs + 1,
    nextPressMs - AURA_SURELY_UP_NEXT_PRESS_LEAD_MS,
  );
  // the caster's own rows of it: each is the aura up at its instant
  let lastRowMs = -Infinity;
  for (const r of [...(caster.damageOut ?? []), ...(caster.healOut ?? [])]) {
    if (r.srcUnitId !== caster.id) continue;
    if (holder.id !== caster.id && r.destUnitId !== holder.id) continue;
    const t = r.logLine.timestamp;
    if (t < lifeStartMs || t >= rowsUntilMs || pastUntil(r)) continue;
    const { attackSpellId, attackSpellName } = r as {
      attackSpellId?: string;
      attackSpellName?: string;
    };
    const ofIt = attackSpellId
      ? !opts.otherAuraIds?.has(attackSpellId) &&
        names.has(getEnglishSpellName(attackSpellId, attackSpellName ?? ""))
      : r.logLine.event !== LogEvent.SPELL_ABSORBED &&
        !(r.spellId && opts.otherAuraIds?.has(r.spellId)) &&
        names.has(getEnglishSpellName(r.spellId, r.spellName ?? ""));
    if (!ofIt) continue;
    if (t > lastRowMs) lastRowMs = t;
    if (t > deadlineAt(t) + AURA_SURELY_UP_PAST_MS) surely = true;
  }
  // ruling (B) (coordinator 2026-11-27, codex 85-tk-L5-T308-1h #1): a life
  // shown up past its deadline ends at its LAST evidence — its last row of
  // it, or the official length its last REFRESH / DOSE renewed it for (the
  // interval builder's own reading of any unclosed life) — never past what
  // the log shows, nor `untilMs` (7abf7067 r6: The Hunt's DoT ticked to
  // 74.6 s and the span had run on to the 94.7 s death)
  return surely
    ? Math.min(untilMs, Math.max(deadline, lastOwnMs, lastRowMs))
    : undefined;
}

/** T308: `auraSurelyUpEndMs` as a yes / no — the log shows the aura up past
 * its deadline */
export function auraSurelyUpPastMs(
  ...args: Parameters<typeof auraSurelyUpEndMs>
): boolean {
  return auraSurelyUpEndMs(...args) !== undefined;
}

/**
 * T308: where a life shown still up runs to — `untilMs` (the round's end or
 * the caster's next press), cut at its holder's first death after the
 * life's start `startMs`: an aura does not outlive the unit it sits on
 * (codex 85-tk-L5-T308-1b #4: a Breath of Sindragosa ran on to the round's
 * end past its caster's death). A death before the official end leaves
 * nothing past it (1c #4).
 */
export function auraSurelyUpUntilMs(
  holder: Partial<Pick<ICombatUnit, "deathRecords">>,
  startMs: number,
  untilMs: number,
): number {
  let end = untilMs;
  for (const d of holder.deathRecords ?? []) {
    const t = d.timestamp;
    if (t > startMs && t < end) end = t;
  }
  return end;
}

/**
 * T308: the round bounds the aura-evidenced offensive readers are asked over
 * (the `[friendly offensive CD active]` tag, `hasOffensiveSpellActive`):
 * with the round's players and bracket, so an aura the log shows still up
 * runs on as the timeline runs it (codex 85-tk-L5-T308-1b #6). One builder
 * for the timeline (setup.ts) and the scans that re-ask its tag (scan5
 * t153 / friendlyOffensiveTag — 1f #4, 1g #3).
 */
export function offensiveReadBounds(
  startTime: number,
  endTime: number,
  players: readonly ICombatUnit[],
  bracket: string | undefined,
): {
  startTime: number;
  endTime: number;
  units: Record<string, ICombatUnit>;
  startInfo: { bracket: string | undefined };
} {
  return {
    startTime,
    endTime,
    units: Object.fromEntries(players.map((u) => [u.id, u])),
    startInfo: { bracket },
  };
}
