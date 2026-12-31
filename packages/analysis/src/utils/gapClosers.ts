/**
 * Gap-closers — abilities that carry the CASTER onto a target or a chosen
 * spot (charge, leap, teleport, forward dash) — and whether a unit had one in
 * hand at an instant.
 *
 * Triage 2026-09-29 kick-eaten F-K6b, user ruling A12 = B (2026-09-30), with
 * the supplement U2. The kick-eaten legend used to license "cast from outside
 * kick range" on `yourReachYd > kickRangeYd` alone, so it fired against a
 * Warrior 10.5 yd away who had cast Charge 0.33 s before the cast started
 * (dfcccbf2 @79.3). Out-range advice is a PERMISSION: it is given only when
 * the kicker could not have closed the gap, so every unknown here closes it.
 *
 * What is on the list (hand table, registered in `curatedIdRegistry.ts`):
 * spells whose effect moves the caster to the target or to a point they
 * pick. DB2 nominates what it can (SpellEffect CHARGE 96, CHARGE_DEST 149,
 * LEAP 29, JUMP 41 / JUMP_DEST 42 / JUMP_CHARGE 254: Wild Charge, The Hunt,
 * Heroic Leap, Feral Lunge, Blink, Shimmer, Metamorphosis, Pursuit); the rest
 * are scripted or triggered (Charge 100, Shadowstep, Fel Rush, Roll, Harpoon,
 * Felblade) and come from the corpus.
 *
 * What is NOT on it, on purpose:
 *  - pulls that move the TARGET to the caster (Death Grip 49576, Gorefiend's
 *    Grasp 108199) — ruling U2: "a pull is not a gap-closer";
 *  - backward leaps (Disengage, Vengeful Retreat, Gust of Wind — LEAP_BACK);
 *  - speed boosts (Sprint, Dash, Divine Steed, Aspect of the Cheetah,
 *    Stampeding Roar, Death's Advance): running is `kickPriority.ts`'s
 *    `meleeKickReachYd`, a different and deliberately separate model (see
 *    `docs/predicate-index.md`, "Not yet unified").
 *
 * Forward check (Curated-List Completeness Rule): `kickEatenScan.ts` writes,
 * for every kick whose source was outside its kick range at cast start, the
 * casts that source made before the kick landed (`srcCasts`); a spell that
 * recurs there and is not on this list is a candidate.
 */
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import type { AccusedButton } from "../analysis/types";
import {
  effectiveCooldownSeconds,
  getEnglishSpellName,
} from "../data/spellEffectData";
import { timeSpiralPressInstantMs } from "../data/talentScriptedCooldowns";
import {
  canonicalSpellId,
  lockCastsOf,
  playerTalentIdSets,
  unitCooldownEntry,
  unitCooldownReadiness,
} from "./cooldowns";
import {
  METAMORPHOSIS_LANDING_ID,
  PRESS_LANDING_LAG_S,
} from "./offensiveAuraOccurrences";
import { PROVEN, stackOn,STANDING } from "./stackReadiness";

/**
 * One entry per button; an entry with several ids is one cooldown seen under
 * several ids — Wild Charge's three forms share DB2 cooldown category 1205
 * (15 s), The Hunt has a second cast id in 12.1, Chi Torpedo replaces Roll
 * and Shimmer replaces Blink. Reading them apart called a Feral Druid's Wild
 * Charge "ready" 3 s after the cat-form cast because the bear-form id had not
 * been cast yet (138e632d @138).
 */
/** @internal exported for test/gapClosers.test.ts (every button resolves to
 * a cooldown row or is a pinned unknown) */
