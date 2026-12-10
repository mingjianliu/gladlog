/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (auraEvents) */
/**
 * scan5/t560.ts — pipeline T560 (GH #268 J2; a8755977 D3): a de-DE owner's
 * presses refused under Mind Control ("Das geht nicht, während Euer Status
 * 'betört' ist.") were not read as control-refused — the text was missing
 * from `CONTROL_REJECT_REASONS`, so the `[CC ON TEAM]` line had no `pressed
 * during it:` clause. The table's completeness, per round (Curated-List
 * Completeness Rule, forward check):
 *
 *  - `controlReasonOffTable`: every owner SPELL_CAST_FAILED row made while
 *    exactly one control mechanic was up on the owner (`ccMechanicOf` of
 *    its `ccSpellIds` auras, APPLIED to REMOVED). Kind `m<mechanic> |
 *    <text>`: the reason text is in no reason table — not "not ready"
 *    (`NOT_READY_REASONS`), and `refusalWhy` has no wording for it (control /
 *    silence, range / movement / sight, a stopped bar, an item cooldown, a
 *    resource — codex 85-tk-L11-T560-1 #3: `Item is not ready yet` was
 *    scored) — nor a refusal no control causes (`NOT_A_CONTROL_REASON`). A
 *    text that keeps landing on one mechanic is a control reason the table
 *    lacks. A press in the millisecond its control went up or came off is
 *    inside it (the raw failed row has no line order; the producer's
 *    `pressedDuringControl` holds both ends — codex #4: 1215 2c8867a8 Dream
 *    Breath refused in Cyclone's REMOVED ms). The fact is the press: owner,
 *    ms and spell (codex #5).
 */
import { NOT_READY_REASONS } from "@gladlog/analysis/src/analysis/candidates/shared";
import { controlRejectKindOf } from "@gladlog/analysis/src/context/controlRejectedPresses";
import {
  REJECT_WHY_UNWORDED,
  refusalWhy,
} from "@gladlog/analysis/src/context/spellOutcomeLines";
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { ccMechanicOf } from "@gladlog/analysis/src/utils/spellMechanics";

import { APPLIED, ev, type IRoundCtx, REMOVED, tsOf } from "./ctx";

export const CHECKS = ["controlReasonOffTable"] as const;

/** refusals no control causes, met under one (1215: `No target`, the
 * press's target gone — codex 85-tk-L11-T560-1 #3; the arena's own
 * restriction, en / es / fr, the forms in the downloaded logs — codex -1b
 * #1: 605 Recuperate, 1215 Summon Stackable Stag) */
const NOT_A_CONTROL_REASON: ReadonlySet<string> = new Set([
  "No target",
  "You can't do that in an arena.",
  "No puedes hacer eso en una arena.",
  "Vous ne pouvez pas faire ça en arène.",
]);

export function run(ctx: IRoundCtx): void {
  const C = "controlReasonOffTable";
  const owner: any = ctx.owner;
  if (!owner) return;
  const rs = ctx.rawStreams();
  if (!rs.available) return;
  const failed = rs.castFailed.filter((f) => f.unitGuid === owner.id);
  if (failed.length === 0) return;
  // the owner's control auras as intervals, by mechanic
  const ivs: Array<{ from: number; to: number; mech: number }> = [];
  const open = new Map<string, { from: number; mech: number }>();
  for (const a of (owner.auraEvents ?? []) as any[]) {
    if (a.destUnitId !== owner.id) continue;
    const id = String(a.spellId ?? "");
    if (!ccSpellIds.has(id)) continue;
    const mech = ccMechanicOf(id);
    if (mech === undefined) continue;
    const key = `${id}|${a.srcUnitId}`;
    if (ev(a) === APPLIED) open.set(key, { from: tsOf(a), mech });
    else if (ev(a) === REMOVED) {
      const o = open.get(key);
      if (o) ivs.push({ from: o.from, to: tsOf(a), mech: o.mech });
      open.delete(key);
    }
  }
  for (const o of open.values())
    ivs.push({ from: o.from, to: Infinity, mech: o.mech });
  for (const f of failed) {
    const ms = ctx.start + f.tSeconds * 1000;
    const mechs = new Set(
      ivs.filter((iv) => iv.from <= ms && ms <= iv.to).map((iv) => iv.mech),
    );
    if (mechs.size !== 1) continue;
    ctx.bump(C);
    const reason = f.reason;
    if (
      controlRejectKindOf(reason) !== undefined ||
      NOT_READY_REASONS.has(reason) ||
      refusalWhy(reason) !== REJECT_WHY_UNWORDED ||
      NOT_A_CONTROL_REASON.has(reason)
    )
      continue;
    ctx.violate(
      C,
      `m${[...mechs][0]} | ${reason}`,
      ms,
      `${owner.id}#${Math.round(ms)}#${f.spellId}`,
      `${f.spellName} refused "${reason}" with control mechanic ${[...mechs][0]} up`,
    );
  }
}
