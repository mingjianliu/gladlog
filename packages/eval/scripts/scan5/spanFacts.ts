/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (advancedActions, auraEvents) */
/**
 * scan5/spanFacts.ts — the windows-and-spans single items of the round-7 audit
 * (fact7 F21, class 14), against the rows.
 *
 *  - `noDefensiveButPressed` (D2): STAYED IN's `no defensive CD available`
 *    (with no `back at`) over a span holding the owner's own press of a
 *    defensive. 96fb4d42 1:47–1:57: Anti-Magic Shell back 1:54.6, pressed
 *    1:55.413.
 *  - `kickWindowPastRoundEnd` (D25): kick-eaten `ccInWindowS` above the control
 *    the rows show inside the kick's 5 s, cut at the round's end. db5b6b6a 1:39:
 *    2.4 from a Leg Sweep landed 4 ms after the deciding death.
 *  - `conseqDroppedWithReadings` (D20): a healer's control printed `[CC ON …]`
 *    for ≥ 2 s of the round with no `[CONSEQ]` line, every living teammate
 *    having rows inside it. d2e6e70b 0:16: Freezing Trap on the enemy healer,
 *    its hunter unread from 0:04 to 0:20 and read inside.
 *  - `drHalfLengthFull` (D14): `[CC ON …] … [DR: Cat Full]` on a control whose
 *    aura ran out on its own at half its full length (`isDiminishedLength`,
 *    the DR walk's own predicate), landed in the reset tick band
 *    (`DR_RESET_MS_121` + `DR_RESET_TICK_MS`) after the family's last end on
 *    that unit. 69276401 1:32: Shockwave 1.50 s, 20.27 s
 *    after Storm Bolt ended.
 *  - `ledgerProcImmunityMissing` (D40): a teammate's proc immunity on the burst
 *    ledger's target for ≥ 0.5 s of the burst, the burst not naming it.
 *    9121b496 Burst #2: Peaceweaver 1:18.6–1:20.6.
 *    Not asked of one the ledger leaves out under rulings R102 / R116 —
 *    a school-limited immunity that reached none of the holder's damage in
 *    the overlap and refused none of its attacks (`wallIsOutsideBurst`,
 *    the ledger's own predicate).
 *  - `troughOnStaleMaxRow` (D60): a printed `low B% at m:ss` / `[STATE]` tick
 *    that only the row of a form shift reaches: current HP already on the new
 *    scale, max HP still the old one. 4f8a5947 2:33: 151364 / 1361920 = 11 %,
 *    then 151771 / 1047640 = 14 %.
 */
import { isNotMajorDefensive } from "@gladlog/analysis/src/data/abilityProfile";
import { classMetadata } from "@gladlog/analysis/src/data/classSpells";
import {
  effectiveCooldownSeconds,
  getEnglishSpellName,
} from "@gladlog/analysis/src/data/spellEffectData";
import { ENEMY_IMMUNITY_TEAM_PROC_AURAS } from "@gladlog/analysis/src/data/spellIdLists";
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { SpellTag } from "@gladlog/analysis/src/data/spellTypes";
import {
  hpReadingMaxHp,
  staleMaxHpRows,
} from "@gladlog/analysis/src/utils/advancedActions";
import { buildAuraIntervals } from "@gladlog/analysis/src/utils/auraIntervals";
import {
  analyzeBurstLedger,
  petsOf,
  roundDamageEvidenceOf,
  wallForSchoolTest,
  wallIsOutsideBurst,
} from "@gladlog/analysis/src/utils/burstLedger";
import { ccFullDurationForCaster } from "@gladlog/analysis/src/utils/ccDuration";
import { ccLengthIsDrEvidence } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  isHealerSpec,
  MIN_CD_SECONDS,
} from "@gladlog/analysis/src/utils/cooldowns";
import {
  DR_CATEGORY_MAP,
  DR_RESET_MS_121,
  DR_RESET_TICK_MS,
  isDiminishedLength,
} from "@gladlog/analysis/src/utils/drAnalysis";
import { documentRecordsAttackSpell } from "@gladlog/analysis/src/utils/incomingPressure";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";

import {
  APPLIED,
  deathMs,
  ev,
  fmtS,
  type IRoundCtx,
  REFRESH,
  REMOVED,
  secOf,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = [
  "noDefensiveButPressed",
  "kickWindowPastRoundEnd",
  "conseqDroppedWithReadings",
  "drHalfLengthFull",
  "ledgerProcImmunityMissing",
  "troughOnStaleMaxRow",
] as const;

export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  "noDefensiveButPressed|edgeSecond",
]);

