import { CombatUnitSpec, ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { talentOwnershipOf } from "./talentOwnership";

/**
 * Pipeline T337 (user ruling 2026-11-27, T284 a: an aura that outlives its
 * official length has a mechanism to model) — how long a Havoc demon form
 * (the 162264 aura) runs.
 *
 * Three legs (Game-Behaviour Rule), build 12.1.5.70391:
 *  - Metamorphosis 191427 puts up 162264, DB2 duration 20 s.
 *  - Demonic 213410: 「眼棱造成伤害结束后会使你进入恶魔形态，持续
 *    ${$s1/1000}秒」 — effect 0 a dummy, base 5000 ms, no class mask and no
 *    label (scripted, so what counts is read off the logs): each Eye Beam
 *    gives the form 5 s past its channel. In the form a Fel-Scarred demon
 *    hunter's Eye Beam is Abyssal Gaze 452497 (its own cast row, the same
 *    channel), and it counts alike.
 *  - Shattered Destiny 388116: 「每消耗$s2点恶魔之怒，你激活的恶魔形态的
 *    持续时间就会延长${$s1/1000}.1秒」 (dummies 100 ms / 12 Fury): its
 *    holder's form has NO fixed end the log can price — Fury spent is not
 *    logged (`demonFormHasNoFixedEnd`).
 *
 * Raw rows, every closed own run of 162264 not ended by its holder's death
 * or the round's end, non-holders of Shattered Destiny, logged life against
 * `demonFormSeconds` — see the table at its definition.
 */
export const DEMON_FORM_AURA_ID = "162264";
export const METAMORPHOSIS_ID = "191427";
/** The leap landing: how a Metamorphosis press shows up, logged after the
 * form went up. */
export const METAMORPHOSIS_LANDING_ID = "200166";
export const EYE_BEAM_ID = "198013";
/** Eye Beam and what it becomes in the form (Fel-Scarred: Abyssal Gaze). */
export const DEMON_FORM_BEAM_IDS: ReadonlySet<string> = new Set([
  EYE_BEAM_ID,
  "452497",
]);
/** Demonic (213410): the talent that makes Eye Beam open a demon form. */
export const DEMONIC_TALENT_ID = "213410";
export const SHATTERED_DESTINY_TALENT_ID = "388116";
/** DB2: 162264's own duration — what one Metamorphosis press gives. */
export const METAMORPHOSIS_PRESS_SECONDS = 20;
/** Demonic's own duration (213410: dummy aura, 5000 ms), counted from the
 * end of the Eye Beam's channel. */
export const DEMONIC_FORM_SECONDS = 5;
/** DB2: Eye Beam's unhasted channel — the reading for a unit none of whose
 * channels the log shows. */
const BEAM_CHANNEL_FALLBACK_S = 2;
/** A press's landing row is logged this long after the form it opened
 * (0.3–1 s on 258 of 266, 605 files). */
export const PRESS_LANDING_LAG_S = 1.5;
/** An Eye Beam's cast row is logged up to this long after the form row it
 * opened (0–86 ms on 815 of 816), never before it. */
const BEAM_ROW_LAG_MS = 300;
/** A press into a form already up ends it and puts up its own in one
 * millisecond; rows this close are one hand-over. */
const HANDOVER_MS = 50;
/** Segments of one channel are re-stated this close together (the channel
 * aura is REMOVED and APPLIED again in one millisecond as it starts). */
const CHANNEL_SEGMENT_GAP_MS = 100;

type FormUnit = Pick<ICombatUnit, "spec"> &
  Partial<Pick<ICombatUnit, "id" | "info" | "auraEvents" | "spellCastEvents">>;

const isHavoc = (unit: Pick<ICombatUnit, "spec"> | undefined): boolean =>
  unit?.spec === CombatUnitSpec.DemonHunter_Havoc;

/** Does `spellId` name a Havoc demon form of this unit — the aura or the
 * button? */
export function isDemonFormSpell(
  spellId: string,
  unit: Pick<ICombatUnit, "spec"> | undefined,
): boolean {
  return (
    isHavoc(unit) &&
    (spellId === DEMON_FORM_AURA_ID || spellId === METAMORPHOSIS_ID)
  );
}

/**
 * Is this unit's demon form one with no end the log can price — a holder of
 * Shattered Destiny, or a Havoc demon hunter whose talents cannot be read?
 * `demonFormSeconds` is then a floor: nothing is said to have ended early or
 * late against it.
 */
export function demonFormHasNoFixedEnd(
  unit:
    | (Pick<ICombatUnit, "spec"> & Partial<Pick<ICombatUnit, "info">>)
    | undefined,
): boolean {
  return (
    unit !== undefined &&
    isHavoc(unit) &&
    talentOwnershipOf(
      { spellCastEvents: [], ...unit } as Parameters<
        typeof talentOwnershipOf
      >[0],
      SHATTERED_DESTINY_TALENT_ID,
    ) !== "no"
  );
}

interface IRun {
  fromMs: number;
  /** its REMOVED; none when the log lost it or the form is still up */
  toMs?: number;
  /** nothing after this is the run's: the next form's APPLIED when this
   * one's REMOVED was lost, the reader's own bound */
  untilMs: number;
}

const ownRows = (unit: FormUnit, auraId: string) =>
  (unit.auraEvents ?? [])
    .filter(
      (a) =>
        a.spellId === auraId &&
        a.srcUnitId === unit.id &&
        (a.destUnitId === undefined || a.destUnitId === unit.id),
    )
    .sort(
      (x, y) =>
        x.logLine.timestamp - y.logLine.timestamp ||
        (x.logLine.lineIndex ?? 0) - (y.logLine.lineIndex ?? 0),
    );

/**
 * The unit's own runs of an aura, APPLIED to the REMOVED that follows. An
 * APPLIED while one is up is a re-statement of it (17664ae3 r3: the form
 * written again 5.2 s in, one REMOVED for both) — unless `opensAt` says a
 * press or a beam opened a form there: then the run before lost its REMOVED
 * and ends, for this reading, where the new one starts (codex
 * 85-tk-L6-T337-1 #1).
 */
function ownRuns(
  unit: FormUnit,
  auraId: string,
  opensAt: (ms: number) => boolean = () => false,
): IRun[] {
  const runs: IRun[] = [];
  let open: IRun | undefined;
  for (const a of ownRows(unit, auraId)) {
    const t = a.logLine.timestamp;
    if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      if (open && !opensAt(t)) continue;
      if (open) open.untilMs = t;
      runs.push((open = { fromMs: t, untilMs: Number.POSITIVE_INFINITY }));
    } else if (a.logLine.event === LogEvent.SPELL_AURA_REMOVED && open) {
      open.toMs = t;
      open.untilMs = t;
      open = undefined;
    }
  }
  return runs;
}