export const GAP_CLOSER_BUTTONS: ReadonlyArray<readonly string[]> = [
  ["100"], // Charge (Warrior)
  // Heroic Leap: 6544 is the spell and carries the cooldown row, but the
  // SPELL_CAST_SUCCESS a Warrior logs is 52174 (605-file scan, casts by a
  // kick's source in the 3 s before it: 6544 x0, 52174 x19) — with 6544 alone
  // the button was never "seen" and the leap never closed the advice
  // (49643222 @154.9: Heroic Leap then Pummel read `outRangeable=yes`).
  ["6544", "52174"], // Heroic Leap (Warrior)
  // Intervene (Warrior: charges to an ally, 11 casts in that scan) and
  // Interpose 1244088, its replacement on the same cooldown (codex
  // 85-tk-L10-T359-1c #3: 2202981c r1, charge impact 1244091 0.5 s later)
  ["3411", "1244088"],
  ["195072"], // Fel Rush (Demon Hunter)
  // The Hunt (Demon Hunter; 12.1 second cast id). Predator's Wake 1259431 is
  // its button under Demonsurge — DB2 Category 2427 (one 90 s cooldown) and
  // the same Effect 96 CHARGE → 1246169 (F20 D23)
  ["370965", "1246167", "1259431"],
  ["232893"], // Felblade (Demon Hunter)
  // Metamorphosis: 191427 carries the cooldown, the logged cast is 200166
  // (the same scan: 191427 x0, 200166 x6)
  ["191427", "200166"], // Metamorphosis (Havoc: leaps to the chosen spot)
  ["36554"], // Shadowstep (Rogue)
  ["185438"], // Shadowstrike (Subtlety: teleports to the target from stealth)
  ["195457"], // Grappling Hook (Outlaw)
  // Wild Charge (caster / Cat / Bear / Travel form). Travel form's 102417 is
  // a forward leap on the same cooldown (codex 85-tk-L10-T359-1 #1: 4d147ebf
  // r0, a Feral's 102417 at 108.6 s read neither as "just used" nor as
  // spent); Moonkin's 102383 hops BACK and is not on the list.
  ["102401", "49376", "16979", "102417"],
  ["109132", "115008"], // Roll / Chi Torpedo (Monk)
  ["101545"], // Flying Serpent Kick (Windwalker)
  ["190925"], // Harpoon (Survival Hunter)
  ["196884"], // Feral Lunge (Enhancement Shaman)
  ["1953", "212653"], // Blink / Shimmer (Mage)
  ["30151"], // Pursuit (Felguard — the unit that casts Axe Toss)
];

/** @internal exported for data/curatedIdRegistry (corpus rot scan) */
export const GAP_CLOSER_SPELL_IDS: ReadonlySet<string> = new Set(
  GAP_CLOSER_BUTTONS.flat(),
);

/** A gap-closer cast this long before the instant counts as "just used": the
 * kicker is already on their way (ruling A12: 1 s). */
export const GAP_CLOSER_USED_WINDOW_S = 1;

/** Listed ids whose cooldown DB2 does not give us: Shadowstep's is a charge
 * category the generator does not resolve, Shadowstrike has none (it needs
 * stealth instead). A unit seen casting one reads `unknown`. Pinned by
 * `test/gapClosers.test.ts` — when datagen learns one, the test goes red and
 * the id leaves this set. */
export const GAP_CLOSER_COOLDOWN_UNKNOWN_IDS: ReadonlySet<string> = new Set([
  "36554",
  "185438",
]);

export type GapCloserState =
  /** cast in the last `GAP_CLOSER_USED_WINDOW_S` */
  | { state: "used"; spellId: string; spellName: string; agoS: number }
  /** seen from this unit this round and at least one charge up */
  | { state: "ready"; spellId: string; spellName: string }
  /** seen from this unit this round, cooldown not in DB2 — or known only as
   * the untalented base (no talent blob: a pet, a player without
   * COMBATANT_INFO talents) and not up by that number — cannot be ruled out */
  | { state: "unknown"; spellId: string; spellName: string }
  /** `gapCloserStateOver` only: cast between its two instants */
  | { state: "used-during"; spellId: string; spellName: string; afterS: number }
  /** `gapCloserStateOver` only: came off cooldown between its two instants */
  | { state: "ready-during"; spellId: string; spellName: string };

