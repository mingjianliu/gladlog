import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import type { MeasurementSpec } from "./regressionLibraryMeasurements";
import type { SpecialtyWitness } from "./regressionLibrarySpecialty";

export type EvidenceRef = {
  kind: "audit" | "context" | "raw" | "index" | "snapshot";
  path: string;
  anchor?: string;
};

export type Hit = {
  rule: string;
  key: string;
  detail: string;
  line?: string;
  corroborated?: boolean;
  relisted?: boolean;
};

export type HistoricalFixture = {
  view: string;
  round: number;
  owner: string;
  archive: string;
  startMs: number;
};
export type HistoricalCheck = HistoricalFixture & {
  type: "raw-reconcile";
  witness: Hit;
  related?: Pick<Hit, "rule" | "key">;
};

export type SpecialtyCheck = HistoricalFixture & {
  type: "raw-specialty";
  witness: SpecialtyWitness;
  warning: boolean;
};
export type ScopedCheck = HistoricalFixture & {
  type: "raw-scoped";
  caseNumber: number;
  manual?: ManualRecipe;
  audit: string;
  planDirectory: string;
};
export type CardCheck = {
  type: "sync-card" | "backlash-card";
  positiveIndex: string;
  viewCount: number;
};

export type Automation = HistoricalCheck | SpecialtyCheck | ScopedCheck | CardCheck;

export interface RegressionCase {
  id: string;
  sourceKey: string;
  title: string;
  evidence: EvidenceRef[];
  state: "historical" | "confirmed" | "pending";
  historicalMode?: string;
  historicalClaim?: string;
  automation?: Automation;
}

export interface RegressionLibrary {
  schemaVersion: 1;
  roots: { historical: string; oldSnapshots: string; currentSnapshots: string };
  cases: RegressionCase[];
}

export interface RegressionDraft {
  sourceKey: string;
  title: string;
  evidence: EvidenceRef[];
  confirm?: { automation: Automation };
}

export interface RegressionResult {
  id: string;
  status:
    | "cleared"
    | "present"
    | "positive-control-missed"
    | "unverified"
    | "historical-claim-refuted"
    | "witness-not-reproduced"
    | "assertion-absent"
    | "evidence-limited"
    | "archived-only"
    | "pending-confirmation";
  method?: "raw-replay" | "specialty-replay" | "scoped-replay" | "frozen-snapshot";
  before?: unknown;
  current?: unknown;
  note?: string;
}

export interface RegressionRun {
  revision: string;
  worktreeDirty: boolean;
  currentSnapshots: string;
  results: RegressionResult[];
}

type LedgerRow = [
  group: string,
  key: string,
  view: string,
  claim: string,
  startMs: number,
];
type HistoricalLink = {
  id: number;
  group: string;
  key: string;
  topic: string;
  view: string;
  mode: string;
  old: (Hit | SpecialtyWitness)[];
  after: Hit[] | null;
  detail: string;
  record?: number | null;
};

export function readLibraryJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function save(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, content);
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function saveJson(path: string, data: unknown) {
  save(path, JSON.stringify(data, null, 2) + "\n");
}

const cardCases = [
  {
    id: "card-sync-holder",
    type: "sync-card",
    title: "同步卡把队友持有的冷却写成你的",
    evidenceFile: "coaching/findings.json",
    anchor: "sync-detail-labels-other-holder-as-yours",
  },
  {
    id: "card-backlash-actor",
    type: "backlash-card",
    title: "驱散反噬卡按受者分组",
    evidenceFile: "coaching/backlash-raw.json",
    anchor: "evidence",
  },
] as const;

type SpecialtySeed = [historyId: number, check: string, kind: string, offsetMs: number, clue: string, warning?: true];

// Assigned after reviewing the archived claim and its raw-anchored scan row.
// The archived scan supplies a locator only. The runner executes the scan again on both inputs.
export interface ManualRecipe {
  measurement?: MeasurementSpec;
  id: number;
  recipe: "shortened-aura" | "shield-span" | "shield-pool" | "trinket-history" | "owner-kick" | "raw-assertion";
  name: string;
  spell: string;
}

