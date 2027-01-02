import {
  CombatUnitClass,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import sources from "../data/rechargeSources.json";
import type { IAuraInterval } from "./auraIntervals";

/**
 * How fast a Demon Hunter's haste-scaled cooldowns recover, and which of them
 * are haste-scaled at all. Numbers are from 175 logs (536 Havoc / 419 Devourer
 * player-rounds), DB2 12.1.7.71319.
 */

/** Auras that are a percent of haste while up: SpellEffect aura 193, value
 * read from the row named beside each. Checked in both directions on Havoc's
 * Felblade, Blade Dance / Death Sweep and Immolation Aura (4,140 / 6,520 /
 * 1,663 presses): "late" is a press more than 0.5 s before the modelled
 * return, "early" a "not yet recovered" refusal (recorder only; no global
 * cooldown, cast bar or kick lockout running) while the model says ready.
 * Felblade's figures price Unhindered Assault's reset by Vengeful Retreat,
 * which the ledger does not read.
 *                          late                  early
 *   rating haste only      734 / 1,181 / 462     12 / 2 / 3 of 121 / 46 / 15
 *   all auras              1 / 2 / 3             12 / 3 / 3
 *   all but 162264         366 / 638 / 251       12 / 2 / 3
 *   all but 442688         184 / 338 / 116       12 / 2 / 3
 *   all but 343312         47 / 43 / 37          12 / 2 / 3
 *   all but 10060          17 / 36 / 23          12 / 3 / 3
 *   every aura +5 points   0 / 0 / 0             18 / 4 / 5
 * and presses within 0.25 s of the return, the sharper sign of too much
 * haste: 95 / 311 / 19 with all auras, 1 / 15 / 0 with 5 points more. */
const FIXED_HASTE: Readonly<
  Record<string, { pct: number; spec?: CombatUnitSpec }>
> = {
  // 271791, Metamorphosis
  "162264": { pct: 20, spec: CombatUnitSpec.DemonHunter_Havoc },
  // 845008, Furious Gaze
  "343312": { pct: 8, spec: CombatUnitSpec.DemonHunter_Havoc },
  "442688": { pct: 8 }, // 1138072, Thrill of the Fight
  // 1155057; holders' pairs inside (-0.5, -0.15) s of the return 24 -> 3 of
  // 289. The tooltip gives the haste to Havoc only (`$?a212612`) and the
  // Devourer corpus does not settle it, so the Devourer gets none.
  "453314": { pct: 5, spec: CombatUnitSpec.DemonHunter_Havoc },
  "154797": { pct: 1 }, // 214833, Touch of Elune by night
  "10060": { pct: 20 }, // Power Infusion, as in `rechargeHaste.ts`
};

/** Auras whose haste grows with their stacks, for a holder of `talent`.
 *  - Emptiness 1242492: "Every soul consumed in Void Metamorphosis grants
 *    0.25% haste, up to 25%" (effect 1242026; 100 stacks of 1242504).
 *    Reap, Umbral Blade holders (3,776 presses, Mass Acceleration not priced):
 *    late 153 without it, 57 with; early 4 of 42 either way.
 *  - Swift Erasure 1253668: 2 % per stack of Voidfall (effect 1259589, a flat
 *    modifier on label 5652). Late 99 without it, 57 with; early 4 and 4.
 */
const STACKED_HASTE: Readonly<
  Record<string, { pctPerStack: number; talent: string }>
> = {
  "1242504": { pctPerStack: 0.25, talent: "1242492" },
  "1256301": { pctPerStack: 2, talent: "1253668" },
  "1256302": { pctPerStack: 2, talent: "1253668" },
  "1256322": { pctPerStack: 2, talent: "1253668" },
};

const UMBRAL_BLADE = "1272842";
/**
 * Devourer spells whose recovery DB2's spec-wide rows call hasted and the log
 * does not: spell -> the talent that hastes it after all, or null.
 *
 * The spec passive 1213636 covers Reap, Cull, Pierce the Veil and Soul
 * Immolation with an aura 416 row (1195347, class mask), "cooldown scaled by
 * haste". None of them has a cooldown: each
 * recovers by a charge category (2409, 2426, 2450), which aura 457 scales, and
 * the passive's one 457 row (1195348) names category 1612, Throw Glaive. Reap's
 * category is named by Umbral Blade's row 1286159 ("Reap's cooldown is reduced
 * by your Haste"), so only its holders get it. This is a Devourer table and no
 * rule for 416: other classes have charge spells that only a 416 row covers.
 *
 * Corpus, plain against hasted: Reap without Umbral Blade (3,685 presses, give-
 * backs priced) late 0 either way, early 1 against 6 of 8, within 0.25 s of
 * the return 121 against 17; Voidblade early 4 against 7 of 28, and 231 pairs
 * with no reset between never under 30.00 s at rating haste up to 1.40; Soul
 * Immolation (1,644 presses) late 0, early 5 against 7 of 18.
 */
const DEVOURER_HASTE_TALENT: Readonly<Record<string, string | null>> = {
  "1226019": UMBRAL_BLADE,
  "1245453": UMBRAL_BLADE,
  "1225826": UMBRAL_BLADE,
  "1245412": null,
  "1245483": null,
  "1241937": null,
};

/** Void Ray is hasted by the same 416 row. Its own DB2 row has no cooldown
 * (`demonHunterFormCooldown.ts`), so the generated table leaves it out. */
const VOID_RAY = "473728";

export const demonHunterHasteIds = [
  VOID_RAY,
  ...Object.keys(FIXED_HASTE),
  ...Object.entries(STACKED_HASTE).flatMap(([id, r]) => [id, r.talent]),
  UMBRAL_BLADE,
  ...Object.keys(DEVOURER_HASTE_TALENT),
];

/** Does this Demon Hunter's `spellId` recover by haste? Undefined where the
 * spec-wide DB2 reading (`isHasteScaledCooldown`) stands. */
export function demonHunterHasteScaled(
  unit: Pick<ICombatUnit, "class" | "spec">,
  spellId: string,
  holds: (talentId: string) => boolean,
): boolean | undefined {
  if (
    unit.class !== CombatUnitClass.DemonHunter ||
    unit.spec !== CombatUnitSpec.DemonHunter_Devourer
  )
    return undefined;
  if (spellId === VOID_RAY) return true;
  const talent = DEVOURER_HASTE_TALENT[spellId];
  if (talent === undefined) return undefined;
  return talent !== null && holds(talent);
}

export interface IHasteWindow {
  fromSeconds: number;
  toSeconds: number;
  mult: number;
}

/**
 * The unit's haste beyond its rating, as disjoint windows of one factor each:
 * haste sources multiply, and `warpClock` would add overlapping windows.
 * `intervals` are the unit's own auras (`buildAuraIntervals`), which carry the
 * round-start list and unlogged ends; the stack counts come from its dose
 * rows. Nothing at or after `endMs` is read.
 */
export function demonHunterHasteWindows(
  unit: Pick<ICombatUnit, "id" | "class" | "spec" | "auraEvents">,
  intervals: ReadonlyMap<string, readonly IAuraInterval[]>,
  startMs: number,
  endMs: number,
  holds: (talentId: string) => boolean,
): IHasteWindow[] {
  // Vengeance is unmeasured (6 player-rounds): it keeps its rating alone
  if (
    unit.spec !== CombatUnitSpec.DemonHunter_Havoc &&
    unit.spec !== CombatUnitSpec.DemonHunter_Devourer
  )
    return [];
  const endS = (endMs - startMs) / 1000;
  const spans: Array<{ id: string; from: number; to: number; pct: number }> =
    [];
  const add = (id: string, from: number, to: number, pct: number) => {
    const until = Math.min(to, endS);
    if (until > from && pct > 0) spans.push({ id, from, to: until, pct });
  };
  const fixed = Object.entries(FIXED_HASTE)
    .filter(([, r]) => r.spec === undefined || r.spec === unit.spec)
    .map(([id, r]) => [id, r.pct] as const);
  const lust = Object.entries(sources.bloodlust).map(
    ([id, row]) => [id, row[1]!] as const,
  );
  for (const [id, pct] of [...fixed, ...lust])
    for (const iv of intervals.get(id) ?? []) add(id, iv.fromS, iv.toS, pct);
  for (const [id, rule] of Object.entries(STACKED_HASTE)) {
    const runs = intervals.get(id);
    if (!runs?.length || !holds(rule.talent)) continue;
    const doses = (unit.auraEvents ?? [])
      .filter(
        (a) =>
          a.spellId === id &&
          a.destUnitId === unit.id &&
          a.logLine.timestamp < endMs &&
          (a.logLine.event === LogEvent.SPELL_AURA_APPLIED_DOSE ||
            a.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE) &&
          a.amount !== undefined,
      )
      .map((a) => ({
        s: (a.logLine.timestamp - startMs) / 1000,
        line: a.logLine.lineIndex ?? 0,
        stacks: a.amount!,
      }))
      .sort((a, b) => a.s - b.s || a.line - b.line);
    for (const iv of runs) {
      let from = iv.fromS;
      let stacks = 1;
      for (const d of doses) {
        if (d.s < iv.fromS || d.s >= iv.toS) continue;
        add(id, from, d.s, rule.pctPerStack * stacks);
        from = d.s;
        stacks = d.stacks;
      }
      add(id, from, iv.toS, rule.pctPerStack * stacks);
    }
  }
  const cuts = [...new Set(spans.flatMap((s) => [s.from, s.to]))].sort(
    (a, b) => a - b,
  );
  const out: IHasteWindow[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i]!;
    const to = cuts[i + 1]!;
    // one aura from two casters is one effect
    const up = new Map<string, number>();
    for (const s of spans)
      if (s.from <= from && s.to >= to)
        up.set(s.id, Math.max(up.get(s.id) ?? 0, s.pct));
    if (!up.size) continue;
    let mult = 1;
    for (const pct of up.values()) mult *= 1 + pct / 100;
    const last = out.at(-1);
    if (last && last.toSeconds === from && last.mult === mult)
      last.toSeconds = to;
    else out.push({ fromSeconds: from, toSeconds: to, mult });
  }
  return out;
}
