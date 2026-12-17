import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import { CARD_TYPES, REACTION_WINDOW_S } from "@gladlog/analysis";
import {
  CD_HOARD_RESPONSE_S,
  parseSyncReadyCdEntry,
} from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";
import {
  DEATH_CC_LOOKBACK_S,
  EXTERNAL_FREE_MIN_GAP_S,
  EXTERNAL_FREE_WINDOW_S,
} from "@gladlog/analysis/src/analysis/candidates/death";

type Facts = Readonly<Record<string, string | undefined>>;

export interface CoachingCandidate {
  id: string;
  type: string;
  t: number;
  unitNames: readonly string[];
  facts: Facts;
  factParts?: unknown;
}

export interface CoachingRow {
  tS: number;
  unitName: string;
  type: string;
  isOwner: boolean;
  timed: boolean;
  seekNames: readonly string[];
  label?: string;
  detail?: string;
  text?: { kind: string; facts?: Facts; parts?: unknown };
}

export interface CoachingView {
  candidates: readonly CoachingCandidate[];
  rows: readonly CoachingRow[];
}

type Tier = "contradiction" | "projection" | "review";
interface Finding {
  code: string;
  tier: Tier;
  candidateId?: string;
  anchor: number;
  evidence: Record<string, unknown>;
}

const TENTH_ROUNDING_S = 0.100001;
// A positive offset is printed to the nearest tenth of a second.
const OFFSET_ROUNDING_S = 0.050001;

function numeric(value: string | undefined): number | undefined {
  if (value === undefined || !/^[+-]?\d+(?:\.\d+)?$/.test(value))
    return undefined;
  const result = Number(value);
  return Number.isFinite(result) ? result : undefined;
}

function offsets(value: string | undefined): [number, number] | undefined {
  const match = value?.match(/^([+-]?\d+(?:\.\d+)?)(?:…([+-]?\d+(?:\.\d+)?))?s$/);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2] ?? match[1])];
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => JSON.stringify(key) + ":" + stable(item)).join(",") + "}";
  }
  return JSON.stringify(value) ?? "undefined";
}

function key(type: string, time: number, subject: string | undefined) {
  return JSON.stringify([type, time, subject]);
}

const SYNC_PERSPECTIVE_FIELDS = new Set([
  "setupBy",
  "readyCds",
  "endedBy",
  "alsoHeldSetupBy",
  "ownerFollowUpCc",
  "refusedInLock",
]);

function syncReady(facts: Facts) {
  return (facts.readyCds ?? "").split("、").filter(Boolean).map(parseSyncReadyCdEntry);
}

function rendersYours(detail: string | undefined, spell: string): boolean {
  return detail?.includes(spell + "(你的)") === true ||
    detail?.includes(spell + " (yours)") === true;
}

function sameFacts(c: CoachingCandidate, row: CoachingRow): boolean {
  return (
    stable(c.facts) === stable(row.text?.facts) &&
    stable(c.factParts) === stable(row.text?.parts)
  );
}

function metadataMatches(c: CoachingCandidate, row: CoachingRow): boolean {
  return (
    row.timed === (c.facts.t !== undefined) &&
    stable(row.seekNames) === stable(c.unitNames.slice(0, 1))
  );
}