export interface HistoricalExtension {
  specialties: readonly SpecialtySeed[];
  manual: readonly ManualRecipe[];
}

function reviewSpecialtySeed(
  seed: SpecialtySeed,
  source: readonly (SpecialtyWitness & { where: string })[],
  view: string,
): SpecialtyWitness {
  const [, check, kind, offMs, clue] = seed;
  const candidates = source.filter((row) => row.where === view && row.check === check &&
    row.kind === kind && row.offMs === offMs && row.detail.includes(clue));
  const exact = [...new Map(candidates.map((row) => [row.fact, row])).values()];
  if (exact.length !== 1) throw new Error("Ambiguous reviewed specialty: " + seed[0]);
  return exact[0];
}

export function buildRegressionLibrary(
  auditDir: string,
  currentSnapshots: string,
  oldSnapshots: string,
  viewCount = 2199,
  extensionPath?: string,
): RegressionLibrary {
  const source = resolve(auditDir);
  const ledgerPath = join(source, "ledger.json");
  const linkPath = join(source, "links.json");
  const ledger = readLibraryJson<LedgerRow[]>(ledgerPath);
  const links = readLibraryJson<HistoricalLink[]>(linkPath);
  const scanPath = join(source, "scan.json");
  const extension = extensionPath && readLibraryJson<HistoricalExtension>(extensionPath);
  const scanRows = extension && existsSync(scanPath)
    ? readLibraryJson<{ violations: (SpecialtyWitness & { where: string })[] }>(scanPath).violations
    : [];
  const extra = new Map((extension ? extension.specialties : []).map((seed) => [seed[0], seed]));
  const manual = new Map((extension ? extension.manual : []).map((recipe) => [recipe.id, recipe]));
  if (!ledger.length || ledger.length !== links.length)
    throw new Error("Ledger and evidence index disagree on case count");

  const cases: RegressionCase[] = ledger.map(
    ([group, key, view, claim, startMs], i) => {
      const link = links[i];
      const [, shard, name, round] =
        view.match(/^(s\d+)\/(\d+-(\d+)-\d+\.txt)$/) ?? [];
      if (
        !shard ||
        !name ||
        !round ||
        !link ||
        link.id !== i + 1 ||
        link.group !== group ||
        link.key !== key ||
        link.view !== view
      )
        throw new Error("Invalid historical mapping: " + key);
      const context = join(source, "historical", shard, "context", name);
      const [archive, owner] = readFileSync(context, "utf8").split("\n", 2);
      if (!archive || !owner || !Number.isFinite(startMs))
        throw new Error("Invalid archive header: " + context);
      const evidence: EvidenceRef[] = [
        { kind: "index", path: ledgerPath, anchor: String(i + 1) },
        { kind: "index", path: linkPath, anchor: String(link.id) },
        { kind: "context", path: context },
        { kind: "raw", path: archive, anchor: "round " + round },
      ];
      const dossier = claim.match(/\]\(([^)]+)\)/)?.[1];
      // The ledger links were originally relative to the archived audit directory's ancestor.
      if (dossier)
        evidence.push({
          kind: "audit",
          path: resolve(source, "../../..", dossier.replace(/^(\.\.\/)+/, "")),
          anchor: key,
        });
      if (link.detail)
        evidence.push({ kind: "audit", path: join(source, link.detail) });
      let automation: Automation | undefined;
      const extraSpecialty = extra.get(link.id);
      const manualRecipe = manual.get(link.id);
      const fixture = { view, archive, owner, round: Number(round), startMs };
      if (link.mode === "通用规则") {
        const [witness] = link.old;
        if (link.old.length !== 1 || !witness || !("rule" in witness) || !witness.key)
          throw new Error("A single historical witness is required: " + key);
        const related = link.after?.find((hit) => hit.rule !== witness.rule);
        automation = { ...fixture, type: "raw-reconcile", witness,
          related: related && { rule: related.rule, key: related.key } };
      } else if (link.mode.startsWith("既有专项")) {
        const [witness] = link.old;
        if (link.old.length !== 1 || !witness || !("offMs" in witness) || !witness.fact)
          throw new Error("A single specialty witness is required: " + key);
        automation = { ...fixture, type: "raw-specialty", witness, warning: link.mode === "既有专项预警" };
      } else if (extraSpecialty && link.mode === "未确认命中") {
        const witness = reviewSpecialtySeed(extraSpecialty, scanRows, view);
        evidence.push({ kind: "index", path: scanPath, anchor: witness.fact });
        automation = { ...fixture, type: "raw-specialty", witness, warning: Boolean(extraSpecialty[5]) };
      } else if (link.mode.startsWith("定点检查") && link.record && link.detail) {
        automation = { ...fixture, type: "raw-scoped", caseNumber: link.record,
          audit: join(source, link.detail), planDirectory: join(source, dirname(link.detail)) };
      }
      if (!automation && manualRecipe) {
        automation = { ...fixture, type: "raw-scoped", caseNumber: link.id, manual: manualRecipe,
          audit: context, planDirectory: join(source, "history2") };
      }
      if (extensionPath && (extraSpecialty || manualRecipe))
        evidence.push({ kind: "index", path: resolve(extensionPath), anchor: key });
      return {
        id: "history-" + String(i + 1).padStart(3, "0"),
        sourceKey: group + ":" + key,
        title: link.topic,
        historicalMode: link.mode,
        historicalClaim: claim,
        state: "historical",
        evidence,
        automation,
      };
    },
  );
  for (const card of cardCases) {
    const positiveIndex = join(source, card.evidenceFile);
    cases.push({
      id: card.id,
      sourceKey: card.id,
      title: card.title,
      state: "confirmed",
      evidence: [
        { kind: "index", path: positiveIndex, anchor: card.anchor },
        { kind: "index", path: join(source, "cards.json"), anchor: card.id },
        { kind: "snapshot", path: resolve(oldSnapshots) },
        { kind: "snapshot", path: resolve(currentSnapshots) },
      ],
      automation: { type: card.type, positiveIndex, viewCount },
    });
  }
  const library: RegressionLibrary = {
    schemaVersion: 1,
    roots: {
      historical: join(source, "historical"),
      oldSnapshots: resolve(oldSnapshots),
      currentSnapshots: resolve(currentSnapshots),
    },
    cases,
  };
  validateRegressionLibrary(library);
  return library;
}