const castsOf = (unit: FormUnit, ids: ReadonlySet<string>): number[] =>
  (unit.spellCastEvents ?? [])
    .filter(
      (c) =>
        c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
        ids.has(c.spellId ?? ""),
    )
    .map((c) => c.logLine.timestamp)
    .sort((a, b) => a - b);

const PRESS_ROW_IDS: ReadonlySet<string> = new Set([
  METAMORPHOSIS_ID,
  METAMORPHOSIS_LANDING_ID,
]);

/** The unit's Metamorphosis presses: one per activation — a logged button
 * row and the landing row after it are one press (codex 85-tk-L6-T337-1
 * #9), dated at the later row. */
function pressesOf(unit: FormUnit): number[] {
  const out: number[] = [];
  for (const t of castsOf(unit, PRESS_ROW_IDS)) {
    const last = out[out.length - 1];
    if (last !== undefined && t - last <= 2 * PRESS_LANDING_LAG_S * 1000)
      out[out.length - 1] = t;
    else out.push(t);
  }
  return out;
}

/** The channel each beam of the unit ran, in seconds, by its cast instant:
 * its own channel aura from the cast to the REMOVED that closed it. */
function beamChannels(unit: FormUnit): Map<number, number> {
  const out = new Map<number, number>();
  const beams = castsOf(unit, DEMON_FORM_BEAM_IDS);
  const segs = [...DEMON_FORM_BEAM_IDS]
    .flatMap((id) => ownRuns(unit, id))
    .sort((a, b) => a.fromMs - b.fromMs);
  beams.forEach((t, i) => {
    const next = beams[i + 1] ?? Number.POSITIVE_INFINITY;
    let end: number | undefined;
    for (const s of segs) {
      if (s.fromMs < t - BEAM_ROW_LAG_MS || s.fromMs >= next - BEAM_ROW_LAG_MS)
        continue;
      if (end !== undefined && s.fromMs - end > CHANNEL_SEGMENT_GAP_MS) break;
      if (s.toMs === undefined) break;
      end = s.toMs;
    }
    if (end !== undefined && end > t) out.set(t, (end - t) / 1000);
  });
  return out;
}

