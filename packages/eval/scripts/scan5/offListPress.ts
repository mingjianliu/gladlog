/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, spellCastEvents, auraEvents) */
/**
 * scan5/offListPress.ts — GH #176: the numbers a `[PRESS]` line prints,
 * against the log rows (user ruling 2026-11-02: every talent's effect on the
 * cooldown and the duration worked out before the line is printed).
 *
 * Check `offListPressLine`, kinds:
 *  - `hitNobodyButReached`: the line ends `(hit nobody)` (T625, ruling R177)
 *    and the press it stands on reached a unit (`areaControlPressHitNobody`,
 *    the producer's predicate, says no); the line is read without the tail;
 *  - `noPress`: no SPELL_CAST_SUCCESS of the named spell by that unit in the
 *    line's second (a button whose press logs only its aura —
 *    `NO_CAST_LOG_PRESS_IDS`, fact11 D42 — the ledger's aura-read press);
 *  - `backBeforeNextPress`: `back m:ss`, and the unit pressed the spell again
 *    more than `BACK_SLACK_MS` before it (the printed cooldown is too long —
 *    a reduction or reset the model does not read); a free press (the text's
 *    own `free press` on that press's line, or a Time Spiral one —
 *    `timeSpiralFreePressMs`) needs no readiness and is not that next
 *    press, and a Stasis replay (`isStasisReplayCast`) or a row echoing a
 *    Time Spiral free press (`timeSpiralEchoMs`) is no press at all; a
 *    hold never released (`unreleasedHoldMs`) owns no line but still
 *    counts as a next press (the empower could not start on cooldown);
 *  - `lastsBeyond`: `lasts Ns`, and the APPLIED row the line read N from
 *    (`pressDuration` — the cast's target's first, the line's own predicate)
 *    lived to its REMOVED more than `LASTS_SLACK_S` past N (the printed
 *    duration is too short: an aura cannot outlive its duration); a floor
 *    (`lasts 10s+`, `pressDuration`'s `floor` — Timewalker) is not held to
 *    it;
 *    …unless the log went silent across the printed end and the REMOVED
 *    sits in the burst that ended the silence (`stallAcross`, out of the
 *    total as `lastsLogStall`: GH #179, 5b724629 r5 Explosive Shot — no row
 *    from anyone for 2.6 s over its 4 s end, the REMOVED 0.2 s into the
 *    383-row burst after it); the end the log shows is the flush, not the
 *    aura's;
 *  - a next press after the round's end (`roundEndMs`, the producer's) is
 *    no next press: a Solo Shuffle round's rows run into the next round's
 *    preparation, where Arena Preparation resets every cooldown (GH #179,
 *    c5b55e06 r1 Camouflage, 7b07c1de r1 Dream Breath);
 *  - `lastsOvershoot` (out of the total — a diagnostic): `lasts Ns`, and that
 *    row's aura was REMOVED (not broken, not dispelled) before half of N
 *    and more than `LASTS_SLACK_S` short of it. An aura may end early — a
 *    consumed buff, a cancel — so this is no violation on its own; it ranks
 *    the spells whose printed length the log never comes near (a toy's
 *    3,600 s, a channel read for a HoT), GH #179 batch 3d's overshoot gate.
 *    A REMOVED past the round's end of play (`roundEndMs`) is no reading.
 *  - `pressLastsCutShort` (T141, round-14 D21): `lasts Ns`, a single aura
 *    (no series), and the log shows that row's aura taken off its holder
 *    before N − `LASTS_SLACK_S`, inside the round's play, by a row that
 *    names the cause: kind `broken` (SPELL_AURA_BROKEN / BROKEN_SPELL of
 *    it), `dispelled` / `stolen` (a SPELL_DISPEL / SPELL_STOLEN naming it
 *    within 50 ms of its REMOVED). a036aff5 r1: Camouflage `lasts 60s`,
 *    broken by a Consume Magic 2.1 s later. Checked = the `lasts` lines
 *    with a single aura read.
 * Pipeline T483, a line tagged `[pressed while unseen]`:
 *  - `unseenNoHiddenPress`: no hidden press of the named spell by that unit
 *    in the line's second (`hiddenPressMs`, the product's reading — shared
 *    on purpose: the tag claims exactly that reading);
 *  - `unseenButLogged`: a logged press row of that button's name by the unit
 *    within `UNSEEN_PRESS_ROW_NEAR_MS` of the hidden press (raw rows).
 *  - `unseenStatesNumbers`: it prints `lasts` or `back` (both would count
 *    from an instant the log does not have).
 * Check `unseenPressLine`, kind `noLine`: an unseen press of an id the line
 * prints (`extractOffListPresses`) with no tagged line and no other line
 * stating the press.
 * Truth is the log's rows; the parse of the line is the only shared part.
 */