function validateAutomation(check: Automation) {
  if (!check || typeof check !== "object") throw new Error("Missing detector");
  if (check.type === "raw-reconcile" || check.type === "raw-specialty" || check.type === "raw-scoped") {
    if (
      !/^s\d+\/\d+-\d+-\d+\.txt$/.test(check.view) ||
      !Number.isInteger(check.round) ||
      check.round < 1 ||
      !Number.isFinite(check.startMs) ||
      !check.archive ||
      !check.owner ||
      (check.type === "raw-reconcile" && (!check.witness?.rule || !check.witness?.key)) ||
      (check.type === "raw-specialty" && (!check.witness?.fact || !check.witness?.check || !Number.isFinite(check.witness.offMs))) ||
      (check.type === "raw-scoped" && (!check.audit || !check.planDirectory || check.caseNumber < 1 || (!check.manual && check.caseNumber > 48) || (check.manual && check.manual.id !== check.caseNumber)))
    )
      throw new Error("Invalid raw replay specification");
  } else if (
    !["sync-card", "backlash-card"].includes(check.type) ||
    !check.positiveIndex ||
    !Number.isInteger(check.viewCount) ||
    check.viewCount < 1
  ) {
    throw new Error("Invalid snapshot replay specification");
  }
}

export function validateRegressionLibrary(library: RegressionLibrary) {
  if (
    library.schemaVersion !== 1 ||
    !Array.isArray(library.cases) ||
    !library.roots?.historical ||
    !library.roots.oldSnapshots ||
    !library.roots.currentSnapshots
  )
    throw new Error("Unsupported regression library");
  const ids = new Set<string>();
  const sources = new Set<string>();
  for (const entry of library.cases) {
    if (
      !entry.id ||
      ids.has(entry.id) ||
      !entry.sourceKey ||
      sources.has(entry.sourceKey) ||
      !entry.title ||
      !Array.isArray(entry.evidence) ||
      !entry.evidence.length ||
      !["historical", "confirmed", "pending"].includes(entry.state) ||
      (entry.state === "pending" && entry.automation) ||
      (entry.state === "confirmed" && !entry.automation)
    )
      throw new Error("Invalid or duplicate regression case: " + entry.id);
    ids.add(entry.id);
    sources.add(entry.sourceKey);
    for (const ref of entry.evidence) {
      if (
        !ref.path ||
        !["audit", "context", "raw", "index", "snapshot"].includes(ref.kind)
      )
        throw new Error("Invalid evidence reference: " + entry.id);
    }
    if (entry.automation) validateAutomation(entry.automation);
  }
}

