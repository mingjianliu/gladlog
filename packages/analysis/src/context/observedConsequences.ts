/**
 * OBSERVED CONSEQUENCES — `[CONSEQ]` lines (GH #70).
 *
 * User rulings: 2026-09-19 — describe what actually happened, kept separate
 * from causal attribution; 2026-09-24 — ship the kick and healer-CC facts
 * now, "forced" later with GH #69 (agy review concurred: "forced" lines were
 * used 3/37 times without a menu anchor).
 *
 * Two facts, both measurements, never verdicts:
 *  - a healer was kicked → what their teammates' HP did inside the school
 *    lockout (and who died in it);
 *  - a healer was CC'd ≥ HEALER_CC_MIN_S → what their teammates' HP did
 *    inside the CC.
 * Both teams' healers: an enemy healer locked while their DPS dropped is the
 * praise side of the same fact.
 *
 * The start HP is the unit's HP when the event began — `gridHpPct` at the
 * event's own instant, not its second's [STATE] tick (user ruling
 * 2026-10-21, a third signed exception to "point readings read the grid").
 * The LOW is a trough since FT-T03 (user ruling 2026-10-10,
 * D7): the true minimum of every sample inside the lockout / CC itself
 * (`hpTroughInWindow` with the event's own span), printed at the second it
 * happened — 121c7e15 read `66% → low 32% at 1:30` over a 22 % reading half
 * a second later. A trough is never above a `[STATE]` tick of its span, and
 * the gate `checkConseqHpStateConsistency` (promptQualityCheck.ts) re-parses
 * the rendered text against those ticks on exactly that. The CC instances
 * are the same `analyzePlayerCCAndTrinket` summaries the `[CC ON TEAM]` /
 * `[CC ON ENEMY]` lines render.
 *
 * Probe that justified it (40 rounds × 2 arms, Opus 5.5, blind judge;
 * eval-private runs/2026-09-24-gh70-consequence): consequence sentences
 * 17 → 41, fully supported 6 → 21; the dropped "next completed cast" clause
 * counted auto-cast procs (Shadowy Apparition 0 s after a kick).
 */
import {
  IArenaMatch,
  ICombatUnit,
  IShuffleRound,
  LogEvent,
} from "@gladlog/parser-compat";

import { BACKLASH_AURA_CC_TYPE } from "../data/backlashCc";
import { getEnglishSpellName } from "../data/spellEffectData";
import { enemySourceIds, silenceIntervals } from "../utils/cannotCastIntervals";
import {
  IPlayerCCTrinketSummary,
  renderedCcSeconds,
} from "../utils/ccTrinketAnalysis";
import {
  firstHpReadingInSpanPct,
  gridHpMinInWindow,
  gridHpPct,
  hpTroughInEventSpan,
  isDeadAtRenderSecond,
  isHealerSpec,
} from "../utils/cooldowns";
import {
  fmtKickLockoutSecondsBare,
  kickLockoutSecondsFor,
  kickTextLockEndMs,
} from "../utils/kickLockout";
import { fmtTime } from "../utils/renderGrid";
import { roundEndMs } from "../utils/roundEnd";

/** A CC shorter than this is a GCD-sized blip — nothing to report inside it. */
export const HEALER_CC_MIN_S = 2;
/** A teammate's drop is named only from this many HP points (start → low). */
export const CONSEQ_DROP_MIN_PCT = 10;

export const CONSEQ_SECTION_HEADER =
  "OBSERVED CONSEQUENCES — what the log shows happened to a team's HP while its healer was kicked (inside the school lockout) or CC'd. `A% → low B% at m:ss` = that unit's HP when the kick or control landed (the last reading at or before that instant — it can differ from the [STATE] tick of that second, which may be read before it; for a unit the log did not read near that instant, its first reading inside the span), and the lowest HP the log shows for it inside the span, at the second it happened (the true minimum between the ticks: it can sit below every [STATE] number of the span). `no teammate dropped 10% or more (…)` lists those readings for every teammate. Measurements, not verdicts: they say what happened, not why the round went the way it did.";