/**
 * The unit's gap-closer state at `atMs`, or null when none was just used,
 * ready or unknown.
 *
 * Three-state on purpose (codex review of the triage entry, 2026-09-30):
 *  - readiness is read at the instant (with the model's own
 *    `CD_INSTANT_SLACK_S`), not through `kitSpellReadyAt`, whose extra "a
 *    charge one reaction window earlier" test reads a Charge that recharged
 *    in the last second as not ready and would wrongly open the advice;
 *  - a gap-closer the unit was seen casting whose cooldown DB2 does not give
 *    (Shadowstep 36554) is `unknown`, and unknown closes;
 *  - a gap-closer the unit never cast this round is not in its kit as far as
 *    the log shows, and is not counted (the caller's wording says so).
 * Readiness is the shared cooldown model's (`unitCooldownAvailableAt` on
 * `unitCooldownEntry`, the presses before the instant: the ledger's press
 * identification, talent-resolved cooldown and charges, per-press effects —
 * Restless Blades on Grappling Hook, Time Spiral's free presses, a Wild
 * Charge pressed in another form — and its `CD_INSTANT_SLACK_S`), asked for
 * the id the unit pressed when DB2 gives that id a cooldown row (Shimmer,
 * Chi Torpedo, Wild Charge's forms), else for the button's first id with
 * one (Heroic Leap 6544 for its logged 52174). GH #159 / pipeline T359:
 * this reader paired its own cast list with the static `unitCooldownOf`
 * until 2026-11-29. When the unit's talents are not known (no talent blob)
 * the number is the untalented base, which can only be too LONG: "not up
 * by the base" is then `unknown`, not null (a Felguard's Pursuit read 15 s
 * with the owner's −5 s talent unapplied).
 */
export function gapCloserStateAt(
  unit: ICombatUnit,
  atMs: number,
  combat: AtomicArenaCombat,
): GapCloserState | null {
  const casts = listedCasts(unit);
  if (casts.length === 0) return null;
  const name = (id: string) =>
    getEnglishSpellName(id, casts.find((c) => c.spellId === id)?.spellName);
  const fromMs = atMs - GAP_CLOSER_USED_WINDOW_S * 1000;
  // a press is "just used" from its activation through the window past its
  // landing: the kicker is on the way the whole flight
  const used = gapCloserPresses(unit, combat, casts)
    .filter((p) => p.atMs <= atMs && p.landedMs >= fromMs)
    .sort((a, b) => b.atMs - a.atMs)[0];
  if (used)
    return {
      state: "used",
      spellId: used.spellId,
      spellName: name(used.spellId),
      agoS: (atMs - used.atMs) / 1000,
    };
  let unknown: GapCloserState | null = null;
  for (const ids of GAP_CLOSER_BUTTONS) {
    const b = gapCloserButtonAt(unit, combat, ids, atMs, casts);
    if (!b) continue;
    if (b.ready)
      return { state: "ready", spellId: b.spellId, spellName: name(b.spellId) };
    if (b.unknown)
      unknown ??= {
        state: "unknown",
        spellId: b.spellId,
        spellName: name(b.spellId),
      };
  }
  return unknown;
}

/**
 * One button's readiness at `atMs` — what `gapCloserStateAt` folds over
 * `GAP_CLOSER_BUTTONS` once no press is "just used": `ready` (every entry of
 * the forms the unit pressed has a charge up), else `unknown` (a form with
 * no cooldown row, one form up and another down, or not up while the unit's
 * talents are not known), else neither — seen and down. Null when the unit
 * never pressed the button this round. Exported for scan5 t265
 * (`gapCloserPressedNotReady`, pipeline T265), which asks it just before
 * every press the game let through.
 */
