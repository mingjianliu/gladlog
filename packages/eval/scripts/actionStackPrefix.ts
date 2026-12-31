/** actionStackPrefix.ts — 适配层的验收标准:「问的那一处以后的行,怎么加都不改答案」(第 3 轮,2026-12-31)。
 *
 * 核对本身在 src/actionStack/prefix.ts(复现逐条在 test/actionStackPrefix.test.ts)。切后的一侧由原始日志行
 * 重新解析(src/actionStack/rawPrefix.ts),不用被测代码的切法,也不用整回合的解析产物。这里在真实日志上抽问题:
 *  - 时刻:每个按钮头两次按键前后、全回合均匀几点、减益移除前几毫秒、宠物施法刚过;
 *  - 按行切:被拒按键那一行、本人各类行与挂在本人和队友身上的光环行(同毫秒还有别的行的优先);
 *  - 问法:冷却、公共冷却、控制、存活、距离视线、冷却区间,加三个读者入口(被拒、按键前、一直没好);
 *  - 点与区间互核;对敌开场证明开、关各一遍(`--foe on|off`)。
 * 有状态不同就以非零退出。
 *
 *   npx tsx packages/eval/scripts/actionStackPrefix.ts [--points 6] [--round n] [--unit n/m] [--foe on|off] <日志> …
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";
import {
  canHelpAnotherUnit,
  FORBEARANCE_AURA_ID,
  HYPOTHERMIA_AURA_ID,
  unitCooldownLedger,
} from "@gladlog/analysis/src/utils/cooldowns";
import type { RawStreams } from "@gladlog/analysis/src/utils/rawStreams";
import {
  stackCounts,
} from "@gladlog/analysis/src/utils/stackReadiness";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  legacyOf,
  logRounds,
  shortName,
  takeOption,
} from "../src/actionStack/logRounds";
import {
  type Cut,
  pointIntervalMismatch,
  prefixMismatch,
  type Question,
  type Read,
} from "../src/actionStack/prefix";
import { rawPrefixes } from "../src/actionStack/rawPrefix";
import { roundRawStreams } from "../src/corpus/appCandidates";

const args = process.argv.slice(2);
const points = Number(takeOption(args, "--points") ?? 6);
const onlyRound = takeOption(args, "--round");
const foeOpening = (takeOption(args, "--foe") ?? "on") === "on";
const [shard, shards] = (takeOption(args, "--unit") ?? "0/1")
  .split("/")
  .map(Number);

const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
const shown = new Map<string, number>();
let broken = 0;

const some = <T,>(all: readonly T[], n: number) => {
  const step = Math.max(1, Math.ceil(all.length / n));
  return all.filter((_, i) => i % step === 0);
};
const cutText = (cut: Cut) => (typeof cut === "string" ? cut : `L${cut.line}`);

/** 单位自己的行和挂在它身上的光环行,按毫秒归堆;一毫秒里行多的在前。 */
function busyRows(unit: ICombatUnit, mates: readonly ICombatUnit[]) {
  const rows = [
    ...unit.spellCastEvents,
    ...(unit.petSpellCastEvents ?? []),
    ...unit.auraEvents,
    ...mates.flatMap((u) => u.auraEvents),
  ];
  const at = new Map<number, Set<number>>();
  for (const r of rows) {
    if (r.logLine.lineIndex === undefined) continue;
    const seen = at.get(r.timestamp) ?? new Set();
    at.set(r.timestamp, seen.add(r.logLine.lineIndex));
  }
  return [...at]
    .filter(([, lines]) => lines.size > 1)
    .sort((a, b) => a[0] - b[0])
    .map(([ms, lines]) => {
      const sorted = [...lines].sort((a, b) => a - b);
      return { ms, line: sorted[Math.floor(sorted.length / 2)]! };
    });
}

/** 队友身上新挂的光环行:能给别人按的按钮按这个队友问,问在那一行之前和刚写完。
 * 锁住按键的减益(自律、低温)全要,别的光环抽几条。 */