export function registerRegressionCandidates(
  library: RegressionLibrary,
  drafts: readonly RegressionDraft[],
): RegressionLibrary {
  validateRegressionLibrary(library);
  const entries = new Map(
    library.cases.map((entry) => [entry.sourceKey, entry]),
  );
  for (const draft of drafts) {
    if (
      !draft.sourceKey?.trim() ||
      !draft.title?.trim() ||
      !draft.evidence?.length
    )
      throw new Error(
        "Candidate requires a stable source key, title and evidence",
      );
    const existing = entries.get(draft.sourceKey);
    if (existing && existing.state !== "pending" && draft.confirm)
      throw new Error(
        "Cannot replace an established detector: " + draft.sourceKey,
      );
    if (!existing && draft.confirm)
      throw new Error(
        "Register a pending candidate before confirming it: " + draft.sourceKey,
      );
    const evidence = [
      ...new Map(
        [...(existing?.evidence ?? []), ...draft.evidence].map((ref) => [
          JSON.stringify([ref.kind, ref.path, ref.anchor]),
          ref,
        ]),
      ).values(),
    ];
    const id =
      existing?.id ??
      "candidate-" +
        createHash("sha256").update(draft.sourceKey).digest("hex").slice(0, 16);
    entries.set(
      draft.sourceKey,
      existing && existing.state !== "pending"
        ? { ...existing, evidence }
        : {
            id,
            sourceKey: draft.sourceKey,
            title: draft.title,
            evidence,
            state: draft.confirm ? "confirmed" : "pending",
            automation: draft.confirm?.automation,
          },
    );
  }
  const result = { ...library, cases: [...entries.values()] };
  validateRegressionLibrary(result);
  return result;
}

export async function runRegressionLibrary(
  library: RegressionLibrary,
  options: {
    ids?: readonly string[];
    currentSnapshots?: string;
    revision?: string;
  } = {},
): Promise<RegressionRun> {
  validateRegressionLibrary(library);
  const ids = new Set(options.ids);
  const selected = library.cases.filter(
    (entry) => !ids.size || ids.has(entry.id),
  );
  if (!selected.length || (ids.size && ids.size !== selected.length))
    throw new Error("Unknown regression case selection");
  const currentSnapshots =
    options.currentSnapshots ?? library.roots.currentSnapshots;
  const outcomes: RegressionResult[] = [];
  if (selected.some((entry) => entry.automation)) {
    const { replayHistoricalCases, replayCardCases } =
      await import("./regressionLibraryReplay");
    outcomes.push(
      ...(await replayHistoricalCases(library.roots.historical, selected)),
      ...replayCardCases(
        library.roots.oldSnapshots,
        currentSnapshots,
        selected,
      ),
    );
  }
  const byId = new Map(outcomes.map((result) => [result.id, result]));
  const gitOptions = {
    cwd: dirname(fileURLToPath(import.meta.url)),
    encoding: "utf8" as const,
  };
  return {
    revision:
      options.revision ??
      execFileSync("git", ["rev-parse", "HEAD"], gitOptions).trim(),
    worktreeDirty: Boolean(
      execFileSync("git", ["status", "--porcelain"], gitOptions).trim(),
    ),
    currentSnapshots,
    results: selected.map(
      (entry) =>
        byId.get(entry.id) ?? {
          id: entry.id,
          status: entry.automation
            ? "unverified"
            : entry.state === "pending"
              ? "pending-confirmation"
              : "archived-only",
          note: entry.automation ? "No runner result" : undefined,
        },
    ),
  };
}

