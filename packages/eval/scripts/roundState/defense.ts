/** Offline audit. The observed check decodes raw logs independently; the
 * mutation probe transplants its real event rows into explicit boundary cases. */
import { spawnSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ensureAnalysisData } from "@gladlog/analysis";
import { DefensiveState } from "@gladlog/analysis/src/utils/defensiveLifecycle";
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import {
  forEachContext,
  type IContext,
  listContextFiles,
} from "../verify/rounds";
import { isMainScan } from "../verify/scan";

const shell = "410358";
type Aura = ICombatUnit["auraEvents"][number];
type Cast = ICombatUnit["spellCastEvents"][number];
type Absorb = NonNullable<ICombatUnit["absorbsIn"]>[number];
type CheckedRow = { kind: string; line: number; ms: number; amount?: number };
interface RawAmount {
  source: string;
  target: string;
  displaySecond: number;
  beforeAmount?: string;
  amount: string;
  duration: string;
  after: string;
  preVisibleAmount?: number;
  rawAmount?: number;
  rows?: CheckedRow[];
  duplicateView?: boolean;
}
interface RawView {
  view: number;
  ams: RawAmount[];
  shields: {
    verdict: string;
    coverage: [number, number][];
    hits: CheckedRow[];
  }[];
  windows: Record<string, { confirmedInteriorAbsorbs?: CheckedRow[] }[]>;
}
interface RawReport {
  viewsRead: number;
  viewsDefenseChanged: number;
  errors: unknown[];
  missingViews: number[];
  findings: RawView[];
  summary: Record<string, Record<string, number>>;
}

function at<T extends { timestamp: number; logLine: { timestamp: number } }>(
  row: T,
  t: number,
): T {
  return { ...row, timestamp: t, logLine: { ...row.logLine, timestamp: t } };
}
const milliseconds = (c: IContext, e: CheckedRow | undefined) =>
  e ? c.start + e.ms : undefined;
const ordered = <T extends { timestamp: number }>(rows: T[]) =>
  [...rows].sort((a, b) => a.timestamp - b.timestamp);

