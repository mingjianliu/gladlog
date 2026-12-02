/**
 * exposureEnemyRef.ts — the enemy reference `[HEALER EXPOSURE]` prints in a
 * window's threat lists, written and read through one grammar: the renderer
 * (`healerExposureAnalysis` `buildEnemyRefMap`) writes it, the gates (scan5
 * t305 / t311 / t312) read it back. A leaf module.
 *
 * The renderer prints the bare spec when one enemy of that spec carries the
 * round's threats, and `Spec (label)` when two or more do. A reader of the
 * line alone cannot tell which enemy of a bare spec carried them when the
 * roster has a second one that carried none, so a bare spec stands for every
 * enemy of that spec (bundle B review 80-WSL-BWB-1 #6, 7710b7e8 r5 5.860 s:
 * Imprison under Spectral Sight, a second enemy of the same spec added).
 */

/** The reference the renderer prints for an enemy: `Spec (label)` when its
 * spec is shared by two or more enemies carrying threats, else the bare
 * spec. */
export function formatExposureEnemyRef(
  spec: string,
  label: string,
  specShared: boolean,
): string {
  return specShared ? `${spec} (${label})` : spec;
}

/** Every enemy a printed reference can stand for: the labelled unit of a
 * `Spec (label)` reference (none when the label resolves to no unit), every
 * enemy of the spec for a bare spec. */
export function exposureRefCandidates<U>(
  ref: string,
  enemies: readonly U[],
  specOf: (u: U) => string,
  unitOfLabel: (label: string) => U | undefined,
): U[] {
  const text = ref.trim();
  const labelled = /^(.*?) \((.+)\)$/.exec(text);
  if (labelled) {
    const u = unitOfLabel(labelled[2]!);
    return u === undefined ? [] : [u];
  }
  return enemies.filter((u) => specOf(u) === text);
}

/** Of the enemies a reference stands for, the ones whose threat sources list
 * the printed control (`listsIt`); all of them when none does. A bare spec
 * with a second, silent enemy of that spec reads the enemy that carried the
 * threat, not every id of the name (re-review 85-tk-L3-T305g-2 #1). */
export function exposureThreatListers<U>(
  candidates: readonly U[],
  listsIt: (u: U) => boolean,
): U[] {
  const listers = candidates.filter(listsIt);
  return listers.length > 0 ? listers : [...candidates];
}