const LOCKOUTS = new Set([FORBEARANCE_AURA_ID, HYPOTHERMIA_AURA_ID]);
function incomingRows(mates: readonly ICombatUnit[]) {
  const rows = mates.flatMap((mate) =>
    mate.auraEvents
      .filter(
        (a) =>
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          a.logLine.lineIndex !== undefined,
      )
      .map((a) => ({
        mate: mate.id,
        lockout: LOCKOUTS.has(a.spellId),
        ms: a.timestamp,
        line: a.logLine.lineIndex!,
      })),
  );
  return [
    ...rows.filter((r) => r.lockout),
    ...some(rows.filter((r) => !r.lockout), points),
  ].flatMap((r) => [r, { ...r, line: r.line + 1 }]);
}

await ensureAnalysisData();
setActionStack("D", { foeOpening });
for (const file of args) {
  const { rounds, streams: abs } = logRounds(file);
  for (const [r, m] of rounds.entries()) {
    if (onlyRound !== undefined && r !== Number(onlyRound)) continue;
    const logged = legacyOf(m);
    const { combat, rawStreams } = prepareAnalysedRound(
      logged as never,
      roundRawStreams(logged, abs)!,
    );
    const whole = combat as unknown as AtomicArenaCombat;
    const streams = rawStreams as RawStreams;
    const players = Object.values(whole.units).filter((u) => u.info);
    const { startTime, endTime } = whole;
    const cutAt = rawPrefixes(m.rawLines, endTime);
    const cuts = new Map<string, AtomicArenaCombat>();
    const prefixAt = (ms: number, cut: Cut) => {
      const key = `${ms}|${cutText(cut)}`;
      let c = cuts.get(key);
      if (!c) {
        // 只留最后几份,不把整局的副本都压在内存里
        if (cuts.size > 8) cuts.delete(cuts.keys().next().value!);
        c = cutAt(ms, cut);
        cuts.set(key, c);
      }
      return c;
    };
    const jobs: Question[] = [];
    const add = (q: Question) => {
      if (q.ms > startTime && (q.toMs ?? q.ms) < endTime) jobs.push(q);
    };
    for (const [n, unit] of players.entries()) {
      if (n % shards! !== shard) continue;
      const mates = players.filter(
        (u) => u !== unit && u.reaction === unit.reaction,
      );
      const refused = streams.castFailed
        .filter((f) => f.unitGuid === unit.id && f.lineIndex !== undefined)
        .map((f) => ({
          ms: Math.round(startTime + f.tSeconds * 1000),
          line: f.lineIndex!,
          spellId: String(f.spellId),
        }));
      const even = Array.from({ length: points }, (_, i) =>
        Math.round(startTime + ((i + 1) * (endTime - startTime)) / (points + 1)),
      );
      const near = [
        ...some(
          unit.auraEvents
            .filter(
              (a) =>
                a.logLine.event === LogEvent.SPELL_AURA_REMOVED &&
                ccSpellIds.has(a.spellId),
            )
            .map((a) => a.timestamp),
          points,
        ).flatMap((ms) => [ms - 2, ms - 1]),
        ...some(
          (unit.petSpellCastEvents ?? [])
            .filter((c) => c.logLine.event === LogEvent.SPELL_CAST_SUCCESS)
            .map((c) => c.timestamp),
          points,
        ).flatMap((ms) => [ms, ms + 20]),
      ];
      const lines = [
        ...some(busyRows(unit, mates), points),
        ...some(refused, points),
      ];
      const incoming = incomingRows(mates);
      const held = new Map(
        unitCooldownLedger(unit, whole as never)
          .filter((cd) => !cd.isProcOnly)
          .map((cd) => [cd.spellId, cd]),
      );
      for (const [spellId, cd] of held) {
        const q = { unitId: unit.id, spellId };
        const press = cd.casts
          .slice(0, 2)
          .map((c) => Math.round(startTime + c.timeSeconds * 1000));
        const back = press.map((p) => p + cd.cooldownSeconds * 1000 - 300);
        for (const ms of [
          ...even,
          ...near,
          ...press.flatMap((p) => [p - 200, p, p + 400]),
          ...back,
        ]) {
          for (const read of ["cooldown", "gcd", "control", "span"] as Read[])
            add({ ...q, read, ms, cut: "after" });
          add({ ...q, read: "beforePress", ms, cut: "before" });
          add({ ...q, read: "downThrough", ms, toMs: ms + 1000, cut: "after" });
        }
        for (const at of lines)
          for (const read of ["cooldown", "gcd"] as Read[])
            add({ ...q, read, ms: at.ms, cut: { line: at.line } });
        for (const f of refused.filter((x) => x.spellId === spellId))
          add({ ...q, read: "refused", ms: f.ms, cut: { line: f.line } });
        if (canHelpAnotherUnit(spellId))
          for (const at of incoming)
            add({
              ...q,
              read: "cooldown",
              ms: at.ms,
              cut: { line: at.line },
              targetId: at.mate,
            });
        // 距离视线贵:每个按钮只问两个时刻、一个队友
        const mate = mates[0];
        if (mate)
          for (const ms of even.slice(0, 2))
            add({ ...q, read: "reach", ms, cut: "after", targetId: mate.id });
      }
      const [any] = held.keys();
      if (any)
        for (const ms of [...even, ...near])
          add({ read: "life", unitId: unit.id, spellId: any, ms, cut: "after" });
    }
    jobs.sort((a, b) => (a.toMs ?? a.ms) - (b.toMs ?? b.ms));
    const say = (kind: string, q: Question, detail: string, state: boolean) => {
      bump(`${q.read}|${kind}`);
      if (state) broken++;
      const key = `${q.read} ${detail}`;
      const seen = shown.get(key) ?? 0;
      shown.set(key, seen + 1);
      if (seen < 3 && state)
        console.log(
          `${shortName(file)} r${r} ${((q.ms - startTime) / 1000).toFixed(3)} ${cutText(q.cut)} spec${whole.units[q.unitId]!.spec} ${q.spellId} ${kind} ${key}`,
        );
    };
    for (const q of jobs) {
      bump(`${q.read}|问过`);
      const diff = prefixMismatch(
        whole,
        streams,
        q,
        prefixAt(q.toMs ?? q.ms, q.cut),
      );
      if (diff)
        say(
          {
            state: "状态不同",
            decision: "被拒按键的判断不同",
            ledger: "只差旁边的台账(整回合的,不算违反)",
            code: "只差原因码",
            readyMs: "只差转好时刻",
          }[diff.kind],
          q,
          `${diff.whole.state}/${diff.whole.code ?? ""} ← 切后 ${diff.cut.state}/${diff.cut.code ?? ""}`,
          diff.kind === "state" || diff.kind === "decision",
        );
      if (q.read !== "span" && q.read !== "downThrough") continue;
      const inner = pointIntervalMismatch(whole, q);
      if (inner)
        say(
          "点与区间不同",
          q,
          `区间 ${inner.interval.state}/${inner.interval.code ?? ""} 点 ${inner.point.state}/${inner.point.code ?? ""}`,
          true,
        );
    }
  }
}
console.log("---");
for (const [k, n] of [...tally].sort()) console.log(k, n);
for (const [k, n] of [...shown].sort((a, b) => b[1] - a[1]).slice(0, 40))
  console.log(String(n).padStart(6), k);
// 两侧一起抛错也是「一致」:抛错单独数,有就不算过
const errors = [...stackCounts.errors];
for (const [k, n] of errors) console.log("行动栈抛错", n, k);
console.log(`违反 ${broken},抛错 ${errors.length} 种`);
process.exitCode = broken || errors.length ? 1 : 0;
