import {
  CombatUnitPowerType,
  CombatUnitSpec,
  ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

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
 *    持续时间就会延长${$s1/1000}.1秒」 (dummies 100 ms / 12 Fury,
 *    scripted): 0.1 s per 12 Fury its holder spends while the form is up
 *    (user ruling 2026-11-28: model it). What a cast spends is DB2's
 *    `SpellPower` cost (`HAVOC_FURY_COSTS`), which is also what the cast
 *    row states.
 *
 * Raw rows, every closed own run of 162264 not ended by its holder's death
 * or the round's end, logged life against `demonFormSeconds` — see the
 * table at its definition.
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
/** Shattered Destiny 388116, effect 0 (ms) per effect 1 (Fury). */
export const SHATTERED_DESTINY_MS_PER_FURY = 100 / 12;
/** Furious Throws 393029: Throw Glaive costs Fury only with it (DB2
 * `SpellPower.RequiredAuraSpellID`). */
const THROW_GLAIVE_ID = "185123";
export const FURIOUS_THROWS_TALENT_ID = "393029";
/**
 * What a Havoc cast spends, in Fury: DB2 `SpellPower` (`PowerType` 17,
 * `ManaCost`), the spells the corpus shows a Havoc demon hunter cast. A
 * cast row that states a Fury cost states this number, every Havoc row of
 * the 605 files | the 1215-set: 9,147 of 9,147 | 6,123 of 6,123. Glaive
 * Tempest 342817 (25), Fel Barrage 258925 (10) and Fel Eruption 211881 (10)
 * are in DB2 and in neither set: not listed until a log shows one. The
 * model reads the row's own stated cost (`furySpends`), the game's own
 * record of the Fury spent; this table prices a row that carries none
 * (coordinator ruling 2026-11-28).
 *
 * Why the row and not this table plus the talent: Throw Glaive costs 25
 * with Furious Throws only, and of its holders' Throw Glaive rows 295 of
 * 2,746 | 160 of 1,862 state 25, the rest 0. Pricing every holder's throw
 * at 25 read 145 of the 725 closed lives of the 605 files short (545
 * within 0.5 s, against 656 with the row's own number).
 *
 * Talents that change these costs, both encodings (DB2 12.1.5.70391,
 * SpellModOp 14 / 34 / 35 / 40): by label (aura 218 / 219) none — 10 such
 * effects in the build, none on a label these spells carry (16, 66, 186,
 * 292, 3022, 3597); by class mask (aura 107 / 108) five cover them
 * (Unleashed Power 206477, Wide Eyes 238045, Thirsting Blades 278736,
 * Revolving Blades 279584, Blade Rhapsody 454628) and none is on a live
 * talent node, PvP talent or spec spell. `talentEffectInventoryGenerated`
 * agrees: 27 mask rows and 2 label rows cover these spells, no cost op.
 */
export const HAVOC_FURY_COSTS: Readonly<Record<string, number>> = {
  "162794": 40, // Chaos Strike
  "344862": 40, // Chaos Strike (its second id)
  "201427": 40, // Annihilation
  "188499": 35, // Blade Dance
  "210152": 35, // Death Sweep
  "198013": 30, // Eye Beam
  "452497": 30, // Abyssal Gaze
  "179057": 25, // Chaos Nova
  "185123": 25, // Throw Glaive, with Furious Throws only
};
/** DB2: 162264's own duration — what one Metamorphosis press gives. */
export const METAMORPHOSIS_PRESS_SECONDS = 20;
/** Demonic's own duration (213410: dummy aura, 5000 ms), counted from the
 * end of the Eye Beam's channel. */
export const DEMONIC_FORM_SECONDS = 5;
/** DB2: Eye Beam's unhasted channel — the reading for a unit none of whose
 * channels the log shows. */
const BEAM_CHANNEL_FALLBACK_S = 2;
/** No channel runs longer than this (the unhasted 2 s and the row lag). */
const BEAM_CHANNEL_MAX_S = 2.5;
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
 * Does Fury spent lengthen this unit's demon form — a holder of Shattered
 * Destiny, or a Havoc demon hunter whose talents cannot be read (none in
 * the 605 files or the 1215-set; read as a holder, the longer way)? The
 * length with no application to read it on (`buffFullDurationForCaster`'s
 * 20 s) is then the least a press gives.
 */
export function demonFormGrowsWithFury(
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

/** A row written with no source (a REMOVED in a teardown names none). */
const NO_SOURCE_ID = "0000000000000000";
const ownRows = (unit: FormUnit, auraId: string) =>
  (unit.auraEvents ?? [])
    .filter(
      (a) =>
        a.spellId === auraId &&
        (a.srcUnitId === unit.id ||
          // …a REMOVED on the unit with no source ends its own run, as it
          // does for the timeline (codex 85-tk-L6-T337-2 #9)
          (a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
            (!a.srcUnitId || a.srcUnitId === NO_SOURCE_ID))) &&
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
  /** rows after this (the reader's slice end) are not read */
  lastMs: number = Number.POSITIVE_INFINITY,
): IRun[] {
  const runs: IRun[] = [];
  let open: IRun | undefined;
  for (const a of ownRows(unit, auraId)) {
    const t = a.logLine.timestamp;
    // a hand-over past the slice is no part of this reading (codex
    // 85-tk-L6-T337-3 #7)
    if (t > lastMs) break;
    if (a.logLine.event === LogEvent.SPELL_AURA_APPLIED) {
      if (open && !opensAt(t)) continue;
      // …the new form's own millisecond, and the beam and Fury that open
      // it, are the new form's (85-tk-L6-T337-3 #2)
      if (open) open.untilMs = t - 1;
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

/**
 * The unit's Fury-spending casts, in time order: what the cast row states
 * it cost, and `HAVOC_FURY_COSTS` for a row that states no cost at all.
 * The row is the reading for Throw Glaive: DB2 prices it with Furious
 * Throws only, and of that talent's holders' rows 295 of 2,746 | 160 of
 * 1,862 state the 25 (605 files | the 1215-set) — the rest state 0 and
 * spent nothing.
 */
function furySpends(unit: FormUnit): Array<{ t: number; fury: number }> {
  const throws =
    talentOwnershipOf(
      { spellCastEvents: [], ...unit } as Parameters<
        typeof talentOwnershipOf
      >[0],
      FURIOUS_THROWS_TALENT_ID,
    ) !== "no";
  const out: Array<{ t: number; fury: number }> = [];
  for (const c of unit.spellCastEvents ?? []) {
    if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS) continue;
    const id = c.spellId ?? "";
    const fury = c.powerCosts
      ? (c.powerCosts.find((p) => p.type === CombatUnitPowerType.Fury)?.cost ??
        0)
      : id === THROW_GLAIVE_ID && !throws
        ? 0
        : (HAVOC_FURY_COSTS[id] ?? 0);
    if (fury > 0) out.push({ t: c.logLine.timestamp, fury });
  }
  return out.sort((a, b) => a.t - b.t);
}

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
function beamChannels(unit: FormUnit, untilMs: number): Map<number, number> {
  const out = new Map<number, number>();
  const beams = castsOf(unit, DEMON_FORM_BEAM_IDS).filter((t) => t <= untilMs);
  const segs = [...DEMON_FORM_BEAM_IDS]
    .flatMap((id) =>
      // an APPLIED beside a cast is that cast's channel, whatever the log
      // lost of the one before
      ownRuns(unit, id, (ms) =>
        beams.some((t) => Math.abs(t - ms) <= BEAM_ROW_LAG_MS),
      ),
    )
    .sort((a, b) => a.fromMs - b.fromMs);
  beams.forEach((t, i) => {
    const next = beams[i + 1] ?? Number.POSITIVE_INFINITY;
    let end: number | undefined;
    for (const s of segs) {
      if (s.fromMs < t - BEAM_ROW_LAG_MS || s.fromMs >= next - BEAM_ROW_LAG_MS)
        continue;
      if (end !== undefined && s.fromMs - end > CHANNEL_SEGMENT_GAP_MS) break;
      // a segment whose REMOVED the log lost closes on a later channel's:
      // no channel runs past the next cast, the slice, or its own unhasted
      // length (codex 85-tk-L6-T337-2 #1)
      if (
        s.toMs === undefined ||
        s.toMs > next ||
        s.toMs > untilMs ||
        s.toMs - t > BEAM_CHANNEL_MAX_S * 1000
      ) {
        // …and a channel still open has no length yet: the segment before
        // it is not one (85-tk-L6-T337-3 #4)
        end = undefined;
        break;
      }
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
export function demonFormBeamSeconds(
  unit: FormUnit,
  /** rows after this (the reader's slice end) are not read */
  untilMs: number = Number.POSITIVE_INFINITY,
): (ms: number) => number {
  if (!holdsDemonic(unit)) return () => 0;
  const channels = beamChannels(unit, untilMs);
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
 *   + `demonFormBeamSeconds` per Eye Beam / Abyssal Gaze cast inside it
 *   + for a `demonFormGrowsWithFury` unit, 0.1 s per 12 Fury spent inside
 *     it (`furySpends`; "inside" reads on the length this gives, so the
 *     seconds a cast adds admit the next cast).
 *
 * Read on the unit's own run of 162264 that is up at `atMs`; with no such
 * run, on what a form opened at `atMs` would get. `startMs` is the run's
 * APPLIED. Rows after `untilMs` (the reader's slice end) are not read. For
 *
 *
 * Raw rows (see the header), life within 0.5 s of this — 605 files | the
 * 1215-set: 202 of 218 | 108 of 116 (at the old 5 s per Demonic form and a
 * hand 24 s per press: 0 | 1). FLAG, known open: the other 16 | 8 run
 * 0.5–1.0 s LONGER (one 1.01 s), none shorter. Shattered Destiny holders,
 * within 0.5 s: 656 of 725 | 485 of 541 (within 1 s: 699 | 525); 68 | 56
 * run more than 0.5 s longer and 1 | 0 shorter — the same unexplained
 * second, which here can also keep one more cast (twice on the 605 files a
 * second Eye Beam) out of the form.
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
  const beamSeconds = demonFormBeamSeconds(unit, untilMs);
  const beams = holdsDemonic(unit)
    ? castsOf(unit, DEMON_FORM_BEAM_IDS).filter((t) => t <= untilMs)
    : [];
  const spends = demonFormGrowsWithFury(unit)
    ? furySpends(unit).filter((f) => f.t <= untilMs)
    : [];
  const opensAt = (ms: number) =>
    presses.some((t) => t >= ms && t <= ms + PRESS_LANDING_LAG_S * 1000) ||
    beams.some((t) => t >= ms && t <= ms + BEAM_ROW_LAG_MS);
  const runs = ownRuns(unit, DEMON_FORM_AURA_ID, opensAt, untilMs);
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
    // Shattered Destiny: the Fury spent while the form is up, the form's
    // own first row on (the Eye Beam that opens a Demonic form is logged
    // with it, and counts); a hand-over's millisecond is the form's before
    const fury = spends.filter(
      (f) =>
        f.t >= run.fromMs &&
        (handedOver ? f.t > prev!.toMs! : true) &&
        f.t <= run.untilMs,
    );
    /** `ms` and what the Fury spent inside the result adds to it */
    const withFury = (): number => {
      let end = ms;
      for (;;) {
        let spent = 0;
        for (const f of fury) if (f.t <= run.fromMs + end) spent += f.fury;
        const next = ms + spent * SHATTERED_DESTINY_MS_PER_FURY;
        if (!(next > end)) return end;
        end = next;
      }
    };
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
        if (!opener && e.t > run.fromMs + withFury()) continue;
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
    let total = withFury();
    for (const t of refreshes)
      if (t >= run.fromMs && t <= run.untilMs)
        total = Math.max(total, t - run.fromMs + DEMONIC_FORM_SECONDS * 1000);
    return { seconds: total / 1000, pressed };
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
    // …its own millisecond not included (85-tk-L6-T337-2 #6)
    runs.splice(k, 0, {
      fromMs: atMs,
      untilMs: runs[k] ? runs[k]!.fromMs - 1 : Number.POSITIVE_INFINITY,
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
