import { execFileSync } from "node:child_process";
import { closeSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildFindingsPrompt, buildMatchContext, ensureAnalysisData } from "@gladlog/analysis";
import { parseSyncReadyCdEntry } from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";

import { candidatesAsTheAppRuns, roundRawStreams } from "../../src/corpus/appCandidates";
import { splitTeams } from "../../src/explore/storeAccess";
import { reconcile } from "../reconcile";
import { forEachContext, listContextFiles } from "../verify/rounds";
import { checkCoachingView, type CoachingView } from "./coachingChecks";
import {
  type Hit,
  readLibraryJson,
  type RegressionCase,
  type RegressionResult,
  type ScopedCheck,
} from "./regressionLibrary";
import { type AuditMeasurement, measureRegressionFact } from "./regressionLibraryMeasurements";
import { compareHistoricalSpecialty, runHistoricalSpecialty } from "./regressionLibrarySpecialty";

const THREE_HOURS_MS = 3 * 60 * 60 * 1000;

type Replay = ReturnType<typeof reconcile>;
type HistoricalCase = RegressionCase & {
  automation: Extract<
    NonNullable<RegressionCase["automation"]>,
    { type: "raw-reconcile" }
  >;
};

type RawCase = RegressionCase & {
  automation: Extract<NonNullable<RegressionCase["automation"]>, { type: "raw-reconcile" | "raw-specialty" | "raw-scoped" }>;
};
type ScopeInput = { id: string; spec: ScopedCheck; current: string; measurement?: AuditMeasurement | null };

function runScopedCases(input: ScopeInput[]): RegressionResult[] {
  if (!input.length) return [];
  const path = fileURLToPath(new URL("./regressionLibraryScoped.py", import.meta.url));
  return JSON.parse(execFileSync("python3", ["-B", path], {
    input: JSON.stringify(input), encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
  })) as RegressionResult[];
}

export function matchWitness(
  hits: readonly Hit[],
  witness: Pick<Hit, "rule" | "key">,
): Hit | undefined {
  return hits.find(
    (hit) => hit.rule === witness.rule && hit.key === witness.key,
  );
}

export function compareHistoricalWitness(
  entry: HistoricalCase,
  before: Replay,
  current: Replay,
): RegressionResult {
  const original = matchWitness(before.hits, entry.automation.witness);
  const live = matchWitness(current.hits, entry.automation.witness);
  const related =
    entry.automation.related &&
    matchWitness(current.hits, entry.automation.related);
  return {
    id: entry.id,
    method: "raw-replay",
    status: !original
      ? "positive-control-missed"
      : live
        ? "present"
        : "witness-not-reproduced",
    before: { hit: original, counts: before.counts },
    current: { hit: live, related, counts: current.counts },
    note: related
      ? "A related rule still reports a distinct assertion"
      : undefined,
  };
}