import { BUFF_FADE_EARLY_TOLERANCE_S } from "@gladlog/analysis/src/context/timelineHelpers";
import { OFF_LIST_PRESS_HIT_NOBODY_TAG } from "@gladlog/analysis/src/context/timelineSections/offListPress";
import { NO_CAST_LOG_PRESS_IDS } from "@gladlog/analysis/src/data/auraActivation";
import { SHARED_CHARGE_CATEGORY } from "@gladlog/analysis/src/data/sharedChargeGenerated";
import { effectiveCooldownSeconds } from "@gladlog/analysis/src/data/spellEffectData";
import {
  timeSpiralEchoMs,
  timeSpiralFreePressMs,
  timeSpiralPressInstantMs,
} from "@gladlog/analysis/src/data/talentScriptedCooldowns";
import { restatedRemovalReading } from "@gladlog/analysis/src/utils/auraRebroadcast";
import { isStasisReplayCast } from "@gladlog/analysis/src/utils/combatStates";
import {
  auraOnlyActivationSeconds,
  canonicalSpellId,
  unreleasedHoldMs,
} from "@gladlog/analysis/src/utils/cooldowns";
import {
  ENEMY_DEF_UNSEEN_PRESS_TAG,
  SAVE_CAST_AURA_PAIR_S,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  hiddenPressCandidates,
  hiddenPressMs,
} from "@gladlog/analysis/src/utils/hiddenPress";
import {
  areaControlPressHitNobody,
  auraCutCause,
  extractOffListPresses,
  lineStatesPress,
  PRESS_LINE_NEAR_S,
  pressButtonId,
  pressDuration,
  pressEffectCutShort,
  UNSEEN_PRESS_ROW_NEAR_MS,
} from "@gladlog/analysis/src/utils/offListPress";
import { withoutChannelCutByImmunityTag } from "@gladlog/analysis/src/utils/pressCutByImmunity";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import {
  APPLIED,
  ev,
  fmtS,
  type IRoundCtx,
  nameOf,
  REFRESH,
  REMOVED,
  secOf,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "offListPressLine",
  "pressLastsCutShort",
  "unseenPressLine",
] as const;
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  "offListPressLine|lastsOvershoot",
  "offListPressLine|lastsLogStall",
  "pressLastsCutShort|several holders | dispelled",
  "pressLastsCutShort|several holders | broken",
  "pressLastsCutShort|several holders | stolen",
  "pressLastsCutShort|no cause row | self | own action",
  "pressLastsCutShort|no cause row | self | other",
  "pressLastsCutShort|no cause row | ally | own action",
  "pressLastsCutShort|no cause row | ally | other",
  "pressLastsCutShort|no cause row | enemy | own action",
  "pressLastsCutShort|no cause row | enemy | other",
]);

/** the detail suffix is absent on a press whose cooldown is not priced
 * (T244: an Eminence holder's Transcendence: Transfer prints the press
 * alone) — the line is still a press to find in the log */
const PRESS_LINE =
  /^\s*(\d+:\d\d)\s+(\[YOU\] )?\[PRESS\]\s+(?:(\d+)\([^)]*\) \([^)]*\): )?(.+?)(?: \(([^()]*)\))?\s*$/;
/** the back time may sit this far before the next press: a floored row */
const BACK_SLACK_MS = 2000;
/** an aura's logged life this far past the printed length is beyond it */
const LASTS_SLACK_S = 0.65;
/** the presser's own cast this close to an early REMOVED ended the effect
 * (T141's `own action` split) */
const OWN_ACTION_MS = 100;
/** a silence of the whole log this long is a stall (6 players and their
 * pets write rows every few hundred ms) */
const STALL_MS = 1000;
/** the REMOVED this close after a stall's end is in the burst that flushed it */
const STALL_BURST_MS = 500;

const rowTimesCache = new WeakMap<object, number[]>();
/** every row time of the round's units, ascending (the log's own clock):
 * every row list a unit carries — every array on it, not a hand list: a
 * swing's miss, an absorb or a heal-absorb row is not mirrored into
 * `actionIn` / `actionOut`, and a list left out reads as silence (codex
 * reviews) */
