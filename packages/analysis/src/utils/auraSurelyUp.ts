import type { ICombatUnit } from "@gladlog/parser-compat";
import { LogEvent } from "@gladlog/parser-compat";

import {
  castsOfEffectAura,
  castsOfTalentEffectAura,
  effectSpanIdsOfCast,
} from "../data/castEffectAuras";
import { getEnglishSpellName } from "../data/spellEffectData";
import {
  appliedRestatesRun,
  buildAuraIntervals,
  officialDurationS,
} from "./auraIntervals";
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
  caster: Partial<Pick<ICombatUnit, "id" | "spec" | "info" | "spellCastEvents">>,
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
  const onUnit = holder?.id === undefined ? undefined : { onUnitId: holder.id };
  let lastSeenMs: number | undefined;
  for (const a of rows) {
    const ev = a.logLine.event;
    const t = a.logLine.timestamp;
    if (ev === LogEvent.SPELL_AURA_APPLIED) {
      if (lastSeenMs !== undefined) {
        const d = officialDurationS(auraId, caster as never, lastSeenMs, onUnit);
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

/** T341: what the interval builder says of a run the log never closed, in
 * absolute ms — the reader's whole knowledge of the run's rows
 * (`auraRunCapOf`). */
export interface IAuraRunCap {
  /** the rows the builder anchored the run's cap on in turn
   * (`IAuraInterval.anchorsS`: its opening row, each REFRESH / DOSE), each
   * with the official-length cap counted from it */
  anchors: ReadonlyArray<{ atMs: number; capMs: number }>;
  /** with the source's ticks carrying the run past its cap (pipeline T193,
   * `capToS` set): where the builder ended it */
  carriedToMs?: number;
  /** the run's last falling stack (`IAuraInterval.doseLostS`): the aura up
   * at that row, no fresh length */
  doseLostMs?: number;
}

/**
 * T341: the cap history of a run `buildAuraIntervals` left unclosed, read
 * off the interval itself — undefined for a closed run or an aura of no
 * official length. `startTime` is the bounds the builder was asked over.
 * Each cap is the builder's own (`anchorCapsS`): one pricing, the holder's
 * rows and a refreshed copy's share included (codex 80-WSL-BWB-1 #4 — a
 * re-pricing here without them read Treant's Melt Armor capped 12 s before
 * the run the builder carried).
 */
export function auraRunCapOf(
  iv: {
    toS: number;
    inferredEnd: boolean;
    anchorsS?: readonly number[];
    anchorCapsS?: readonly number[];
    capToS?: number;
    seenToS?: number;
    doseLostS?: number;
  },
  startTime: number,
): IAuraRunCap | undefined {
  if (!iv.inferredEnd || !iv.anchorsS?.length) return undefined;
  const caps = iv.anchorCapsS;
  if (caps?.length !== iv.anchorsS.length) return undefined;
  const ms = (s: number) => Math.round(startTime + s * 1000);
  const anchors = iv.anchorsS.map((s, i) => ({
    atMs: ms(s),
    capMs: ms(caps[i]!),
  }));
  return {
    anchors,
    ...(iv.capToS === undefined
      ? {}
      : // what the log showed of the run past its cap — not a renewed cap
        // the builder worked out from a silent press (`seenToS`; codex
        // 85-tk-L13-T540-1 #2: a predicted 125.4 s read as "seen up" 16.9 s
        // after the last tick)
        { carriedToMs: Math.round(startTime + (iv.seenToS ?? iv.toS) * 1000) }),
    ...(iv.doseLostS === undefined
      ? {}
      : { doseLostMs: Math.round(startTime + iv.doseLostS * 1000) }),
  };
}

/** the holder as its own aura's caster, beside the round's units — one map
 * per holder and units record, so the builder's cache holds */
const selfCastersCache = new WeakMap<
  ICombatUnit,
  { units: object | undefined; map: ReadonlyMap<string, ICombatUnit> }
>();
function selfCastersOf(
  holder: ICombatUnit,
  units: Record<string, ICombatUnit> | undefined,
): ReadonlyMap<string, ICombatUnit> {
  const hit = selfCastersCache.get(holder);
  if (hit && hit.units === units) return hit.map;
  const map = new Map(Object.values(units ?? {}).map((u) => [u.id, u]));
  map.set(holder.id, holder);
  selfCastersCache.set(holder, { units, map });
  return map;
}

/**
 * T341: the builder's run of `auraId` from `casterId` on `holder` that
 * holds the instant `atMs` (a life's application) — `buildAuraIntervals`
 * over `bounds`, its units pricing the length — as `auraRunCapOf` reads it.
 * For a reader that holds no interval of its own (scan5/t308); the
 * producers pass the interval they already read.
 */
export function auraRunCapAt(
  holder: ICombatUnit,
  bounds: {
    startTime: number;
    endTime: number;
    units?: Record<string, ICombatUnit>;
  },
  casterId: string,
  auraId: string,
  atMs: number,
): IAuraRunCap | undefined {
  const at = (atMs - bounds.startTime) / 1000;
  // a self-buff's caster is the holder, whatever `bounds.units` carries: the
  // builder prices the run with its casts (codex 85-tk-L2-T341-2 #1: Avatar
  // and Thunder Blast's Capacitance read 30 s without `units`, 34 s with)
  const iv = buildAuraIntervals(
    holder,
    bounds,
    holder.id === casterId && bounds.units?.[casterId] === undefined
      ? selfCastersOf(holder, bounds.units)
      : undefined,
  )
    .filter(
      (o) =>
        o.spellId === auraId &&
        o.srcUnitId === casterId &&
        o.fromS <= at + 0.001 &&
        at <= o.toS + 0.001,
    )
    .pop();
  if (!iv) return undefined;
  return auraRunCapOf(iv, bounds.startTime);
}

/**
 * T308 (user 2026-11-27): does the log show `auraId` (the caster's, on
 * `holder`) still up more than `AURA_SURELY_UP_PAST_MS` past `capMs` — the
 * official end of a life with no REMOVED — and before `untilMs` (the round's
 * end, or the caster's next press `nextPressMs`)? Positive evidence only.
 *
 * Pipeline T341 (B267, codex 80-WSL-BW57-9 #4): the run is the interval
 * builder's (`run`, `auraRunCapOf`) — its pairing, its anchors and its
 * caps; this reader walks none of the aura's own rows. The deadline runs
 * with the run's anchors from the life's start: one inside the life's
 * current length renews it from there and proves nothing past it; one
 * logged more than the slack past that deadline is the aura up after it
 * was due off — the evidence (a REFRESH by the next press says the aura
 * was still up for it to refresh — an ended one is APPLIED; codex
 * 85-tk-L5-T308-1 #4: a refresh 5 s past an 8 s Doom Winds; 1h #2:
 * a52e5d1d r1's Ignite, refreshed to 185.3 s, its 9 s due off at 194.3 s,
 * read up to the round's end off its own routine refreshes). A falling
 * stack is no anchor: it renews nothing (Reaper's Mark stacked at 12 s, a
 * stack lost at 26 s, had read up to 38 s) — it is the aura up at its row
 * (`run.doseLostMs`). The end the source's ticks carried the run to
 * (`run.carriedToMs`) is evidence as well, outside the next press's lead.
 * Then:
 * - the caster's own damage / heal rows under the aura's or the press's
 *   English name, past the deadline, before
 *   `nextPressMs − AURA_SURELY_UP_NEXT_PRESS_LEAD_MS` (codex
 *   85-tk-L5-T308-1 #1), and ON the holder when the holder is not the
 *   caster — a target's debuff is read off its own hits, not another copy's
 *   (#2: Temporal Wound on a pet); an absorbed melee swing names the
 *   victim's shield, not an ability of the attacker, and is no row of it (#8).
 * A new run the builder opened is the caller's bound: `untilMs` never runs
 * past the next run of the aura from this source. Shared with scan5/t308
 * `burstAuraPastSpan`.
 */
export function auraSurelyUpEndMs(
  caster: Pick<ICombatUnit, "id" | "damageOut" | "healOut">,
  holder: Pick<ICombatUnit, "id">,
  auraId: string,
  castSpellId: string,
  capMs: number,
  untilMs: number,
  opts: {
    /** the builder's run this life is (`auraRunCapOf`); undefined when the
     * builder closed it or knows no length for it — then only rows past
     * `capMs` */
    run: IAuraRunCap | undefined;
    /** the caster's next press of the spell (Infinity when none) */
    nextPressMs?: number;
    /** the press's OTHER effect auras — each has a life of its own, and a
     * row of one of them says nothing of this one, whatever its name
     * (codex 85-tk-L5-T308-1b #1: Feral Frenzy's bleed 274838 ticking
     * past the caster's own 1 s 274837, both named "Feral Frenzy") */
    otherAuraIds?: ReadonlySet<string>;
    /** the life's start: the run's anchors and the caster's rows from here
     * on are this life's (codex 85-tk-L5-T308-1h #2); unset, only those
     * past `capMs` */
    lifeStartMs?: number;
    /** the log line `untilMs` stands for (the next life's APPLIED row): a
     * row in that millisecond is this life's only when logged before it
     * (codex 80-PIPE-259: a hit of the new life in its APPLIED's own
     * millisecond read as the old one up) */
    untilLine?: number;
  },
): number | undefined {
  const nextPressMs = opts.nextPressMs ?? Infinity;
  const pastUntil = (r: {
    logLine: { timestamp: number; lineIndex?: number };
  }) =>
    r.logLine.timestamp > untilMs ||
    (opts.untilLine !== undefined &&
      r.logLine.timestamp === untilMs &&
      (r.logLine.lineIndex ?? -1) >= opts.untilLine);
  if (!(untilMs > capMs + AURA_SURELY_UP_PAST_MS)) return undefined;
  const lifeStartMs = opts.lifeStartMs ?? capMs;
  /** an instant of the builder's run inside this life: from its start, by
   * `untilMs` — an anchor in that millisecond only with no line to split it
   * (the builder keeps none) */
  const inLife = (t: number) =>
    t >= lifeStartMs &&
    (t < untilMs || (t === untilMs && opts.untilLine === undefined));
  /** [anchor ms, deadline from that anchor on] */
  const deadlines: [number, number][] = [];
  let deadline = capMs;
  let surely = false;
  /** the run's last instant shown up by `untilMs` */
  let lastRunMs = -Infinity;
  const deadlineAt = (t: number): number => {
    let at = capMs;
    for (const [r, dl] of deadlines) if (r <= t) at = dl;
    return at;
  };
  for (const a of opts.run?.anchors ?? []) {
    if (!inLife(a.atMs)) continue;
    lastRunMs = a.atMs;
    if (a.atMs > deadline + AURA_SURELY_UP_PAST_MS) surely = true;
    if (a.capMs > deadline) {
      deadline = a.capMs;
      deadlines.push([a.atMs, deadline]);
    }
  }
  const rowsUntilMs = Math.min(
    untilMs + 1,
    nextPressMs - AURA_SURELY_UP_NEXT_PRESS_LEAD_MS,
  );
  // the end the source's ticks carried the run to is a tick row: inside the
  // next press's lead it can be that press's own (codex 85-tk-L2-T341-1 #4);
  // a falling stack is a row of the aura itself, read like an anchor (#6)
  for (const [t, lead] of [
    [opts.run?.carriedToMs, true],
    [opts.run?.doseLostMs, false],
  ] as const) {
    if (t === undefined || !inLife(t) || (lead && t >= rowsUntilMs)) continue;
    if (t > lastRunMs) lastRunMs = t;
    if (t > deadlineAt(t) + AURA_SURELY_UP_PAST_MS) surely = true;
  }
  const names = new Set([
    getEnglishSpellName(auraId, ""),
    getEnglishSpellName(castSpellId, ""),
  ]);
  names.delete("");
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
  // it, or the length the run's last anchor renewed it for (the interval
  // builder's own reading of any unclosed life) — never past what the log
  // shows, nor `untilMs` (7abf7067 r6: The Hunt's DoT ticked to 74.6 s and
  // the span had run on to the 94.7 s death)
  return surely
    ? Math.min(untilMs, Math.max(deadline, lastRunMs, lastRowMs))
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