const median = (xs: number[]): number | undefined => {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

const holdsDemonic = (unit: FormUnit): boolean =>
  talentOwnershipOf(
    { spellCastEvents: [], ...unit } as Parameters<typeof talentOwnershipOf>[0],
    DEMONIC_TALENT_ID,
  ) !== "no";

/**
 * What one Eye Beam / Abyssal Gaze cast at `ms` adds to a form of this
 * unit, in seconds: Demonic's 5 s and the beam's channel — the channel as
 * cast: a beam cut short gives what the unit's beams run (their median),
 * not less (c27cae13 r4: a channel stopped after 0.08 s, the form ran
 * 6.67 s). 0 for a unit known not to hold Demonic.
 */
export function demonFormBeamSeconds(unit: FormUnit): (ms: number) => number {
  if (!holdsDemonic(unit)) return () => 0;
  const channels = beamChannels(unit);
  const typical = median([...channels.values()]) ?? BEAM_CHANNEL_FALLBACK_S;
  return (ms) =>
    DEMONIC_FORM_SECONDS + Math.max(channels.get(ms) ?? 0, typical);
}

/**
 * The seconds the demon form up at `atMs` runs from its own APPLIED:
 *
 *   what the form it took over from had left (a press into a Demonic form
 *   ends that one and puts up its own in one millisecond)
 *   + 20 s per Metamorphosis press inside it (`pressesOf`)
 *   + `demonFormBeamSeconds` per Eye Beam / Abyssal Gaze cast inside it.
 *
 * Read on the unit's own run of 162264 that is up at `atMs`; with no such
 * run, on what a form opened at `atMs` would get. `startMs` is the run's
 * APPLIED. Rows after `untilMs` (the reader's slice end) are not read. For
 * a `demonFormHasNoFixedEnd` unit the number is a floor.
 *
 * Raw rows (see the header), life within 0.5 s of this — 605 files | the
 * 1215-set: 202 of 218 | 108 of 116 (at the old 5 s per Demonic form and a
 * hand 24 s per press: 0 | 1). FLAG, known open: the other 16 | 8 run
 * 0.5–1.0 s LONGER (one 1.01 s), none shorter. Shattered Destiny holders
 * never run under it: 725 of 725 | 541 of 541 within 0.5 s or longer.
 */
export function demonFormSeconds(
  unit: FormUnit,
  atMs: number,
  untilMs: number = Number.POSITIVE_INFINITY,
): {
  seconds: number;
  startMs: number;
  pressed: boolean;
  /** where the form, and every form that took it over, is due to end */
  chainEndMs: number;
} {
  const presses = pressesOf(unit).filter((t) => t <= untilMs);
  const beamSeconds = demonFormBeamSeconds(unit);
  const beams = holdsDemonic(unit)
    ? castsOf(unit, DEMON_FORM_BEAM_IDS).filter((t) => t <= untilMs)
    : [];
  const opensAt = (ms: number) =>
    presses.some((t) => t >= ms && t <= ms + PRESS_LANDING_LAG_S * 1000) ||
    beams.some((t) => t >= ms && t <= ms + BEAM_ROW_LAG_MS);
  const runs = ownRuns(unit, DEMON_FORM_AURA_ID, opensAt);
  const refreshes = ownRows(unit, DEMON_FORM_AURA_ID)
    .filter((a) => a.logLine.event === LogEvent.SPELL_AURA_REFRESH)
    .map((a) => a.logLine.timestamp);
  /** did run `k` take over from the one before, in its millisecond? */
  const tookOver = (k: number) => {
    const prev = runs[k - 1];
    const run = runs[k];
    return (
      prev?.toMs !== undefined &&
      run !== undefined &&
      run.fromMs - prev.toMs >= 0 &&
      run.fromMs - prev.toMs <= HANDOVER_MS
    );
  };

  const lengthOf = (k: number): { seconds: number; pressed: boolean } => {
    const run = runs[k]!;
    const prev = runs[k - 1];
    const handedOver = tookOver(k);
    let ms = handedOver
      ? Math.max(0, prev!.fromMs + lengthOf(k - 1).seconds * 1000 - prev!.toMs!)
      : 0;
    const handedOn = tookOver(k + 1);
    // the rows of a hand-over's own millisecond: the press is the next
    // form's (08d8c005 r4: the landing logged with the REMOVED / APPLIED
    // pair), a beam the form's before it (codex 85-tk-L6-T337-1 #6)
    const pending = [
      ...presses.map((t) => ({ t, press: true })),
      ...beams.map((t) => ({ t, press: false })),
    ]
      .filter(
        (e) =>
          e.t >= run.fromMs &&
          (handedOver && !e.press ? e.t > prev!.toMs! : true) &&
          (handedOn && e.press ? e.t < run.untilMs : e.t <= run.untilMs),
      )
      .sort((a, b) => a.t - b.t);
    let pressed = false;
    // to a fixed point: the row that opened the form is logged after it,
    // and a beam logged before the landing counts once the press does
    // (codex 85-tk-L6-T337-1 #8)
    for (let moved = true; moved;) {
      moved = false;
      for (let i = 0; i < pending.length; i++) {
        const e = pending[i]!;
        const opener =
          e.t <=
          run.fromMs + (e.press ? PRESS_LANDING_LAG_S * 1000 : BEAM_ROW_LAG_MS);
        if (!opener && e.t > run.fromMs + ms) continue;
        if (e.press) {
          pressed = true;
          ms += METAMORPHOSIS_PRESS_SECONDS * 1000;
        } else ms += beamSeconds(e.t) * 1000;
        pending.splice(i, 1);
        moved = true;
        break;
      }
    }
    // a REFRESH of the form is the form up at that instant, good for
    // Demonic's 5 s from there at the least (no such row in the 605 files
    // or the 1215-set; kept for a log that writes one)
    for (const t of refreshes)
      if (t >= run.fromMs && t <= run.untilMs)
        ms = Math.max(ms, t - run.fromMs + DEMONIC_FORM_SECONDS * 1000);
    return { seconds: ms / 1000, pressed };
  };

  // the run that holds `atMs`; else the one a row just ahead of it opened
  // (a reader's press time can sit a few ms before the form's own row)
  let k = runs.findIndex((r) => r.fromMs <= atMs && atMs < r.untilMs);
  if (k < 0)
    k = runs.findIndex(
      (r) => r.fromMs > atMs && r.fromMs <= atMs + HANDOVER_MS,
    );
  if (k < 0) k = runs.findIndex((r) => r.fromMs <= atMs && atMs <= r.untilMs);
  if (k < 0) {
    // no logged run: what a form opened here would get, up to the next
    // logged one (codex 85-tk-L6-T337-1 #5)
    k = runs.filter((r) => r.fromMs < atMs).length;
    runs.splice(k, 0, {
      fromMs: atMs,
      untilMs: runs[k]?.fromMs ?? Number.POSITIVE_INFINITY,
    });
  }
  // …and the forms that took it over, each in the millisecond the one
  // before ended (a reader that drops such a REMOVED / APPLIED pair as a
  // re-statement sees them as one run)
  let last = k;
  while (tookOver(last + 1)) last++;
  return {
    ...lengthOf(k),
    startMs: runs[k]!.fromMs,
    chainEndMs: runs[last]!.fromMs + lengthOf(last).seconds * 1000,
  };
}