// the product's "defensive CD": Defensive-tagged, never a heal or a movement
// button (`isNotMajorDefensive` — fact9 D17 / fact10 D12; fact11 D4 added
// Apotheosis)
const DEFENSIVE_IDS = new Set(
  classMetadata
    .flatMap((m) => m.abilities)
    .filter(
      (s) =>
        s.tags.includes(SpellTag.Defensive) && !isNotMajorDefensive(s.spellId),
    )
    .map((s) => s.spellId),
);
const STAYED_NONE =
  /^\s*(\d+):(\d\d)–(\d+):(\d\d) \[.* — no defensive CD available(?! at the start)/;
const CC_LINE =
  /^\s*(\d+):(\d\d)\s+\[CC ON (?:TEAM|ENEMY)\]\s+(\d+)\([^)]*\) ← (.+?) \(by (?:\d+\([^)]*\)|[^)]*)\)(?: \([^)]*\))*(?: \[DR: (\w+) (Full|50%|Immune)\])?/;
const CONSEQ_AT =
  /^\s*(\d+):(\d\d)\s+\[CONSEQ\]\s+\w+ healer (\d+)\([^)]*\) in (.+?)(?: \(silence\))? for /;
const BURST_HEAD = /^\s*Burst #\d+ — (\d+):(\d\d)–(\d+):(\d\d) \|/;
const BURST_TARGET = /^\s*Target: (\S.*?) \d+%/;
const LOW = /(\d+)\([^)]*\) \d+% → low (\d+)% at (\d+):(\d\d)/g;

/** a defensive the owner's `[YOU] [CD]` lines print: name → seconds pressed */
function noDefensive(ctx: IRoundCtx): void {
  for (const line of ctx.lines) {
    const m = STAYED_NONE.exec(line);
    if (!m) continue;
    ctx.bump("noDefensiveButPressed");
    const from = ctx.start + secOf(`${m[1]}:${m[2]}`) * 1000;
    const to = ctx.start + (secOf(`${m[3]}:${m[4]}`) + 1) * 1000;
    for (const c of successesOf(ctx.owner)) {
      if (tsOf(c) < from || tsOf(c) >= to) continue;
      const name = getEnglishSpellName(c.spellId, c.spellName ?? "");
      const t = fmtS((tsOf(c) - ctx.start) / 1000);
      // the sentence's "defensive CD" is the owner's tracked kit, ≥
      // `MIN_CD_SECONDS`: a 15 s Feint is no row of it
      const isDefensive =
        DEFENSIVE_IDS.has(String(c.spellId)) &&
        (effectiveCooldownSeconds(String(c.spellId)) ?? 0) >= MIN_CD_SECONDS;
      // the printed ends are floored: a press in either end second can lie
      // outside the span (a Dark Pact 0.2 s before it): shown, not counted
      const edge = tsOf(c) < from + 1000 || tsOf(c) >= to - 1000;
      if (isDefensive)
        ctx.violate(
          "noDefensiveButPressed",
          edge ? "edgeSecond" : "pressInSpan",
          tsOf(c),
          `${m[1]}:${m[2]}|${name}`,
          `${name} pressed ${t}`,
          line,
        );
    }
  }
}

function kickWindow(ctx: IRoundCtx): void {
  for (const row of ctx.menu.matchAll(
    /type=kick-eaten t=([\d.]+)s .*?ccInWindowS=([\d.]+)/g,
  )) {
    ctx.bump("kickWindowPastRoundEnd");
    const kickS = +row[1]!;
    const printed = +row[2]!;
    const fromMs = ctx.start + kickS * 1000;
    const toMs = Math.min(fromMs + 5000, ctx.roundEndAt);
    // nothing of the 5 s lies past the round's end, or the control started
    // inside it: only a control that started past the end is this class
    const after = ((ctx.owner.auraEvents ?? []) as any[]).filter(
      (a) =>
        ccSpellIds.has(String(a.spellId)) &&
        ev(a) === APPLIED &&
        tsOf(a) >= ctx.roundEndAt &&
        tsOf(a) < fromMs + 5000,
    );
    const room = (toMs - fromMs) / 1000;
    if (after.length > 0 || printed > room + 0.15)
      ctx.violate(
        "kickWindowPastRoundEnd",
        "pastTheEnd",
        fromMs,
        `${kickS}`,
        `ccInWindowS=${printed}, ${room.toFixed(1)}s of the window lies in the round`,
      );
  }
}

