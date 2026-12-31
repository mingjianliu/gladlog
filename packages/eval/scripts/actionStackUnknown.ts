/** actionStackUnknown.ts — 「未知只能撤卡」的硬检查(第 3 轮,2026-12-31)。
 *
 * 行动栈对随机一半的(单位, 按钮)答「未知」,对另一半不答(沿用旧台账),再跑三种未知处理,和关栈逐条比
 * (判定在 src/actionStack/policyMenus.ts,复现逐条在 test/actionStackUnknownMenu.test.ts):
 *  - 照旧:呈现与关栈一字不差(关栈的卡没有按钮身份,只比说了什么);
 *  - 撤卡:对照旧比。只许少卡、或一张卡少点几个按钮,而且少的恰好是未知的那几个(持有者 + 技能 + 目标);
 *    多一张卡、任何别的字段变了都算违反,责任转移(个人漏踢变成全队提醒)和名额递补也算;
 *  - 降级:照旧的卡加标记,逐个写出未知的那几个按钮。
 * 只问冷却时(默认)再读两份菜单:同一批未知全答「好了」、全答「没好」。撤卡留下的每一张在两边都要成立,
 * 漏驱类的卡还要有人真的够得到(src/actionStack/worlds.ts)。
 * 退出码:0 全过;1 采集失败或什么也没比到;2 有违反;3 没有违反,但有卡没写身份,身份级检查没做完。
 *
 *   npx tsx packages/eval/scripts/actionStackUnknown.ts [--seeds 4] [--round n] [--ask cooldown,control,gcd,reach,life] [--part i/n] [--manifest 清单] <日志> …
 */
import { readFileSync } from "node:fs";

import { type CandidateEvent, ensureAnalysisData } from "@gladlog/analysis";
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import type { RawStreamsAbsolute } from "@gladlog/analysis/src/utils/rawStreams";
import {
  registerStackProvider,
  type StackProvider,
  stackProvider,
  type UnknownPolicy,
} from "@gladlog/analysis/src/utils/stackReadiness";
import type { GladMatch } from "@gladlog/parser";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { gateExit } from "../src/actionStack/captureInventory";
import {
  legacyOf,
  logRounds,
  shortName,
  takeOption,
} from "../src/actionStack/logRounds";
import {
  changedFields,
  pairById,
  policyViolations,
  type Violation,
} from "../src/actionStack/policyMenus";
import { nobodyNear, worldViolations } from "../src/actionStack/worlds";
import { candidatesAsTheAppRuns } from "../src/corpus/appCandidates";

const args = process.argv.slice(2);
const seeds = Number(takeOption(args, "--seeds") ?? 4);
const onlyRound = takeOption(args, "--round");
const [part, parts] = (takeOption(args, "--part") ?? "0/1")
  .split("/")
  .map(Number) as [number, number];
const manifest = takeOption(args, "--manifest");
if (manifest)
  args.push(...readFileSync(manifest, "utf8").split("\n").filter(Boolean));
const asks = (takeOption(args, "--ask") ?? "cooldown").split(",");

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++)
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h ^ (h >>> 15)) >>> 0;
};
const unknown = { state: "unknown", code: "forced" } as const;
type World = "ready" | "down";
/** 未知还能是什么:两种世界只对冷却有意义 */
const worlds: World[] = asks.join() === "cooldown" ? ["ready", "down"] : [];
function forced(seed: number, as?: World): StackProvider {
  const hit = (kind: string, ...who: string[]) =>
    asks.includes(kind) && hash([seed, kind, ...who].join("|")) % 2 === 0;
  return {
    cooldown: (_r, u, id, ms) =>
      !hit("cooldown", u, id)
        ? undefined
        : !as
          ? unknown
          : {
              state: as,
              code: "forced",
              // 一直没好:什么时候问都还差十秒
              ...(as === "down" && { readyMs: ms + 10_000 }),
            },
    control: (_r, u, id) => (hit("control", u, id) ? unknown : undefined),
    controlPlaces: (r) => [r.combat.startTime, r.combat.endTime],
    controlEnds: () => [],
    gcd: (_r, u, id) => (hit("gcd", u, id) ? unknown : undefined),
    reach: (_r, u, id, t) => (hit("reach", u, id, t) ? unknown : undefined),
    life: (_r, u) => (hit("life", u) ? unknown : undefined),
    cooldownPlaces: () => [],
    everPlaces: () => [],
  };
}

await ensureAnalysisData();
const real = stackProvider();
const tally = new Map<string, number>();
const bump = (k: string, n = 1) => tally.set(k, (tally.get(k) ?? 0) + n);
let broken = 0;
let notCaptured = 0;
let unjudged = 0;

