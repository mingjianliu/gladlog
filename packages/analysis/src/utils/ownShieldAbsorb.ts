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

import { castsOfEffectAura } from "../data/castEffectAuras";
import { getEnglishSpellName } from "../data/spellEffectData";
import { isButtonPress } from "./castCommitSpans";
import { KW_OWN_ROTATIONAL_ABSORB_AURA_IDS } from "./enemyDefensives";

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
 * target) and the hit came from one of `attackerIds`.
 * - Pressed only (ruling F20): the shield's aura is a button press, or the
 *   effect of one (`castsOfEffectAura`); a passive or proc shield is not.
 * - A rotational shield of the target's own (Power Word: Shield, Void
 *   Shield: `KW_OWN_ROTATIONAL_ABSORB_AURA_IDS`, user ruling 2026-10-21 (1))
 *   is not named.
 * - Two shields in one attempt are both named, each with its own amount.
 */
export function ownShieldAbsorbedIn(
  target: ICombatUnit,
  attackerIds: ReadonlySet<string>,
  fromMs: number,
  toMs: number,
): IOwnShieldAbsorbed[] {
  const bySpell = new Map<string, { absorbed: number; name?: string }>();
  for (const r of target.absorbsIn ?? []) {
    const event = r.logLine?.event;
    if (event !== undefined && event !== LogEvent.SPELL_ABSORBED) continue;
    if (r.srcUnitId !== target.id || !attackerIds.has(r.attackerId ?? ""))
      continue;
    const t = r.logLine.timestamp;
    if (t < fromMs || t >= toMs) continue;
    const id = String(r.spellId);
    if (KW_OWN_ROTATIONAL_ABSORB_AURA_IDS.has(id)) continue;
    if (!isButtonPress(id) && !castsOfEffectAura(id).some(isButtonPress))
      continue;
    const cur = bySpell.get(id) ?? { absorbed: 0, name: r.spellName };
    cur.absorbed += Math.abs(Number(r.absorbedAmount) || 0);
    bySpell.set(id, cur);
  }
  return [...bySpell]
    .filter(([, v]) => v.absorbed >= OWN_SHIELD_MIN_ABSORBED)
    .map(([spellId, v]) => ({
      spellId,
      name: getEnglishSpellName(spellId, v.name),
      absorbed: v.absorbed,
    }))
    .sort((a, b) => b.absorbed - a.absorbed);
}

/** `Holy Bulwark absorbed 297k` — whole thousands, rounded. */
export function ownShieldAbsorbedText(s: IOwnShieldAbsorbed): string {
  return `${s.name} absorbed ${Math.round(s.absorbed / 1000)}k`;
}
