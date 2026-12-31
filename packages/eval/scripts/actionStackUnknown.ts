/** actionStackUnknown.ts — 「撤卡只减不增」的检查(复核 P1-1,2026-12-31)。
 *
 * 行动栈对随机一半的(单位, 按钮)答「未知」,对另一半不答(沿用旧台账),再按撤卡跑候选,
 * 和关栈逐条比。未知只能让一张卡消失:多出来的卡、或同一张卡少了替玩家说话的字段,
 * 说明有读者把「不知道」当成了「没好」,拿走了免责证据。两种多出来的卡不是这样来的,单列:
 *  - 名额递补:关栈时这个时刻已经成立、被每回合上限挤掉(判定轨迹 `capped`),前面撤了一张才露出来;
 *  - 责任转移:同一次敌方施法,从点名个人的漏踢变成对全队的提醒。
 *
 *   npx tsx packages/eval/scripts/actionStackUnknown.ts [--seeds 4] [--ask cooldown,control,gcd,reach,life] <日志> …
 */
import { type CandidateEvent, ensureAnalysisData } from "@gladlog/analysis";
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { setDecisionSink } from "@gladlog/analysis/src/facts/decisionTrace";
import { rawStreamsAbsoluteCollector } from "@gladlog/analysis/src/utils/rawStreams";
import {
  registerStackProvider,
  type StackProvider,
  stackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { CombatUnitReaction, toLegacyMatch } from "@gladlog/parser-compat";

import { candidatesAsTheAppRuns } from "../src/corpus/appCandidates";
import { forEachLogFileLine } from "../src/corpus/logLines";

const args = process.argv.slice(2);
const take = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const seeds = Number(take("--seeds") ?? 4);
const asks = (take("--ask") ?? "cooldown").split(",");

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h ^ (h >>> 15)) >>> 0;
};
const unknown = { state: "unknown", code: "forced" } as const;
const all = { cooldown: false, control: false, gcd: false, reach: false, life: false };
function forced(seed: number): StackProvider {
  const hit = (kind: string, ...who: string[]) =>
    asks.includes(kind) && hash([seed, kind, ...who].join("|")) % 2 === 0;
  return {
    ...all,
    cooldown: (_r, u, id) => (hit("cooldown", u, id) ? unknown : undefined),
    spans: (r, u, id) =>
      hit("cooldown", u, id)
        ? [{ fromMs: r.combat.startTime, ...unknown }]
        : undefined,
    control: (r, u, id) =>
      hit("control", u, id)
        ? [
            { fromMs: r.combat.startTime, ...unknown },
            { fromMs: r.combat.endTime, state: "ready", code: "over" },
          ]
        : undefined,
    gcd: (_r, u, id) => (hit("gcd", u, id) ? unknown : undefined),
    reach: (_r, u, id, t) => (hit("reach", u, id, t) ? unknown : undefined),
    life: (_r, u) => (hit("life", u) ? unknown : undefined),
  };
}

await ensureAnalysisData();
const real = stackProvider();
const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
for (const file of args) {
  const name = file.split("/").pop()!.slice(0, 8);
  const raw = rawStreamsAbsoluteCollector({ roundLines: true });
  const rounds: GladMatch[] = [];
  const parser = new GladLogParser();
  parser.on("match", (m) => rounds.push(m));
  parser.on("shuffle", (s) => rounds.push(...(s.rounds as never[])));
  forEachLogFileLine(file, (line) => {
    raw.push(line);
    parser.push(line);
  });
  parser.end();
  const abs = raw.result();
  for (const [r, m] of rounds.entries()) {
    const capped = new Set<string>();
    const menus = (seed: number | null) => {
      const round = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
      const back = setActionStack(seed === null ? "off" : "D", { unknown: "drop" });
      if (seed !== null) registerStackProvider(forced(seed));
      else
        setDecisionSink((d) => {
          if (d.reason === "capped") capped.add(`${d.ownerId}|${d.opportunityId}`);
        });
      try {
        const out = new Map<string, CandidateEvent>();
        for (const u of Object.values(round.units))
          if (u.info && u.reaction === CombatUnitReaction.Friendly)
            for (const c of candidatesAsTheAppRuns(round as never, u.id, abs))
              out.set(`${u.id}|${c.id}`, c);
        return out;
      } finally {
        setDecisionSink(null);
        registerStackProvider(real);
        back();
      }
    };
    const off = menus(null);
    for (let seed = 0; seed < seeds; seed++) {
      const drop = menus(seed);
      for (const [k, c] of drop) {
        const was = off.get(k) as (CandidateEvent & { facts?: Record<string, string> }) | undefined;
        const at = `${name} r${r} s${seed} ${c.id}`;
        if (!was) {
          const owner = k.slice(0, k.indexOf("|"));
          const why = capped.has(k)
            ? "名额递补"
            : c.type === "kick-priority-team" &&
                [...off].some(
                  ([o, e]) =>
                    e.type === "kick-priority-missed" &&
                    e.t === c.t &&
                    o.startsWith(`${owner}|`) &&
                    !drop.has(o),
                )
              ? "责任转移"
              : "多出来";
          bump(`${why}|${c.type}`);
          console.log(why, at, JSON.stringify((c as { facts?: object }).facts));
          continue;
        }
        const now = (c as { facts?: Record<string, string> }).facts ?? {};
        const old = was.facts ?? {};
        const keys = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter(
          (f) => old[f] !== now[f],
        );
        bump(keys.length ? `变了|${c.type}` : "没变");
        for (const f of keys) {
          bump(`字段|${c.type}.${f}`);
          console.log("变了", at, f, JSON.stringify(old[f]), "→", JSON.stringify(now[f]));
        }
      }
      for (const k of off.keys()) if (!drop.has(k)) bump(`消失|${off.get(k)!.type}`);
    }
  }
}
console.log("---");
for (const [k, n] of [...tally].sort()) console.log(k, n);
