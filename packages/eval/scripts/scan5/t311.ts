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
 *    widest over the ids the printed name stands for (the ids of that name
 *    the listed enemy or its summons cast or applied this round; with none,
 *    the spec default's own id when the name is that, else all of the
 *    name's DR ids). A bare spec is every enemy of that spec: one within
 *    its radius is enough.
 *    · kind `<control>` — the enemy stood farther than that radius.
 *      dc14b796 r1 0:08: Shockwave listed with the warrior 37.75 yd away
 *      (radius 23: the 46968 press's 10 yd + the melee close-in).
 *    · kind `ambiguous` — the producer returns no window, or more than one
 *      instant, for that second; or a position is missing.
 *    Not in the total: per control, how many listed threats had the enemy
 *    within the radius.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  isHealerSpec,
  specToString,
} from "@gladlog/analysis/src/utils/cooldowns";
import { DR_CATEGORY_MAP } from "@gladlog/analysis/src/utils/drAnalysis";
import { reconstructEnemyCDTimeline } from "@gladlog/analysis/src/utils/enemyCDs";
import { exposureRefCandidates } from "@gladlog/analysis/src/utils/exposureEnemyRef";
import {
  placingPressReadyAt,
  SPEC_PRIMARY_CC,
} from "@gladlog/analysis/src/utils/healerExposureAnalysis";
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

export const CHECKS = ["exposureThreatReach"] as const;

/** per control: listed threats with the enemy within the radius */
let within: Record<string, number> = {};

const LINE =
  /^\s*(\d+:\d\d)\s+\[HEALER EXPOSURE\]\s.*?\| IN LoS: (.*?)(?: \| Pillar-blocked: .*?)?(?: \| → .*)?$/;
const SPELL = /^(.+?) (?:Full|50%) DR$/;

// the producer's control domain by printed name (as scan5/t128)
let idsByName: Map<string, string[]> | undefined;
const idsOf = (name: string): string[] => {
  if (!idsByName) {
    idsByName = new Map();
    for (const id of Object.keys(DR_CATEGORY_MAP)) {
      const n = getEnglishSpellName(id, "");
      if (n) idsByName.set(n, [...(idsByName.get(n) ?? []), id]);
    }
  }
  return idsByName.get(name) ?? [];
};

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
  // the ids a listed enemy (or its summons) put out this round: a printed
  // name maps to every DR id of that name, and an unrelated one with unknown
  // targeting would mask the one it used (codex 85-tk-L3-T305-1d #3,
  // d9aa790f r2 0:09: Intimidation 24394 vs 120558)
  const usedBy = new Map<string, Set<string>>();
  const usedOf = (enemy: any): Set<string> => {
    let set = usedBy.get(enemy.id);
    if (!set) {
      const side = new Set<string>([enemy.id]);
      for (const u of ctx.units as any[])
        if (u.ownerId === enemy.id) side.add(u.id);
      set = new Set<string>();
      for (const u of ctx.units as any[]) {
        for (const c of u.spellCastEvents ?? [])
          if (side.has(c.srcUnitId ?? u.id) && c.spellId) set.add(c.spellId);
        for (const a of u.auraEvents ?? [])
          if (side.has(a.srcUnitId) && a.spellId) set.add(a.spellId);
      }
      usedBy.set(enemy.id, set);
    }
    return set;
  };
  // a bare spec names every enemy of that spec: the producer prints it when
  // one of them carries the threats (codex 85-tk-L8-T311-1 #4, 0d211b8b r2:
  // two Retribution Paladins)
  const enemiesOf = (ref: string): any[] =>
    exposureRefCandidates(
      ref,
      enemies,
      (u: any) => specToString(u.spec),
      (label) => {
        const pid = /^(\d+)\(/.exec(label);
        return pid ? ctx.unitOfPid(pid[1]) : undefined;
      },
    );
  // the ids the printed name stands for on that enemy: the ones it put out,
  // else the spec default's own id when the name is that (the producer's
  // template, #5), else every DR id of the name
  const idsFor = (enemy: any, name: string): string[] => {
    const named = idsOf(name);
    const used = named.filter((id) => usedOf(enemy).has(id));
    if (used.length > 0) return used;
    const spec = specToString(enemy.spec);
    const template = SPEC_PRIMARY_CC.find((e) => spec.includes(e.keyword));
    return template?.spellName === name ? [template.spellId] : named;
  };
  ctx.lines.forEach((line) => {
    const m = LINE.exec(line);
    if (!m) return;
    const sec = secOf(m[1]!);
    const inst = instantsOf(sec);
    const fact = (what: string) =>
      `${ctx.roundKey}:${healer.id}:${sec}:${what}`;
    for (const group of m[2]!.split("; ")) {
      const listed = enemiesOf(group.slice(0, group.indexOf(": ")));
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
        const instMs = ctx.start + Math.round(inst[0]! * 1000);
        const hp = getUnitPositionAtTime(healer, instMs, INTERP_MAX_GAP_MS);
        const read = listed.flatMap((enemy: any) => {
          const ep = getUnitPositionAtTime(enemy, instMs, INTERP_MAX_GAP_MS);
          if (!hp || !ep) return [];
          const ids = idsFor(enemy, s[1]!);
          // the producer's outer bound first, then the control's own radius
          const radius = Math.min(
            CC_MAX_CAST_RANGE_YARDS,
            Math.max(
              ...(ids.length ? ids : [undefined]).map((id) =>
                ccThreatRadiusYards(enemy, id, (press) =>
                  placingPressReadyAt(
                    enemy,
                    ctx.legacy as any,
                    press,
                    inst[0]!,
                  ),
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
