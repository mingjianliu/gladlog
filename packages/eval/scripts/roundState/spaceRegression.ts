import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { RANGE_HITBOX_SLACK_YD } from "@gladlog/analysis/src/utils/spellRange";

import { isMainScan } from "../verify/scan";
import type { SpaceRow } from "./spaceCapture";

// Build 12.1.7.71319, SpellEffect 1081271 (aura 218, op 5, label 16,
// +100%, PvP multiplier 1). Do not guess how multiple modifiers stack.
export function paradoxLabels(csv: string) {
  const labels = new Map<string, "double" | "ambiguous">();
  const [header, ...rows] = csv.trim().split(/\r?\n/);
  if (header !== "ID,LabelID,SpellID")
    throw Error("Unexpected SpellLabel schema");
  for (const row of rows) {
    const [, label, id] = row.split(",");
    if (label === "2695" || label === "2835") labels.set(id, "ambiguous");
    else if (label === "16" && !labels.has(id)) labels.set(id, "double");
  }
  if (labels.get("853") !== "double") throw Error("Missing reference label");
  return labels;
}
type Labels = ReturnType<typeof paradoxLabels>;
type Arm = "current" | "aura" | "movement" | "combined";
export function scoreSpace(r: SpaceRow, labels: Labels, arm: Arm) {
  const move = (arm === "movement" || arm === "combined") && r.move !== null;
  const effect =
    r.aura && (arm === "aura" || arm === "combined")
      ? labels.get(r.spell)
      : undefined;
  const upper =
    r.upper === null || effect === "ambiguous"
      ? null
      : effect === "double"
        ? 2 * (r.upper - RANGE_HITBOX_SLACK_YD) + RANGE_HITBOX_SLACK_YD
        : r.upper;
  const range =
    move || upper === null || r.distance === null ? null : r.distance > upper;
  const sight = move || r.sight === null ? null : !r.sight;
  return { range, sight, upper, move };
}
export function summarize(rows: SpaceRow[], labels: Labels, arm: Arm) {
  const m = {
    success: 0,
    range: 0,
    sight: 0,
    conflicts: 0,
    resolved: 0,
    withdrawn: 0,
    added: 0,
    rangeUnknown: 0,
    sightUnknown: 0,
    rangeFails: 0,
    rangeHits: 0,
    rangeAbstain: 0,
    sightFails: 0,
    sightHits: 0,
    sightAbstain: 0,
    aura: 0,
    moves: 0,
  };
  for (const r of rows) {
    const b = scoreSpace(r, labels, "current"),
      s = scoreSpace(r, labels, arm);
    if (r.aura) m.aura++;
    if (r.move) m.moves++;
    if (r.outcome === "range") {
      m.rangeFails++;
      if (s.range) m.rangeHits++;
      if (s.range === null) m.rangeAbstain++;
      continue;
    }
    if (r.outcome === "sight") {
      m.sightFails++;
      if (s.sight) m.sightHits++;
      if (s.sight === null) m.sightAbstain++;
      continue;
    }
    m.success++;
    if (s.range) m.range++;
    if (s.sight) m.sight++;
    if (s.range === null) m.rangeUnknown++;
    if (s.sight === null) m.sightUnknown++;
    if (s.range || s.sight) {
      m.conflicts++;
      if (!b.range && !b.sight) m.added++;
    } else if (b.range || b.sight) {
      if ((b.range && s.range === null) || (b.sight && s.sight === null))
        m.withdrawn++;
      else m.resolved++;
    }
  }
  return m;
}
/** Partition the original unknowns. A button's numeric range does not
 * establish eligibility, the actual recipient or the server's distance. */
export function referenceCoverage(rows: SpaceRow[]) {
  const counts = {
    unknown: 0,
    missingDistance: 0,
    missingRange: 0,
    mismatch: 0,
    unitReference: 0,
    unverifiedTarget: 0,
  };
  for (const r of rows) {
    if (r.outcome !== "success" || (r.upper !== null && r.distance !== null))
      continue;
    counts.unknown++;
    if (r.distance === null) counts.missingDistance++;
    else if (!r.rangeReference) counts.missingRange++;
    else if (r.rangeReference.mismatch) counts.mismatch++;
    else if (r.rangeReference.unitTarget) counts.unitReference++;
    else counts.unverifiedTarget++;
  }
  return counts;
}

export function regressions(rows: SpaceRow[], labels: Labels) {
  const bad: SpaceRow[] = [];
  for (const row of rows) {
    const old = scoreSpace(row, labels, "current");
    const next = scoreSpace(row, labels, "combined");
    if (row.outcome === "success") {
      if ((next.range && !old.range) || (next.sight && !old.sight))
        bad.push(row);
    } else if (old[row.outcome] && !next[row.outcome]) bad.push(row);
  }
  return bad;
}
if (isMainScan(import.meta.url)) {
  const [cache, ...dirs] = process.argv.slice(2);
  const labels = paradoxLabels(
    readFileSync(join(cache, "SpellLabel-12.1.7.71319.csv"), "utf8"),
  );
  const seen = new Set<string>();
  if (!dirs.length) throw Error("Pass capture directories");
  const report = dirs.map((spec) => {
    const pair = /^([1-9]\d*)=(.+)$/.exec(spec);
    if (!pair) throw Error("Expected count=directory");
    const dir = pair[2];
    const files = readdirSync(dir)
      .filter((s) => /^\d+\.json$/.test(s))
      .sort();
    if (files.length !== Number(pair[1]))
      throw Error("Wrong round count in " + dir);
    const rows = files.flatMap((file) => {
      if (seen.has(file)) throw Error("Duplicate match start " + file);
      seen.add(file);
      const captured = JSON.parse(
        readFileSync(join(dir, file), "utf8"),
      ) as SpaceRow[];
      return captured.map((row) => ({
        ...row,
        start: Number(file.slice(0, -5)),
      }));
    });
    const maps = [...new Set(rows.map((r) => r.zone))].sort().map((zone) => {
      const subset = rows.filter((r) => r.zone === zone);
      return {
        zone,
        current: summarize(subset, labels, "current"),
        combined: summarize(subset, labels, "combined"),
      };
    });
    const arms = (["current", "aura", "movement", "combined"] as const).map(
      (arm) => ({ arm, ...summarize(rows, labels, arm) }),
    );
    const changes = rows
      .filter((r) => r.aura || r.move)
      .map((r) => ({ ...r, candidate: scoreSpace(r, labels, "combined") }));
    return {
      dir,
      rounds: files.length,
      arms,
      referenceCoverage: referenceCoverage(rows),
      maps,
      changes,
      regressions: regressions(rows, labels),
    };
  });
  console.log(JSON.stringify(report, null, 2));
  if (report.some((group) => group.regressions.length)) process.exitCode = 1;
}
