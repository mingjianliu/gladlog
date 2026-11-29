/**
 * scan5/t375.ts — pipeline T375 (GH #225 section B).
 *
 * B7 (95d4affb 1:06 and 2:14): a Shadow Priest's guardian "Shadow" cast
 * Psychic Scream 8122 (SPELL_CAST_SUCCESS from its Creature GUID); the
 * landing read `5(RPaladin) ← Psychic Scream (by 2(SPriest)'s guardian)`
 * while the `[CC CAST]` row of the same cast read `Psychic Scream (by
 * 2(SPriest))` — the outgoing CC chain keys a summon's control on its owner,
 * and the row labelled that owner.
 *
 *  - `ccCastCasterLabel`: every `[CC CAST]` row whose first target has a
 *    landing line of the same spell inside the row's second or the next
 *    (`[CC ON ENEMY]` / `[SILENCE]`, `<target> ← <spell> (by <caster>)`):
 *    a violation when the two lines name the caster differently. Both are
 *    rendered text — the landing's label is the producer's own caster
 *    reading of the aura's source (`actorLabel`), so the check re-derives
 *    nothing.
 */
import { type IRoundCtx } from "./ctx";

export const CHECKS = ["ccCastCasterLabel"] as const;

const CC_CAST =
  /^\s*(\d+):(\d\d)\s+\[CC CAST\]\s+(.+?) \(by (.+?)\) → (.+?)(?: \[\d+ enemies\])?\s*$/;
const LANDING =
  /^\s*(\d+):(\d\d)\s+\[(?:CC ON ENEMY|SILENCE)\]\s+(.+?) ← (.+?) \(by (.+?)\)(?: |$)/;

export function run(ctx: IRoundCtx): void {
  const landings: Array<{
    t: number;
    target: string;
    spell: string;
    by: string;
  }> = [];
  for (const l of ctx.lines) {
    const m = LANDING.exec(l);
    if (m)
      landings.push({
        t: +m[1]! * 60 + +m[2]!,
        target: m[3]!,
        spell: m[4]!,
        by: m[5]!,
      });
  }
  for (const l of ctx.lines) {
    const m = CC_CAST.exec(l);
    if (!m) continue;
    const t = +m[1]! * 60 + +m[2]!;
    const spell = m[3]!;
    const by = m[4]!;
    const first = m[5]!.split(", ")[0]!;
    const landing = landings.find(
      (x) =>
        x.target === first && x.spell === spell && x.t >= t && x.t <= t + 1,
    );
    if (!landing) continue;
    ctx.bump("ccCastCasterLabel");
    if (landing.by !== by)
      ctx.violate(
        "ccCastCasterLabel",
        landing.by.includes("'s ") ? "summonAsOwner" : "other",
        ctx.start + t * 1000,
        `${t}:${spell}:${first}`,
        `[CC CAST] names ${by}, the landing names ${landing.by}`,
        l.trim().slice(0, 240),
      );
  }
}
