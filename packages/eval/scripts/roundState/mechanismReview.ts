import { mechanismFold, type MechanismRow } from "./mechanisms";

export interface ReviewLead {
  cell: string;
  feature: string;
  name: string;
  spell: string;
  spec: string;
  build: string | null;
  replicated: boolean;
}
interface Interval {
  actor: string;
  build: string | null;
  staticMs: number;
  positive: boolean;
  exposed: Set<string>;
}
interface Witness {
  row: MechanismRow;
  token: string;
  startMs: number | null;
}
const ACTIVITY = "activity:4-casts";

function keyOf(token: string): string {
  const at = token.indexOf("@");
  return at < 0 ? token : token.slice(0, at);
}

const mean = (x: number[]) =>
  x.length ? x.reduce((a, b) => a + b, 0) / x.length : null;

function groupsOf<T>(rows: readonly T[], key: (x: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const group = groups.get(k);
    if (group) group.push(row);
    else groups.set(k, [row]);
  }
  return groups;
}

function arm(rows: readonly Interval[]) {
  const byActor = groupsOf(rows, (r) => r.actor);
  return {
    n: rows.length,
    prior: rows.filter((r) => r.positive).length,
    actors: byActor.size,
    rate: mean(
      [...byActor.values()].map(
        (own) => own.filter((r) => r.positive).length / own.length,
      ),
    ),
  };
}

/** Each paired comparison requires both exposures for the same character and
 * logged build, at the same static cooldown. Optional controls require the
 * same state of the selected alternative feature as well. */
function paired(rows: readonly Interval[], feature: string, control?: string) {
  const actors = groupsOf(rows, (r) => r.actor);
  const differences: number[] = [];
  let usedOn = 0;
  let usedOff = 0;
  let strata = 0;
  for (const own of actors.values()) {
    const withinActor: number[] = [];
    const matched = groupsOf(own, (r) =>
      JSON.stringify([
        r.build,
        r.staticMs,
        control ? r.exposed.has(control) : null,
      ]),
    );
    for (const samples of matched.values()) {
      const on = samples.filter((r) => r.exposed.has(feature));
      const off = samples.filter((r) => !r.exposed.has(feature));
      if (!on.length || !off.length) continue;
      withinActor.push(
        on.filter((r) => r.positive).length / on.length -
          off.filter((r) => r.positive).length / off.length,
      );
      usedOn += on.length;
      usedOff += off.length;
      strata++;
    }
    const value = mean(withinActor);
    if (value !== null) differences.push(value);
  }
  return {
    matchedActors: differences.length,
    strata,
    on: usedOn,
    off: usedOff,
    difference: mean(differences),
  };
}

/** An exposure table uses each logged interval once, not equal percentages
 * as a surrogate for exact overlap. */
function featureComparison(rows: readonly Interval[], a: string, b: string) {
  let both = 0;
  let onlyMain = 0;
  let onlyOther = 0;
  let neither = 0;
  for (const r of rows) {
    const main = r.exposed.has(a);
    const other = r.exposed.has(b);
    if (main && other) both++;
    else if (main) onlyMain++;
    else if (other) onlyOther++;
    else neither++;
  }
  const union = both + onlyMain + onlyOther;
  return {
    feature: b,
    both,
    onlyMain,
    onlyOther,
    neither,
    jaccard: union ? both / union : 0,
  };
}

function buildComparison(rows: readonly Interval[], feature: string) {
  const builds = groupsOf(rows, (r) => r.build ?? "unstated");
  return [...builds].map(([build, group]) => ({
    build: build === "unstated" ? null : build,
    exposed: arm(group.filter((r) => r.exposed.has(feature))),
    unexposed: arm(group.filter((r) => !r.exposed.has(feature))),
    paired: paired(group, feature),
    actorsAlsoObservedOnOtherBuild: [
      ...rowsByActorVersion(group, rows).values(),
    ].filter((covered) => covered.size > 1).length,
  }));
}

function rowsByActorVersion(
  group: readonly Interval[],
  rows: readonly Interval[],
) {
  const actors = new Map<string, Set<string | null>>();
  for (const r of group) actors.set(r.actor, new Set());
  for (const r of rows) actors.get(r.actor)?.add(r.build);
  return actors;
}

interface Cell {
  keys: Set<string>;
  holdout: Interval[];
  trainWitness: Map<string, Witness>;
  heldWitness: Map<string, Witness>;
}

export function createMechanismReview(leads: readonly ReviewLead[]) {
  const cells = new Map<string, Cell>();
  const seen = new Set<string>();
  const keyFromCell = (cell: string) => cell.split("|", 3).join("|");
  for (const lead of leads) {
    const key = keyFromCell(lead.cell);
    let cell = cells.get(key);
    if (!cell) {
      cell = {
        keys: new Set([ACTIVITY]),
        holdout: [],
        trainWitness: new Map(),
        heldWitness: new Map(),
      };
      cells.set(key, cell);
    }
    cell.keys.add(lead.feature);
  }

  function add(row: MechanismRow, startMs: number | null = null) {
    if (
      !row.features ||
      (row.state !== "control" && row.state !== "unexplained")
    )
      return;
    const cell = cells.get(`${row.spec}|${row.spell}|${row.capacity}`);
    if (!cell || seen.has(row.ref)) return;
    seen.add(row.ref);
    const holdout = mechanismFold(row.actor) === "holdout";
    const positive = row.state === "unexplained";
    if (!positive && !holdout) return;
    const exposed = new Set<string>();
    const witnesses = holdout ? cell.heldWitness : cell.trainWitness;
    for (const token of row.features) {
      const key = keyOf(token);
      if (!cell.keys.has(key)) continue;
      exposed.add(key);
      const witnessKey = `${row.build ?? "unstated"}|${key}`;
      if (positive && !witnesses.has(witnessKey))
        witnesses.set(witnessKey, { row, token, startMs });
    }
    if (holdout)
      cell.holdout.push({
        actor: row.actor,
        build: row.build,
        staticMs: row.staticMs,
        positive,
        exposed,
      });
  }

  function results() {
    return leads
      .filter((lead) => lead.replicated)
      .map((lead, i) => {
        const cell = cells.get(keyFromCell(lead.cell))!;
        const own = cell.holdout.filter((row) => row.build === lead.build);
        const features = [...cell.keys].filter((key) => key !== lead.feature);
        const alternative = features
          .map((key) => featureComparison(own, lead.feature, key))
          .filter((v) => v.both >= 2)
          .sort(
            (a, b) =>
              b.jaccard - a.jaccard || a.feature.localeCompare(b.feature),
          )
          .slice(0, 4)
          .map((v) => ({
            ...v,
            conditional: paired(own, lead.feature, v.feature),
          }));
        const witnessKey = `${lead.build ?? "unstated"}|${lead.feature}`;
        return {
          n: i + 1,
          ...lead,
          exposed: arm(own.filter((r) => r.exposed.has(lead.feature))),
          unexposed: arm(own.filter((r) => !r.exposed.has(lead.feature))),
          paired: paired(own, lead.feature),
          activity: paired(own, lead.feature, ACTIVITY),
          alternative,
          build: lead.build,
          versions: buildComparison(cell.holdout, lead.feature),
          witness: {
            train: cell.trainWitness.get(witnessKey) ?? null,
            holdout: cell.heldWitness.get(witnessKey) ?? null,
          },
        };
      });
  }

  return { add, results };
}
