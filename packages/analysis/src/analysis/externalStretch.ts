import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { OFF_GCD_SPELL_IDS, ON_GCD_SPELL_IDS } from "../data/offGcdGenerated";
import { getEnglishSpellName } from "../data/spellEffectData";
import { isButtonPress } from "../utils/castCommitSpans";
import { noPressForUnit } from "../utils/castPress";
import { isStasisReplayCast } from "../utils/combatStates";
import { rendersOnCaster } from "../utils/cooldowns";
import { castFailedInWindow, type RawStreams } from "../utils/rawStreams";
import { EXTERNAL_FREE_MIN_GAP_S } from "./candidates/death";
import { NOT_READY_REASONS, refusalReasonWords } from "./candidates/shared";
import type { DecisionEvidence, DecisionObservation } from "./decisionEvidence";
import type { CandidateEvent } from "./types";

export const FREE_STRETCH = "Behind facts.freeGapS";
/** Successful casts named in one note, in log order. */
export const STRETCH_CAST_ROWS = 6;

/** The stretch an `external-unused` event's `freeGapS` measures, as its own
 * gate (`givableExternalsAtDeath`) found it. */
export interface ExternalStretch {
  eventId: string;
  spellId: string;
  spellName: string;
  deathT: number;
  fromS: number;
  toS: number;
  /** its bounds are not told (`untold`), nor the fact they are behind */
  untold?: true;
  /** the owner's last use of the external before the death, on the ledger */
  lastUseS?: number;
  /** that use has no cast row: `lastUseS` is the latest it can have been */
  lastUseAtLatest?: true;
  /** the gate's own restrictions read over the press-opportunity window
   * (`EXTERNAL_PRESS_WINDOW_S` before the death) — what
   * `pressOpportunityDecisions` lists; absent when they could not be read */
  wide?: {
    ownerId: string;
    victimId: string;
    fromS: number;
    covers: Array<{
      fromS: number;
      toS: number;
      reason: "blocked" | "cost" | "reach" | "cooldown";
    }>;
    /** …with the buttons nothing is said of (`untold`) the other way: a
     * stretch is listed where both give the same */
    coversElse?: NonNullable<ExternalStretch["wide"]>["covers"];
    /** the external's reach, or `null` with none on record */
    reachYd: number | null;
    /** where no distance could be read (all of it with no reach on record) */
    reachNotRead: Array<{ fromS: number; toS: number }>;
  };
}

// whole milliseconds first: the note and the evidence print one value
const seconds = (s: number) =>
  (Math.round(s * 1000) / 1000).toFixed(3).replace(/\.?0+$/, "") + "s";
const round3 = (s: number) => Math.round(s * 1000) / 1000;

/**
 * What an `external-unused` event's free stretch holds, beside the gate's
 * verdict.
 *
 * `freeGapS` is the longest stretch of the last seconds before the death
 * outside the restrictions the log shows on the external: control, cost,
 * reach, the ledger's cooldown. It is not time the owner's hands were free,
 * and the ledger's "off cooldown" for an external never used is a reading no
 * cast confirms. This states the stretch's own bounds, the owner's successful
 * casts inside it (with whether the external shares their global
 * cooldown), what the readiness rests on, and presses of the external the
 * game refused just after the death. It changes no gate and no threshold.
 */