interface Labels {
  friendly: (name: string) => string;
  enemy: (name: string) => string;
}

/**
 * One teammate's HP across a span of whole render seconds: the `[STATE]`
 * reading at `fromSec`, and `lo`, the lowest `[STATE]`-grid reading inside
 * `[fromSec, toSec]` (`gridHpMinInWindow`) — the reading a DECISION asks
 * (`mateHitDuringCc` → death-setup healer-locked). The number the `[CONSEQ]`
 * line prints is the trough of the event's own span (`hpTroughInEventSpan`,
 * FT-T03 / ruling D7), never above `lo` (the grid minimum is part of it).
 * Null when the grid has no sample to read.
 */
export function mateHpAcross(
  mate: ICombatUnit,
  matchStartMs: number,
  fromSec: number,
  toSec: number,
): {
  h0: number;
  lo: { pct: number; atSec: number };
} | null {
  const h0 = gridHpPct(mate, matchStartMs + fromSec * 1000);
  const lo = gridHpMinInWindow(mate, matchStartMs, fromSec, toSec);
  if (h0 === null || !lo) return null;
  return { h0, lo };
}

/**
 * Did this teammate pay for the healer's CC: a drop of
 * `CONSEQ_DROP_MIN_PCT` from the CC's first rendered second to its lowest
 * `[STATE]`-grid reading inside the CC, or a death inside it. The test
 * behind death-setup `healer-locked` (reliability round 2 W1c).
 *
 * FT-T03 (ruling D7): this is a DECISION — it says whether a death-setup
 * kind exists — so it keeps the grid low (`lo`); only the number the
 * `[CONSEQ]` line prints moved to the trough. The line's own "who dropped"
 * test reads the trough, which is never above the grid low, so the
 * guarantee this function was shared for still holds in the direction that
 * matters: the menu never says a CC held the healer before the death next
 * to a `[CONSEQ]` line saying nobody dropped during that CC (be835950). The
 * reverse — a line naming a drop the grid did not see, and no healer-locked
 * for it — is the candidate set not moving.
 */
export function mateHitDuringCc(
  mate: ICombatUnit,
  matchStartMs: number,
  cc: { atSeconds: number; durationSeconds: number },
): boolean {
  // whole ms (triage G9 cc-dr F-CI1): a CC clipped to the round end ends at
  // the round-ending death exactly, and the float sum `at + duration` can
  // land a hair before it (92-1: a Polymorph on the healer through the death
  // lost its death-setup)
  const fromMs = matchStartMs + Math.round(cc.atSeconds * 1000);
  const toMs =
    matchStartMs + Math.round((cc.atSeconds + cc.durationSeconds) * 1000);
  const died = (mate.deathRecords ?? []).some(
    (d) => d.timestamp >= fromMs && d.timestamp <= toMs,
  );
  if (died) return true;
  const hp = mateHpAcross(
    mate,
    matchStartMs,
    Math.floor(cc.atSeconds),
    Math.floor(cc.atSeconds + cc.durationSeconds),
  );
  return hp !== null && hp.h0 - hp.lo.pct >= CONSEQ_DROP_MIN_PCT;
}

/** Exported for the GH #70 consequence probe (`packages/eval/src/explore/
 * consequenceFacts.ts`), which prints the same readings (GH #138). */