function rowTimes(ctx: IRoundCtx): number[] {
  const key = ctx.units as object;
  const hit = rowTimesCache.get(key);
  if (hit) return hit;
  const out: number[] = [];
  for (const u of ctx.units as any[])
    for (const list of Object.values(u))
      if (Array.isArray(list))
        for (const r of list as any[]) {
          const t = r && typeof r === "object" ? tsOf(r) : undefined;
          if (typeof t === "number") out.push(t);
        }
  out.sort((a, b) => a - b);
  rowTimesCache.set(key, out);
  return out;
}
/** a silence of the log (≥ `STALL_MS`, no row from anyone) that began at or
 * before `endMs` and ended after it, with `removedMs` in the burst that
 * ended it: the REMOVED's time is the flush, the aura's own end unseen */
function stallAcross(
  ctx: IRoundCtx,
  endMs: number,
  removedMs: number,
): { fromMs: number; toMs: number } | undefined {
  const ts = rowTimes(ctx);
  for (let i = 1; i < ts.length; i++) {
    const p = ts[i - 1]!;
    const q = ts[i]!;
    if (q <= endMs) continue;
    if (p > endMs) return undefined;
    if (q - p >= STALL_MS && removedMs >= q && removedMs - q <= STALL_BURST_MS)
      return { fromMs: p, toMs: q };
  }
  return undefined;
}

/** fact11 D42: a button whose press logs only its own aura
 * (`NO_CAST_LOG_PRESS_IDS` — Rain from Above, DB2 NO_CAST_LOG): the
 * ledger's own reading of those presses (`auraOnlyActivationSeconds`), as
 * press rows of the button */
function auraOnlyPressRows(unit: any, name: string, ctx: IRoundCtx): any[] {
  return [...NO_CAST_LOG_PRESS_IDS]
    .filter((id) => nameOf(id) === name)
    .flatMap((id) =>
      auraOnlyActivationSeconds(
        unit,
        id,
        ctx.start,
        roundEndMs(ctx.legacy as never),
      )
        .map((t) => ctx.start + t * 1000)
        // a logged press beside it is that press
        .filter(
          (ms) =>
            !successesOf(unit).some(
              (c) =>
                String(c.spellId) === id &&
                Math.abs(tsOf(c) - ms) <= SAVE_CAST_AURA_PAIR_S * 1000,
            ),
        )
        .map((ms) => ({
          spellId: id,
          spellName: name,
          logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
        })),
    );
}

/** T483: the presses a `[PRESS] … [pressed while unseen]` line may stand
 * for — the product's hidden presses (`hiddenPressMs`) of the ids named
 * `name`, as press rows at the batch that showed the aura again */
function unseenPressRows(unit: any, name: string, ctx: IRoundCtx): any[] {
  return [...hiddenPressCandidates(unit, (id) => nameOf(id) === name)].flatMap(
    (id) =>
      hiddenPressMs(unit, id, ctx.start, roundEndMs(ctx.legacy as never)).map(
        (ms) => ({
          spellId: id,
          spellName: name,
          logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
        }),
      ),
  );
}

const UNSEEN_SUFFIX = ` ${ENEMY_DEF_UNSEEN_PRESS_TAG}`;
/** T625: the tail of an enemy area control that reached no one */
export const HIT_NOBODY_SUFFIX = ` ${OFF_LIST_PRESS_HIT_NOBODY_TAG}`;
/** a `[PRESS]` line read without the tags that follow the fields'
 * parenthesis — T625's `(hit nobody)` tail and T634's ` [channel cut by X at
 * m:ss]` (the producer's own shape, `withoutChannelCutByImmunityTag`; T667
 * bundle review B295-2 #1: the tag was read as part of the spell name) — so a
 * reader of `name (fields)` takes the line without them (scan5 `t35` / `t111`
 * read it so too) */
export function withoutHitNobody(line: string): string {
  const bare = line.endsWith(HIT_NOBODY_SUFFIX)
    ? line.slice(0, -HIT_NOBODY_SUFFIX.length)
    : line;
  return withoutChannelCutByImmunityTag(bare);
}

export interface IMatchedPress {
  /** the line carries `[pressed while unseen]` (T483) */
  unseen: boolean;
  /** the line ends `(hit nobody)` (T625) */
  hitNobody: boolean;
  line: string;
  m: RegExpExecArray;
  second: number;
  unit: any;
  presses: any[];
  press: any;
}

/** each `[PRESS]` line with its press row, and the presses whose own line
 * states `free press` */
