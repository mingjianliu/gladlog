/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t305.ts — pipeline T305 (codex 85-tk-L3-T280-1g, real-log): a
 * `[HEALER EXPOSURE]` line lists the controls that threaten the team's
 * healer at a burst window, and the threat filter never asked whether the
 * healer could be the control's target then.
 *
 *  - `exposureThreatUntargetable`: every `IN LoS:` threat of a `[HEALER
 *    EXPOSURE]` line, against the owner side's healer, at the window's
 *    instant (the producer's own aligned burst window whose floored start is
 *    the line's second — `reconstructEnemyCDTimeline`, what
 *    `computeHealerExposureEvents` reads; not its exposure entries, which the
 *    T305 fix drops).
 *    · kind `healer not targetable: <aura>` — the producer's own predicate
 *      (`healerUntargetableAt`: stealthed — Prowl, Shadowmeld, over at the
 *      holder's first own action — or under an untargetable / unseen aura)
 *      says the healer was no target at the instant; <aura> names the aura
 *      up then (count first, 605 4fbd93ad8: 43 lines on the wider reading
 *      of every `STEALTH_STATE_AURA_IDS` interval).
 *      5376e795 r1 0:02: Cyclone and Hammer of Justice listed against a
 *      druid in Prowl (0:00.042–0:03.601).
 *    · kind `out-of-combat control on a healer in combat` — Sap (the one
 *      `OUT_OF_COMBAT_ONLY_CONTROL_IDS` control) listed at or after the
 *      healer's first blow with the enemy team (`healerInCombatFromMs`, the
 *      producer's own; user ruling 2026-11-27, option 1 「首次交手起就算」).
 *      3bb93589 r4 0:25. Count first, on a 6 s "acted" proxy that also took
 *      own casts: 605 304 lines, 1215 195.
 *    · kind `ambiguous` — the producer returns no window, or more than one
 *      instant, for that second.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { buildAuraIntervals } from "@gladlog/analysis/src/utils/auraIntervals";
import { isHealerSpec } from "@gladlog/analysis/src/utils/cooldowns";
import { reconstructEnemyCDTimeline } from "@gladlog/analysis/src/utils/enemyCDs";
import { SAVE_AURA_END_UNSEEN_IDS } from "@gladlog/analysis/src/utils/enemyDefensives";
import {
  healerInCombatFromMs,
  healerUntargetableAt,
} from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import { KW_UNTARGETABLE_AURA_IDS } from "@gladlog/analysis/src/utils/stealthActionEnd";
import {
  OUT_OF_COMBAT_ONLY_CONTROL_IDS,
  STEALTH_STATE_AURA_IDS,
} from "@gladlog/analysis/src/utils/stealthControl";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["exposureThreatUntargetable"] as const;

/** the one out-of-combat-only control, by the name the line prints */
const SAP = "6770";
const SAP_NAME = getEnglishSpellName(SAP, "Sap");

const LINE =
  /^\s*(\d+:\d\d)\s+\[HEALER EXPOSURE\]\s.*?\| IN LoS: (.*?)(?: \| Pillar-blocked: .*?)?(?: \| → .*)?$/;
const SPELL = /^(.+?) (?:Full|50%) DR$/;

export function run(ctx: IRoundCtx): void {
  if (!ctx.owner) return;
  const healers = (ctx.players as any[]).filter(
    (u) => u.reaction === ctx.owner!.reaction && isHealerSpec(u.spec),
  );
  if (healers.length !== 1) return;
  const healer = healers[0];
  // the window instants the producer reads (its aligned burst windows,
  // `reconstructEnemyCDTimeline`, as `computeHealerExposureEvents` builds
  // them) — not its exposure entries, which the fix itself drops
  let instants: Map<number, number[]> | undefined;
  const instantsOf = (sec: number): number[] => {
    if (!instants) {
      instants = new Map();
      try {
        const friends = (ctx.players as any[]).filter(
          (u) => u.reaction === ctx.owner!.reaction,
        );
        for (const w of reconstructEnemyCDTimeline(
          enemies,
          ctx.legacy as any,
          ctx.owner!,
          friends,
        ).alignedBurstWindows) {
          const k = Math.floor(w.fromSeconds);
          instants.set(k, [...(instants.get(k) ?? []), w.fromSeconds]);
        }
      } catch {
        /* no windows resolved: every line is `ambiguous` */
      }
    }
    return [...new Set(instants.get(sec) ?? [])];
  };
  let hidden: ReturnType<typeof buildAuraIntervals> | undefined;
  const hiddenAt = (s: number) => {
    hidden ??= buildAuraIntervals(healer, ctx.legacy as any).filter(
      (iv) =>
        STEALTH_STATE_AURA_IDS.has(iv.spellId) ||
        KW_UNTARGETABLE_AURA_IDS.has(iv.spellId) ||
        SAVE_AURA_END_UNSEEN_IDS.has(iv.spellId),
    );
    return hidden.find((iv) => iv.fromS <= s && s < iv.toS);
  };
  const enemies = (ctx.players as any[]).filter(
    (u) => u.reaction !== ctx.owner!.reaction,
  );
  const inCombatFromMs = healerInCombatFromMs(healer, enemies, ctx.units);
  ctx.lines.forEach((line) => {
    const m = LINE.exec(line);
    if (!m) return;
    const sec = secOf(m[1]!);
    const inst = instantsOf(sec);
    const fact = (what: string) =>
      `${ctx.roundKey}:${healer.id}:${sec}:${what}`;
    for (const group of m[2]!.split("; ")) {
      const spells = group.slice(group.indexOf(": ") + 2).split(", ");
      for (const sp of spells) {
        const s = SPELL.exec(sp.trim());
        if (!s) continue;
        ctx.bump("exposureThreatUntargetable");
        if (inst.length !== 1) {
          ctx.violate(
            "exposureThreatUntargetable",
            "ambiguous",
            ctx.start + sec * 1000,
            fact(s[1]!),
            `${inst.length} producer windows at ${m[1]}`,
            line.trim().slice(0, 240),
          );
          continue;
        }
        const instMs = ctx.start + Math.round(inst[0]! * 1000);
        if (
          healerUntargetableAt(healer, instMs, ctx.legacy as any, ctx.units)
        ) {
          const h = hiddenAt(inst[0]!);
          const name = h ? getEnglishSpellName(h.spellId, h.spellName) : "?";
          ctx.violate(
            "exposureThreatUntargetable",
            `healer not targetable: ${name}`,
            instMs,
            fact(s[1]!),
            `${s[1]} listed against ${healer.name} in ${name}${h ? ` (${h.fromS.toFixed(2)}–${h.toS.toFixed(2)} s)` : ""}, window ${inst[0]!.toFixed(2)} s`,
            line.trim().slice(0, 240),
          );
          continue;
        }
        if (
          OUT_OF_COMBAT_ONLY_CONTROL_IDS.has(SAP) &&
          s[1] === SAP_NAME &&
          instMs >= inCombatFromMs
        ) {
          const ago = instMs - inCombatFromMs;
          ctx.violate(
            "exposureThreatUntargetable",
            "out-of-combat control on a healer in combat",
            instMs,
            fact(s[1]!),
            `${s[1]} listed against ${healer.name}, in combat since its first blow with the enemy team ${(ago / 1000).toFixed(1)} s before the window`,
            line.trim().slice(0, 240),
          );
        }
      }
    }
  });
}