function bump(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

export function checkCoachingView(view: CoachingView) {
  const findings: Finding[] = [];
  const checked: Record<string, number> = {};
  const coverage: Record<string, number> = {};
  const deaths = new Map<string, number[]>();
  const rowsAt = new Map<string, CoachingRow[]>();

  for (const c of view.candidates) {
    bump(coverage, "candidate:" + c.type);
    if (c.type === "death" && c.facts.unit && Number.isFinite(c.t)) {
      const list = deaths.get(c.facts.unit) ?? [];
      list.push(c.t);
      deaths.set(c.facts.unit, list);
    }
  }
  for (const row of view.rows) {
    bump(coverage, "row:" + (row.text?.kind ?? "missing"));
    if (row.text?.kind !== "candidate") continue;
    if (row.type === "missed-sync-window") {
      bump(coverage, row.isOwner ? "sync-in-owner-group" : "sync-in-teammate-group");
      const ready = syncReady(row.text.facts ?? {});
      if (ready.some((e) => e.yours)) bump(coverage, "sync-row-claims-yours");
      if (ready.some((e) => e.yours && rendersYours(row.detail, e.spell)))
        bump(coverage, "sync-row-detail-renders-yours");
    }
    const k = key(row.type, row.tS, row.unitName);
    const list = rowsAt.get(k) ?? [];
    list.push(row);
    rowsAt.set(k, list);
  }

  const matchedRows = new Set<CoachingRow>();
  for (const c of view.candidates) {
    const f = c.facts;
    const check = (
      code: string,
      bad: boolean,
      evidence: Finding["evidence"],
      tier: Tier = "contradiction",
    ) => {
      bump(checked, code);
      if (bad) findings.push({ code, tier, candidateId: c.id, anchor: c.t, evidence });
    };

    if (c.type === "cd-hoarded") {
      const free = numeric(f.ownerFreeS);
      const window = numeric(f.windowS);
      const retry = numeric(f.freeAfterAttemptS);
      const attempt = offsets(f.attemptedAt);
      check("hoard-control-pair", Boolean(f.ownerCc) !== (free !== undefined),
        { ownerCc: f.ownerCc, ownerFreeS: f.ownerFreeS });
      if (free !== undefined)
        check("hoard-free-below-gate", free < REACTION_WINDOW_S, { free, ownerCc: f.ownerCc });
      if (window !== undefined) {
        check("hoard-duration-outside-gate", window < REACTION_WINDOW_S || window >= CD_HOARD_RESPONSE_S, { window });
        if (free !== undefined)
          check("hoard-free-exceeds-window", free > window, { free, window });
      }
      if (f.attempted || f.attemptedAt || f.freeAfterAttemptS !== undefined) {
        check("hoard-attempt-pair", !f.attempted || !attempt, { attempted: f.attempted, attemptedAt: f.attemptedAt, retry });
        if (attempt) {
          check("hoard-attempt-reversed", attempt[0] > attempt[1], { attempt });
          if (window !== undefined)
            check("hoard-attempt-after-cutoff", attempt[1] > window, { attempt, window });
        }
      }
      if (retry !== undefined) {
        check("hoard-retry-below-gate", retry < REACTION_WINDOW_S, { retry, attemptedAt: f.attemptedAt });
        if (attempt && window !== undefined) {
          // Both endpoints are rounded. A pre-trigger reject may leave time
          // before the trigger, so retain its negative offset.
          check("hoard-retry-exceeds-remaining", retry > window - attempt[1] + TENTH_ROUNDING_S,
            { retry, attempt, window });
        }
      }

      const targetDeaths = deaths.get(f.crisisUnit ?? "");
      if (targetDeaths?.length) {
        const death = Math.min(...targetDeaths);
        for (const field of ["crisisUnitSaved", "teamAnswered"]) {
          for (const claim of f[field]?.split("; ") ?? []) {
            const m = claim.match(/([+-]\d+(?:\.\d+)?)s(?=\s*(?:\(broken|$))/);
            if (!m) continue;
            const earliest = c.t + Number(m[1]) - OFFSET_ROUNDING_S;
            check("rescue-claim-after-recorded-death", earliest > death,
              { field, claim, death, target: f.crisisUnit, earliest }, "review");
          }
        }
      }
    }

    if (c.type === "healing-gap") {
      const free = numeric(f.freeS);
      const duration = numeric(f.durationS);
      if (free !== undefined && duration !== undefined)
        check("healing-gap-impossible-free", free < 0 || free > duration, { free, duration });
    }

    if (c.type === "death-setup" && f.kind === "healer-locked") {
      const locked = numeric(f.lockedS);
      const free = numeric(f.freeBeforeDeathS);
      if (locked !== undefined)
        check("death-lock-outside-lookback", locked < 0 || locked > DEATH_CC_LOOKBACK_S, { locked });
      if (locked !== undefined && free !== undefined)
        check("death-lock-free-overlap", free < 0 || locked + Math.min(free, DEATH_CC_LOOKBACK_S) > DEATH_CC_LOOKBACK_S + TENTH_ROUNDING_S,
          { locked, free, deathT: f.deathT, healer: f.healer, chain: f.chain });
      for (const entry of f.chain?.split("; ") ?? []) {
        const match = entry.match(/\s(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/);
        if (match) check("death-lock-reversed-span", Number(match[1]) > Number(match[2]), { entry });
      }
    }

    if (c.type === "external-unused") {
      const gap = numeric(f.freeGapS);
      if (gap !== undefined)
        check("external-gap-outside-window", gap < EXTERNAL_FREE_MIN_GAP_S || gap > EXTERNAL_FREE_WINDOW_S + TENTH_ROUNDING_S, { gap });
      const casterDeaths = deaths.get(f.owner ?? "");
      if (casterDeaths?.length)
        check("external-available-after-caster-death", casterDeaths.some((at) => at <= c.t),
          { caster: f.owner, victim: f.victim, casterDeaths, external: f.external });
      const victimDeaths = deaths.get(f.victim ?? "");
      if (victimDeaths?.length)
        check("external-death-anchor-mismatch", !victimDeaths.includes(c.t),
          { victim: f.victim, victimDeaths, external: f.external });
    }

    if (!CARD_TYPES.has(c.type)) {
      bump(coverage, "menu-only-or-non-card-candidate");
      continue;
    }
    bump(coverage, "card-eligible-candidate");
    const rows = rowsAt.get(key(c.type, c.t, c.unitNames[0])) ?? [];
    const exact = rows.find((row) => sameFacts(c, row) && metadataMatches(c, row));
    if (exact) {
      matchedRows.add(exact);
      bump(coverage, "exact-projection");
      check("candidate-card-projection", false, {});
      if (c.type === "backlash-dispel") {
        check("recorder-backlash-routed-to-teammates", !exact.isOwner,
          { actorId: c.id.split(":")[1], target: f.target, facts: f, row: exact }, "projection");
      }
      continue;
    }
    // The desktop extracts every friendly perspective and deduplicates by ID.
    // A sync lock can therefore agree on the window while changing whose
    // ready cooldown is "yours". Do not silently accept other changed fields.
    const perspective = c.type === "missed-sync-window" && rows.find((row) => {
      if (!metadataMatches(c, row)) return false;
      const cardFacts = row.text?.facts ?? {};
      const keys = new Set([...Object.keys(f), ...Object.keys(cardFacts)]);
      return [...keys].every((name) => f[name] === cardFacts[name] || SYNC_PERSPECTIVE_FIELDS.has(name));
    });
    if (perspective) {
      matchedRows.add(perspective);
      bump(coverage, "sync-perspective-drift");
      const cardFacts = perspective.text?.facts ?? {};
      const changed = [...new Set([...Object.keys(f), ...Object.keys(cardFacts)])]
        .filter((name) => f[name] !== cardFacts[name]);
      check("candidate-card-projection", false, {});
      check("sync-perspective-drift", true,
        { changed, candidate: f, row: cardFacts, rowLabel: perspective.label }, "review");
      const promptReady = syncReady(f);
      const cardReady = syncReady(cardFacts);
      for (const entry of cardReady) {
        if (!entry.yours || !rendersYours(perspective.detail, entry.spell)) continue;
        const source = promptReady.filter((e) => e.spell === entry.spell);
        const shown = cardReady.filter((e) => e.spell === entry.spell);
        if (source.length !== 1 || shown.length !== 1 || !source[0]?.holder) continue;
        check("sync-detail-labels-other-holder-as-yours", true,
          { spell: entry.spell, holder: source[0].holder, subject: c.unitNames[0],
            rowOwner: perspective.isOwner, rowDetail: perspective.detail }, "projection");
      }
      continue;
    }
    check("candidate-card-projection", true,
      { candidate: f, subject: c.unitNames[0], matchingAnchorRows: rows }, "projection");
  }

  for (const row of view.rows) {
    if (row.text?.kind !== "candidate" || !row.isOwner) continue;
    bump(checked, "owner-card-without-recorder-candidate");
    if (matchedRows.has(row)) continue;
    findings.push({
      code: "owner-card-without-recorder-candidate",
      tier: "review",
      anchor: row.tS,
      evidence: { type: row.type, subject: row.unitName, label: row.label, facts: row.text.facts },
    });
  }

  return { findings, checked, coverage };
}

export function checkCoachingArchive(input: string, output: string, expected?: number) {
  const files = readdirSync(input).filter((name) => name.endsWith(".json")).sort();
  if (!files.length || (expected !== undefined && files.length !== expected))
    throw new Error("Unexpected number of snapshot files: " + files.length);

  const checked: Record<string, number> = {};
  const coverage: Record<string, number> = {};
  const issueCounts: Record<string, number> = {};
  const affected = new Map<string, Set<string>>();
  const findings: Array<Finding & { view: string }> = [];
  for (const name of files) {
    const view = JSON.parse(readFileSync(join(input, name), "utf8")) as CoachingView;
    if (!Array.isArray(view.candidates) || !Array.isArray(view.rows))
      throw new Error("Missing candidate or row array in " + name);
    const result = checkCoachingView(view);
    for (const [k, n] of Object.entries(result.checked)) checked[k] = (checked[k] ?? 0) + n;
    for (const [k, n] of Object.entries(result.coverage)) coverage[k] = (coverage[k] ?? 0) + n;
    for (const issue of result.findings) {
      findings.push({ ...issue, view: basename(name, ".json") });
      bump(issueCounts, issue.code);
      const roundSet = affected.get(issue.code) ?? new Set<string>();
      roundSet.add(name);
      affected.set(issue.code, roundSet);
    }
  }

  mkdirSync(output, { recursive: true });
  const summary = {
    views: files.length,
    checked,
    coverage,
    issueCounts,
    affectedViews: Object.fromEntries([...affected].map(([code, set]) => [code, set.size])),
  };
  writeFileSync(join(output, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  writeFileSync(join(output, "findings.json"), JSON.stringify(findings, null, 2) + "\n");
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output, expected] = process.argv.slice(2);
  if (!input || !output || (expected !== undefined && !/^\d+$/.test(expected)))
    throw new Error("Usage: coachingChecks.ts INPUT_DIR OUTPUT_DIR [EXPECTED_VIEW_COUNT]");
  console.log(JSON.stringify(checkCoachingArchive(input, output, expected === undefined ? undefined : Number(expected)), null, 2));
}
