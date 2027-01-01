import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { SAVE_CAST_AURA_PAIR_S } from "@gladlog/analysis/src/utils/auraIntervals";
import { ENEMY_DEF_NO_PRESS_TAG } from "@gladlog/analysis/src/utils/enemyDefensives";
import { GIFT_QUEEN_PAIR_MS, isGiftQueenMarker } from "@gladlog/analysis/src/utils/hiddenPress";
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["giftQueenAsPress", "giftQueenSameMs"] as const;

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const name = getEnglishSpellName("228049");
  for (const unit of ctx.players as ICombatUnit[]) {
    for (const a of unit.auraEvents ?? []) {
      if (a.spellId !== "228049") continue;
      const ms = a.logLine.timestamp;
      // Count exact raw coincidences independently of the production predicate.
      if (a.srcUnitId === unit.id && a.destUnitId === unit.id &&
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          unit.auraEvents.some(e => e.spellId === "393879" &&
            e.srcUnitId === unit.id && e.destUnitId === unit.id &&
            e.logLine.event === LogEvent.SPELL_AURA_APPLIED && e.logLine.timestamp === ms) &&
          !(unit.spellCastEvents ?? []).some(c => c.spellId === "228049" &&
            c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
            Math.abs(c.logLine.timestamp - ms) <= SAVE_CAST_AURA_PAIR_S * 1000))
        ctx.bump("giftQueenSameMs");
      if (!isGiftQueenMarker(unit, a)) continue;
      const second = Math.floor((ms - ctx.start) / 1000);
      const pid = ctx.pidOf(unit.name);
      ctx.bump("giftQueenAsPress");
      for (const line of ctx.lines) {
        const m = /^\s*(\d+:\d\d)\s+(.+)$/.exec(line);
        if (!m || secOf(m[1]!) !== second) continue;
        const body = m[2]!;
        const wrong = unit.reaction !== ctx.owner.reaction
          ? pid !== undefined && /^\[ENEMY DEF\]\s+(\d+)\b/.exec(body)?.[1] === pid &&
            body.includes(`: ${name} (`) && !body.includes(ENEMY_DEF_NO_PRESS_TAG)
          : unit.id === ctx.owner.id
            ? body.replace(/\s+/g, " ").startsWith(`[YOU] [CD] ${name}`)
            : pid !== undefined && /^\[TEAM\] \[CD\]\s+(\d+)\b/.exec(body)?.[1] === pid && body.includes(`: ${name}`);
        if (wrong)
          ctx.violate("giftQueenAsPress", "228049", ms, `${pid}#${ms}`,
            `Gift within ${GIFT_QUEEN_PAIR_MS} ms printed as a Queen press`, line);
      }
    }
  }
}