export function externalStretchDecisions(
  combat: AtomicArenaCombat,
  owner: ICombatUnit,
  events: readonly CandidateEvent[],
  stretches: readonly ExternalStretch[],
  raw?: RawStreams,
): DecisionObservation[] {
  const start = combat.startTime;
  const units = Object.values(combat.units ?? {});
  const notes: DecisionObservation[] = [];
  for (const event of events) {
    if (event.type !== "external-unused") continue;
    const stretch = stretches.find((s) => s.eventId === event.id);
    if (!stretch || event.facts.owner !== owner.name) continue;
    const external = getEnglishSpellName(stretch.spellId, stretch.spellName);
    const gcd = ON_GCD_SPELL_IDS.has(stretch.spellId)
      ? "on"
      : OFF_GCD_SPELL_IDS.has(stretch.spellId)
        ? "off"
        : "unknown";
    const w0 = Math.round(start + stretch.fromS * 1000);
    const w1 = Math.round(start + stretch.toS * 1000);
    const parts: string[] = [];
    const evidence: DecisionEvidence[] = [];

    // a Stasis release's replay is a copy of a stored cast, told from a real
    // press of the same spell beside it by its own row (`isStasisReplayCast`)
    const presses = (owner.spellCastEvents ?? []).filter(
      (c) =>
        !isStasisReplayCast(
          owner,
          c.spellId,
          c.logLine.timestamp,
          c.logLine.lineIndex,
        ),
    );
    const noPress = noPressForUnit(owner, presses);
    // An external off the global cooldown is not held back by another
    // press's global cooldown: nothing is listed against it.
    const casts =
      gcd === "off"
        ? []
        : presses
            .filter(
              (c) =>
                c.srcUnitId === owner.id &&
                c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
                Math.round(c.logLine.timestamp) >= w0 &&
                Math.round(c.logLine.timestamp) <= w1 &&
                isButtonPress(c.spellId) &&
                // a row a press brings with it is no second press
                !noPress(c) &&
                (gcd === "on"
                  ? ON_GCD_SPELL_IDS.has(c.spellId)
                  : !OFF_GCD_SPELL_IDS.has(c.spellId)),
            )
            .sort(
              (a, b) =>
                a.logLine.timestamp - b.logLine.timestamp ||
                (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
            );
    const listed = casts.slice(0, STRETCH_CAST_ROWS).map((c) => {
      // a cast the game renders on its caster names no one else, whoever
      // the caster had targeted (`rendersOnCaster`)
      const target = rendersOnCaster(c.spellId)
        ? undefined
        : units.find((u) => u.id === c.destUnitId);
      return {
        spellId: c.spellId,
        name: getEnglishSpellName(c.spellId, c.spellName),
        atS: round3((c.logLine.timestamp - start) / 1000),
        ...(target?.info ? { target: target.name } : {}),
      };
    });
    const span = `${seconds(stretch.fromS)} to ${seconds(stretch.toS)}`;
    const inside =
      gcd === "off"
        ? `${external} is off the global cooldown`
        : listed.length
          ? `in it successful casts by ${owner.name}: ${listed
              .map(
                (c) =>
                  `${c.name}${c.target ? " on " + c.target : ""} at ${seconds(c.atS)}`,
              )
              .join(
                ", ",
              )}${casts.length > listed.length ? ` and ${casts.length - listed.length} more` : ""}${gcd === "on" ? `, each on the global cooldown ${external} shares` : ""}`
          : gcd === "on"
            ? `in it no successful cast by ${owner.name} on the global cooldown`
            : `in it no successful cast by ${owner.name}`;
    if (!stretch.untold)
      parts.push(
        `the stretch is ${span}, time outside the restrictions the log shows on ${external}, not time shown free for a press; ${inside}`,
      );
    else if (gcd === "off") parts.push(inside);
    if (!stretch.untold)
      evidence.push({
        kind: "freeStretch",
        spellId: stretch.spellId,
        unit: owner.name,
        fromS: round3(stretch.fromS),
        toS: round3(stretch.toS),
        gcd,
        casts: listed.map(({ spellId, atS, target }) => ({
          spellId,
          atS,
          ...(target ? { target } : {}),
        })),
        castsTotal: casts.length,
      });

    parts.push(
      stretch.lastUseS === undefined
        ? `no use of ${external} by ${owner.name} is logged before the death: off cooldown is the cooldown ledger's reading, no cast shows it`
        : `${owner.name} last used ${external} ${stretch.lastUseAtLatest ? "by" : "at"} ${seconds(round3(stretch.lastUseS))}: off cooldown at the death is the cooldown ledger's reading after that use (for a spell with charges, a charge it reads as left)`,
    );
    evidence.push({
      kind: "ledgerReading",
      spellId: stretch.spellId,
      unit: owner.name,
      ...(stretch.lastUseS === undefined
        ? {}
        : {
            lastUseS: round3(stretch.lastUseS),
            ...(stretch.lastUseAtLatest ? { atLatest: true as const } : {}),
          }),
    });

    // Presses of the external the game refused once the death was logged,
    // inside the gate's own reaction allowance: a press, but not one before
    // the death.
    // compared in whole milliseconds: as float seconds a press exactly at
    // the allowance's end falls in or out by the pair
    const afterMs = (tS: number) => Math.round((tS - stretch.deathT) * 1000);
    const late = raw?.available
      ? castFailedInWindow(
          raw,
          owner.id,
          stretch.deathT,
          stretch.deathT + EXTERNAL_FREE_MIN_GAP_S + 0.01,
          Number(stretch.spellId),
        ).filter(
          (f) =>
            afterMs(f.tSeconds) > 0 &&
            afterMs(f.tSeconds) <= EXTERNAL_FREE_MIN_GAP_S * 1000,
        )
      : [];
    if (late.length) {
      const rows = late.map((f) => ({
        atS: round3(f.tSeconds),
        afterMs: afterMs(f.tSeconds),
        notReady: NOT_READY_REASONS.has(f.reason),
        // the prompt's own words for a refusal, never the client's text
        why: refusalReasonWords(f.reason, f.obscuredBy),
      }));
      parts.push(
        `after the death at ${seconds(stretch.deathT)} ${owner.name} pressed ${external} ${rows
          .map(
            (r) =>
              `at ${seconds(r.atS)} (${r.afterMs} ms after, refused: ${r.why})`,
          )
          .join(", ")}`,
      );
      evidence.push({
        kind: "lateRejections",
        spellId: stretch.spellId,
        unit: owner.name,
        deathS: round3(stretch.deathT),
        rows: rows.map(({ atS, afterMs, notReady }) => ({
          atS,
          afterMs,
          ...(notReady ? { notReady: true as const } : {}),
        })),
      });
    }
    notes.push({
      eventId: event.id,
      note: `${FREE_STRETCH} — ${parts.join("; ")}`,
      evidence,
    });
  }
  return notes;
}

/** An `external-unused` free-stretch note read back: its bounds, the instants
 * of the casts it lists inside them, and the death with the refused presses
 * after it. `undefined` for any other note; `malformed` when a clause the
 * producer writes is there and cannot be read. Each instant is read from its
 * own delimited field (an item's closing ` at Ns`, a refusal's
 * `at Ns (K ms after, refused: `), never from a name or a reason. The gate
 * (`checkExternalStretchNote`) reads the producer's own grammar. */
export function readExternalStretchNote(note: string):
  | {
      fromS: number;
      toS: number;
      castsS: number[];
      deathS?: number;
      lateS: number[];
      malformed: boolean;
    }
  | undefined {
  if (!note.startsWith(FREE_STRETCH)) return undefined;
  const bounds = /the stretch is ([\d.]+)s to ([\d.]+)s,/.exec(note);
  if (!bounds) return undefined;
  let malformed = false;
  const castsS: number[] = [];
  const CASTS = "; in it successful casts by ";
  const at = note.indexOf(CASTS);
  if (at >= 0) {
    const list =
      /^.+?: (.*?)(?:, each on the global cooldown .+? shares)?; (?:no use of |.+? last used )/.exec(
        note.slice(at + CASTS.length),
      )?.[1];
    if (list === undefined) malformed = true;
    else {
      // each item closes with its own ` at Ns`; a name may hold a comma
      // (Invoke Chi-Ji, the Red Crane), so the list is not split on them
      const items = list.replace(/ and \d+ more$/, "");
      const ITEM = /.+? at ([\d.]+)s(?:, |$)/y;
      let end = 0;
      for (let m = ITEM.exec(items); m; m = ITEM.exec(items)) {
        castsS.push(Number(m[1]));
        end = ITEM.lastIndex;
      }
      if (end !== items.length || !castsS.length) malformed = true;
    }
  }
  const lateS: number[] = [];
  let deathS: number | undefined;
  const LATE = "; after the death at ";
  const lateAt = note.indexOf(LATE);
  if (lateAt >= 0) {
    const head =
      /^([\d.]+)s .+? pressed .+? (?=at [\d.]+s \(\d+ ms after, refused: )/.exec(
        note.slice(lateAt + LATE.length),
      );
    if (!head) malformed = true;
    else {
      deathS = Number(head[1]);
      const rows = note.slice(lateAt + LATE.length + head[0].length);
      for (const m of rows.matchAll(
        /(?:^|\), )at ([\d.]+)s \(\d+ ms after, refused: /g,
      ))
        lateS.push(Number(m[1]));
      if (!lateS.length) malformed = true;
    }
  }
  return {
    fromS: Number(bounds[1]),
    toS: Number(bounds[2]),
    castsS,
    ...(deathS === undefined ? {} : { deathS }),
    lateS,
    malformed,
  };
}