export function matchPressLines(ctx: IRoundCtx): {
  matched: IMatchedPress[];
  freeRows: Set<any>;
} {
  // pass 1: each line's press (the k-th line of a second is its k-th press —
  // two presses in one second, Ace Up Your Sleeve's reset, print two lines in
  // log order). A Stasis replay is the stored press's copy, not a press
  // (`isStasisReplayCast`, the renderer's own exclusion).
  const seenInSecond = new Map<string, number>();
  const matched: IMatchedPress[] = [];
  /** the presses whose own line states `free press`: no readiness needed,
   * so not the "next press" a `back` is checked against */
  const freeRows = new Set<any>();
  for (const line of ctx.lines) {
    // the unseen tag follows the parenthesis: read the line without it
    const unseen = line.includes(UNSEEN_SUFFIX);
    // T625's `(hit nobody)` tail follows the fields' parenthesis too
    const hitNobody = line.endsWith(HIT_NOBODY_SUFFIX);
    const bare = withoutHitNobody(line);
    const m = PRESS_LINE.exec(unseen ? bare.replace(UNSEEN_SUFFIX, "") : bare);
    if (!m) continue;
    const second = secOf(m[1]!);
    const unit = m[2] ? ctx.owner : ctx.unitOfPid(m[3]!);
    const name = m[4]!;
    const named = unit
      ? (unseen
          ? unseenPressRows(unit, name, ctx)
          : [...successesOf(unit), ...auraOnlyPressRows(unit, name, ctx)]
        )
          .filter(
            (c) =>
              nameOf(c.spellId, c.spellName) === name &&
              // priced under its button, as the renderer prices it
              // (`pressButtonId`: Heroic Leap's 52174 is the 6544 button —
              // bundle C review 80-WSL-BWC-1 #2)
              (effectiveCooldownSeconds(pressButtonId(String(c.spellId))) ??
                0) > 0 &&
              !isStasisReplayCast(
                unit,
                String(c.spellId),
                tsOf(c),
                c.logLine?.lineIndex,
              ),
          )
          .sort((a, b) => tsOf(a) - tsOf(b))
      : [];
    // a row echoing a Time Spiral free press is no press either
    // (`timeSpiralEchoMs`, the renderer's own exclusion)
    const presses = named.filter(
      (c) =>
        !timeSpiralEchoMs(
          unit,
          // asked under the button the table keys, as the renderer asks it
          // (`canonicalSpellId`, codex 85-tk-L7-T375-1 #11)
          canonicalSpellId(String(c.spellId)),
          named.filter((o) => o.spellId === c.spellId).map(tsOf),
        ).includes(tsOf(c)),
    );
    const ordKey = `${m[2] ? "you" : m[3]}|${name}|${second}|${unseen}`;
    const k = seenInSecond.get(ordKey) ?? 0;
    seenInSecond.set(ordKey, k + 1);
    // a hold never released prints no line (`unreleasedHoldMs`, the
    // renderer's own exclusion; GH #183: a cut Fire Breath at 0:35.4 took
    // the 0:35.99 press's line) — but it stays a next press below: the
    // empower could not start unless the spell was ready
    // a Time Spiral free press logged at its landing is stated at its press
    // (`timeSpiralPressInstantMs`, the renderer's own instant; pipeline
    // T510)
    const pressAtOf = (c: any): number =>
      timeSpiralPressInstantMs(
        unit,
        canonicalSpellId(String(c.spellId)),
        named
          .filter(
            (o) =>
              canonicalSpellId(String(o.spellId)) ===
              canonicalSpellId(String(c.spellId)),
          )
          .map(tsOf),
        tsOf(c),
      ) ?? tsOf(c);
    const press = presses.filter(
      (c) =>
        Math.floor((pressAtOf(c) - ctx.start) / 1000) === second &&
        !unreleasedHoldMs(unit, String(c.spellId), [tsOf(c)]).length,
    )[k];
    if (press && /\bfree press\b/.test(m[5] ?? "")) freeRows.add(press);
    matched.push({ unseen, hitNobody, line, m, second, unit, presses, press });
  }
  return { matched, freeRows };
}

/** A `[PRESS]` line's `back m:ss` and the unit's next press of the button
 * (or of a mate on its DB2 charge pool), when that press comes more than
 * `BACK_SLACK_MS` before the printed return. */
export interface IBackBeforeNext {
  line: string;
  unit: any;
  press: any;
  name: string;
  back: string;
  atMs: number;
  nextMs: number;
}