function seed(c: IContext, input: RawAmount) {
  if (input.amount !== "matches-raw" || !input.rows || input.duplicateView)
    return undefined;
  const units = c.logged.units as Record<string, ICombatUnit>;
  const caster = units[input.source],
    target = units[input.target];
  if (!caster || !target) return undefined;
  const rows = input.rows;
  const matchingCast = milliseconds(
    c,
    rows.find((e) => e.kind === "cast"),
  );
  const matchingApp = milliseconds(
    c,
    rows.find((e) => e.kind === "applied"),
  );
  const matchingEnd = milliseconds(
    c,
    rows.find((e) => e.kind === "removed"),
  );
  const cast = caster.spellCastEvents.find(
    (e) =>
      e.spellId === shell &&
      e.destUnitId === target.id &&
      e.timestamp === matchingCast,
  );
  const start = target.auraEvents.find(
    (e) =>
      e.spellId === shell &&
      e.srcUnitId === caster.id &&
      e.timestamp === matchingApp &&
      e.logLine.event === LogEvent.SPELL_AURA_APPLIED,
  );
  const end = target.auraEvents.find(
    (e) =>
      e.spellId === shell &&
      e.srcUnitId === caster.id &&
      e.timestamp === matchingEnd &&
      e.logLine.event === LogEvent.SPELL_AURA_REMOVED,
  );
  const originalAbsorbs = rows.filter((e) => e.kind === "absorb");
  const absorbed = target.absorbsIn?.find(
    (e) =>
      e.spellId === shell &&
      e.srcUnitId === caster.id &&
      originalAbsorbs.some(
        (r) =>
          e.timestamp === milliseconds(c, r) && e.absorbedAmount === r.amount,
      ),
  );
  const donors = [
    ...new Map(
      target.auraEvents
        .filter(
          (e) =>
            e.destUnitId === target.id &&
            e.spellId !== shell &&
            e.logLine.event === LogEvent.SPELL_AURA_APPLIED,
        )
        .map((a) => [a.spellId, a]),
    ).values(),
  ].slice(0, 6);
  if (!cast || !start || !end || !absorbed || donors.length < 6)
    return undefined;
  const base = cast.timestamp;
  const listed = base + 1500;
  const close = base + 2400;
  const earlier = at(absorbed, base + 700);
  const later = at(absorbed, base + 1750);
  const baseAuras = [at(start, listed), at(end, close)];
  const batch = donors.map((a) => at(a, listed));
  const read = (auras: Aura[], casts: Cast[], absorbs: Absorb[]) => {
    const provider = { ...caster, spellCastEvents: ordered(casts) };
    const holder = {
      ...target,
      auraEvents: ordered(auras),
      absorbsIn: ordered(absorbs),
    };
    return new DefensiveState().externalShieldAbsorbed(
      holder,
      provider,
      {
        spellId: shell,
        spellName: start.spellName,
        srcUnitName: caster.name,
        srcUnitId: caster.id,
        fromS: (listed - c.start) / 1000,
        toS: (close - c.start) / 1000,
        inferredEnd: false,
        inferredStart: false,
      },
      c.start,
    );
  };
  const closeBetween = at(end, base + 1000);
  const amount = absorbed.absorbedAmount;
  const common = [...baseAuras, ...batch];
  return {
    view: c.f.fileNo,
    player: target.name,
    spell: shell,
    actualPressS: (base - c.start) / 1000,
    rawLines: rows
      .filter((r) => ["cast", "applied", "removed", "absorb"].includes(r.kind))
      .slice(0, 8)
      .map((r) => r.line),
    scenarios: [
      {
        name: "reliste-first-visible",
        observed: read(common, [cast], [earlier, later]),
        expected: 2 * amount,
      },
      {
        name: "no-cast",
        observed: read(common, [], [earlier, later]),
        expected: amount,
      },
      {
        name: "no-visibility-batch",
        observed: read(baseAuras, [cast], [earlier, later]),
        expected: amount,
      },
      {
        name: "intervening-close",
        observed: read([...common, closeBetween], [cast], [earlier, later]),
        expected: amount,
      },
      {
        name: "intervening-source-less-close",
        observed: read(
          [...common, { ...closeBetween, srcUnitId: "0000000000000000" }],
          [cast],
          [earlier, later],
        ),
        expected: amount,
      },
      {
        name: "intervening-application",
        observed: read(
          [...common, at(start, base + 350)],
          [cast],
          [earlier, later],
        ),
        expected: 2 * amount,
      },
      {
        name: "intervening-refresh",
        observed: read(
          [
            ...common,
            {
              ...at(start, base + 350),
              logLine: {
                ...start.logLine,
                timestamp: base + 350,
                event: LogEvent.SPELL_AURA_REFRESH,
              },
            },
          ],
          [cast],
          [earlier, later],
        ),
        expected: 2 * amount,
      },
      {
        name: "new-press-other-target",
        observed: read(
          common,
          [cast, { ...at(cast, base + 400), destUnitId: caster.id }],
          [earlier, later],
        ),
        expected: amount,
      },
      {
        name: "another-caster-absorb",
        observed: read(
          common,
          [cast],
          [{ ...earlier, srcUnitId: target.id }, later],
        ),
        expected: amount,
      },
      {
        name: "hit-before-press",
        observed: read(common, [cast], [at(earlier, base - 1), later]),
        expected: amount,
      },
      {
        name: "hit-at-press-ms",
        observed: read(common, [cast], [at(earlier, base), later]),
        expected: amount,
      },
      {
        name: "older-closed-copy-plus-new-press",
        observed: read(
          [...common, at(start, base - 200), at(end, base - 100)],
          [cast],
          [at(earlier, base - 150), earlier, later],
        ),
        expected: 2 * amount,
      },
      {
        name: "no-post-visibility-hit",
        observed: read(common, [cast], [earlier]),
        expected: amount,
      },
    ],
  };
}