export function teamDrops(
  mates: ICombatUnit[],
  label: (name: string) => string,
  matchStartMs: number,
  /** the event's own span, seconds since the round start (fractional) */
  fromS: number,
  toS: number,
): {
  parts: string[];
  /** the teammates measured under the threshold, in the same form */
  held: string[];
  measured: number;
  complete: boolean;
} {
  const fromSec = Math.floor(fromS);
  const parts: string[] = [];
  const held: string[] = [];
  let measured = 0;
  let unmeasured = 0;
  for (const mate of mates) {
    // a teammate already dead when the span opened is not one the claim is
    // about (its grid reads nothing from its death second on)
    if (isDeadAtRenderSecond(mate, matchStartMs, fromSec)) continue;
    // User ruling 2026-10-21 (F16 retest idx 15): the START is the unit's
    // HP when the event began — the last reading at or before that instant
    // (`gridHpPct` at the event's own ms), not the [STATE] tick of its
    // second, which can be read before it. 0c8b1932 0:43: the 0:43.0 tick
    // read the druid at 47 %, Radiance had lifted it to 64 % by the Blind's
    // landing 0.8 s later, and it fell to 38 % inside — "no teammate dropped
    // 10% or more". The DECISION (`mateHitDuringCc`) stays on the grid.
    // With no reading near the landing (a unit the log did not write for
    // over the radius), the span's own first reading (fact7 D20).
    const h0 =
      gridHpPct(mate, matchStartMs + Math.round(fromS * 1000)) ??
      firstHpReadingInSpanPct(
        mate,
        matchStartMs + Math.round(fromS * 1000),
        matchStartMs + Math.round(toS * 1000),
      );
    if (h0 === null) {
      // no reading at all is no measurement either (codex 20-F15-10)
      unmeasured++;
      continue;
    }
    // the printed low is the trough of the event's own span (FT-T03) —
    // `hpTroughInEventSpan`, the reading missed-sync-window's
    // enemyMinHpPct shares
    // no reading inside the span → no low (user ruling 2026-10-17: the
    // span reads only its own samples; codex 20-F15-07: the grid fallback
    // printed a reading from after the control ended)
    const lo = hpTroughInEventSpan(mate, matchStartMs, fromS, toS);
    // a span with no reading of its own measured nothing (codex 20-F15-08:
    // it read "no teammate dropped 10% or more")
    if (!lo) {
      unmeasured++;
      continue;
    }
    measured++;
    // the start is a state the unit was in at the landing: a span whose own
    // samples all read higher bottoms at the start (605: `79% → low 84%`
    // beside a later tick still reading the 79 % sample)
    const low =
      Math.round(lo.pct) <= Math.round(h0)
        ? lo
        : { pct: h0, atSec: Math.floor(fromS) };
    const reading = `${label(mate.name)} ${Math.round(h0)}% → low ${Math.round(low.pct)}% at ${fmtTime(low.atSec)}`;
    if (h0 - low.pct >= CONSEQ_DROP_MIN_PCT) parts.push(reading);
    else held.push(reading);
  }
  return { parts, held, measured, complete: unmeasured === 0 };
}

function diedIn(
  team: ICombatUnit[],
  label: (name: string) => string,
  matchStartMs: number,
  fromS: number,
  toS: number,
): string {
  // whole ms, as `mateHitDuringCc` (a window clipped to the round end ends
  // at the round-ending death exactly)
  const fromMs = matchStartMs + Math.round(fromS * 1000);
  const toMs = matchStartMs + Math.round(toS * 1000);
  const died = team.filter((u) =>
    u.deathRecords.some((d) => d.timestamp >= fromMs && d.timestamp <= toMs),
  );
  return died.length
    ? `; died inside it: ${died.map((u) => label(u.name)).join(", ")}`
    : "";
}

/**
 * What a [CONSEQ] line says after its arrow, or null for no line (F15 /
 * fact1215, codex 20-F15-09 / -10): the measured drops; else, when every
 * teammate was read inside the span, that none dropped (`noDropBody`); else
 * only a death inside it — "no (surviving) teammate dropped" is a claim
 * about every teammate, and an unread one supports none of it.
 */
function consequenceTail(
  drops: {
    parts: string[];
    held: string[];
    measured: number;
    complete: boolean;
  },
  died: string,
): string | null {
  if (drops.parts.length) return `${drops.parts.join(", ")}${died}`;
  // the readings the claim rests on (user ruling 2026-10-21: the start is
  // printed) — what the gate checks the claim against
  if (drops.complete && drops.measured > 0)
    return `${noDropBody(died)} (${drops.held.join(", ")})${died}`;
  return died ? died.replace(/^; /, "") : null;
}

/** hp-state F-C1: with nobody under the drop threshold, a line that also
 * names a death inside the span says the SURVIVORS did not drop — "no
 * teammate dropped" next to "died inside it" read as a contradiction. */
