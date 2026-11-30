/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, spellCastEvents, auraEvents) */
/**
 * scan5/exposureThreat.ts — not a check: the one reading of a
 * `[HEALER EXPOSURE]` `IN LoS:` group that t305 / t311 / t312 share. A
 * printed `<ref>: <Control> <DR>` is read as the enemies the producer could
 * have listed it for, each with the control ids it stands for:
 *
 *  - the enemies the reference stands for (`exposureRefCandidates`, the
 *    renderer's own grammar: a bare spec is every enemy of that spec);
 *  - of those, the ones whose threat sources list the printed name — the
 *    producer's own reading (`enemyThreatSourcesOfRound`: the controls each
 *    landed on our team, else its spec template), imported, not re-derived
 *    (`exposureThreatListers`); all of them when none does;
 *  - per enemy, the ids of that name among its sources; for an enemy whose
 *    sources do not list it, the ids of that name it (or its summons) put
 *    out this round, else its spec template's id when the name is that
 *    (`enemySpecTemplateControl`), else every DR id of the name.
 *
 * A listed threat holds when it holds for one of those readings. Before
 * this (bundle B review 80-WSL-BWB-1 #6 fix), a bare spec's silent second
 * enemy fell back to every DR id of the printed name and could pass a line
 * wrong for the enemy that carried it (re-review 85-tk-L3-T305g-2 #1:
 * 7686e97d r5 1:33 Wake of Ashes against a Holy Priest; Polymorph against a
 * Prowling healer via 14621).
 */
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { specToString } from "@gladlog/analysis/src/utils/cooldowns";
import { DR_CATEGORY_MAP } from "@gladlog/analysis/src/utils/drAnalysis";
import {
  exposureRefCandidates,
  exposureThreatListers,
} from "@gladlog/analysis/src/utils/exposureEnemyRef";
import {
  enemySpecTemplateControl,
  enemyThreatSourcesOfRound,
} from "@gladlog/analysis/src/utils/healerExposureAnalysis";

import type { IRoundCtx } from "./ctx";

// the producer's control domain by printed name (as scan5/t128)
let idsByName: Map<string, string[]> | undefined;
export const exposureIdsOf = (name: string): string[] => {
  if (!idsByName) {
    idsByName = new Map();
    for (const id of Object.keys(DR_CATEGORY_MAP)) {
      const n = getEnglishSpellName(id, "");
      if (n) idsByName.set(n, [...(idsByName.get(n) ?? []), id]);
    }
  }
  return idsByName.get(name) ?? [];
};

export interface IExposureThreatReading {
  /** undefined: the reference resolved to no enemy */
  enemy: any;
  ids: string[];
}

/** The reader of one round's `IN LoS:` groups. */
export function exposureThreatReader(
  ctx: IRoundCtx,
): (ref: string, name: string) => IExposureThreatReading[] {
  const enemies = (ctx.players as any[]).filter(
    (u) => u.reaction !== ctx.owner!.reaction,
  );
  const friends = (ctx.players as any[]).filter(
    (u) => u.reaction === ctx.owner!.reaction,
  );
  let sourcesOfRound: ReturnType<typeof enemyThreatSourcesOfRound> | undefined;
  const sourcesOf = (enemy: any) =>
    (sourcesOfRound ??= enemyThreatSourcesOfRound(
      ctx.legacy as any,
      enemies,
      friends,
      ctx.units as any[],
    ))(enemy);
  // the ids an enemy (or its summons) put out this round: a printed name
  // maps to every DR id of that name, and an unrelated one with unknown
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
  return (ref, name) =>
    readExposureThreatGroup(ref, name, {
      enemies,
      specOf: (u) => specToString(u.spec),
      unitOfLabel: (label) => {
        const pid = /^(\d+)\(/.exec(label);
        return pid ? ctx.unitOfPid(pid[1]) : undefined;
      },
      sourcesOf,
      usedOf,
      templateOf: enemySpecTemplateControl,
    });
}

/** One printed `<ref>: <Control>` read against a round's pieces (the
 * reader's core, exported for its unit test). */
export function readExposureThreatGroup(
  ref: string,
  name: string,
  round: {
    enemies: readonly any[];
    specOf: (u: any) => string;
    unitOfLabel: (label: string) => any;
    /** the producer's threat sources (`enemyThreatSources`) */
    sourcesOf: (u: any) => ReadonlyArray<{ spellId: string }>;
    /** the ids the enemy (or its summons) put out this round */
    usedOf: (u: any) => ReadonlySet<string>;
    /** its spec template control (`enemySpecTemplateControl`) */
    templateOf: (u: any) => { spellId: string } | null;
  },
): IExposureThreatReading[] {
  const named = exposureIdsOf(name);
  const sourceIds = (enemy: any): string[] =>
    round
      .sourcesOf(enemy)
      .map((c) => c.spellId)
      .filter(
        (id) => named.includes(id) || getEnglishSpellName(id, "") === name,
      );
  const listed = exposureRefCandidates(
    ref,
    round.enemies,
    round.specOf,
    round.unitOfLabel,
  );
  if (listed.length === 0) return [{ enemy: undefined, ids: named }];
  return exposureThreatListers(listed, (u) => sourceIds(u).length > 0).map(
    (enemy) => {
      const own = sourceIds(enemy);
      if (own.length > 0) return { enemy, ids: own };
      const used = named.filter((id) => round.usedOf(enemy).has(id));
      if (used.length > 0) return { enemy, ids: used };
      // the spec template's own id when the name is that (t311's reading
      // before the shared reader; re-review 85-tk-L3-T305g-3 #1)
      const template = round.templateOf(enemy);
      return {
        enemy,
        ids:
          template && named.includes(template.spellId)
            ? [template.spellId]
            : named,
      };
    },
  );
}
