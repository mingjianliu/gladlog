/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, heal / aura rows) */
/**
 * scan5/t552.ts — pipeline T552 (GH #268 F2; b7f63b92 D2): a self press's
 * HP read past a heal its own aura row carries, when that aura row (and the
 * heal in its millisecond) leads the cast row by more than
 * `PRESS_EFFECT_LEAD_MS` (Survival of the Fittest's APPLIED and its
 * Exhilaration heal at 2:38.144, the cast row 74 ms later: the line printed
 * the healed 85 % for a 72 % press).
 *
 *  - `pressHpAuraLedSideHeal`: every `[YOU] [CD]   S (self: N% HP` and
 *    `[ENEMY DEF]   pid(…) (…): S (… (at N% HP)` line whose presser has a
 *    cast row of S within 1.5 s of the line's second and, in the window
 *    `PRESS_EFFECT_LEAD_MS` < lead ≤ `AURA_BEFORE_CAST_ROW_MAX_MS` before it,
 *    an APPLIED / REFRESH of S's own aura by the presser on itself with a
 *    direct heal of the presser's on itself in that millisecond — a heal of
 *    another spell (not S's name) that the presser never pressed this round
 *    and that rides, as a rule, at least two of S's activations (a cast row
 *    or own aura row of S at or up to `PRESS_EFFECT_LEAD_MS` after each of
 *    its heals, two or more cast rows of S within
 *    `AURA_BEFORE_CAST_ROW_MAX_MS` after them: the pairing rule of
 *    `hpAtPress`, re-read here off the rows — predicate-index "Not yet
 *    unified", 2026-12-08). A violation when N is not the presser's last reading before that
 *    heal (± 1; `hpReadingRows` / `hpReadingMaxHp`, the producer's rows).
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  hpReadingMaxHp,
  hpReadingRows,
} from "@gladlog/analysis/src/utils/advancedActions";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import { PRESS_EFFECT_LEAD_MS } from "@gladlog/analysis/src/utils/cooldowns";
import { LogEvent } from "@gladlog/parser-compat";

import {
  APPLIED,
  ev,
  type IRoundCtx,
  REFRESH,
  secOf,
  successesOf,
  tsOf,
} from "./ctx";

export const CHECKS = ["pressHpAuraLedSideHeal"] as const;

const YOU = /^\s*(\d+:\d\d)\s+\[YOU\] \[CD\]\s+(.+?) \(self: (\d+)% HP/;
const ENEMY =
  /^\s*(\d+:\d\d)\s+\[ENEMY DEF\]\s+(\d+)\([^)]*\) \([^)]*\): ([^→]+?) \(.*\(at (\d+)% HP\)/;
const HEAL = LogEvent.SPELL_HEAL as string;

export function run(ctx: IRoundCtx): void {
  for (const l of ctx.lines) {
    let m = YOU.exec(l);
    let unit: any;
    let name: string;
    let printed: number;
    let sec: number;
    if (m) {
      unit = ctx.owner;
      name = m[2]!;
      printed = +m[3]!;
      sec = secOf(m[1]!);
    } else {
      m = ENEMY.exec(l);
      if (!m) continue;
      unit = ctx.unitOfPid(m[2]);
      name = m[3]!.trim();
      printed = +m[4]!;
      sec = secOf(m[1]!);
    }
    if (!unit) continue;
    const lo = ctx.start + sec * 1000;
    const nameOf = (id: string | undefined, n?: string) =>
      getEnglishSpellName(id ?? "", n ?? "");
    const casts = successesOf(unit).filter(
      (c: any) =>
        nameOf(c.spellId, c.spellName) === name &&
        tsOf(c) >= lo - 1500 &&
        tsOf(c) < lo + 1000 + 1500,
    );
    for (const c of casts) {
      const castMs = tsOf(c);
      const sId = String(c.spellId);
      const auraRows = ((unit.auraEvents ?? []) as any[]).filter(
        (a) =>
          a.spellId === sId &&
          a.srcUnitId === unit.id &&
          (ev(a) === APPLIED || ev(a) === REFRESH),
      );
      const led = auraRows.find(
        (a) =>
          castMs - tsOf(a) > PRESS_EFFECT_LEAD_MS &&
          castMs - tsOf(a) <= AURA_BEFORE_CAST_ROW_MAX_MS,
      );
      if (!led) continue;
      const heals = ((unit.healIn ?? []) as any[]).filter(
        (h) =>
          ev(h) === HEAL &&
          h.srcUnitId === unit.id &&
          tsOf(h) === tsOf(led) &&
          nameOf(h.spellId, h.spellName) !== name,
      );
      const h = heals.find((x) => {
        const hName = nameOf(x.spellId, x.spellName);
        // never pressed this round
        if (
          successesOf(unit).some(
            (s: any) => nameOf(s.spellId, s.spellName) === hName,
          )
        )
          return false;
        // rides S's activations as a rule: every such heal of the unit's
        // has a cast / aura row of S after it within the lag, and they
        // cover at least two of S's cast rows
        const all = ((unit.healIn ?? []) as any[]).filter(
          (y) =>
            ev(y) === HEAL &&
            y.srcUnitId === unit.id &&
            nameOf(y.spellId, y.spellName) === hName,
        );
        const anchors = [
          ...successesOf(unit)
            .filter((s: any) => nameOf(s.spellId, s.spellName) === name)
            .map(tsOf),
          ...auraRows.map(tsOf),
        ];
        // `hpAtPress`' `inLead`: an activation row at or up to
        // `PRESS_EFFECT_LEAD_MS` after the heal
        const rides = (y: any) =>
          anchors.some(
            (a) => a >= tsOf(y) && a - tsOf(y) <= PRESS_EFFECT_LEAD_MS,
          );
        if (!all.every(rides)) return false;
        const castMsOfS = successesOf(unit)
          .filter((s: any) => nameOf(s.spellId, s.spellName) === name)
          .map(tsOf);
        const covered = new Set(
          all.flatMap((y) =>
            castMsOfS.filter(
              (a: number) =>
                a >= tsOf(y) && a - tsOf(y) <= AURA_BEFORE_CAST_ROW_MAX_MS,
            ),
          ),
        );
        return covered.size >= 2;
      });
      if (!h) continue;
      ctx.bump("pressHpAuraLedSideHeal");
      const hMs = tsOf(h);
      const hLine = h.logLine?.lineIndex;
      const rows = (hpReadingRows(unit) as any[]).filter(
        (a) =>
          a.advancedActorId === unit.id &&
          a.advancedActorMaxHp > 0 &&
          (tsOf(a) < hMs ||
            (tsOf(a) === hMs &&
              hLine !== undefined &&
              a.logLine?.lineIndex !== undefined &&
              a.logLine.lineIndex < hLine)),
      );
      const before = rows.at(-1);
      if (!before) continue;
      const want = Math.round(
        (100 * before.advancedActorCurrentHp) / hpReadingMaxHp(unit, before),
      );
      if (Math.abs(want - printed) <= 1) continue;
      ctx.violate(
        "pressHpAuraLedSideHeal",
        name,
        castMs,
        `${unit.name}#${name}#${sec}`,
        `${unit.name} ${name} at ${m[1]}: printed ${printed}% HP; the reading before its aura row's ${nameOf(h.spellId, h.spellName)} heal (${castMs - hMs} ms before the cast row) is ${want}%`,
        l.slice(0, 160),
      );
      break;
    }
  }
}
