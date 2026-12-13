/**
 * What a kill attempt's target's own pressed shields absorbed of the
 * attacking team's hits inside the attempt — the `(<Shield> absorbed <N>k)`
 * a `FAILED: not enough damage` clause appends (pipeline T511, user ruling
 * R147 un-parking R18 for this class, 2026-12-04; GH #204). The gate
 * (scan5 fact11 `ownShieldNotPopped` / `ownShieldAbsorbedAmount`) reads the
 * same function, so the printed amount and the check cannot disagree.
 */
import type { ICombatUnit } from "@gladlog/parser-compat";
import { LogEvent } from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import type { DefensiveState } from "./defensiveLifecycle";
import {
  type ISaveAuraInterval,
  isStolenAuraAcquisition,
  KW_OWN_ROTATIONAL_ABSORB_AURA_IDS,
  ownPressedShieldSpansMs,
  saveAuraIntervals,
} from "./enemyDefensives";
import { isDeferralAbsorb } from "./incomingPressure";
import { isResyncBatchAt } from "./resyncBatch";
import { summonOwnerById } from "./summonOwner";

/**
 * Damage reduction the log writes as absorbs, which is no shield (user
 * ruling R168, 12-06: 「第一个我觉得就是不用算了」): Tranquility 740's own
 * SPELL_ABSORBED rows are the channel's damage reduction, so the
 * `not enough damage (<Shield> absorbed <N>k)` clause never names it (1215
 * 7b14969f r4 1:09–1:18 printed "Tranquility absorbed 107k"). DB2 cannot tell
 * it from a shield (740 carries aura 69, as every shield does), hence the
 * list. Completeness: of the absorb auras the clause named on 605 | 1215
 * (Holy Bulwark, First In, Last Out, Chi Cocoon, Sacrosanct Crusade,
 * Anti-Magic Shell, Ignore Pain, Celestial Brew, Tranquility), Tranquility is
 * the only reduction. Registered in curatedIdRegistry. A deferral shield's
 * rows (Time Dilation, Stretch Time: `isDeferralAbsorb`) are left out too —
 * user ruling FT-T02b (10-09): its SPELL_ABSORBED is not absorbed damage; the
 * same predicate, one more reader (T511-2 forward check: Time Dilation was
 * credited in 605 4 | 1215 2 attempts at >= 50k, printed in 0 | 0).
 */
export const ABSORB_LOGGED_REDUCTION_IDS: ReadonlySet<string> = new Set([
  "740", // Tranquility (Restoration Druid)
]);

/** A shield is named once it absorbed this much of the team's hits inside
 * the attempt (the D46 gate's floor since fact-audit 11, reused by R147). */
export const OWN_SHIELD_MIN_ABSORBED = 50_000;

export interface IOwnShieldAbsorbed {
  spellId: string;
  name: string;
  absorbed: number;
}

/**
 * The parts of one run of a shield aura on `holder` during which it is an
 * own pressed shield (`ownPressedShieldSpansMs`), with the run as the kill
 * windows read it: an end the builder inferred runs on while the log shows
 * the shield absorbing for its holder (up to its next application), a start
 * the log re-stated late (`isResyncBatchAt`) begins at its first absorb
 * since the previous run, a stolen copy counts for nothing, and the caster
 * is whoever pressed it. One reading for the kill windows' `defenseless`
 * spans and KILL ATTEMPTS' `ownShieldAbsorbedIn` (pipeline T511, codex
 * 85-tk-L6-T511-1: a Holy Bulwark 78 s past its press, a Chi Cocoon carried
 * by Enveloping Mist).
 */