function backBeforeNext(
  ctx: IRoundCtx,
  { line, m, unit, presses, press }: IMatchedPress,
  freeRows: Set<any>,
): IBackBeforeNext | undefined {
  if (!unit || !press) return undefined;
  const at = tsOf(press);
  const back = /back (\d+:\d\d)/.exec(m[5] ?? "")?.[1];
  if (!back) return undefined;
  const backMs = ctx.start + secOf(back) * 1000;
  // the row itself, not its time: another player's free press in the
  // same millisecond frees nothing of this one's (codex review round 2)
  // …or a press of a button on the same DB2 charge pool
  // (`sharesChargePool`: Holy Bulwark / Sacred Weapon — fact10 D7, a
  // Sacred Weapon `back 2:41` with Holy Bulwark pressed at 2:35)
  // — the DB2 ChargeCategory itself, also when `canonicalSpellId` reads
  // the two as one cooldown (Sacred Weapon 432472 is Holy Bulwark
  // 432459's, so `sharesChargePool` says no); a follow-up button with a
  // pool of its own (Voidblade → Pierce the Veil) is no mate
  // keyed by the button, as the press is priced (`pressButtonId`; review
  // 85-tk-L7-T375-bwc-1 minor: an alias id is on no charge pool of its own)
  const pool = SHARED_CHARGE_CATEGORY[pressButtonId(String(press.spellId))];
  const mates = successesOf(unit).filter(
    (c) =>
      String(c.spellId) !== String(press.spellId) &&
      pool !== undefined &&
      SHARED_CHARGE_CATEGORY[pressButtonId(String(c.spellId))] === pool &&
      !isStasisReplayCast(
        unit,
        String(c.spellId),
        tsOf(c),
        c.logLine?.lineIndex,
      ),
  );
  const next = [...presses, ...mates]
    .filter(
      (r) =>
        tsOf(r) > at + 50 &&
        // the round's end as the producer reads it (`buildMatchContext` →
        // `roundEndMs`): a Solo Shuffle round's first death, any other
        // bracket's log end. One end for every kind (T204): the end of play
        // (`ctx.roundEndAt`, a 3v3's first friendly death) bounded the next
        // press while the lives ran to the log's end, so a 3v3 press after
        // that death — a real press, nothing resets a cooldown there — was
        // no next press.
        tsOf(r) <= roundEndMs(ctx.legacy as never) &&
        !freeRows.has(r) &&
        // asked under the button, as the ledger asks it
        !timeSpiralFreePressMs(unit, canonicalSpellId(String(r.spellId)), [
          tsOf(r),
        ]).length,
    )
    .map(tsOf)
    .sort((x, y) => x - y)[0];
  if (next === undefined || next >= backMs - BACK_SLACK_MS) return undefined;
  return { line, unit, press, name: m[4]!, back, atMs: at, nextMs: next };
}

/** every `backBeforeNextPress` of the context — the check's own reading,
 * for the split of its residue (scan5/t133) */
export function backBeforeNextPresses(ctx: IRoundCtx): IBackBeforeNext[] {
  const { matched, freeRows } = matchPressLines(ctx);
  return matched.flatMap((x) => backBeforeNext(ctx, x, freeRows) ?? []);
}

/** T483 `unseenPressLine`: every press the product reads as made while
 * unseen for an id the `[PRESS]` line prints (`extractOffListPresses`'
 * `unseen` rows — the ledger's undated presses) has its tagged line, or a
 * line of another family that states the press (`lineStatesPress`, the
 * renderer's own test). Kind `noLine`. */
function checkUnseenPressLines(ctx: IRoundCtx, matched: IMatchedPress[]): void {
  const unseen = extractOffListPresses(
    (ctx.players ?? []) as ICombatUnit[],
    ctx.legacy as never,
    roundEndMs(ctx.legacy as never),
  ).filter((p) => p.unseen);
  for (const p of unseen) {
    ctx.bump("unseenPressLine");
    const at = ctx.start + p.timeSeconds * 1000;
    if (
      matched.some(
        (x) =>
          x.unseen &&
          x.unit?.id === p.unit.id &&
          // the same button: two unseen presses of one batch are two lines
          // (codex 85-tk-L1-T483-1 #4, 8c70dc85 r3: Sprint and Roll the
          // Bones)
          x.m[4] === nameOf(p.spellId) &&
          x.press &&
          Math.abs(tsOf(x.press) - at) <= 50,
      )
    )
      continue;
    const name = nameOf(p.spellId);
    const sec = Math.floor(p.timeSeconds);
    const pid = ctx.pidOf(p.unit.name);
    const ownerPid = ctx.pidOf(ctx.owner.name);
    const stated = ctx.lines.some((l) => {
      const t = /^\s*(\d+:\d\d)\s+(.*)$/.exec(l);
      return (
        !!t &&
        Math.abs(secOf(t[1]!) - sec) <= PRESS_LINE_NEAR_S &&
        lineStatesPress(t[2]!, name, pid, ownerPid, p.cooldownSeconds)
      );
    });
    if (stated) continue;
    ctx.violate(
      "unseenPressLine",
      "noLine",
      at,
      `${ctx.roundKey}|${p.unit.id}|${p.spellId}|${sec}`,
      `${p.unit.name} ${name} pressed while unseen, shown at ${fmtS(sec)}`,
    );
  }
}

