/** Offline timing experiment. Keep raw attacks, other casts and healing fixed. */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureAnalysisData } from "@gladlog/analysis";
import {
  analyzeMitigationTiming,
  type MitigationTimingReport,
} from "@gladlog/analysis/src/utils/mitigationTiming";
import { parseLine } from "@gladlog/parser";
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import {
  forEachContext,
  type IContext,
  listContextFiles,
} from "../verify/rounds";
import { isMainScan } from "../verify/scan";
import { readCapture } from "./readCapture";

interface ReplayData {
  start: number;
  players: { id: string; name: string; spec: string; side: number }[];
  frames: {
    t: number;
    units: {
      hp: number | null;
      maxHp: number | null;
      dead: boolean;
      sampleMs: number | null;
    }[];
  }[];
  deaths: { i: number; t: number }[];
}
function analyzeCapture(c: IContext, replay: ReplayData) {
  if (replay.start !== c.start)
    throw Error("replay/raw round start mismatch " + c.f.fileNo);
  const units = c.legacy.units as Record<string, ICombatUnit>;
  const combat = { ...c.legacy, rawLines: c.rawLines } as AtomicArenaCombat;
  const playerIndex = new Map(replay.players.map((p, i) => [p.id, i]));
  return analyzeMitigationTiming(combat, {
    includeEstimates: false,
    players: replay.players.map((p) => units[p.id]!),
    endMs: Math.min(
      c.roundEndAt,
      c.start + 1000 * (replay.deaths[0]?.t ?? replay.frames.at(-1)?.t ?? 0),
    ),
    sampleAt: (id, at) =>
      replay.frames[Math.floor((at - c.start) / 500)]?.units[
        playerIndex.get(id) ?? -1
      ],
    damageEvidence: (hit) => {
      const line = hit.logLine.lineIndex;
      const raw = line === undefined ? null : parseLine(c.rawLines[line] ?? "");
      const record = raw?.damage;
      if (
        !record ||
        raw.timestamp !== hit.timestamp ||
        raw.base?.destGuid !== hit.destUnitId ||
        raw.base.srcGuid !== hit.srcUnitId ||
        Math.abs(record.amount) !== Math.abs(hit.amount)
      )
        return undefined;
      return {
        baseAmount: record.baseAmount,
        school: record.school,
        eligible:
          record.school > 0 &&
          !record.critical &&
          !record.absorbed &&
          !record.blocked &&
          !record.resisted,
      };
    },
  });
}
const pct = (x: number) => (x * 100).toFixed(1) + "%";
const elapsed = (start: number, at: number) =>
  ((at - start) / 1000).toFixed(2) + " 秒";
function explain(
  result: MitigationTimingReport["results"][number],
  start: number,
) {
  const baseline = result.baseline;
  if (!baseline) return [];
  return result.variants.map((v) => {
    const direction = v.delta < 0 ? "少" : "多";
    const context =
      v.maxHp && v.maxHp > 0
        ? "，相当于生命上限 " + pct(Math.abs(v.delta) / v.maxHp)
        : "";
    const risk =
      v.status === "modeled" ? "冷却模型未发现冲突" : "候选时点的精确就绪未知";
    const line = v.events[0]?.line;
    const hits =
      line !== undefined && line >= 0 ? "，首个计入伤害行 " + line : "";
    return `${result.unit}（${result.spec}）· ${result.name} 从 ${elapsed(start, result.at)} 移至 ${elapsed(start, v.at)}。固定已观察到的其他事件，${v.n} 次合格命中累计${direction}承受 ${Math.round(Math.abs(v.delta)).toLocaleString("zh-CN")}${context}。失去原覆盖多承伤 ${Math.round(v.lostProtection)}，获得新覆盖少承伤 ${Math.round(v.gainedProtection)}。${risk}；候选附近血量读数 ${v.hp}%。实际施放／增益／结束行 ${result.line ?? "未知"}／${result.appLine ?? "未知"}／${result.endLine}${hits}（从 0 开始）。实际路径回代 ${baseline.n} 击，加权绝对误差 ${pct(baseline.wape)}；${v.excluded} 条重叠、吸收或资料不足的记录未计。此局部压力差无法判定战果。`;
  });
}

if (isMainScan(import.meta.url)) {
  await ensureAnalysisData();
  const dir = process.argv[2];
  if (!dir)
    throw Error("usage: scenario.ts <run> [comma-separated view numbers]");
  const wanted = process.argv[3]?.split(",").map(Number);
  const files = listContextFiles(join(dir, "sample")).filter(
    (f) => !wanted || wanted.includes(f.fileNo),
  );
  const views: Record<string, string[]> = {};
  const evidence: Record<string, MitigationTimingReport["results"]> = {};
  const figures: Record<string, number> = {};
  const cache = new Map<string, MitigationTimingReport>();
  let checkedHits = 0,
    checkedDamage = 0,
    err = 0,
    nullErr = 0;
  const unmapped: string[] = [];
  forEachContext(
    join(dir, "sample"),
    files,
    (c) => {
      const id = String(c.f.fileNo);
      const replay = JSON.parse(readCapture(dir, id)) as ReplayData;
      let report = cache.get(c.roundKey);
      if (!report) {
        report = analyzeCapture(c, replay);
        cache.set(c.roundKey, report);
        for (const [k, n] of Object.entries(report.counts))
          figures[k] = (figures[k] ?? 0) + n;
        checkedHits += report.checkedHits;
        checkedDamage += report.checkedDamage;
        err += report.withError;
        nullErr += report.withoutError;
      }
      if (report.results.length) {
        evidence[id] = report.results;
        views[id] = report.results
          .flatMap((r) => explain(r, c.start))
          .slice(0, 8);
      }
    },
    unmapped,
  );
  const summary = {
    viewsScanned: files.length - unmapped.length,
    uniqueRounds: cache.size,
    viewsWithScenarios: Object.keys(views).length,
    uniqueRoundsWithScenarios: [...cache.values()].filter(
      (r) => r.results.length,
    ).length,
    checkedHits,
    baselineWape: checkedDamage ? err / checkedDamage : null,
    noWallWape: checkedDamage ? nullErr / checkedDamage : null,
    counts: figures,
    unmapped,
    limitations: [
      "仅对同一自己施放的单一百分比减伤做 ±1、±2 秒平移。原伤害、治疗和其他人的行为固定；不改技能目标。",
      "相同目标、回合、物理／魔法组的未覆盖命中估计背景放行率，用原日志减伤前数值回算已发生的路径，并与无该技能误差比较。",
      "实际路径至少 3 次合格命中、背景至少 5 次、回代加权绝对误差不超过 15% 且不差于无减伤。主动重叠、吸收、暴击、阻挡、抵抗和未配对行不作评价。",
      "候选查控制、锁定、已有读条、其他施法和前后同技能冷却。首个记录按键之前等情形就绪未知，仍可展示条件演算。",
      "只累加固定日志冲击下的伤害压力差。不估计替代路径血线、反应、死亡或胜负。",
    ],
  };
  const output = join(dir, "components", "scenario.json");
  mkdirSync(join(dir, "components"), { recursive: true });
  writeFileSync(
    output + ".tmp",
    JSON.stringify({ summary, views, evidence }, null, 2) + "\n",
  );
  renameSync(output + ".tmp", output);
  console.log(JSON.stringify(summary));
  if (unmapped.length) process.exitCode = 1;
}