export function ownPressedShieldRunSpansMs(
  holder: ICombatUnit,
  iv: ISaveAuraInterval,
  /** the holder's runs of one spell */
  intervalsOfSpell: (spellId: string) => readonly ISaveAuraInterval[],
  /** the holder's side */
  enemies: readonly ICombatUnit[],
  allUnits: readonly ICombatUnit[],
  matchStartMs: number,
): Array<{ fromMs: number; toMs: number }> {
  // an end the builder inferred (the official length — no REMOVED) is
  // no end while the log shows the shield still absorbing for its
  // holder (codex 20-F16-15 #1, 2d35e62f r1: Holy Bulwark pressed
  // 373.457 s, inferred to 393.457 s, its own absorbs at 398.3–402.8 s
  // — the span read defenseless 393.5–403.0 s)
  // …up to the shield's next application, whose own absorbs they are
  // (codex 20-F17-04 #1: a shield at 10 s with no REMOVED, re-applied
  // at 100 s, read 10–102 s off the second one's absorb)
  // (read only for an inferred end, over the holder's runs of this
  // spell alone — T39: every interval filtered the holder's whole list)
  const nextApplicationMs = (): number =>
    Math.min(
      Infinity,
      ...intervalsOfSpell(iv.spellId)
        .filter((o) => o.fromS > iv.fromS)
        .map((o) => matchStartMs + o.fromS * 1000),
    );
  let lastOwnAbsorbMs = -Infinity;
  if (iv.inferredEnd) {
    const nextMs = nextApplicationMs();
    lastOwnAbsorbMs = Math.max(
      -Infinity,
      ...(holder.absorbsIn ?? [])
        .filter(
          (a) =>
            a.spellId === iv.spellId &&
            a.srcUnitId === iv.srcUnitId &&
            a.timestamp > matchStartMs + iv.toS * 1000 &&
            a.timestamp < nextMs,
        )
        .map((a) => a.timestamp),
    );
  }
  const runEndMs = Math.max(matchStartMs + iv.toS * 1000, lastOwnAbsorbMs);
  // …and a start the log wrote late — the run re-stated when its unseen
  // holder came back (`isResyncBatchAt`) — is no start while the shield
  // was already absorbing for it before, back to its previous run's end
  // (fact11 D19, 7708f698 r0 1:06: an ally's no-target Void Shield
  // pressed at 33.018, the vanished rogue's absorbs from 33.471, its
  // APPLIED re-stated at 34.189 — 1.17 s after the press, past
  // `ALLY_SHIELD_PRESS_PAIR_MS`, and the run counted for nothing inside
  // `defenseless 1:14–1:22`)
  const loggedStartMs = matchStartMs + iv.fromS * 1000;
  const prevRunEndMs = (): number =>
    Math.max(
      -Infinity,
      ...intervalsOfSpell(iv.spellId)
        .filter((o) => o.toS < iv.fromS)
        .map((o) => matchStartMs + o.toS * 1000),
    );
  let runStartMs = loggedStartMs;
  if (isResyncBatchAt(holder, loggedStartMs)) {
    const prevEndMs = prevRunEndMs();
    runStartMs = Math.min(
      loggedStartMs,
      ...(holder.absorbsIn ?? [])
        .filter(
          (a) =>
            a.spellId === iv.spellId &&
            a.srcUnitId === iv.srcUnitId &&
            a.timestamp > prevEndMs &&
            a.timestamp < loggedStartMs,
        )
        .map((a) => a.timestamp),
    );
  }
  // the caster is whoever pressed it, on either side: a shield absorbs
  // the attackers' damage whoever cast it (T127, fact13 D35: b8a9f3e3 r0,
  // a priest's Void Shield went onto the warlock it had Mind-Controlled
  // in the ms the control ended, 118k, and absorbed 117k of the priest's
  // own team's damage inside `defenseless 0:56–1:12`)
  // …but not a copy the holder stole: it keeps its victim's caster as
  // its source, and a stolen shield does not count (user ruling
  // 2026-10-30, #167; batch review 80-PIPE-87-B78)
  // (checked from the reconstructed start: batch review 80-PIPE-97-B85)
  const shieldCaster = isStolenAuraAcquisition(
    holder,
    iv.spellId,
    runStartMs,
    loggedStartMs,
  )
    ? undefined
    : (enemies.find((u) => u.id === iv.srcUnitId) ??
      allUnits.find((u) => u.id === iv.srcUnitId));
  const shieldSpans = shieldCaster
    ? ownPressedShieldSpansMs(
        holder,
        iv.spellId,
        runStartMs,
        runEndMs,
        shieldCaster,
        loggedStartMs,
      )
    : [];
  return shieldSpans;
}

/**
 * The target's own pressed shields that absorbed at least
 * `OWN_SHIELD_MIN_ABSORBED` of the attackers' hits in [`fromMs`, `toMs`),
 * largest first. Read from the target's SPELL_ABSORBED rows: the shield is
 * the row's spell, the target put it on itself (the row's source is the
 * target) and the hit came from one of `attackers` or a summon one of them
 * owns (`summonOwnerById`, the one owner predicate: absorbsIn keeps the
 * pet's / guardian's own GUID as `attackerId`, so a bear's or a Dracthyr
 * Commando's hits are the team's hits — pipeline T511 review 2).
 * - Pressed only (ruling F20): a row counts when it falls in a pressed span
 *   of one of the target's own runs of that shield
 *   (`ownPressedShieldRunSpansMs` — the kill windows' `defenseless`
 *   reading): the shield's press or a press that carries it (Chi Cocoon
 *   with Enveloping Mist), within its lookback; a shield re-applying long
 *   after its press (Holy Bulwark's pulses) or a passive one does not.
 * - A rotational shield of the target's own (Power Word: Shield, Void
 *   Shield: `KW_OWN_ROTATIONAL_ABSORB_AURA_IDS`, user ruling 2026-10-21 (1))
 *   is not named.
 * - Two shields in one attempt are both named, each with its own amount.
 * - One shield under two aura ids is one entry (pipeline T653): Chi Cocoon
 *   406220 with Invoke Chi-Ji and 1260681 with the Enveloping Mists under
 *   it read `Chi Cocoon absorbed Ak; Chi Cocoon absorbed Bk`. The ids are
 *   told apart for the pressed spans; the amounts are summed under the name
 *   the clause prints, the floor is read on the sum, and the entry carries
 *   the id that absorbed most.
 */
