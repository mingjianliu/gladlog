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
 *    · kind `healer not targetable: <aura>` — the producer's own predicates
 *      (`healerTargetabilityAt` + `controlLandsOnHealer`: untargetable /
 *      unseen aura, Cyclone or a charm, nothing lands — <aura> `charmed`
 *      for the charm; Prowl / Shadowmeld, only a control that needs no
 *      unit target lands — `controlNeedsUnitTarget`) say the threat could not be aimed at
 *      the healer at the instant; <aura> names what the predicate read
 *      (count first, 605 4fbd93ad8: 43 lines on the wider reading of every
 *      `STEALTH_STATE_AURA_IDS` interval).
 *      5376e795 r1 0:02: Cyclone and Hammer of Justice listed against a
 *      druid in Prowl (0:00.042–0:03.601).
 *    · kind `out-of-combat control on a healer in combat` — Sap (the one
 *      `OUT_OF_COMBAT_ONLY_CONTROL_IDS` control) listed at or after the
 *      healer's first blow with the enemy team (`healerInCombatFromMs`, the
 *      producer's own; user ruling 2026-11-27, option 1 「首次交手起就算」).
 *      0284fcd9 r1 1:09 (3bb93589 r4 keeps 0:25 — its first blow is at 0:32
 *      — and loses 1:10). Count first, on a 6 s "acted" proxy that also took
 *      own casts: 605 304 lines, 1215 195.
 *    A printed name is read as the ids of that name the listed enemy (or its
 *    summons) cast or applied this round, all of the name's DR ids when none
 *    (codex 85-tk-L3-T305-1d #3).
 *    · kind `ambiguous` — the producer returns no window, or more than one
 *      instant, for that second.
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
  controlLandsOnHealer,
  healerInCombatFromMs,
  healerTargetabilityAt,
} from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import { OUT_OF_COMBAT_ONLY_CONTROL_IDS } from "@gladlog/analysis/src/utils/stealthControl";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = ["exposureThreatUntargetable"] as const;

/** the one out-of-combat-only control, by the name the line prints */
const SAP = "6770";
const SAP_NAME = getEnglishSpellName(SAP, "Sap");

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
  const inCombatFromMs = healerInCombatFromMs(healer, enemies, ctx.units);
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
        const state = healerTargetabilityAt(
          healer,
          instMs,
          ctx.legacy as any,
          ctx.units,
        );
        const named = idsOf(s[1]!);
        const lands = (enemy: any): boolean => {
          const used = enemy ? named.filter((id) => usedOf(enemy).has(id)) : [];
          const ids = used.length > 0 ? used : named;
          return (ids.length ? ids : [""]).some((id) =>
            controlLandsOnHealer(state!, id, enemy),
          );
        };
        if (state && !(listed.length > 0 ? listed : [undefined]).some(lands)) {
          const name = state.spellId
            ? getEnglishSpellName(state.spellId, state.spellId)
            : state.kind;
          ctx.violate(
            "exposureThreatUntargetable",
            `healer not targetable: ${name}`,
            instMs,
            fact(s[1]!),
            `${s[1]} listed against ${healer.name} in ${name} (${state.kind}), window ${inst[0]!.toFixed(2)} s`,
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