function noDropBody(died: string): string {
  return died
    ? `no surviving teammate dropped ${CONSEQ_DROP_MIN_PCT}% or more`
    : `no teammate dropped ${CONSEQ_DROP_MIN_PCT}% or more`;
}

/**
 * Advice repair 02 (C3): the kicked-healer line names the lockout's modelled
 * length (`5s school lockout`) and reads the team's HP "inside the lockout" —
 * but the reading stops at the round's end or where the healer's next cast
 * of that school showed the lock over (T548). 8d85ed23 r4 1:51: the round
 * ended 0.9 s after the kick and the line read as five seconds in which no
 * teammate dropped. The note says how much of the named lockout was read and
 * why it stopped; absent when the reading runs to within a second of the
 * lockout's end.
 */
export function conseqReadSpanNote(
  readS: number,
  lockS: number,
  cutByRoundEnd: boolean,
): string {
  // The line's times are whole seconds (`low B% at m:ss`): a reading that
  // stops under a second before the lockout's end covers the same seconds
  // (2e1e1199 r0: 5.6 s of a 6 s lock), so nothing is said about it.
  if (Math.round((lockS - readS) * 1000) < 1000) return "";
  // a reading under 0.05 s is not "0.0s": the kick landed in the round's
  // last instants and something was still read (codex review 11, #5)
  const read = readS < 0.05 ? "<0.1" : readS.toFixed(1);
  return `; read for ${read}s of the ${fmtKickLockoutSecondsBare(lockS)}s lockout — ${cutByRoundEnd ? CONSEQ_READ_CUT_ROUND_END : CONSEQ_READ_CUT_LOCK_OVER}`;
}
export const CONSEQ_READ_CUT_ROUND_END = "the round ended there";
export const CONSEQ_READ_CUT_LOCK_OVER =
  "their next cast of that school showed it over";

/** (no bracket tag in this line: readers count the lines by tag) */
export const CONSEQ_READ_SPAN_LEGEND =
  "  `; read for Xs of the Ns lockout — …` at the end of a kicked line = the line's readings cover only the first X s after the kick (`<0.1s`: under a tenth of a second), a second or more short of the lockout it names: the round ended there, or the healer's next cast of that school showed the lock over. Nothing after those X s is in the line.";

/** A kicked `[CONSEQ]` line's read-span note, read back — undefined for a
 * line without one. The gate's reading (`checkConseqReadSpan`). */
export function parseConseqReadSpan(
  line: string,
): { readS: number; lockS: number; why: string } | undefined {
  const m =
    /^\d+:\d\d\s+\[CONSEQ\]\s+(?:friendly|enemy) healer .*? kicked \([^;]*; ([\d.]+)s school lockout\) → inside the lockout: .*; read for (<0\.1|\d+\.\d)s of the ([\d.]+)s lockout — (.+)$/.exec(
      line,
    );
  if (!m || m[1] !== m[3]) return undefined;
  // `<0.1` reads as 0: under every second the gates count in
  return {
    readS: m[2] === "<0.1" ? 0 : Number(m[2]),
    lockS: Number(m[3]),
    why: m[4]!,
  };
}

/**
 * When the school lock of a kick on `victim` ended, in seconds since the
 * match start, not yet cut at the round's end: the end the kick-eaten text
 * reads (`kickTextLockEndMs` over the victim's own interrupt instance — the
 * modelled lockout or, earlier, its first success / cast bar of the locked
 * school, ruling A23 + WO3 Part 2). One end for the `[CONSEQ]` line and the
 * kick-eaten row of the same kick (GH #268 D, pipeline T548). A kick the
 * victim's summary does not carry (no summary, a source it does not read)
 * keeps the modelled end `kickS + lockS`.
 */
export function healerKickLockEndS(
  summaries: ReadonlyArray<
    Pick<IPlayerCCTrinketSummary, "playerName" | "interruptInstances">
  >,
  victim: Pick<ICombatUnit, "name">,
  kickS: number,
  lockS: number,
): number {
  const kickMs = Math.round(kickS * 1000);
  const inst = summaries
    .find((s) => s.playerName === victim.name)
    ?.interruptInstances.find((k) => Math.round(k.atSeconds * 1000) === kickMs);
  return inst ? kickTextLockEndMs(inst) / 1000 : kickS + lockS;
}