export async function replayHistoricalCases(
  dir: string,
  cases: readonly RegressionCase[],
): Promise<RegressionResult[]> {
  const selected = cases.filter(
    (entry): entry is RawCase =>
      entry.automation?.type === "raw-reconcile" || entry.automation?.type === "raw-specialty" || entry.automation?.type === "raw-scoped",
  );
  if (!selected.length) return [];
  const byView = new Map<string, RawCase[]>();
  for (const entry of selected) {
    const group = byView.get(entry.automation.view) ?? [];
    group.push(entry);
    byView.set(entry.automation.view, group);
  }
  await ensureAnalysisData();
  const files = listContextFiles(dir).filter((file) =>
    byView.has(file.shard + "/" + file.name),
  );
  const unmapped: string[] = [];
  const results: RegressionResult[] = [];
  const scopes: ScopeInput[] = [];
  forEachContext(
    dir,
    files,
    (context) => {
      const group = byView.get(context.where);
      if (!group) return;
      const valid: RawCase[] = [];
      for (const entry of group) {
        const spec = entry.automation;
        const offset = context.start - spec.startMs;
        if (
          !context.owner ||
          context.ownerName !== spec.owner ||
          context.archive !== spec.archive ||
          context.round !== spec.round ||
          (offset !== 0 && offset !== -THREE_HOURS_MS)
        ) {
          results.push({
            id: entry.id,
            method: "raw-replay",
            status: "unverified",
            note: "Archive, round, owner or time does not match the registered fixture",
          });
        } else valid.push(entry);
      }
      if (!valid.length) return;

      const { friends, enemies } = splitTeams(context.logged);
      const text = buildMatchContext(context.logged, friends, enemies, {
        owner: context.owner,
        rawStreams: roundRawStreams(context.logged, context.rawAbsolute()),
      });
      const byPid = new Map(
        [...text.matchAll(/<unit id="(\d+)" name="([^"]+)"/g)].map((match) => [
          match[1],
          context.byName.get(match[2]),
        ]),
      );
      const byName = new Map([...byPid].map(([pid, unit]) => [unit?.name, pid]));
      const current = {
        ...context,
        text,
        lines: text.split("\n"),
        unitOfPid: (id: string | undefined) => id && byPid.get(id),
        pidOf: (name: string) => byName.get(name),
      };
      const general = valid.filter((entry): entry is HistoricalCase => entry.automation.type === "raw-reconcile");
      if (general.length) {
        const before = reconcile(context);
        const live = reconcile(current);
        for (const entry of general) results.push(compareHistoricalWitness(entry, before, live));
      }
      for (const entry of valid) {
        const spec = entry.automation;
        if (spec.type === "raw-specialty") {
          results.push(compareHistoricalSpecialty(entry.id, spec.witness,
            runHistoricalSpecialty(context, spec.witness.check),
            runHistoricalSpecialty(current, spec.witness.check), spec.warning));
        }
      }
      const scoped = valid.filter((entry) => entry.automation.type === "raw-scoped");
      if (scoped.length) {
        const candidates = candidatesAsTheAppRuns(context.logged, context.owner.id, context.rawAbsolute());
        const prompt = buildFindingsPrompt(candidates, text, context.owner.spec);
        for (const entry of scoped) {
          if (entry.automation.type !== "raw-scoped") continue;
          const rule = entry.automation.manual?.measurement;
          scopes.push({ id: entry.id, spec: entry.automation, current: prompt,
            ...(rule ? { measurement: measureRegressionFact(context, rule) } : {}) });
        }
      }
    },
    unmapped,
  );
  results.push(...runScopedCases(scopes));
  const ran = new Set(results.map((row) => row.id));
  for (const entry of selected)
    if (!ran.has(entry.id)) {
      results.push({
        id: entry.id,
        status: "unverified",
        method: "raw-replay",
        note:
          unmapped.find((line) =>
            line.startsWith(entry.automation.view + " "),
          ) ?? "Missing registered context",
      });
    }
  return results;
}

type KeyRow = [type: string, second: number, isOwner: boolean, detail: string];
type OldView = { rows: KeyRow[]; input: Pick<CoachingView, "candidates"> };
interface SyncWitness {
  view: string;
  anchor: number;
  code: string;
  candidateId: string;
  evidence: {
    spell: string;
    holder: string;
    rowOwner: boolean;
    rowDetail: string;
    subject: string;
  };
}
interface RawDispelWitness {
  view: string;
  second: number;
  skillId: string;
  target: string;
  recorderId: string;
  archive: string;
  raw: { byteOffset: number; row: string }[];
}
interface Authority {
  actorId: string;
  targetId: string;
}