export function ownShieldAbsorbedIn(
  target: ICombatUnit,
  /** the target's side */
  team: readonly ICombatUnit[],
  combat: {
    startTime: number;
    endTime: number;
    units?: Record<string, ICombatUnit>;
  },
  /** the attacking side's players; their summons count with them */
  attackers: readonly ICombatUnit[],
  fromMs: number,
  toMs: number,
  defensiveState?: DefensiveState,
): IOwnShieldAbsorbed[] {
  const allUnits = Object.values(combat.units ?? {}) as ICombatUnit[];
  const attackerIds = new Set<string>([
    ...attackers.map((a) => a.id),
    ...allUnits
      .filter((u) => summonOwnerById(allUnits, u.id, attackers) !== undefined)
      .map((u) => u.id),
  ]);
  const rows = (target.absorbsIn ?? []).filter((r) => {
    const event = r.logLine?.event;
    if (event !== undefined && event !== LogEvent.SPELL_ABSORBED) return false;
    if (r.srcUnitId !== target.id || !attackerIds.has(r.attackerId ?? ""))
      return false;
    const t = r.logLine.timestamp;
    return (
      t >= fromMs &&
      t < toMs &&
      !KW_OWN_ROTATIONAL_ABSORB_AURA_IDS.has(String(r.spellId)) &&
      !ABSORB_LOGGED_REDUCTION_IDS.has(String(r.spellId)) &&
      !isDeferralAbsorb({ spellId: String(r.spellId) })
    );
  });
  if (rows.length === 0) return [];
  const matchStartMs = combat.startTime;
  const intervals = saveAuraIntervals(target, team, combat);
  const ofSpell = (spellId: string) =>
    intervals.filter((o) => o.spellId === spellId);
  const read =
    defensiveState?.read.bind(defensiveState) ?? ownPressedShieldRunSpansMs;
  const spansOf = new Map<string, Array<{ fromMs: number; toMs: number }>>();
  const pressedSpans = (spellId: string) => {
    let spans = spansOf.get(spellId);
    if (!spans) {
      spans = ofSpell(spellId)
        .filter((iv) => iv.srcUnitId === target.id)
        .flatMap((iv) =>
          read(target, iv, ofSpell, team, allUnits, matchStartMs),
        );
      spansOf.set(spellId, spans);
    }
    return spans;
  };
  const bySpell = new Map<string, { absorbed: number; name?: string }>();
  for (const r of rows) {
    const id = String(r.spellId);
    const t = r.logLine.timestamp;
    if (!pressedSpans(id).some((s) => s.fromMs <= t && t <= s.toMs)) continue;
    const cur = bySpell.get(id) ?? { absorbed: 0, name: r.spellName };
    cur.absorbed += Math.abs(Number(r.absorbedAmount) || 0);
    bySpell.set(id, cur);
  }
  const byName = new Map<string, IOwnShieldAbsorbed & { top: number }>();
  for (const [spellId, v] of bySpell) {
    const name = getEnglishSpellName(spellId, v.name);
    const cur = byName.get(name);
    if (!cur) {
      byName.set(name, {
        spellId,
        name,
        absorbed: v.absorbed,
        top: v.absorbed,
      });
      continue;
    }
    cur.absorbed += v.absorbed;
    if (v.absorbed > cur.top) {
      cur.top = v.absorbed;
      cur.spellId = spellId;
    }
  }
  return [...byName.values()]
    .filter((v) => v.absorbed >= OWN_SHIELD_MIN_ABSORBED)
    .map(({ spellId, name, absorbed }) => ({ spellId, name, absorbed }))
    .sort((a, b) => b.absorbed - a.absorbed);
}

/** `Holy Bulwark absorbed 297k` — whole thousands, rounded. */
export function ownShieldAbsorbedText(s: IOwnShieldAbsorbed): string {
  return `${s.name} absorbed ${Math.round(s.absorbed / 1000)}k`;
}
