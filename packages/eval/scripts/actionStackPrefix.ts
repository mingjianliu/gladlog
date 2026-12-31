/** actionStackPrefix.ts — 行动推演栈适配层「只读问的那一刻以前」的真实日志检查(2026-12-31)。
 *
 * 对每回合、每个玩家、台账里每个按钮:在若干时刻问完整回合,再把那一刻以后的所有行
 * (各单位事件、被拒按键、开场证据)删掉、用新建的回合重问。两边不同 = 答案读了以后的行。
 * 时刻取每个按钮自己的按键前后各一次、全回合均匀的几个点,加上减益移除前几毫秒、宠物施法刚过、
 * 被拒按键那一毫秒(只取均匀点时,把控制读法换回「回看」也查不出来)。
 * 问五件事:冷却(按键前 / 按键后)、控制区间在该时刻的答案、公共冷却、存活、冷却整回合区间在该时刻的答案。
 *
 *   npx tsx packages/eval/scripts/actionStackPrefix.ts --points 6 [--round n] [--unit n/m] <日志> …
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { ccSpellIds } from "@gladlog/analysis/src/data/spellTags";
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";
import { unitCooldownLedger } from "@gladlog/analysis/src/utils/cooldowns";
import {
  type RawStreams,
  rawStreamsAbsoluteCollector,
} from "@gladlog/analysis/src/utils/rawStreams";
import {
  stackProvider,
  stackRoundOfUnit,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import {
  type ICombatUnit,
  LogEvent,
  toLegacyMatch,
} from "@gladlog/parser-compat";

import { roundRawStreams } from "../src/corpus/appCandidates";
import { forEachLogFileLine } from "../src/corpus/logLines";

type Legacy = ReturnType<typeof toLegacyMatch>;

const args = process.argv.slice(2);
const take = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const points = Number(take("--points") ?? 6);
const onlyRound = take("--round");
const [shard, shards] = (take("--unit") ?? "0/1").split("/").map(Number);

const instantOf = (row: unknown): number | undefined => {
  const r = row as { timestamp?: number; logLine?: { timestamp?: number } };
  return r?.timestamp ?? r?.logLine?.timestamp;
};
/** 单位的每个事件数组只留到 `ms`(含)。 */
function cutUnit(unit: ICombatUnit, ms: number): ICombatUnit {
  const out: Record<string, unknown> = { ...unit };
  for (const [key, value] of Object.entries(unit))
    if (Array.isArray(value) && value.some((v) => instantOf(v) !== undefined))
      out[key] = value.filter((v) => (instantOf(v) ?? -Infinity) <= ms);
  return out as unknown as ICombatUnit;
}
function cutRound(round: Legacy, streams: RawStreams, ms: number) {
  const units = Object.fromEntries(
    Object.entries(round.units).map(([id, u]) => [id, cutUnit(u, ms)]),
  );
  const s = (ms - round.startTime) / 1000;
  const lines = streams.roundLines;
  // 行号不变:去掉的行留空位(没有时刻的行,读者一律跳过)
  return {
    round: { ...round, units, rawLines: undefined } as unknown as Legacy,
    streams: {
      ...streams,
      castFailed: streams.castFailed.filter((f) => f.tSeconds <= s),
      manaSamples: streams.manaSamples.filter((m) => m.tSeconds <= s),
      ...(lines && {
        roundLines: {
          stamps: lines.stamps.map((t) => (t <= ms ? t : NaN)),
          rows: lines.rows.filter(([i]) => lines.stamps[i]! <= ms),
        },
      }),
    } as RawStreams,
  };
}

const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
const shown = new Map<string, number>();

function answers(round: Legacy, id: string, spell: string, ms: number) {
  const held = stackRoundOfUnit(round.units[id]!)!;
  const p = stackProvider();
  const at = (spans: readonly { fromMs: number; state: string; code: string }[] | undefined) => {
    const s = spans?.filter((x) => x.fromMs <= ms).at(-1);
    return s && `${s.state}|${s.code}`;
  };
  const said = (a: { state: string; code: string } | undefined) =>
    a && `${a.state}|${a.code}`;
  return {
    "冷却·前": said(p.cooldown(held, id, spell, ms, id, "before")),
    "冷却·后": said(p.cooldown(held, id, spell, ms, id, "after")),
    公共冷却: said(p.gcd(held, id, spell, ms)),
    存活: said(p.life(held, id, ms)),
    控制: at(p.control(held, id, spell, true)),
    冷却区间: at(p.spans(held, id, spell)),
  };
}