export function authorityAtOffset(
  witness: RawDispelWitness,
): Authority | undefined {
  if (!witness.raw.length) return undefined;
  const descriptor = openSync(witness.archive, "r");
  try {
    const identities: Authority[] = [];
    for (const row of witness.raw) {
      if (!Number.isSafeInteger(row.byteOffset) || row.byteOffset < 0)
        return undefined;
      const size = Buffer.byteLength(row.row) + 2;
      const buffer = Buffer.alloc(size);
      const count = readSync(descriptor, buffer, 0, size, row.byteOffset);
      const original = buffer
        .subarray(0, count)
        .toString("utf8")
        .split("\n", 1)[0]
        .trimEnd();
      if (original !== row.row) return undefined;
      const marker = original.indexOf("  SPELL_DISPEL,");
      const csv =
        marker >= 0 &&
        original
          .slice(marker + 2)
          .match(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)
          ?.map((field) =>
            field
              .replace(/^,/, "")
              .replace(/^"(.*)"$/, "$1")
              .replaceAll('""', '"'),
          );
      if (
        !csv ||
        csv[6] !== witness.target ||
        csv[12] !== witness.skillId ||
        !csv[1] ||
        !csv[5]
      )
        return undefined;
      identities.push({ actorId: csv[1], targetId: csv[5] });
    }
    const first = identities[0];
    return identities.every(
      (row) => row.actorId === first.actorId && row.targetId === first.targetId,
    )
      ? first
      : undefined;
  } finally {
    closeSync(descriptor);
  }
}

function snapshots(directory: string) {
  return new Set(
    readdirSync(directory).filter((file) => file.endsWith(".json")),
  );
}

function oldRows(
  source: OldView | CoachingView,
  type: string,
  second: number,
): KeyRow[] {
  return source.rows
    .map((row): KeyRow =>
      Array.isArray(row)
        ? row
        : [row.type, row.tS, row.isOwner, row.detail ?? ""],
    )
    .filter((row) => row[0] === type && row[1] === second);
}

function readView(directory: string, view: string): CoachingView {
  const result = readLibraryJson<CoachingView>(join(directory, view + ".json"));
  if (
    !Array.isArray(result.candidates) ||
    !Array.isArray(result.rows) ||
    result.rows.some(Array.isArray)
  )
    throw new Error("Expected structured candidate and card snapshot: " + view);
  return result;
}

type Totals = { checked: number; incorrect: number; missing: number };
function totals(): Totals {
  return { checked: 0, incorrect: 0, missing: 0 };
}

function cardResult(
  id: string,
  before: Totals,
  current: Totals,
): RegressionResult {
  return {
    id,
    method: "frozen-snapshot",
    before,
    current,
    status: !before.incorrect
      ? "positive-control-missed"
      : before.missing || current.missing
        ? "unverified"
        : current.incorrect
          ? "present"
          : "cleared",
  };
}

function hasNamedHolder(
  candidate: CoachingView["candidates"][number] | undefined,
  spell: string,
  holder: string,
) {
  const entries = (candidate?.facts.readyCds ?? "")
    .split("、")
    .map(parseSyncReadyCdEntry)
    .filter((entry) => entry.spell === spell);
  return entries.length === 1 && entries[0].holder === holder;
}