const labels: Record<RegressionResult["status"], string> = {
    cleared: "同一断言经当前证据对照通过",
    "historical-claim-refuted": "现行签字取值规则未支持旧指控",
    "witness-not-reproduced": "当前未再出现同一命中键",
    present: "当前仍命中",
    "positive-control-missed": "历史正例未命中",
    unverified: "本次未核实",
    "assertion-absent": "当前未见同一断言",
    "evidence-limited": "对照证据不足",
    "archived-only": "仅存档",
    "pending-confirmation": "待确认",
  };

/** Never let one disappearing hit mask a new hit on another case. */
export function compareRegressions(base: RegressionRun, next: RegressionRun) {
  function keyed(run: RegressionRun) {
    const index = new Map(run.results.map(row => [row.id, row]));
    if (!index.size || index.size !== run.results.length || run.results.some(row =>
      !row.id || !Object.hasOwn(labels, row.status)))
      throw Error("Invalid or repeated regression case");
    return index;
  }
  const left = keyed(base), right = keyed(next);
  if (left.size !== right.size) throw Error("Changed regression scope");
  const changes = [], retained = [], limited = [];
  for (const [id, after] of right) {
    const before = left.get(id);
    if (!before || before.method !== after.method || !isDeepStrictEqual(before.before, after.before))
      throw Error("Changed control or method for " + id);
    if (before.status !== after.status)
      changes.push({ id, before: before.status, after: after.status });
    else if (after.status === "present") retained.push(id);
    if (["evidence-limited", "unverified", "positive-control-missed",
         "pending-confirmation", "archived-only"].includes(after.status)) limited.push(id);
  }
  return { from: base.revision, to: next.revision, cases: left.size, changes, retained, limited };
}

const cell = (value: string) =>
  value.replaceAll("|", "&#124;").replaceAll("\n", " ");
export function renderRegressionReport(
  library: RegressionLibrary,
  run: RegressionRun,
): string {
  const results = new Map(run.results.map((row) => [row.id, row]));
  const counts = new Map<string, number>();
  for (const result of run.results)
    counts.set(result.status, (counts.get(result.status) ?? 0) + 1);
  return [
    "# 真实缺陷回归库",
    "",
    "执行代码 `" +
      run.revision +
      "`" +
      (run.worktreeDirty ? "，含工作树改动。" : "。"),
    "当前卡片使用冻结快照 `" + run.currentSnapshots + "`。",
    "",
    "本次选择 " +
      run.results.length +
      " 条，库内共 " +
      library.cases.length +
      " 条。",
    "",
    ...[...counts].map(
      ([status, count]) =>
        "- " +
        labels[status as RegressionResult["status"]] +
        " " +
        count +
        " 条",
    ),
    "",
    "历史正例和当前均执行同一检查。仅存档记录只提供证据索引。全回合检查量不能证明已核到同一断言。",
    "",
    "| 编号 | 问题 | 本次状态 | 判据 | 可读证据 |",
    "| --- | --- | --- | --- | ---: |",
    ...library.cases.map((entry) => {
      const result = results.get(entry.id);
      return (
        "| " +
        [
          entry.id,
          cell(entry.title),
          result ? labels[result.status] : "未选取",
          entry.automation?.type ?? "—",
          entry.evidence.filter((ref) => existsSync(ref.path)).length +
            "/" +
            entry.evidence.length,
        ].join(" | ") +
        " |"
      );
    }),
    "",
    "逐条判据和完整证据见 `library.json` 和 `results.json`。",
    "",
  ].join("\n");
}

