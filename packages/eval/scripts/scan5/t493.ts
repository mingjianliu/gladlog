/* eslint-disable @typescript-eslint/no-explicit-any -- the legacy parse objects are untyped */
/**
 * scan5/t493.ts — pipeline ticket T493 (GH #258 C2, user ruling R128): an
 * offensive cooldown's DEBUFF sent back onto its own caster by a dispel
 * (Reverse Magic) is logged like a reflected one — the caster its source
 * and its target — with a SPELL_DISPEL of that debuff by the other side in
 * the same millisecond instead of a REFLECT miss row (299195e7 1:21). T301
 * reads only the REFLECT row.
 *
 *  - `sentBackOffensiveRow` (once per round): counted — every self-sourced,
 *    self-targeted application of an offensive cooldown's debuff that
 *    `reflectedOffensiveAuraRuns` does not key. Violation: a SPELL_DISPEL
 *    of that debuff by a unit of the other side within 1 s of it. Kinds:
 *    `dispelled by the other side, same ms`, `… within 100 ms`, `… within
 *    1 s`, each with the dispelling spell. Out of the total, `inventory |
 *    no dispel of it within 1 s`.
 *    A same-ms one the producer keys once it is handed the round's units
 *    (`reflectedOffensiveAuraRuns(unit, units)`) is counted and no
 *    violation: the fix's own reading.
 *  - `sentBackCopyPrinted`: counted — every such application with a dispel
 *    in the same millisecond, per owner context. Violation: a timeline
 *    line of the application's second that names the cooldown; kind = its
 *    tag.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  offensiveCdOfAura,
  reflectedOffensiveAuraRuns,
} from "@gladlog/analysis/src/utils/cooldowns";

import { fmtS, type IRoundCtx, tsOf } from "./ctx";

export const CHECKS = ["sentBackOffensiveRow", "sentBackCopyPrinted"] as const;
const NONE = "no dispel of it within 1 s";
export const OUT_OF_TOTAL: ReadonlySet<string> = new Set([
  `sentBackOffensiveRow|inventory | ${NONE}`,
]);

const TAG = /^\s*\d+:\d\d\s+((?:\[[A-Z][A-Z ]*\] ?)+)/;

export function run(ctx: IRoundCtx): void {
  const legacy: any = ctx.legacy;
  const all = Object.values(legacy.units ?? {}) as any[];
  const dispels: Array<{ t: number; aura: string; by: any; spell: string }> =
    [];
  for (const u of all)
    for (const a of (u.actionOut ?? []) as any[])
      if (a.logLine.event === "SPELL_DISPEL" && a.extraSpellId)
        dispels.push({
          t: tsOf(a),
          aura: String(a.extraSpellId),
          by: u,
          spell: String(a.spellId ?? ""),
        });
  if (dispels.length === 0) return;
  for (const u of ctx.players as any[]) {
    const keyed = new Set(
      reflectedOffensiveAuraRuns(u).map((r) => `${r.spellId}|${r.fromMs}`),
    );
    // …and the copies the producer keys with the round's units: REFLECT
    // rows or a dispel's send-back
    const sentBack = new Set(
      reflectedOffensiveAuraRuns(u, legacy.units).map(
        (r) => `${r.spellId}|${r.fromMs}`,
      ),
    );
    for (const a of (u.auraEvents ?? []) as any[]) {
      if (
        a.logLine.event !== "SPELL_AURA_APPLIED" ||
        a.auraType !== "DEBUFF" ||
        a.srcUnitId !== u.id ||
        a.destUnitId !== u.id ||
        !a.spellId
      )
        continue;
      const id = String(a.spellId);
      const cdId = offensiveCdOfAura(id, u.spec);
      const t = tsOf(a);
      if (cdId === undefined || keyed.has(`${id}|${t}`)) continue;
      if (t < ctx.start || t > ctx.end) continue;
      const near = dispels
        .filter(
          (d) =>
            d.aura === id &&
            d.by.reaction !== u.reaction &&
            Math.abs(d.t - t) <= 1000,
        )
        .sort((x, y) => Math.abs(x.t - t) - Math.abs(y.t - t))[0];
      const cd = getEnglishSpellName(cdId, cdId);
      const label = `${cd} ${cdId} ← ${id}`;
      const at = fmtS(Math.floor((t - ctx.start) / 1000));
      const fact = `${u.id}|${id}|${t}`;
      if (ctx.firstOwnerOfRound) {
        ctx.bump("sentBackOffensiveRow");
        const gap = near ? Math.abs(near.t - t) : undefined;
        if (!(gap === 0 && sentBack.has(`${id}|${t}`)))
          ctx.violate(
            "sentBackOffensiveRow",
            gap === undefined
              ? `inventory | ${NONE}`
              : `dispelled by the other side, ${gap === 0 ? "same ms" : gap <= 100 ? "within 100 ms" : "within 1 s"} (${getEnglishSpellName(near!.spell, near!.spell)})`,
            t,
            fact,
            `${label}: on ${u.name} at ${at}${near ? `; ${near.by.name}'s ${getEnglishSpellName(near.spell, near.spell)} dispelled it ${near.t - t} ms from the row` : ""}`,
          );
      }
      if (!near || near.t !== t) continue;
      ctx.bump("sentBackCopyPrinted");
      const sec = Math.floor((t - ctx.start) / 1000);
      ctx.lines.forEach((l, i) => {
        if (!l.trimStart().startsWith(`${at} `) || !l.includes(cd)) return;
        const tag = TAG.exec(l)?.[1]?.trim() ?? "(no tag)";
        ctx.violate(
          "sentBackCopyPrinted",
          tag,
          ctx.start + sec * 1000,
          `${fact}|line#${i}`,
          `${label}: sent back onto ${u.name} at ${at}`,
          l.trim().slice(0, 200),
        );
      });
    }
  }
}