const ownRows = (u: any): any[] =>
  ((u.advancedActions ?? []) as any[])
    .filter((a) => a.advancedActorId === u.id && a.advancedActorMaxHp > 0)
    .sort((a, b) => a.logLine.timestamp - b.logLine.timestamp);

function conseqDropped(ctx: IRoundCtx): void {
  const printed = new Set<string>();
  for (const line of ctx.lines) {
    const c = CONSEQ_AT.exec(line);
    if (c) printed.add(`${secOf(`${c[1]}:${c[2]}`)}|${c[3]}|${c[4]}`);
  }
  for (const line of ctx.lines) {
    const m = CC_LINE.exec(line);
    if (!m) continue;
    const unit = ctx.unitOfPid(m[3]);
    if (!unit || !isHealerSpec(unit.spec)) continue;
    const sec = secOf(`${m[1]}:${m[2]}`);
    const spell = m[4]!;
    const secFrom = ctx.start + sec * 1000;
    const rows = ((unit.auraEvents ?? []) as any[]).filter(
      (a) => getEnglishSpellName(a.spellId, a.spellName ?? "") === spell,
    );
    const on = rows.find(
      (a) =>
        ev(a) === APPLIED && tsOf(a) >= secFrom && tsOf(a) < secFrom + 1000,
    );
    if (!on) continue;
    // the instance the line printed: a re-application (a second Sap, REFRESH)
    // is the next `[CC ON …]` line, and the round's end cuts the span —
    // `[CONSEQ]` reads HP inside the round only
    const off = rows.find(
      (a) => (ev(a) === REMOVED || ev(a) === REFRESH) && tsOf(a) > tsOf(on),
    );
    if (!off) continue;
    const offMs = Math.min(tsOf(off), ctx.roundEndAt);
    if (offMs - tsOf(on) < 2000) continue;
    ctx.bump("conseqDroppedWithReadings");
    if (printed.has(`${sec}|${m[3]}|${spell}`)) continue;
    const mates = ctx.players.filter(
      (u) =>
        u.reaction === unit.reaction &&
        u.id !== unit.id &&
        deathMs(u) > tsOf(on),
    );
    const allRead = mates.every((u) =>
      ownRows(u).some(
        (a) => a.logLine.timestamp >= tsOf(on) && a.logLine.timestamp <= offMs,
      ),
    );
    if (mates.length > 0 && allRead)
      ctx.violate(
        "conseqDroppedWithReadings",
        "noLine",
        tsOf(on),
        `${m[3]}|${spell}|${sec}`,
        `${spell} on ${unit.name}: ${((offMs - tsOf(on)) / 1000).toFixed(1)}s`,
        line,
      );
  }
}