if (isMainScan(import.meta.url)) {
  await ensureAnalysisData();
  const input = process.argv[2];
  if (!input) throw Error("usage: defense.ts <run>");
  const dir = resolve(input);
  const rerun = spawnSync(
    "python3",
    [
      fileURLToPath(new URL("./defcheck.py", import.meta.url)),
      dir,
      "--output",
      "components/defcheck-rerun.json",
    ],
    { stdio: "inherit" },
  );
  if (rerun.status !== 0)
    throw rerun.error ?? Error("raw defense check failed");
  const raw = JSON.parse(
    readFileSync(join(dir, "components", "defcheck-rerun.json"), "utf8"),
  ) as RawReport;
  const wanted = new Map(raw.findings.map((v) => [v.view, v]));
  const files = listContextFiles(join(dir, "sample")).filter((f) =>
    wanted
      .get(f.fileNo)
      ?.ams.some((a) => a.amount === "matches-raw" && !a.duplicateView),
  );
  const unmapped: string[] = [];
  const mutations: NonNullable<ReturnType<typeof seed>>[] = [];
  forEachContext(
    join(dir, "sample"),
    files,
    (c) => {
      for (const amt of wanted.get(c.f.fileNo)!.ams) {
        const candidate = seed(c, amt);
        if (candidate) mutations.push(candidate);
      }
    },
    unmapped,
  );

  const views: Record<string, string[]> = {};
  for (const v of raw.findings) {
    const reading: string[] = [];
    for (const a of v.ams) {
      const verdict =
        a.amount === "matches-raw"
          ? "金额与原始行一致"
          : a.amount === "no-amount-claimed"
            ? "未声称吸收金额"
            : "金额仍有待复核差异";
      const early = a.preVisibleAmount
        ? `，首次可见前吸收 ${a.preVisibleAmount}`
        : "";
      const rows = a.rows
        ?.slice(0, 3)
        .map((r) => r.line)
        .join("、");
      const duration = a.duration === "matches-raw" ? "时长一致" : "时长待复核";
      reading.push(
        `反魔法护罩 · ${a.displaySecond} 秒，${verdict}${early}，${duration}${rows ? "，原始文件行 " + rows + "（从 1 起）" : ""}。 ${a.after}`,
      );
    }
    for (const s of v.shields) {
      const timing = s.coverage
        .map(([a, b]) => `${(a / 1000).toFixed(2)}–${(b / 1000).toFixed(2)} 秒`)
        .join("、");
      const verdict =
        s.verdict === "raw-chain-supported"
          ? "原始行支持按键、重列和受击链"
          : "独立检查未确认完整链";
      reading.push(
        `护盾覆盖 · ${timing}，${verdict}，可回连吸收行 ${s.hits.length} 条。`,
      );
    }
    if (reading.length) views[v.view] = reading.slice(0, 8);
  }
  const byMutation: Record<string, { tested: number; passed: number }> = {};
  for (const m of mutations) {
    for (const s of m.scenarios) {
      const counter = (byMutation[s.name] ??= { tested: 0, passed: 0 });
      counter.tested++;
      if (s.expected === s.observed) counter.passed++;
    }
  }
  const mutationsRun = Object.values(byMutation).reduce(
    (n, v) => n + v.tested,
    0,
  );
  const mutationsPassed = Object.values(byMutation).reduce(
    (n, v) => n + v.passed,
    0,
  );
  const summary = {
    viewsRead: raw.viewsRead,
    viewsDefenseChanged: raw.viewsDefenseChanged,
    rawEvidence: raw.summary,
    rawErrors: raw.errors,
    missingViews: raw.missingViews,
    naturalPreVisibleAbsorbs: raw.findings
      .flatMap((v) => v.ams)
      .filter((a) => !a.duplicateView && (a.preVisibleAmount ?? 0) > 0).length,
    seeds: mutations.length,
    mutationsRun,
    mutationsPassed,
    byMutation,
    unmapped,
    limits: [
      "原始行检查覆盖缓存中所有对局的变动文本。重列前吸收变异从真实原始事件拷贝，按指定毫秒重排，属于人工验证。",
      "通过变异只能确认当前判据的行为；证据不全的护盾链保留复核状态。未读取日志缺失的效果。",
    ],
  };
  const output = join(dir, "components", "defense.json");
  writeFileSync(
    output + ".tmp",
    JSON.stringify({ summary, views, mutations }, null, 2) + "\n",
  );
  renameSync(output + ".tmp", output);
  console.log(JSON.stringify(summary));
  if (unmapped.length || mutationsRun !== mutationsPassed || raw.errors.length)
    process.exitCode = 1;
}