export function formatObservedConsequences(params: {
  combat: IArenaMatch | IShuffleRound;
  friends: ICombatUnit[];
  enemies: ICombatUnit[];
  friendlyCC: IPlayerCCTrinketSummary[];
  enemyCC: IPlayerCCTrinketSummary[];
  labels: Labels;
}): string[] {
  const { combat, friends, enemies, friendlyCC, enemyCC, labels } = params;
  const start = combat.startTime;
  const roundEnd = roundEndMs(combat);
  const entries: { atS: number; line: string }[] = [];
  const sideOf = (u: ICombatUnit) =>
    friends.some((f) => f.id === u.id)
      ? { team: friends, label: labels.friendly, who: "friendly healer" }
      : { team: enemies, label: labels.enemy, who: "enemy healer" };

  // 1) A healer kicked → the team's HP inside the school lockout.
  const healers = [...friends, ...enemies].filter((u) => isHealerSpec(u.spec));
  const byId = new Map(healers.map((u) => [u.id, u]));
  const seen = new Set<string>();
  for (const unit of Object.values(combat.units ?? {}) as ICombatUnit[]) {
    for (const a of unit.actionOut ?? []) {
      if (a.logLine.event !== LogEvent.SPELL_INTERRUPT) continue;
      const victim = byId.get(a.destUnitId);
      if (!victim) continue;
      const key = `${a.timestamp}|${a.destUnitId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const t = (a.timestamp - start) / 1000;
      if (t < 0) continue;
      // a kick at or after the round's end is not in the round (#1)
      if (a.timestamp >= roundEnd) continue;
      // kick-eaten F-K8 (A23): the victim's own lockout (Storm Conduit, as
      // of the interrupt's log date)
      const lockS = kickLockoutSecondsFor(
        String(a.spellId ?? ""),
        victim,
        (a as { extraSpellId?: string }).extraSpellId,
        a.timestamp,
        unit,
      );
      const { team, label, who } = sideOf(victim);
      const mates = team.filter((m) => m.id !== victim.id);
      // …and where the lock itself ended (GH #268 D, pipeline T548): the
      // victim's first success or cast bar of the locked school proves it
      // over before its modelled end (`kickTextLockEndMs`, the kick-eaten
      // text's own end — 55e6d459 r0 0:49: the enemy healer cast the locked
      // school 3.1 s into a 6 s lock and the line read `low 20% at
      // 0:54`, 27 % at 0:51 inside the lock), and never past the round's
      // end (#1)
      const lockOverS = healerKickLockEndS(
        [...friendlyCC, ...enemyCC],
        victim,
        t,
        lockS,
      );
      const roundEndS = (roundEnd - start) / 1000;
      const lockEndS = Math.min(lockOverS, roundEndS);
      const drops = teamDrops(mates, label, start, t, lockEndS);
      const died = diedIn(mates, label, start, t, lockEndS);
      const tail = consequenceTail(drops, died);
      if (tail === null) continue;
      const stopped =
        a.extraSpellId !== undefined
          ? getEnglishSpellName(a.extraSpellId, a.extraSpellName ?? "")
          : "a cast";
      entries.push({
        atS: t,
        line: `${fmtTime(t)}  [CONSEQ]   ${who} ${label(victim.name)} kicked (${stopped}; ${fmtKickLockoutSecondsBare(lockS)}s school lockout) → inside the lockout: ${tail}${conseqReadSpanNote(lockEndS - t, lockS, roundEndS <= lockOverS)}`,
      });
    }
  }

  // 2) A healer CC'd → the team's HP inside the CC.
  const unitByName = new Map([...friends, ...enemies].map((u) => [u.name, u]));
  for (const summary of [...friendlyCC, ...enemyCC]) {
    const healer = unitByName.get(summary.playerName);
    if (!healer || !isHealerSpec(healer.spec)) continue;
    const { team, label, who } = sideOf(healer);
    const mates = team.filter((m) => m.id !== healer.id);
    // fact10 D21 (46eb2199 1:18): the healer's own control reflected back
    // onto it is a control on it — an enemy's is DR history only (ruling
    // A52 keeps it off `[CC ON ENEMY]`), so it is read from there, ending
    // by the round's end
    const reflected = (summary.drHistoryOnly ?? [])
      .filter((h) => h.reflectedOntoSelf)
      .map((h) => ({
        atSeconds: h.atSeconds,
        durationSeconds: Math.min(
          h.durationSeconds,
          (roundEnd - start) / 1000 - h.atSeconds,
        ),
        spellId: h.spellId,
        spellName: getEnglishSpellName(h.spellId, ""),
      }));
    for (const cc of [...summary.ccInstances, ...reflected]) {
      if (cc.durationSeconds < HEALER_CC_MIN_S) continue;
      const drops = teamDrops(
        mates,
        label,
        start,
        cc.atSeconds,
        cc.atSeconds + cc.durationSeconds,
      );
      const died = diedIn(
        mates,
        label,
        start,
        cc.atSeconds,
        cc.atSeconds + cc.durationSeconds,
      );
      const tail = consequenceTail(drops, died);
      if (tail === null) continue;
      // FT F22: a backlash that is a silence (Unstable Affliction's) says so,
      // as the silences of block 3 do
      const kind =
        BACKLASH_AURA_CC_TYPE.get(cc.spellId) === "silence" ? " (silence)" : "";
      entries.push({
        atS: cc.atSeconds,
        line: `${fmtTime(cc.atSeconds)}  [CONSEQ]   ${who} ${label(healer.name)} in ${cc.spellName}${kind} for ${renderedCcSeconds(cc)}s → during it: ${tail}`,
      });
    }
  }

  // 3) cc-dr F-CS1: a healer silenced (the `[SILENCE]` source) → the team's
  // HP inside the silence, under the same rules as a CC
  const allUnits = Object.values(combat.units ?? {}) as ICombatUnit[];
  for (const healer of healers) {
    const { team, label, who } = sideOf(healer);
    const otherSide = team === friends ? enemies : friends;
    const mates = team.filter((m) => m.id !== healer.id);
    for (const s of silenceIntervals(
      healer,
      enemySourceIds(otherSide, allUnits),
    )) {
      // an open-ended silence (no removal before the round ended) runs to
      // Infinity; clamp to the round's end (`roundEndMs`, a Solo Shuffle
      // round's ending death) as the [SILENCE] renderer does — unclamped,
      // the HP sampler never terminated (codex 35-CD-30). Work order
      // 2026-10-14c #1: clamped at the log's end, 5677ba13 printed
      // "Strangulate (silence) for 4s" beside "[SILENCE] … still on them
      // when the round ended, 3s in", with a low read after the round
      const toMs = Math.min(s.to, roundEnd);
      if (!(toMs > s.from)) continue;
      const atS = (s.from - start) / 1000;
      const durS = (toMs - s.from) / 1000;
      if (atS < 0 || durS < HEALER_CC_MIN_S) continue;
      const drops = teamDrops(mates, label, start, atS, atS + durS);
      const died = diedIn(mates, label, start, atS, atS + durS);
      const tail = consequenceTail(drops, died);
      if (tail === null) continue;
      entries.push({
        atS,
        line: `${fmtTime(atS)}  [CONSEQ]   ${who} ${label(healer.name)} in ${getEnglishSpellName(s.spellId, s.spellName)} (silence) for ${renderedCcSeconds({ durationSeconds: durS })}s → during it: ${tail}`,
      });
    }
  }

  if (entries.length === 0) return [];
  entries.sort((x, y) => x.atS - y.atS);
  // legended only when a line carries the note (the F-C16 convention)
  const noted = entries.some((e) => parseConseqReadSpan(e.line) !== undefined);
  return [
    CONSEQ_SECTION_HEADER,
    ...(noted ? [CONSEQ_READ_SPAN_LEGEND] : []),
    ...entries.map((e) => e.line),
  ];
}
