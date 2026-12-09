/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t311.ts — pipeline T311 (codex 85-tk-L3-T305-1c #1, real-log): a
 * `[HEALER EXPOSURE]` line lists a control as a threat when its caster is
 * within the control's threat radius (`ccThreatRadiusYards`) of the healer,
 * and a control logged under an effect aura with no reach row of its own
 * (Shockwave's stun 132168) fell back to the generic 40 yd.
 *
 *  - `exposureThreatReach`: every `IN LoS:` threat of a `[HEALER EXPOSURE]`
 *    line, the listed enemy's distance to the owner side's healer at the
 *    window's instant (the producer's own reading: `getUnitPositionAtTime`
 *    of both at the aligned burst window whose floored start is the line's
 *    second, `INTERP_MAX_GAP_MS`) against the control's threat radius — the
 *    producer's own `ccThreatRadiusYards` under its 40 yd outer bound (with
 *    the producer's `placingPressReadyAt` for a placed control, T356), the
 *    widest over the ids the printed name stands for, read as
 *    scan5/exposureThreat.ts reads a group: the enemies the reference stands
 *    for whose threat sources (the producer's own) list the name, each with
 *    the ids of that name it stands for. One of them within its radius is
 *    enough.
 *    · kind `<control>` — the enemy stood farther than that radius.
 *      dc14b796 r1 0:08: Shockwave listed with the warrior 37.75 yd away
 *      (radius 23: the 46968 press's 10 yd + the melee close-in).
 *    · kind `ambiguous` — the producer returns no window, or more than one
 *      instant, for that second; or a position is missing.
 *    Not in the total: per control, how many listed threats had the enemy
 *    within the radius.
 */
import { isHealerSpec } from "@gladlog/analysis/src/utils/cooldowns";
import { reconstructEnemyCDTimeline } from "@gladlog/analysis/src/utils/enemyCDs";
import { placingPressReadyAt } from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import {
  distanceBetween,
  getUnitPositionAtTime,
} from "@gladlog/analysis/src/utils/losAnalysis";
import {
  CC_MAX_CAST_RANGE_YARDS,
  INTERP_MAX_GAP_MS,
} from "@gladlog/analysis/src/utils/positionSampling";
import { ccThreatRadiusYards } from "@gladlog/analysis/src/utils/spellRange";

import { type IRoundCtx, secOf } from "./ctx";
import { exposureThreatReader } from "./exposureThreat";

export const CHECKS = ["exposureThreatReach"] as const;

/** per control: listed threats with the enemy within the radius */
let within: Record<string, number> = {};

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
  const enemies = (ctx.players as any[]).filter(
    (u) => u.reaction !== ctx.owner!.reaction,
  );
  // the enemies and control ids a printed group stands for (shared reading,
  // scan5/exposureThreat.ts: a bare spec names every enemy of that spec whose
  // threat sources list the control — codex 85-tk-L8-T311-1 #4, 0d211b8b r2:
  // two Retribution Paladins; 85-tk-L3-T305g-2 #1)
  const readThreat = exposureThreatReader(ctx);
  ctx.lines.forEach((line) => {
    const m = LINE.exec(line);
    if (!m) return;
    const sec = secOf(m[1]!);
    const inst = instantsOf(sec);
    const fact = (what: string) =>
      `${ctx.roundKey}:${healer.id}:${sec}:${what}`;
    for (const group of m[2]!.split("; ")) {
      const ref = group.slice(0, group.indexOf(": "));
      const spells = group.slice(group.indexOf(": ") + 2).split(", ");
      for (const sp of spells) {
        const s = SPELL.exec(sp.trim());
        if (!s) continue;
        ctx.bump("exposureThreatReach");
        const ambiguous = (why: string) =>
          ctx.violate(
            "exposureThreatReach",
            "ambiguous",
            ctx.start + sec * 1000,
            fact(s[1]!),
            why,
            line.trim().slice(0, 240),
          );
        if (inst.length !== 1) {
          ambiguous(`${inst.length} producer windows at ${m[1]}`);
          continue;
        }
        const instMs = ctx.start + inst[0]! * 1000;
        const hp = getUnitPositionAtTime(healer, instMs, INTERP_MAX_GAP_MS);
        const read = readThreat(ref, s[1]!).flatMap(({ enemy, ids }) => {
          if (!enemy) return [];
          const ep = getUnitPositionAtTime(enemy, instMs, INTERP_MAX_GAP_MS);
          if (!hp || !ep) return [];
          // the producer's outer bound first, then the control's own radius
          const radius = Math.min(
            CC_MAX_CAST_RANGE_YARDS,
            Math.max(
              ...(ids.length ? ids : [undefined]).map((id) =>
                ccThreatRadiusYards(
                  enemy,
                  id,
                  (press) =>
                    placingPressReadyAt(
                      enemy,
                      ctx.legacy as any,
                      press,
                      inst[0]!,
                    ),
                  { combat: ctx.legacy, timestamp: instMs },
                ),
              ),
            ),
          );
          return [{ enemy, ids, radius, distance: distanceBetween(hp, ep) }];
        });
        if (read.length === 0) {
          ambiguous(`no position for ${!hp ? "the healer" : "the enemy"}`);
          continue;
        }
        if (read.some((r) => r.distance <= r.radius)) {
          within[s[1]!] = (within[s[1]!] ?? 0) + 1;
          continue;
        }
        const r = read.reduce((a, b) => (b.distance < a.distance ? b : a));
        ctx.violate(
          "exposureThreatReach",
          s[1]!,
          instMs,
          fact(`${s[1]}:${r.enemy.id}`),
          `${s[1]} listed against ${healer.name} with ${r.enemy.name} ${r.distance.toFixed(2)} yd away, threat radius ${r.radius.toFixed(1)} yd (ids ${r.ids.join(" ")}), window ${inst[0]!.toFixed(2)} s`,
          line.trim().slice(0, 240),
        );
      }
    }
  });
}

export function report(): string[] {
  return [
    "t311 — [HEALER EXPOSURE] threats listed with the enemy within the control's threat radius, per control:",
    `  ${
      Object.entries(within)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([k, n]) => `${k} ${n}`)
        .join(", ") || "-"
    }`,
  ];
}

export const state = () => ({ within });
export const load = (s: ReturnType<typeof state>): void => {
  ({ within } = s);
};
