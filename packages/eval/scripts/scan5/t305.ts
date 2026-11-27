/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t305.ts — pipeline T305 (codex 85-tk-L3-T280-1g, real-log): a
 * `[HEALER EXPOSURE]` line lists the controls that threaten the team's
 * healer at a burst window, and the threat filter never asked whether the
 * healer could be the control's target then.
 *
 *  - `exposureThreatUntargetable`: every `IN LoS:` threat of a `[HEALER
 *    EXPOSURE]` line, against the owner side's healer, at the window's
 *    instant (the producer's own, `computeHealerExposureEvents` for this
 *    owner: the window whose floored start is the line's second, as
 *    scan5/t128).
 *    · kind `healer stealthed: <aura>` — a stealth aura of the healer
 *      (`STEALTH_STATE_AURA_IDS`: Prowl, Shadowmeld, …) or an aura that makes
 *      it no target (`KW_UNTARGETABLE_AURA_IDS`, `SAVE_AURA_END_UNSEEN_IDS`)
 *      is up at the instant by the shared intervals (`buildAuraIntervals`).
 *      5376e795 r1 0:02: Cyclone and Hammer of Justice listed against a
 *      druid in Prowl (0:00.042–0:03.601).
 *    · kind `out-of-combat control on an acting healer: <bucket>` — the
 *      threat is a control the game lets land only on a target out of
 *      combat (`OUT_OF_COMBAT_ONLY`: Sap) while the healer cast, hit or was
 *      hit by an enemy shortly before the instant; bucket = how long before
 *      (`<1 s`, `1–3 s`, `3–6 s`). 3bb93589 r4 0:25: Sap listed 618 ms after
 *      the healer's Holy Shock. The log has no combat-state row, so this
 *      kind is the count for a ruling on how the game's combat state is read
 *      — not yet a verdict.
 *    · kind `ambiguous` — the producer returns no window, or more than one
 *      instant, for that second.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { buildAuraIntervals } from "@gladlog/analysis/src/utils/auraIntervals";
import { isHealerSpec } from "@gladlog/analysis/src/utils/cooldowns";
import { SAVE_AURA_END_UNSEEN_IDS } from "@gladlog/analysis/src/utils/enemyDefensives";
import { computeHealerExposureEvents } from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import { KW_UNTARGETABLE_AURA_IDS } from "@gladlog/analysis/src/utils/stealthActionEnd";
import { STEALTH_STATE_AURA_IDS } from "@gladlog/analysis/src/utils/stealthControl";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["exposureThreatUntargetable"] as const;

/** controls that land only on a target out of combat (count only) */
const OUT_OF_COMBAT_ONLY = new Set(["Sap"]);
const ACTED_WITHIN_MS = 6_000;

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
  const enemyIds = new Set(
    (ctx.players as any[])
      .filter((u) => u.reaction !== ctx.owner!.reaction)
      .map((u) => u.id as string),
  );
  let instants: Map<number, number[]> | undefined;
  const instantsOf = (sec: number): number[] => {
    if (!instants) {
      instants = new Map();
      try {
        for (const e of computeHealerExposureEvents({
          ...ctx.legacy,
          playerId: ctx.owner!.id,
        })) {
          const k = Math.floor(e.atSeconds);
          instants.set(k, [...(instants.get(k) ?? []), e.atSeconds]);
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
  /** the healer's latest own cast, hit, or enemy hit taken at or before ms */
  const lastActedMs = (ms: number): number | undefined => {
    let best: number | undefined;
    const take = (t: number) => {
      if (t <= ms && (best === undefined || t > best)) best = t;
    };
    for (const c of (healer.spellCastEvents ?? []) as any[])
      if (c.logLine?.event === "SPELL_CAST_SUCCESS") take(c.timestamp);
    for (const d of (healer.damageOut ?? []) as any[])
      if (enemyIds.has(d.destUnitId)) take(d.timestamp);
    for (const d of (healer.damageIn ?? []) as any[])
      if (enemyIds.has(d.srcUnitId)) take(d.timestamp);
    return best;
  };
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
        const h = hiddenAt(inst[0]!);
        if (h) {
          const name = getEnglishSpellName(h.spellId, h.spellName);
          ctx.violate(
            "exposureThreatUntargetable",
            `healer stealthed: ${name}`,
            instMs,
            fact(s[1]!),
            `${s[1]} listed against ${healer.name} in ${name} (${h.fromS.toFixed(2)}–${h.toS.toFixed(2)} s, window ${inst[0]!.toFixed(2)} s)`,
            line.trim().slice(0, 240),
          );
          continue;
        }
        if (OUT_OF_COMBAT_ONLY.has(s[1]!)) {
          const acted = lastActedMs(instMs);
          const ago = acted === undefined ? undefined : instMs - acted;
          if (ago !== undefined && ago <= ACTED_WITHIN_MS)
            ctx.violate(
              "exposureThreatUntargetable",
              `out-of-combat control on an acting healer: ${ago < 1000 ? "<1 s" : ago < 3000 ? "1–3 s" : "3–6 s"}`,
              instMs,
              fact(s[1]!),
              `${s[1]} listed against ${healer.name}, who acted ${ago} ms before the window`,
              line.trim().slice(0, 240),
            );
        }
      }
    }
  });
}