async function main(args: readonly string[]) {
  const [command, first, second, third, fourth, extension] = args;
  if (
    command === "build" &&
    first &&
    second &&
    third &&
    fourth &&
    (args.length === 5 || args.length === 6)
  ) {
    const path = join(third, "library.json");
    if (existsSync(path))
      throw new Error(
        "Library already exists. Use update to retain registrations.",
      );
    saveJson(path, buildRegressionLibrary(first, second, fourth, 2199, extension));
    return;
  }
  if (!first) throw new Error(usage);
  const path = join(first, "library.json");
  const library = readLibraryJson<RegressionLibrary>(path);
  if (command === "update" && second && args.length === 3) {
    saveJson(
      path,
      registerRegressionCandidates(
        library,
        readLibraryJson<RegressionDraft[]>(second),
      ),
    );
    return;
  }
  if (command === "compare" && args.length === 3 && second) {
    const candidate = readLibraryJson<RegressionLibrary>(join(second, "library.json"));
    if (!isDeepStrictEqual(library.cases, candidate.cases))
      throw Error("Changed regression definitions");
    const diff = compareRegressions(
      readLibraryJson<RegressionRun>(join(first, "results.json")),
      readLibraryJson<RegressionRun>(join(second, "results.json")),
    );
    console.log(JSON.stringify(diff));
    if (diff.changes.length) process.exitCode = 2;
    return;
  }
  if (command === "report" && args.length === 2) {
    save(
      join(first, "REPORT.md"),
      renderRegressionReport(
        library,
        readLibraryJson<RegressionRun>(join(first, "results.json")),
      ),
    );
    return;
  }
  if (command !== "run") throw new Error(usage);
  const ids: string[] = [];
  let currentSnapshots: string | undefined;
  let rawOnly = false;
  let strict = false;
  for (let i = 2; i < args.length; i++) {
    if (args[i] === "--strict") strict = true;
    else if (args[i] === "--raw-only") rawOnly = true;
    else if (args[i] === "--only" && args[i + 1]) ids.push(args[++i]);
    else if (args[i] === "--current" && args[i + 1])
      currentSnapshots = resolve(args[++i]);
    else throw new Error(usage);
  }
  if (rawOnly) {
    if (ids.length || currentSnapshots) throw Error("Cannot mix --raw-only with --only or --current");
    for (const entry of library.cases)
      if (entry.automation && "archive" in entry.automation) ids.push(entry.id);
    if (!ids.length) throw Error("No raw regression cases");
  }
  const run = await runRegressionLibrary(library, { ids, currentSnapshots });
  saveJson(join(first, "results.json"), run);
  save(join(first, "REPORT.md"), renderRegressionReport(library, run));
  console.log("Regression library results:", join(first, "results.json"));
  if (
    run.results.some(
      (row) =>
        row.status === "unverified" ||
        row.status === "positive-control-missed" ||
        (strict && row.status === "present"),
    )
  )
    process.exitCode = 1;
}

const usage = [
  "regressionLibrary.ts build AUDIT_DIR CURRENT_SNAPSHOTS LIBRARY_DIR OLD_SNAPSHOTS [HISTORICAL_EXTENSION_JSON]",
  "regressionLibrary.ts compare BASE_DIR NEXT_DIR",
  "regressionLibrary.ts run LIBRARY_DIR [--raw-only | --only CASE_ID]... [--current SNAPSHOTS] [--strict]",
  "regressionLibrary.ts update LIBRARY_DIR INTAKE_JSON",
  "regressionLibrary.ts report LIBRARY_DIR",
].join("\n");

if (
  basename(process.argv[1] ?? "") === "regressionLibrary.ts" &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