function drHalf(ctx: IRoundCtx): void {
  for (const line of ctx.lines) {
    const m = CC_LINE.exec(line);
    if (!m || m[6] !== "Full") continue;
    const unit = ctx.unitOfPid(m[3]);
    if (!unit) continue;
    const secFrom = ctx.start + secOf(`${m[1]}:${m[2]}`) * 1000;
    const rows = ((unit.auraEvents ?? []) as any[]).filter(
      (a) => DR_CATEGORY_MAP[String(a.spellId)] === m[5],
    );
    const on = rows.find(
      (a) =>
        ev(a) === APPLIED &&
        tsOf(a) >= secFrom &&
        tsOf(a) < secFrom + 1000 &&
        getEnglishSpellName(a.spellId, a.spellName ?? "") === m[4],
    );
    if (!on) continue;
    const off = rows.find(
      (a) =>
        a.spellId === on.spellId &&
        tsOf(a) > tsOf(on) &&
        (ev(a) === REMOVED || ev(a)?.startsWith("SPELL_AURA_BROKEN")),
    );
    if (!off || ev(off) !== REMOVED) continue;
    // a removal after the round's end is no reading: the walk reads the
    // control cut at the round's end (F25b 605 100-5 r5 1:51)
    if (tsOf(off) > roundEndMs(ctx.legacy)) continue;
    const prevEnd = Math.max(
      -Infinity,
      ...rows.filter((a) => ev(a) === REMOVED && tsOf(a) < tsOf(on)).map(tsOf),
    );
    const gap = tsOf(on) - prevEnd;
    // the 12.1 reset window and its tick band, the DR walk's own constants
    if (gap < DR_RESET_MS_121 || gap >= DR_RESET_MS_121 + DR_RESET_TICK_MS)
      continue;
    ctx.bump("drHalfLengthFull");
    const caster = ctx.units.find((u) => u.id === on.srcUnitId);
    const full = ccFullDurationForCaster(String(on.spellId), caster);
    if (!full) continue;
    // "half its length" is the walk's own predicate (fact10 D9 /
    // F25 residual: a 0.4–0.6 ratio band called Chaos Nova's 1.25 s of 3 s
    // — cut by a trinket and a Purify — half; the walk reads it neither),
    // and so is "a length the game ended" (`ccLengthIsDrEvidence`: a
    // dispel, break, trinket or immunity ends it wherever it was — codex
    // 20-F25-05 #3)
    if (
      isDiminishedLength(tsOf(off) - tsOf(on), full * 1000) === true &&
      ccLengthIsDrEvidence(
        unit,
        {
          spellId: String(on.spellId),
          applyMs: tsOf(on),
          removeMs: tsOf(off),
          srcUnitId: on.srcUnitId,
        },
        ctx.start,
        caster,
        ctx.units,
      )
    )
      ctx.violate(
        "drHalfLengthFull",
        "halfLengthInBand",
        tsOf(on),
        `${m[3]}|${tsOf(on)}`,
        `${m[4]} ran ${((tsOf(off) - tsOf(on)) / 1000).toFixed(2)}s of ${full}s, ${(gap / 1000).toFixed(2)}s after the family's last end`,
        line,
      );
  }
}

function procOutsideBurst(
  ctx: IRoundCtx,
  target: any,
  on: any,
  fromSec: number,
  toSec: number,
  onMs: number,
  offMs: number,
): boolean {
  const owner = ctx.owner as any;
  if (!owner) return false;
  const players = ctx.players as any[];
  const combat = ctx.legacy as any;
  let entries: ReturnType<typeof analyzeBurstLedger>;
  try {
    entries = analyzeBurstLedger(
      owner,
      players.filter((p) => p.reaction === owner.reaction),
      players.filter((p) => p.reaction !== owner.reaction),
      combat,
    );
  } catch {
    return false;
  }
  // the header prints both ends floored to the render grid
  const e = entries.find(
    (x) =>
      Math.floor(x.fromSeconds) === fromSec &&
      Math.floor(x.toSeconds) === toSec &&
      x.dominantTarget?.unitId === target.id,
  );
  if (!e) return false;
  // the ledger's own interval of this application (`buildAuraIntervals`
  // joins a re-announced aura into one — dda874ae r2: two Peaceweaver
  // applications 1.1 s apart are one wall, read once over its whole length)
  const onS = (onMs - ctx.start) / 1000;
  const iv = buildAuraIntervals(target, combat).find(
    (x) =>
      x.spellId === String(on.spellId) &&
      x.fromS <= onS + 0.001 &&
      x.toS >= onS - 0.001,
  );
  const ivFromMs = iv ? ctx.start + iv.fromS * 1000 : onMs;
  const ivToMs = iv ? ctx.start + iv.toS * 1000 : offMs;
  const hi = Math.min(ivToMs, ctx.start + e.toSeconds * 1000);
  const pets = petsOf(owner, combat);
  const damaging = roundDamageEvidenceOf([
    ...players.filter((p) => p.reaction === owner.reaction),
    ...pets,
  ]);
  return wallIsOutsideBurst(
    wallForSchoolTest(String(on.spellId), {
      carrierIsCaster: on.srcUnitId === target.id,
      caster: ctx.units.find((u: any) => u.id === on.srcUnitId),
      atMs: ivFromMs,
      application: { sourceId: on.srcUnitId, targetId: target.id },
    }),
    owner,
    pets,
    target.id,
    Math.max(ivFromMs, ctx.start + e.fromSeconds * 1000),
    hi,
    documentRecordsAttackSpell(Object.values(combat.units ?? {})),
    damaging,
    iv && hi === ivToMs ? iv.toRow : undefined,
  );
}

