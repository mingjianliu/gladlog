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

export type HistoricalCheck = {
  type: "raw-reconcile";
  view: string;
  round: number;
  owner: string;
  archive: string;
  startMs: number;
  witness: Hit;
  related?: Pick<Hit, "rule" | "key">;
};

export type CardCheck = {
  type: "sync-card" | "backlash-card";
  positiveIndex: string;
  viewCount: number;
};

export type Automation = HistoricalCheck | CardCheck;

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
    | "archived-only"
    | "pending-confirmation";
  method?: "raw-replay" | "frozen-snapshot";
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
  old: Hit[];
  after: Hit[] | null;
  detail: string;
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

export function buildRegressionLibrary(
  auditDir: string,
  currentSnapshots: string,
  oldSnapshots: string,
  viewCount = 2199,
): RegressionLibrary {
  const source = resolve(auditDir);
  const ledgerPath = join(source, "ledger.json");
  const linkPath = join(source, "links.json");
  const ledger = readLibraryJson<LedgerRow[]>(ledgerPath);
  const links = readLibraryJson<HistoricalLink[]>(linkPath);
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
      if (link.mode === "通用规则") {
        if (link.old.length !== 1 || !link.old[0]?.rule || !link.old[0]?.key)
          throw new Error("A single historical witness is required: " + key);
        const related = link.after?.find(
          (hit) => hit.rule !== link.old[0].rule,
        );
        automation = {
          type: "raw-reconcile",
          view,
          archive,
          owner,
          round: Number(round),
          startMs,
          witness: link.old[0],
          related: related && { rule: related.rule, key: related.key },
        };
      }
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
  if (check.type === "raw-reconcile") {
    if (
      !/^s\d+\/\d+-\d+-\d+\.txt$/.test(check.view) ||
      !Number.isInteger(check.round) ||
      check.round < 1 ||
      !Number.isFinite(check.startMs) ||
      !check.archive ||
      !check.owner ||
      !check.witness?.rule ||
      !check.witness?.key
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

const cell = (value: string) =>
  value.replaceAll("|", "&#124;").replaceAll("\n", " ");
export function renderRegressionReport(
  library: RegressionLibrary,
  run: RegressionRun,
): string {
  const labels: Record<RegressionResult["status"], string> = {
    cleared: "旧例命中，当前同一断言未命中",
    present: "当前仍命中",
    "positive-control-missed": "历史正例未命中",
    unverified: "本次未核实",
    "archived-only": "仅存档",
    "pending-confirmation": "待确认",
  };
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
    "历史正例和当前均执行同一检查。仅存档记录只提供证据索引。当前未命中只说明已注册断言没有复现。",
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
  const [command, first, second, third, fourth] = args;
  if (
    command === "build" &&
    first &&
    second &&
    third &&
    fourth &&
    args.length === 5
  ) {
    const path = join(third, "library.json");
    if (existsSync(path))
      throw new Error(
        "Library already exists. Use update to retain registrations.",
      );
    saveJson(path, buildRegressionLibrary(first, second, fourth));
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
  let strict = false;
  for (let i = 2; i < args.length; i++) {
    if (args[i] === "--strict") strict = true;
    else if (args[i] === "--only" && args[i + 1]) ids.push(args[++i]);
    else if (args[i] === "--current" && args[i + 1])
      currentSnapshots = resolve(args[++i]);
    else throw new Error(usage);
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
  "regressionLibrary.ts build AUDIT_DIR CURRENT_SNAPSHOTS LIBRARY_DIR OLD_SNAPSHOTS",
  "regressionLibrary.ts run LIBRARY_DIR [--only CASE_ID]... [--current SNAPSHOTS] [--strict]",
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
