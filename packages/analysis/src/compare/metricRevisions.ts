import type { MetricRevisions, ReferenceCorpus } from "./corpusTypes";

// T589 excludes deferred self damage. T674 excludes automatic HoT copies.
// A rebuilt corpus bearing these revisions resumes comparisons automatically.
const healerRevisions = { offensiveIndex: 2, effectiveCastRatio: 2 } as const;

/**
 * How each cohort metric is counted, by revision: spec → metric → number;
 * what is not listed is 1. Raise an entry when the same log gives another
 * value for that spec, so a distribution aggregated under the old count is
 * not ranked against a value taken under the new one.
 *
 * The corpus builder stamps the table on what it aggregates
 * (`ReferenceCorpus.metricRevisions`); a corpus without a stamp was built
 * before 2026-12-30 and counts everything as 1. The game build cannot say
 * this: both counts exist on one build.
 *
 *  - Restoration Shaman `ccAvoidanceRate` 2: a Grounding Totem is credited
 *    for every control it took, no longer once per 6 s (user ruling
 *    2026-12-26, FIX-GROUNDING-CC).
 */
export const METRIC_REVISIONS: MetricRevisions = {
  "Discipline Priest": healerRevisions,
  "Holy Priest": healerRevisions,
  "Holy Paladin": healerRevisions,
  "Mistweaver Monk": healerRevisions,
  "Preservation Evoker": healerRevisions,
  "Restoration Druid": healerRevisions,
  "Restoration Shaman": { ...healerRevisions, ccAvoidanceRate: 2 },
};

type Stamped = Pick<ReferenceCorpus, "metricRevisions">;

const revisionsOf = (corpus: Stamped, spec: string) => {
  const ours = METRIC_REVISIONS[spec] ?? {};
  const theirs = corpus.metricRevisions?.[spec] ?? {};
  return [...new Set([...Object.keys(ours), ...Object.keys(theirs)])]
    .sort()
    .map((metric) => ({
      metric,
      ours: ours[metric] ?? 1,
      theirs: theirs[metric] ?? 1,
    }));
};

/** The metrics of this spec the corpus counts differently from this code —
 * older or newer: not ranked. */
export function incomparableMetrics(
  corpus: Stamped,
  spec: string,
): ReadonlySet<string> {
  return new Set(
    revisionsOf(corpus, spec)
      .filter((r) => r.ours !== r.theirs)
      .map((r) => r.metric),
  );
}

/** The comparison cache's key part: both sides' revisions for this spec.
 * "" for a spec no metric of which was ever revised, so its stored
 * comparisons — written before this key existed — stay valid. */
export function metricRevisionKey(corpus: Stamped, spec: string): string {
  return revisionsOf(corpus, spec)
    .map((r) => `${r.metric}:${r.ours}/${r.theirs}`)
    .join(",");
}

/** Was a stored comparison of this spec ranked with the values counted as this
 * code counts them? `key`: its `metricRevisionKey` ("" when it has none).
 * Asks no corpus, so it holds when neither reference table can be loaded. */
export function countedAsNow(key: string, spec: string): boolean {
  const stored = new Map(
    key
      .split(",")
      .filter(Boolean)
      .map((part) => {
        const [metric, revisions] = part.split(":");
        return [metric!, Number(revisions?.split("/")[0])] as const;
      }),
  );
  const ours = METRIC_REVISIONS[spec] ?? {};
  return [...new Set([...stored.keys(), ...Object.keys(ours)])].every(
    (metric) => (stored.get(metric) ?? 1) === (ours[metric] ?? 1),
  );
}

/** One text per stamp, for comparing two corpora's. */
export function metricRevisionsText(corpus: Stamped): string {
  return JSON.stringify(
    Object.entries(corpus.metricRevisions ?? {})
      .map(([spec, m]) => [spec, Object.entries(m).sort()] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  );
}