export function run(ctx: IRoundCtx): void {
  const { matched, freeRows } = matchPressLines(ctx);
  checkUnseenPressLines(ctx, matched);
  for (const one of matched) {
    const { line, m, second, unit, press } = one;
    ctx.bump("offListPressLine");
    const name = m[4]!;
    const fields = m[5] ?? "";
    const at0 = ctx.start + second * 1000;
    // T483: an unseen press's instant is the latest it can have been — the
    // line states neither a length nor a return
    if (one.unseen && /\blasts\b|\bback \d/.test(fields))
      ctx.violate(
        "offListPressLine",
        "unseenStatesNumbers",
        at0,
        `${ctx.roundKey}|${m[3] ?? "you"}|${name}|${second}`,
        `${name} at ${fmtS(second)}`,
        line,
      );
    if (!unit || !press) {
      ctx.violate(
        "offListPressLine",
        one.unseen ? "unseenNoHiddenPress" : "noPress",
        at0,
        `${ctx.roundKey}|${m[3] ?? "you"}|${name}|${second}`,
        `${name} at ${fmtS(second)}`,
        line,
      );
      continue;
    }
    // T625 (ruling R177): `(hit nobody)` re-read on the press the line
    // stands on, by the producer's predicate (`areaControlPressHitNobody`:
    // no aura of it applied or refreshed, no miss, no damage, in its window)
    if (
      one.hitNobody &&
      !areaControlPressHitNobody(
        unit,
        press,
        (ctx.players ?? []) as ICombatUnit[],
      )
    )
      ctx.violate(
        "offListPressLine",
        "hitNobodyButReached",
        at0,
        `${ctx.roundKey}|${m[3] ?? "you"}|${name}|${second}`,
        `${name} at ${fmtS(second)}: the press reached a unit`,
        line,
      );
    if (one.unseen) {
      // a press the log wrote is not one made unseen (codex
      // 85-tk-L1-T483-1 #5): raw rows, by the button's name
      if (
        successesOf(unit).some(
          (c) =>
            nameOf(c.spellId, c.spellName) === name &&
            Math.abs(tsOf(c) - tsOf(press)) <= UNSEEN_PRESS_ROW_NEAR_MS,
        )
      )
        ctx.violate(
          "offListPressLine",
          "unseenButLogged",
          at0,
          `${ctx.roundKey}|${m[3] ?? "you"}|${name}|${second}`,
          `${name} at ${fmtS(second)}: a logged press row of it within ${UNSEEN_PRESS_ROW_NEAR_MS / 1000} s`,
          line,
        );
      continue;
    }
    const at = tsOf(press);
    const early = backBeforeNext(ctx, one, freeRows);
    if (early)
      ctx.violate(
        "offListPressLine",
        "backBeforeNextPress",
        at,
        `${ctx.roundKey}|${unit.id}|${name}|${second}`,
        `${unit.name} ${name} at ${fmtS(second)}: back ${early.back}, pressed ${fmtS((early.nextMs - ctx.start) / 1000)}`,
        line,
      );
    const lasts = /lasts ([\d.]+)s/.exec(fields)?.[1];
    if (lasts) {
      // the row the line read its duration from (`pressDuration`: the
      // cast's target's first), to its REMOVED on that unit
      // the producer's own bound (`buildMatchContext`), not the scan's
      // end of play
      const playEndMs = roundEndMs(ctx.legacy as never);
      const dur = pressDuration(
        unit,
        press,
        ctx.units as ICombatUnit[],
        unit.spellCastEvents ?? [],
        playEndMs,
      );
      let life: number | undefined;
      let removedMs: number | undefined;
      let removedClean = false;
      // one aura of the effect, from its row to its REMOVED on that unit
      const endOf = (
        from: any,
      ): { removedMs: number; clean: boolean } | undefined => {
        const rows = ((dur!.unit.auraEvents ?? []) as any[]).filter(
          (r) => r.srcUnitId === from.srcUnitId && r.spellId === from.spellId,
        );
        const i = rows.indexOf(from);
        const start = tsOf(from);
        for (let j = i + 1; i >= 0 && j < rows.length; j++) {
          const r = rows[j];
          // a REMOVED the log re-states at once is no end
          // (`restatedRemovalReading`, the line's own overlap reading): a
          // later press laid on this one reads no life (pipeline T397,
          // codex 85-tk-L8-T397-1 #3: 0f780baf r1, a re-press 0.99 s later
          // read "ended after 1.0 s" against `lasts 16s`); the same aura
          // re-stated with no press around it runs on to its real end (-1b
          // #2: 0f780baf r2, a Rewind re-stated 0.94 s in and REMOVED 3.0 s
          // in against `lasts 4s`)
          if (ev(r) === REMOVED && tsOf(r) > start) {
            const reading = restatedRemovalReading(
              rows,
              j,
              (unit.spellCastEvents ?? []) as any[],
              press.spellId,
              press,
            );
            if (reading === "later-press") return undefined;
            if (reading === "same-aura") {
              j++;
              continue;
            }
          }
          if (ev(r) === REMOVED)
            return {
              removedMs: tsOf(r),
              // a REMOVED of the press's own millisecond, logged after the
              // APPLIED, may end the previous instance (a Between the Eyes
              // re-press re-merges): no overshoot reading off it
              // …and none a purge or a steal took (codex 20-179d #2: those
              // rows sit in the unit's actions, naming the aura as
              // extraSpellId)
              clean:
                tsOf(r) > start &&
                !((dur!.unit as any).actionIn ?? []).some(
                  (x: any) =>
                    (ev(x) === "SPELL_DISPEL" || ev(x) === "SPELL_STOLEN") &&
                    String(x.extraSpellId) === String(from.spellId) &&
                    Math.abs(tsOf(x) - tsOf(r)) <= 50,
                ),
            };
          if (/BROKEN|DISPEL|STOLEN/.test(String(ev(r))) && tsOf(r) >= start)
            return undefined;
          // …or a later press stacks on it (Between the Eyes: each press a
          // stack of its own length, the aura ends with the last)
          if (
            (ev(r) === APPLIED ||
              ev(r) === REFRESH ||
              ev(r) === LogEvent.SPELL_AURA_APPLIED_DOSE) &&
            tsOf(r) > start
          )
            return undefined;
        }
        return undefined;
      };
      if (dur) {
        // the row the length was read from, then the series it heads
        // (`pressDuration` followUps — the printed length covers them, so
        // the life does: codex 85-tk-G-T40-1 #5, a 12.0 s Cheetah read
        // "removed after 3.0s" against `lasts 12s`). A follow-up the log
        // shows and never closes leaves no life to read.
        let end = endOf(dur.row);
        for (const f of dur.followUps) {
          if (!end || !f.applied) break;
          end = endOf(f.applied);
        }
        if (end) {
          removedMs = end.removedMs;
          life = (end.removedMs - tsOf(dur.row)) / 1000;
          removedClean = end.clean;
        }
      }
      // a REMOVED past the round's end of play is a row of what came
      // after (a Shuffle round's rows run into the next preparation, and
      // the producer follows no series and reads no Time Stop past that
      // end): no reading of how long the effect lasted — one bound for
      // every kind that reads the life (codex 80-PIPE-54-B53: only the
      // overshoot had it, and a Cheetah held 5 s after the round read
      // "lived 17.0s" against `lasts 12s`)
      const lifeInPlay =
        life !== undefined && removedMs !== undefined && removedMs <= playEndMs;
      // a floor (`lasts 10s+`, Timewalker) holds no life to it
      const beyond =
        dur?.floor !== true &&
        lifeInPlay &&
        life! > Number(lasts) + LASTS_SLACK_S;
      // the printed end itself, as the life above measures it (from the
      // row read): the silence must open at or before it — the slack is the
      // overshoot's allowance only, never a window a silence may start in
      // (codex review)
      const stall =
        beyond && dur && removedMs !== undefined
          ? stallAcross(ctx, tsOf(dur.row) + Number(lasts) * 1000, removedMs)
          : undefined;
      if (stall)
        ctx.violate(
          "offListPressLine",
          "lastsLogStall",
          at,
          `${ctx.roundKey}|${unit.id}|${name}|${second}`,
          `${unit.name} ${name} at ${fmtS(second)}: lasts ${lasts}s printed, REMOVED after ${life!.toFixed(1)}s, ${((stall.toMs - stall.fromMs) / 1000).toFixed(1)}s log silence before it`,
          line,
        );
      else if (beyond)
        ctx.violate(
          "offListPressLine",
          "lastsBeyond",
          at,
          `${ctx.roundKey}|${unit.id}|${name}|${second}`,
          `${unit.name} ${name} at ${fmtS(second)}: lasts ${lasts}s printed, lived ${life!.toFixed(1)}s`,
          line,
        );
      if (dur && dur.floor !== true && dur.followUps.length === 0) {
        ctx.bump("pressLastsCutShort");
        // the producer's own reading (`pressEffectCutShort`: one holder,
        // a cause row, before the length) against what the line says
        const cut = pressEffectCutShort(
          dur,
          unit,
          press,
          ctx.units as ICombatUnit[],
          unit.spellCastEvents ?? [],
          playEndMs,
        );
        const said = / — (dispelled|broken|stolen|destroyed) at (\d+:\d\d)/.exec(
          fields,
        );
        const factId = `${ctx.roundKey}|${unit.id}|${name}|${second}`;
        if (cut && !said)
          ctx.violate(
            "pressLastsCutShort",
            cut.cause,
            at,
            factId,
            `${unit.name} ${name} at ${fmtS(second)}: lasts ${lasts}s printed, ${cut.cause} after ${((cut.atMs - tsOf(dur.row)) / 1000).toFixed(1)}s`,
            line,
          );
        else if (
          said &&
          (!cut ||
            said[1] !== cut.cause ||
            secOf(said[2]!) !== Math.floor((cut.atMs - ctx.start) / 1000))
        )
          ctx.violate(
            "pressLastsCutShort",
            "ending clause wrong",
            at,
            factId,
            `${unit.name} ${name} at ${fmtS(second)}: says ${said[1]} at ${said[2]}, the log ${cut ? `${cut.cause} at ${fmtS((cut.atMs - ctx.start) / 1000)}` : "names no such row"}`,
            line,
          );
        // inventory, out of the total: a copy of a several-holder effect
        // taken off one of them (ruling R57: not written)
        const one = cut ? undefined : auraCutCause(dur.unit, dur.row);
        if (
          one &&
          one.atMs <= playEndMs &&
          (one.atMs - tsOf(dur.row)) / 1000 < Number(lasts) - LASTS_SLACK_S
        )
          ctx.violate(
            "pressLastsCutShort",
            `several holders | ${one.cause}`,
            at,
            `${factId}|m`,
            `${unit.name} ${name} at ${fmtS(second)}: lasts ${lasts}s printed, ${one.cause} off one holder after ${((one.atMs - tsOf(dur.row)) / 1000).toFixed(1)}s`,
            line,
          );
      }
      // T141, the fourth way an effect ends before its printed length: a
      // plain REMOVED with no BROKEN / dispel / steal row (Camouflage
      // `lasts 60s`, gone 2.1 s later). The product's own allowance for
      // "ran its length" (`BUFF_FADE_EARLY_TOLERANCE_S`). Kind = whose aura
      // (the presser's own / an ally's / an enemy's — a debuff the press
      // put up) and whether the presser acted in the REMOVED's instant
      // (`OWN_ACTION_MS`: a stealth-type effect ending at its holder's
      // action) or something else ended it.
      if (
        dur &&
        dur.floor !== true &&
        dur.followUps.length === 0 &&
        removedClean &&
        lifeInPlay &&
        life! < Number(lasts) - BUFF_FADE_EARLY_TOLERANCE_S
      ) {
        const holder =
          dur.unit.id === unit.id
            ? "self"
            : (dur.unit as any).reaction === (unit as any).reaction
              ? "ally"
              : "enemy";
        const own = successesOf(unit).some(
          (c: any) =>
            c !== press &&
            tsOf(c) >= removedMs! - OWN_ACTION_MS &&
            tsOf(c) <= removedMs! + OWN_ACTION_MS,
        );
        ctx.violate(
          "pressLastsCutShort",
          `no cause row | ${holder} | ${own ? "own action" : "other"}`,
          at,
          `${ctx.roundKey}|${unit.id}|${name}|${second}`,
          `${unit.name} ${name} at ${fmtS(second)}: lasts ${lasts}s printed, REMOVED after ${life!.toFixed(1)}s, no cause row`,
          line,
        );
      }
      if (
        dur?.floor !== true &&
        removedClean &&
        lifeInPlay &&
        life! < Number(lasts) / 2 &&
        life! < Number(lasts) - LASTS_SLACK_S
      )
        ctx.violate(
          "offListPressLine",
          "lastsOvershoot",
          at,
          `${ctx.roundKey}|${unit.id}|${name}|${second}`,
          `${unit.name} ${name} at ${fmtS(second)}: lasts ${lasts}s printed, removed after ${life!.toFixed(1)}s`,
          line,
        );
    }
  }
}