await ensureAnalysisData();
setActionStack("D", { foeOpening: true });
for (const file of args) {
  const name = file.split("/").pop()!.slice(0, 8);
  const raw = rawStreamsAbsoluteCollector({ roundLines: true });
  const parsed: GladMatch[] = [];
  const parser = new GladLogParser();
  parser.on("match", (m) => parsed.push(m));
  parser.on("shuffle", (s) => parsed.push(...(s.rounds as never[])));
  forEachLogFileLine(file, (line) => {
    raw.push(line);
    parser.push(line);
  });
  parser.end();
  const abs = raw.result();
  for (const [r, m] of parsed.entries()) {
    if (onlyRound !== undefined && r !== Number(onlyRound)) continue;
    const logged = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
    const streams = roundRawStreams(logged, abs)!;
    const fresh = (round: Legacy, s: RawStreams) =>
      prepareAnalysedRound(round as never, s).combat as unknown as Legacy;
    const whole = fresh(toLegacyMatch({ ...m, rawLines: [] } as GladMatch), streams);
    const players = Object.values(whole.units).filter((u) => u.info);
    const cuts = new Map<number, Legacy>();
    const cutAt = (ms: number) => {
      let c = cuts.get(ms);
      if (!c) {
        // 每个时刻只留最后几份,不把整局的副本都压在内存里
        if (cuts.size > 8) cuts.delete(cuts.keys().next().value!);
        const cut = cutRound(logged, streams, ms);
        c = fresh(cut.round, cut.streams);
        cuts.set(ms, c);
      }
      return c;
    };
    const jobs: { ms: number; unit: ICombatUnit; spell: string }[] = [];
    for (const [n, unit] of players.entries()) {
      if (n % shards! !== shard) continue;
      const even = Array.from({ length: points }, (_, i) =>
        Math.round(
          logged.startTime +
            ((i + 1) * (logged.endTime - logged.startTime)) / (points + 1),
        ),
      );
      // 以后的行最容易改答案的地方:减益移除前几毫秒、宠物施法刚过、被拒按键那一毫秒
      const some = (ms: number[], n: number) => {
        const all = [...new Set(ms)];
        const step = Math.max(1, Math.ceil(all.length / n));
        return all.filter((_, i) => i % step === 0);
      };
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
        ...some(
          streams.castFailed
            .filter((f) => f.unitGuid === unit.id)
            .map((f) => Math.round(logged.startTime + f.tSeconds * 1000)),
          points,
        ),
      ];
      for (const cd of unitCooldownLedger(unit, whole as never)) {
        if (cd.isProcOnly) continue;
        const press = cd.casts
          .slice(0, 2)
          .map((c) => Math.round(logged.startTime + c.timeSeconds * 1000));
        for (const ms of [...even, ...near, ...press.flatMap((p) => [p, p + 400])])
          jobs.push({ ms, unit, spell: cd.spellId });
      }
    }
    jobs.sort((a, b) => a.ms - b.ms);
    for (const { ms, unit, spell } of jobs) {
      if (ms <= logged.startTime || ms >= logged.endTime) continue;
      const cut = cutAt(ms);
      if (!cut.units[unit.id]) continue;
      const a = answers(whole, unit.id, spell, ms);
      const b = answers(cut, unit.id, spell, ms);
      for (const [k, v] of Object.entries(a)) {
        const other = b[k as keyof typeof b];
        bump(`${k}|问过`);
        if (v === other) continue;
        const same = v?.split("|")[0] === other?.split("|")[0];
        bump(`${k}|${same ? "只差原因码" : "状态不同"}`);
        const kind = `${k}|${v} ← 截断后 ${other}`;
        const seen = shown.get(kind) ?? 0;
        shown.set(kind, seen + 1);
        if (seen < 3 && !same)
          console.log(
            `${name} r${r} ${((ms - logged.startTime) / 1000).toFixed(3)} ${unit.name.split("-")[0]} spec${unit.spec} ${spell} ${kind}`,
          );
      }
    }
  }
}
console.log("---");
for (const [k, n] of [...tally].sort()) console.log(k, n);
for (const [k, n] of [...shown].sort((a, b) => b[1] - a[1]).slice(0, 40))
  console.log(String(n).padStart(6), k);