export function gapCloserButtonAt(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  ids: readonly string[],
  atMs: number,
  casts: ReturnType<typeof listedCasts> = listedCasts(unit),
): { ready: boolean; unknown: boolean; spellId: string } | null {
  // every form of the button the unit pressed this round, each asked on its
  // own entry; forms that share one cooldown resolve to the same entry. Two
  // cooldowns behind one button (The Hunt and Predator's Wake before
  // 12.1.5) are told apart only by the form the unit is in, which this
  // reader does not read: one up and the other down is `unknown` (codex
  // 85-tk-L10-T359-1 #3 a70ff89c r5, -1c #5 r0, -1d r2 — a `ready` named the
  // form the unit could not press, a null hid The Hunt back after Void
  // Metamorphosis).
  const seen = [
    ...new Set(
      casts.filter((c) => ids.includes(c.spellId!)).map((c) => c.spellId!),
    ),
  ];
  if (seen.length === 0) return null; // never seen from this unit this round
  const atS = (atMs - combat.startTime) / 1000;
  let unpriced = false; // a form with no cooldown row cannot be ruled out
  const upByEntry = new Map<unknown, { up: boolean; id: string }>();
  for (const seenId of seen) {
    const askId = buttonEntryId(ids, seenId);
    const ready = buttonReadyAt(unit, combat, ids, seenId, atS);
    if (ready === undefined) {
      unpriced = true;
      continue;
    }
    const key = unitCooldownEntry(unit, combat, askId!) ?? seenId;
    if (!upByEntry.has(key)) upByEntry.set(key, { up: ready, id: seenId });
  }
  const forms = [...upByEntry.values()];
  const up = forms.filter((f) => f.up);
  if (!unpriced && up.length > 0 && up.length === forms.length)
    return { ready: true, unknown: false, spellId: up[0]!.id };
  const talentsKnown = playerTalentIdSets(unit).talentedSpellIds !== null;
  return {
    ready: false,
    unknown: unpriced || up.length > 0 || !talentsKnown,
    spellId: up[0]?.id ?? seen[0]!,
  };
}

/** The unit's SPELL_CAST_SUCCESS rows of a listed id. */
function listedCasts(unit: ICombatUnit) {
  return (unit.spellCastEvents ?? []).filter(
    (e) =>
      e.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      !!e.spellId &&
      GAP_CLOSER_SPELL_IDS.has(e.spellId),
  );
}

/** The entry `seenId` is priced on: its own (aliases resolve to their
 * canonical entry), else the button's first id with a cooldown row. */
function buttonEntryId(ids: readonly string[], seenId: string) {
  return effectiveCooldownSeconds(seenId) !== undefined
    ? seenId
    : ids.find((id) => effectiveCooldownSeconds(id) !== undefined);
}

function buttonReadyAt(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  ids: readonly string[],
  seenId: string,
  atS: number,
): boolean | undefined {
  const askId = buttonEntryId(ids, seenId);
  const inHand = buttonReadiness(unit, combat, askId, atS);
  return inHand && STANDING.ready(inHand);
}

const buttonReadiness = (
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  askId: string | undefined,
  atS: number,
) =>
  askId === undefined
    ? undefined
    : unitCooldownReadiness(unit, combat, askId, atS, { before: true });

/**
 * With the action stack on: the gap-closers "none of theirs was to be had"
 * over a kicked cast stands on — every one the unit pressed this round, and
 * whether the stack bears out at each instant `gapCloserStateOver` asks that
 * it was gone.
 */
export function gapClosersAway(
  unit: ICombatUnit,
  fromMs: number,
  toMs: number,
  combat: AtomicArenaCombat,
): AccusedButton[] {
  if (!stackOn()) return [];
  const casts = listedCasts(unit);
  const asked = [
    fromMs,
    ...spendInstantsIn(unit, combat, casts, fromMs, toMs),
    toMs,
  ];
  return [...new Set(casts.map((c) => c.spellId!))].map((spellId) => {
    const ids = GAP_CLOSER_BUTTONS.find((b) => b.includes(spellId))!;
    const askId = buttonEntryId(ids, spellId);
    return {
      holderId: unit.id,
      spellId,
      name: getEnglishSpellName(spellId),
      atS: (fromMs - combat.startTime) / 1000,
      proven: asked.every((ms) => {
        const r = buttonReadiness(
          unit,
          combat,
          askId,
          (ms - combat.startTime) / 1000,
        );
        return r !== undefined && PROVEN.down(r);
      }),
    };
  });
}