function ledger(ctx: IRoundCtx): void {
  let from = 0;
  let to = 0;
  let block: string[] = [];
  const flush = () => {
    const target = block
      .map((l) => BURST_TARGET.exec(l)?.[1])
      .find((x) => x !== undefined);
    const unit = target ? ctx.byName.get(target) : undefined;
    if (unit) {
      const auras = ((unit.auraEvents ?? []) as any[]).filter((a) =>
        ENEMY_IMMUNITY_TEAM_PROC_AURAS.has(String(a.spellId)),
      );
      for (const on of auras) {
        if (ev(on) !== APPLIED) continue;
        // its own end, before the next application: a REMOVED the log lost
        // (12c701da: 32.2 unclosed, the next pair 153.5–155.5) is the proc's 2 s
        const nextOn = auras.find(
          (a) => ev(a) === APPLIED && tsOf(a) > tsOf(on),
        );
        const off = auras.find(
          (a) =>
            ev(a) === REMOVED &&
            tsOf(a) > tsOf(on) &&
            (!nextOn || tsOf(a) < tsOf(nextOn)),
        );
        const onS = (tsOf(on) - ctx.start) / 1000;
        const offS = off ? (tsOf(off) - ctx.start) / 1000 : onS + 2;
        // the burst's bounds are floored seconds: the overlap it surely had
        const overlap = Math.min(offS, to) - Math.max(onS, from + 1);
        if (overlap < 0.5) continue;
        // rulings R102 / R116: a school-limited one that reached none of
        // the holder's damage there and refused none of its attacks is not
        // the burst's — the ledger's own reading, on the ledger's own burst
        if (
          procOutsideBurst(
            ctx,
            unit,
            on,
            from,
            to,
            tsOf(on),
            ctx.start + offS * 1000,
          )
        )
          continue;
        ctx.bump("ledgerProcImmunityMissing");
        const name = getEnglishSpellName(on.spellId, on.spellName ?? "");
        if (!block.some((l) => l.includes(`${name} active ON THE TARGET`)))
          ctx.violate(
            "ledgerProcImmunityMissing",
            "notNamed",
            tsOf(on),
            `${from}|${target}|${name}`,
            `${name} on ${target} ${onS.toFixed(1)}–${offS.toFixed(1)}, burst ${fmtS(from)}–${fmtS(to)}`,
          );
      }
    }
    block = [];
  };
  for (const line of ctx.lines) {
    const m = BURST_HEAD.exec(line);
    if (m) {
      flush();
      from = secOf(`${m[1]}:${m[2]}`);
      to = secOf(`${m[3]}:${m[4]}`);
      block = [line];
    } else if (block.length > 0) {
      if (/^\s*$|^[A-Z]/.test(line)) flush();
      else block.push(line);
    }
  }
  flush();
}

function troughs(ctx: IRoundCtx): void {
  for (const line of ctx.lines) {
    for (const m of line.matchAll(LOW)) {
      const unit = ctx.unitOfPid(m[1]);
      if (!unit) continue;
      const sec = secOf(`${m[3]}:${m[4]}`);
      const fromMs = ctx.start + sec * 1000;
      const rows = ownRows(unit);
      const inSec = rows.filter(
        (a) =>
          a.logLine.timestamp >= fromMs && a.logLine.timestamp < fromMs + 1000,
      );
      if (inSec.length === 0) continue;
      ctx.bump("troughOnStaleMaxRow");
      const stale = staleMaxHpRows(unit);
      const p = +m[2]!;
      const raw = (a: any) =>
        Math.round((100 * a.advancedActorCurrentHp) / a.advancedActorMaxHp);
      // a stale-max row reads over its new max (fact10 D18 / D33)
      const read = (a: any) =>
        Math.round((100 * a.advancedActorCurrentHp) / hpReadingMaxHp(unit, a));
      const staleHit = inSec.some(
        (a) => stale.has(a) && raw(a) === p && read(a) !== p,
      );
      const trueLow = Math.min(...inSec.map(read));
      if (staleHit && trueLow > p)
        ctx.violate(
          "troughOnStaleMaxRow",
          "low",
          fromMs,
          `${m[1]}|${sec}|${p}`,
          `printed ${p}%, the second's other rows bottom at ${trueLow}%`,
          line,
        );
    }
  }
}

export function run(ctx: IRoundCtx): void {
  noDefensive(ctx);
  kickWindow(ctx);
  conseqDropped(ctx);
  drHalf(ctx);
  ledger(ctx);
  troughs(ctx);
}
