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
import {
  DefensiveState,
  pressedShieldRunReader,
} from "./defensiveLifecycle";
import {
  KW_OWN_ROTATIONAL_ABSORB_AURA_IDS,
  readDefensiveAuraIntervals,
} from "./enemyDefensives";
import { isDeferralAbsorb } from "./incomingPressure";
import { summonOwnerById } from "./summonOwner";

export { ownPressedShieldRunSpansMs } from "./defensiveLifecycle";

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
  state: DefensiveState | null = new DefensiveState(),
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
  const intervals = readDefensiveAuraIntervals(
    target,
    team,
    combat,
    state ?? undefined,
  );
  const ofSpell = (spellId: string) =>
    intervals.filter((o) => o.spellId === spellId);
  const read = pressedShieldRunReader(state ?? undefined);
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