type Menus = Map<string, { list: CandidateEvent[]; failed?: string }>;
/** 每次都用新建的回合对象,每个友方视角一份菜单。 */
function menus(
  m: GladMatch,
  abs: RawStreamsAbsolute,
  seed: number | null,
  unknown: UnknownPolicy,
  as?: World,
): Menus {
  const round = legacyOf(m);
  const back = setActionStack(seed === null ? "off" : "D", { unknown });
  if (seed !== null) registerStackProvider(forced(seed, as));
  try {
    return new Map(
      Object.values(round.units)
        .filter((u) => u.info && u.reaction === CombatUnitReaction.Friendly)
        .map((u) => {
          try {
            return [
              u.id,
              { list: candidatesAsTheAppRuns(round as never, u.id, abs) },
            ];
          } catch (e) {
            return [u.id, { list: [], failed: String(e) }];
          }
        }),
    );
  } finally {
    registerStackProvider(real);
    back();
  }
}

for (const [n, file] of args.entries()) {
  if (n % parts !== part) continue;
  const { rounds, streams: abs } = logRounds(file);
  for (const [r, m] of rounds.entries()) {
    if (onlyRound !== undefined && r !== Number(onlyRound)) continue;
    const off = menus(m, abs, null, "accuse");
    const names = Object.fromEntries(
      Object.values(legacyOf(m).units).map((u) => [u.id, u.name]),
    );
    for (let seed = 0; seed < seeds; seed++) {
      const [accuse, demote, drop] = (
        ["accuse", "demote", "drop"] as const
      ).map((p) => menus(m, abs, seed, p)) as [Menus, Menus, Menus];
      const inWorld = worlds.map((w) => menus(m, abs, seed, "accuse", w));
      for (const [owner, base] of off) {
        const runs = [base, accuse, demote, drop, ...inWorld].map((x) =>
          x instanceof Map ? x.get(owner)! : x,
        );
        const failed = runs.find((x) => x.failed)?.failed;
        bump(failed ? "视角|采集失败" : "视角|比过");
        if (failed) {
          notCaptured++;
          console.log(`${shortName(file)} r${r} s${seed} 采集失败 ${failed}`);
          continue;
        }
        const [a, b, c, d, ready, down] = runs.map((x) => x.list) as [
          CandidateEvent[],
          CandidateEvent[],
          CandidateEvent[],
          CandidateEvent[],
          CandidateEvent[],
          CandidateEvent[],
        ];
        bump(a.length ? "视角|关栈有候选" : "视角|关栈没有候选");
        const same = pairById(a, b).flatMap(
          ({ id, a: x, b: y }): Violation[] =>
            x && y
              ? changedFields(x, y).map((field) => ({
                  id,
                  type: x.type,
                  what: "field",
                  field,
                }))
              : [{ id, type: (x ?? y)!.type, what: "new-card" }],
        );
        const judged = policyViolations(b, c, d, {
          ownerId: owner,
          nameOf: (id) => names[id],
        });
        for (const [type, n] of Object.entries(judged.unjudged)) {
          unjudged += n;
          bump(`身份级检查不可评|${type}`, n);
        }
        bump("身份级检查|评了", judged.judged);
        for (const [type, n] of Object.entries(judged.noneHeld))
          bump(`身份级检查|没有谁的按钮在手|${type}`, n);
        for (const [policy, found] of [
          ["照旧", same],
          ["撤卡与降级", judged.violations],
          [
            "两种世界",
            worlds.length
              ? worldViolations(d, ready, down, (why, x) =>
                  bump(`两种世界放行|${x.type}|${why}`),
                )
              : [],
          ],
          ["没人够得到", nobodyNear(d, legacyOf(m) as never)],
        ] as const)
          for (const v of found) {
            broken++;
            bump(`违反|${policy}|${v.type}|${v.field ?? "多一张或少一张"}`);
            console.log(
              `${shortName(file)} r${r} s${seed} ${policy}`,
              JSON.stringify(v),
            );
          }
        for (const { a: x, b: y } of pairById(b, d))
          if (x) bump(!y ? `撤了|${x.type}` : "留着");
      }
    }
  }
}
console.log("---");
for (const [k, n] of [...tally].sort()) console.log(k, n);
const shownAny = (tally.get("视角|关栈有候选") ?? 0) > 0;
console.log(
  `采集失败 ${notCaptured}${shownAny ? "" : ";没有一个视角有候选,什么也没比到"}\n违反 ${broken}\n身份级检查不可评 ${unjudged} 张${unjudged ? ",未完成" : ""}`,
);
process.exitCode = gateExit({
  invalid: notCaptured + (shownAny ? 0 : 1),
  violations: broken,
  unjudged,
});