/** …and, where one of them was up (`gapCloserStateOver`), that one, and
 * whether the stack bears it out. */
export function gapCloserUp(
  unit: ICombatUnit,
  state: GapCloserState | null,
  fromMs: number,
  toMs: number,
  combat: AtomicArenaCombat,
): AccusedButton | undefined {
  if (!stackOn() || (state?.state !== "ready" && state?.state !== "ready-during"))
    return undefined;
  const { spellId, spellName } = state;
  const ids = GAP_CLOSER_BUTTONS.find((b) => b.includes(spellId))!;
  const asked =
    state.state === "ready"
      ? [fromMs]
      : [...spendInstantsIn(unit, combat, listedCasts(unit), fromMs, toMs), toMs];
  return {
    holderId: unit.id,
    spellId,
    name: spellName,
    atS: (fromMs - combat.startTime) / 1000,
    proven: asked.some((ms) => {
      const atS = (ms - combat.startTime) / 1000;
      const r = buttonReadiness(unit, combat, buttonEntryId(ids, spellId), atS);
      return r !== undefined && PROVEN.ready(r);
    }),
  };
}

/**
 * The unit's gap-closer presses: its listed SUCCESS rows, each from the
 * instant it was pressed to the row. A Metamorphosis is logged by its
 * landing 200166 up to `PRESS_LANDING_LAG_S` after the press the shared
 * model dates at its 162264 aura: the press runs from that activation —
 * the leap is "just used" the whole flight and timed from the press (codex
 * 85-tk-L10-T359-1 #2, -1b #1 / #5: d5f35ce9 r0). An activation the model
 * holds only as an upper bound (`timedAtLatest`) moves nothing (-1c #7).
 * Presses the model counts on a button that are no listed row (Moonkin's
 * backward 102383 on Wild Charge's category) spend it — readiness reads
 * them — but are no gap-closer use (-1b #4, -1c #2 / #4).
 */
function gapCloserPresses(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  casts: ReturnType<typeof listedCasts>,
): Array<{ atMs: number; landedMs: number; spellId: string }> {
  const meta = casts.some((c) => c.spellId === METAMORPHOSIS_LANDING_ID)
    ? unitCooldownEntry(unit, combat, METAMORPHOSIS_LANDING_ID)
    : undefined;
  const activations = (meta?.casts ?? [])
    .filter((c) => !c.timedAtLatest)
    .map((c) => combat.startTime + c.timeSeconds * 1000);
  return casts.map((c) => {
    const landedMs = c.logLine.timestamp;
    const activation =
      c.spellId === METAMORPHOSIS_LANDING_ID
        ? activations
            .filter(
              (a) =>
                a <= landedMs && a >= landedMs - PRESS_LANDING_LAG_S * 1000,
            )
            .sort((a, b) => b - a)[0]
        : undefined;
    // pipeline T510 (codex -1 #2): a Time Spiral free leap's row is its
    // landing; the press is the aura's REMOVED, the instant its [PRESS] line
    // and the ledger keep (`timeSpiralPressInstantMs`, d90bd21f r3: pressed
    // 16.768 s, landed 17.389 s — "used" the whole flight)
    const button = canonicalSpellId(c.spellId!);
    const freePress = timeSpiralPressInstantMs(
      unit,
      button,
      (unit.spellCastEvents ?? [])
        .filter(
          (r) =>
            r.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            !!r.spellId &&
            canonicalSpellId(r.spellId) === button,
        )
        .map((r) => r.logLine.timestamp),
      landedMs,
    );
    return {
      atMs: activation ?? freePress ?? landedMs,
      landedMs,
      spellId: c.spellId!,
    };
  });
}