function replaySync(
  id: string,
  index: string,
  old: string,
  current: string,
): RegressionResult {
  const code = "sync-detail-labels-other-holder-as-yours";
  const evidence = readLibraryJson<SyncWitness[]>(index).filter(
    (row) => row.code === code,
  );
  const before = totals();
  const after = totals();
  const byView = new Map<
    string,
    {
      snapshot: CoachingView;
      findings: ReturnType<typeof checkCoachingView>["findings"];
    }
  >();
  for (const witness of evidence) {
    const source = readLibraryJson<OldView | CoachingView>(
      join(old, witness.view + ".json"),
    );
    const cards = oldRows(source, "missed-sync-window", witness.anchor).filter(
      (row) =>
        row[2] === witness.evidence.rowOwner &&
        row[3] === witness.evidence.rowDetail,
    );
    const sourceCandidates =
      "input" in source ? source.input.candidates : source.candidates;
    const oldCandidate = sourceCandidates.find(
      (row) => row.id === witness.candidateId,
    );
    if (
      cards.length === 1 &&
      cards[0][3].includes(witness.evidence.spell + "(你的)") &&
      hasNamedHolder(
        oldCandidate,
        witness.evidence.spell,
        witness.evidence.holder,
      )
    ) {
      before.checked++;
      before.incorrect++;
    } else before.missing++;
    let view = byView.get(witness.view);
    if (!view) {
      const snapshot = readView(current, witness.view);
      view = { snapshot, findings: checkCoachingView(snapshot).findings };
      byView.set(witness.view, view);
    }
    const cardsNow = view.snapshot.rows.filter(
      (row) =>
        row.type === "missed-sync-window" &&
        row.tS === witness.anchor &&
        row.unitName === witness.evidence.subject,
    );
    const candidate = view.snapshot.candidates.find(
      (row) => row.id === witness.candidateId,
    );
    if (
      !hasNamedHolder(
        candidate,
        witness.evidence.spell,
        witness.evidence.holder,
      ) ||
      cardsNow.length !== 1
    ) {
      after.missing++;
      continue;
    }
    after.checked++;
    if (
      view.findings.some(
        (row) =>
          row.code === code &&
          row.candidateId === witness.candidateId &&
          row.evidence.spell === witness.evidence.spell &&
          row.evidence.holder === witness.evidence.holder,
      )
    )
      after.incorrect++;
  }
  return cardResult(id, before, after);
}

function replayBacklash(
  id: string,
  index: string,
  old: string,
  current: string,
): RegressionResult {
  const { evidence } = readLibraryJson<{ evidence: RawDispelWitness[] }>(index);
  const before = totals();
  const after = totals();
  for (const witness of evidence) {
    const source = authorityAtOffset(witness);
    if (!source) {
      before.missing++;
      after.missing++;
      continue;
    }
    const owner = source.actorId === witness.recorderId;
    const oldView = readLibraryJson<OldView | CoachingView>(
      join(old, witness.view + ".json"),
    );
    const sourceRows = oldRows(
      oldView,
      "backlash-dispel",
      witness.second,
    ).filter((row) => row[3].includes(witness.target));
    const observed = readView(current, witness.view).rows.filter(
      (row) =>
        row.type === "backlash-dispel" &&
        row.tS === witness.second &&
        row.text?.facts?.target === witness.target &&
        row.text.facts.refKey === witness.skillId,
    );
    for (const [counts, flags] of [
      [before, sourceRows.map((row) => row[2])],
      [after, observed.map((row) => row.isOwner)],
    ] as const) {
      if (flags.length !== 1) counts.missing++;
      else {
        counts.checked++;
        if (flags[0] !== owner) counts.incorrect++;
      }
    }
  }
  return cardResult(id, before, after);
}

export function replayCardCases(
  old: string,
  current: string,
  cases: readonly RegressionCase[],
): RegressionResult[] {
  return cases.flatMap((entry) => {
    const spec = entry.automation;
    if (spec?.type !== "sync-card" && spec?.type !== "backlash-card") return [];
    try {
      const oldViews = snapshots(old);
      const currentViews = snapshots(current);
      if (
        oldViews.size !== spec.viewCount ||
        currentViews.size !== spec.viewCount ||
        [...oldViews].some((name) => !currentViews.has(name))
      )
        throw new Error(
          "Frozen views do not have the same manifest and expected denominator: " +
            spec.viewCount,
        );
      return [
        spec.type === "sync-card"
          ? replaySync(entry.id, spec.positiveIndex, old, current)
          : replayBacklash(entry.id, spec.positiveIndex, old, current),
      ];
    } catch (error) {
      return [
        {
          id: entry.id,
          method: "frozen-snapshot",
          status: "unverified",
          note: error instanceof Error ? error.message : String(error),
        },
      ];
    }
  });
}
