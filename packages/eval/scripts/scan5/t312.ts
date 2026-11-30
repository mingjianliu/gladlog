/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t312.ts — pipeline T312 (codex 85-tk-L3-T305-1c #2, real-log): a
 * control whose effect lands only on some creature types (Wake of Ashes'
 * stun 255941: Demon / Undead — `CONTROL_TARGET_CREATURE_TYPES`) is no
 * threat to a player of another type (`playerCreatureTypeAt`: a Humanoid
 * unless a shapeshift aura says otherwise — Lichborne → Undead).
 *
 *  - `exposureThreatCreatureType`: every `IN LoS:` threat of a `[HEALER
 *    EXPOSURE]` line, against the owner side's healer at the window's
 *    instant (the producer's aligned burst window whose floored start is the
 *    line's second, as scan5/t305).
 *    · kind `<control> on a <type>` — the producer's own predicate
 *      (`controlLandsOnCreatureType`) says none of the ids the printed name
 *      stands for lands on the healer's creature type then. 7686e97d r5
 *      1:33: Wake of Ashes listed against a Holy Priest.
 *    · kind `ambiguous` — no window, or more than one instant, for that
 *      second.
 *  - `controlLandedCreatureType` — the forward check of the hand table and
 *    of the creature-type reading: every application of a table control on a
 *    player, once per round.
 *    · kind `<control> landed on a <type>` — the reading says the control
 *      cannot land on that player then, and the log shows it did. The detail
 *      names a Demon Hunter Metamorphosis (162264 / 187827 / 1217607) up on
 *      the target:
 *      not encoded as a Demon (foreman ruling 2026-11-28) — a landing on one
 *      is the case to stop and report.
 *    `report()` adds the landings by the target's type.
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { buildAuraIntervals } from "@gladlog/analysis/src/utils/auraIntervals";
import {
  isHealerSpec,
  specToString,
} from "@gladlog/analysis/src/utils/cooldowns";
import {
  CONTROL_TARGET_CREATURE_TYPES,
  controlLandsOnCreatureType,
  creatureTypeName,
  playerCreatureTypeAt,
} from "@gladlog/analysis/src/utils/creatureType";
import { DR_CATEGORY_MAP } from "@gladlog/analysis/src/utils/drAnalysis";
import { reconstructEnemyCDTimeline } from "@gladlog/analysis/src/utils/enemyCDs";
import { exposureRefCandidates } from "@gladlog/analysis/src/utils/exposureEnemyRef";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = [
  "exposureThreatCreatureType",
  "controlLandedCreatureType",
] as const;

/** Demon Hunter Metamorphosis (Havoc, Vengeance, Devourer's Void
 * Metamorphosis): no shapeshift effect */
const METAMORPHOSIS = new Set(["162264", "187827", "1217607"]);

/** landings of a table control on a player, by `<control> | <type>` */
let landed: Record<string, number> = {};

function forward(ctx: IRoundCtx): void {
  for (const u of ctx.players as any[]) {
    for (const a of u.auraEvents ?? []) {
      // a REFRESH lands the control again (as the DR reader counts it)
      if (
        (a.logLine?.event !== "SPELL_AURA_APPLIED" &&
          a.logLine?.event !== "SPELL_AURA_REFRESH") ||
        !CONTROL_TARGET_CREATURE_TYPES.has(a.spellId)
      )
        continue;
      const ms = a.logLine.timestamp as number;
      const type = playerCreatureTypeAt(u, ms);
      const name = getEnglishSpellName(a.spellId, a.spellId);
      const key = `${name} | ${creatureTypeName(type)}`;
      landed[key] = (landed[key] ?? 0) + 1;
      ctx.bump("controlLandedCreatureType");
      if (controlLandsOnCreatureType(a.spellId, type)) continue;
      const s = (ms - ctx.start) / 1000;
      const meta = buildAuraIntervals(u, ctx.legacy as any).some(
        (iv) => METAMORPHOSIS.has(iv.spellId) && iv.fromS <= s && s < iv.toS,
      );
      ctx.violate(
        "controlLandedCreatureType",
        `${name} landed on a ${creatureTypeName(type)}`,
        ms,
        `${ctx.roundKey}:${u.id}:${a.spellId}:${ms}`,
        `${name} ${a.spellId} applied to ${u.name} (${specToString(u.spec)}) at ${s.toFixed(3)} s, read as ${creatureTypeName(type)}${meta ? " — Metamorphosis up" : ""}`,
      );
    }
  }
}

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
  if (ctx.firstOwnerOfRound) forward(ctx);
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
  // the enemies a printed reference stands for, read through the renderer's
  // own grammar: a bare spec is every enemy of that spec (bundle B review
  // 80-WSL-BWB-1 #6)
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
        ctx.bump("exposureThreatCreatureType");
        if (inst.length !== 1) {
          ctx.violate(
            "exposureThreatCreatureType",
            "ambiguous",
            ctx.start + sec * 1000,
            fact(s[1]!),
            `${inst.length} producer windows at ${m[1]}`,
            line.trim().slice(0, 240),
          );
          continue;
        }
        const instMs = ctx.start + Math.round(inst[0]! * 1000);
        const type = playerCreatureTypeAt(healer, instMs);
        const named = idsOf(s[1]!);
        const lands = (enemy: any): boolean => {
          const used = enemy ? named.filter((id) => usedOf(enemy).has(id)) : [];
          const ids = used.length > 0 ? used : named;
          return (ids.length ? ids : [""]).some((id) =>
            controlLandsOnCreatureType(id, type),
          );
        };
        if ((listed.length > 0 ? listed : [undefined]).some(lands)) continue;
        ctx.violate(
          "exposureThreatCreatureType",
          `${s[1]} on a ${creatureTypeName(type)}`,
          instMs,
          fact(s[1]!),
          `${s[1]} listed against ${healer.name} (${specToString(healer.spec)}), a ${creatureTypeName(type)} at the window ${inst[0]!.toFixed(2)} s`,
          line.trim().slice(0, 240),
        );
      }
    }
  });
}

export function report(): string[] {
  return [
    "t312 — applications and refreshes of a creature-type-restricted control on a player, by the target's type then:",
    `  ${
      Object.entries(landed)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([k, n]) => `${k} ${n}`)
        .join(", ") || "-"
    }`,
  ];
}

export const state = () => ({ landed });
export const load = (s: ReturnType<typeof state>): void => {
  ({ landed } = s);
};
