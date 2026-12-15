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
 *    exactly one control mechanic was up on the owner (`ccMechanicOf` of its
 *    `ccSpellIds` auras, APPLIED to REMOVED), or a logged silence alone
 *    (`isSilenceOnlyAura`; batch review 85-WSL-B293-2 #3) — a silence beside
 *    one control is read as that control (pipeline T678). Kind `m<mechanic> |
 *    <text>` / `silence | <text>`: the reason text is in no reason table — not
 *    "not ready" (`NOT_READY_REASONS`), and `refusalWhy` has no wording for it
 *    (control / silence, range / movement / sight, a stopped bar, an item
 *    cooldown, a resource — codex 85-tk-L11-T560-1 #3: `Item is not ready yet`
 *    was scored) — nor a refusal no control causes (`NOT_A_CONTROL_REASON`) —
 *    and it has the shape of the table's own texts (`controlShaped`: a shared
 *    prefix plus suffix with one of them over half the shorter — codex
 *    85-tk-L11-T560-1c #1: the 106 rows left on 605 + 1215 were weapon /
 *    stealth / pet / resource / combo-point requirements, none a control text;
 *    a new locale's template is the corpus forward check's, `t560ReasonScan`).
 *    A text that keeps landing on one mechanic is a control reason the table
 *    lacks. A press in the millisecond its control went up or came off is
 *    inside it (the raw failed row has no line order; the producer's
 *    `pressedDuringControl` holds both ends — codex #4: 1215 2c8867a8 Dream
 *    Breath refused in Cyclone's REMOVED ms). The fact is the press: owner, ms
 *    and spell (codex #5).
 */
import { NOT_READY_REASONS } from "@gladlog/analysis/src/analysis/candidates/shared";
import {
  CONTROL_REJECT_MECHANIC,
  CONTROL_REJECT_REASONS,
  controlRejectKindOf,
} from "@gladlog/analysis/src/context/controlRejectedPresses";
import {
  refusalWhy,
  REJECT_WHY_UNWORDED,
} from "@gladlog/analysis/src/context/spellOutcomeLines";
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { isSilenceOnlyAura } from "@gladlog/analysis/src/utils/cannotCastIntervals";
import { ccMechanicOf } from "@gladlog/analysis/src/utils/spellMechanics";

import { APPLIED, ev, type IRoundCtx, REMOVED, tsOf } from "./ctx";

export const CHECKS = ["controlReasonOffTable"] as const;

/** refusals no control causes, met under one (1215: `No target`, the
 * press's target gone — codex 85-tk-L11-T560-1 #3; the arena's own
 * restriction, en / es / fr / zh-CN, the forms in the downloaded logs —
 * codex -1b #1: 605 Recuperate, 1215 Summon Stackable Stag; -1c #2; the
 * table's own look-alikes left out on purpose, those shaped like its texts:
 * the player's immunity, a pacify) */
const NOT_A_CONTROL_REASON: ReadonlySet<string> = new Set([
  "No target",
  "You can't do that in an arena.",
  "No puedes hacer eso en una arena.",
  "Vous ne pouvez pas faire ça en arène.",
  "在竞技场内不能那么做。",
  "Can't do that while invulnerable",
  "无法在无敌时那样做",
  "Can't use that ability while pacified",
  "不能在平靜狀態使用這個能力",
]);

const TABLE_TEXTS: readonly string[][] = [
  ...new Set([
    ...CONTROL_REJECT_REASONS.control,
    ...CONTROL_REJECT_REASONS.silence,
    ...Object.keys(CONTROL_REJECT_MECHANIC),
  ]),
].map((t) => [...t]);

/** `reason` shares with one of the table's texts a prefix plus a suffix
 * covering at least half of the shorter of the two (code points: the
 * template around the state word — "Impossible lorsque vous êtes …(e)",
 * "无法在…时那样做", "… 중에는 불가능합니다.") */
export function controlShaped(reason: string): boolean {
  const r = [...reason];
  return TABLE_TEXTS.some((t) => {
    const n = Math.min(r.length, t.length);
    let pre = 0;
    while (pre < n && r[pre] === t[pre]) pre++;
    let suf = 0;
    while (suf < n - pre && r[r.length - 1 - suf] === t[t.length - 1 - suf])
      suf++;
    return pre + suf >= n / 2;
  });
}

const kindOf = (mech: number | "silence"): string =>
  mech === "silence" ? "silence" : `m${mech}`;

export function run(ctx: IRoundCtx): void {
  const C = "controlReasonOffTable";
  const owner: any = ctx.owner;
  if (!owner) return;
  const rs = ctx.rawStreams();
  if (!rs.available) return;
  const failed = rs.castFailed.filter((f) => f.unitGuid === owner.id);
  if (failed.length === 0) return;
  // the owner's control auras as intervals, by mechanic — and its logged
  // silences (`isSilenceOnlyAura`, the [SILENCE] line's own reading) as one
  // `silence` kind: a refusal under a silence alone is checked too (batch
  // review 85-WSL-B293-2 #3: 1215 2c8867a8 r3, Deep Breath refused under
  // Garrote - Silence at 11.977 and 12.071 was never read)
  const ivs: Array<{ from: number; to: number; mech: number | "silence" }> = [];
  const open = new Map<string, { from: number; mech: number | "silence" }>();
  for (const a of (owner.auraEvents ?? []) as any[]) {
    if (a.destUnitId !== owner.id) continue;
    const id = String(a.spellId ?? "");
    const mech = ccSpellIds.has(id)
      ? ccMechanicOf(id)
      : isSilenceOnlyAura(id)
        ? "silence"
        : undefined;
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
    // a silence beside a control is read as that one control, as before
    // the silence kind came in (pipeline T678: since bec992a6e a refusal
    // under a stun plus Garrote - Silence was two kinds and skipped); a
    // silence alone stays the `silence` kind
    if (mechs.size > 1) mechs.delete("silence");
    if (mechs.size !== 1) continue;
    ctx.bump(C);
    const reason = f.reason;
    if (
      controlRejectKindOf(reason) !== undefined ||
      NOT_READY_REASONS.has(reason) ||
      refusalWhy(reason) !== REJECT_WHY_UNWORDED ||
      NOT_A_CONTROL_REASON.has(reason) ||
      !controlShaped(reason)
    )
      continue;
    ctx.violate(
      C,
      `${kindOf([...mechs][0]!)} | ${reason}`,
      ms,
      `${owner.id}#${Math.round(ms)}#${f.spellId}`,
      `${f.spellName} refused "${reason}" with ${[...mechs][0] === "silence" ? "a silence" : `control mechanic ${[...mechs][0]}`} up`,
    );
  }
}