/** The unit's gap-closer presses (`gapCloserPresses` over its listed rows):
 * the instants the reader dates a press at — exported for scan5 t265, which
 * asks `gapCloserButtonAt` just before each. */
export function gapCloserPressesOf(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
): Array<{ atMs: number; landedMs: number; spellId: string }> {
  return gapCloserPresses(unit, combat, listedCasts(unit));
}

/** The instants inside (`fromMs`, `toMs`] the shared model spends a seen
 * button: readiness inside a span can end at one without a listed press
 * (-1c #1: 1d9b0cbe r5, Wild Charge back at 101.4 s and spent backward at
 * 101.558 s) — the reader asks just before each. */
function spendInstantsIn(
  unit: ICombatUnit,
  combat: AtomicArenaCombat,
  casts: ReturnType<typeof listedCasts>,
  fromMs: number,
  toMs: number,
): number[] {
  const out: number[] = [];
  const seenIds = new Set(casts.map((c) => c.spellId!));
  for (const ids of GAP_CLOSER_BUTTONS)
    for (const seenId of ids.filter((id) => seenIds.has(id))) {
      const askId = buttonEntryId(ids, seenId);
      const entry =
        askId === undefined
          ? undefined
          : unitCooldownEntry(unit, combat, askId);
      for (const c of entry ? lockCastsOf(entry) : []) {
        const atMs = combat.startTime + c.timeSeconds * 1000;
        if (atMs > fromMs && atMs <= toMs) out.push(atMs);
      }
    }
  return out.sort((a, b) => a - b);
}

/**
 * The same question over a span — a kicked cast, from its start to the kick:
 * could the unit have closed the gap at any point of it? The state at
 * `fromMs` when there is one; otherwise a gap-closer cast inside
 * (`fromMs`, `toMs`] (`used-during`), or one that was up by `toMs`
 * (`ready-during`), or unknown there. Reading the start alone left the advice
 * open for a Warrior whose Charge came back 0.1 s into the cast and was
 * pressed before the Pummel (pre-review of the batch; 605-file scan: three
 * `yes` lines where the source cast a listed gap-closer in the 3 s before
 * its kick — 0284fcd9 @97.4 Grappling Hook, d5f35ce9 @29.6 Charge, be070452
 * @116.2 Fel Rush).
 */
export function gapCloserStateOver(
  unit: ICombatUnit,
  fromMs: number,
  toMs: number,
  combat: AtomicArenaCombat,
): GapCloserState | null {
  const atStart = gapCloserStateAt(unit, fromMs, combat);
  // a cast inside the span says more than "unknown" at its start
  if ((atStart && atStart.state !== "unknown") || !(toMs > fromMs))
    return atStart;
  const during = gapCloserPresses(unit, combat, listedCasts(unit))
    .filter((p) => p.atMs > fromMs && p.atMs <= toMs)
    .sort((a, b) => a.atMs - b.atMs)[0];
  if (during)
    return {
      state: "used-during",
      spellId: during.spellId,
      spellName: getEnglishSpellName(during.spellId),
      afterS: (during.atMs - fromMs) / 1000,
    };
  if (atStart) return atStart;
  for (const spendMs of spendInstantsIn(
    unit,
    combat,
    listedCasts(unit),
    fromMs,
    toMs,
  )) {
    const before = gapCloserStateAt(unit, spendMs, combat);
    if (before?.state === "ready")
      return {
        state: "ready-during",
        spellId: before.spellId,
        spellName: before.spellName,
      };
  }
  const atEnd = gapCloserStateAt(unit, toMs, combat);
  return atEnd?.state === "ready"
    ? {
        state: "ready-during",
        spellId: atEnd.spellId,
        spellName: atEnd.spellName,
      }
    : atEnd;
}
