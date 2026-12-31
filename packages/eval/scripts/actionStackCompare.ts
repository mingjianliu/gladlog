/** actionStackCompare.ts — 旧冷却台账与 0.4.0 行动推演栈的逐条对比(替换预演;第 3 轮重写,2026-12-31)。
 *
 * 一次采集 = 一个臂 × 一种未知处理,独占一个进程:计数器、缓存、开关都不跨臂。
 * 采下来的是整张菜单和整份上下文原文,差异全部在 --report 里按内容比(src/actionStack/compareCaptures.ts),
 * 失败、没采到、两侧都空各自计数,不混进「零差异」。日志真值单独一种采集(src/actionStack/logTruth.ts)。
 * 连接键 = 清单第几条 + 文件名 + 回合 + 视角的 GUID;短文件名和角色名只用来看。
 * 开采前先把这次调用的编号、清单和要的臂写进 plan.json(目录必须是新的),采完写 done.json;每份采集头一行写明
 * 自己属于哪次调用、实际开了哪些开关。报告拿它们逐条对计划(src/actionStack/captureInventory.ts)。
 * 报告的退出码:0 全过;1 采集不齐、混了别的调用或没比全(无效);2 有看得见的违反;3 没有违反,但有卡没写身份,
 * 身份级检查没做完。
 *
 *   npx tsx packages/eval/scripts/actionStackCompare.ts --all <目录> --manifest <清单> [--jobs 4] [--arms A,B,C,D]
 *   npx tsx packages/eval/scripts/actionStackCompare.ts --capture off|A|B|C|D [--unknown accuse|demote|drop] [--foe] --manifest <清单> --out <文件>
 *   npx tsx packages/eval/scripts/actionStackCompare.ts --truth [--foe] --manifest <清单> --out <文件>
 *   npx tsx packages/eval/scripts/actionStackCompare.ts --report <目录> [--examples]
 */
import { ensureAnalysisData, isHealerSpec } from "@gladlog/analysis";
import type { ActionStackArm } from "@gladlog/analysis/src/actionWindows/enable";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { buildMatchContext } from "@gladlog/analysis/src/context/buildMatchContext";
import { prepareAnalysedRound } from "@gladlog/analysis/src/utils/arenaLeave";
import {
  type ACTION_STACK_FLAGS,
  stackCounts,
  type UnknownPolicy,
} from "@gladlog/analysis/src/utils/stackReadiness";
import type {
  AtomicArenaCombat,
  ICombatUnit,
} from "@gladlog/parser-compat";
import { spawn } from "child_process";
import { randomUUID } from "crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { fileURLToPath } from "url";

import {
  armProblems,
  type CaptureConfig,
  type CapturePlan,
  cliOf,
  type CompletionRecord,
  entryKey,
  familiesOf,
  gateExit,
  inventoryProblems,
  manifestId,
  planId,
  runsFor,
  switchTo,
} from "../src/actionStack/captureInventory";
import {
  type CapturedMenu,
  compareMenus,
  comparePolicies,
  contextsMissing,
  layersOf,
  type MenuChange,
  perspectiveKey,
  POLICY_NAMES,
  roundKey,
} from "../src/actionStack/compareCaptures";
import {
  legacyOf,
  logRounds,
  shortName,
  takeOption,
} from "../src/actionStack/logRounds";
import {
  bump,
  type Example,
  layerIn,
  successOf,
  type Tally,
  truthOf,
} from "../src/actionStack/logTruth";
import type { MenuOwner } from "../src/actionStack/policyMenus";
import { answer, type Read } from "../src/actionStack/prefix";
import {
  candidatesAsTheAppRuns,
  roundRawStreams,
} from "../src/corpus/appCandidates";
import { readManifest } from "../src/corpus/logLines";
import { splitTeams } from "../src/explore/storeAccess";

const COUNTED = ["readings", "spans", "spanMs", "unknown", "errors"] as const;

/** One line of a capture. */
type Row =
  /** the first one: which call of `--all` this is of, and what it ran under */
  | {
      row: "run";
      invocation: string;
      manifest: string;
      truth: boolean;
      switches: typeof ACTION_STACK_FLAGS;
    }
  | { row: "file"; file: string; rounds: number; failed?: string }
  /** the capture's last line: the entries it was given */
  | { row: "end"; entries: number }
  | {
      row: "round";
      file: string;
      round: number;
      bracket?: string;
      durationS: number;
      layers: Record<string, string>;
      names: Record<string, string>;
      counts: Record<string, Tally>;
    }
  | {
      row: "menu";
      file: string;
      round: number;
      ownerId: string;
      owner: string;
      spec: string;
      role: string;
      recorder: boolean;
      ms: number;
      ctxMs: number;
      menu?: CandidateEvent[];
      context?: string;
      failed?: string;
      evidence?: Evidence[];
    }
  | {
      row: "truth";
      file: string;
      round: number;
      tally: Tally;
      examples: Example[];
      failed?: string;
    };

/** This arm's own answers for the buttons a card names, at the place and the
 * target the card asked them at, and what the player did next. */
interface Evidence {
  id: string;
  holder: string;
  name: string;
  spellId: string;
  reads: Partial<Record<Read, string>>;
  nextPressS?: number;
  refused: [number, string][];
}

function evidenceOf(
  round: AtomicArenaCombat,
  streams: ReturnType<typeof roundRawStreams>,
  menu: readonly CandidateEvent[],
): Evidence[] {
  return menu.flatMap((c) =>
    [
      ...(c.accused ?? []),
      ...(c.handClaims ?? []).flatMap((d) => d.buttons),
    ].map((b): Evidence => {
      const q = {
        unitId: b.holderId,
        spellId: b.spellId,
        ms: Math.round(round.startTime + b.atS * 1000),
        cut: b.line === undefined ? ("after" as const) : { line: b.line },
        ...(b.targetId && { targetId: b.targetId }),
      };
      const say = (read: Read) => {
        const a = answer(round, { ...q, read });
        return `${a.state}/${a.code ?? ""}`;
      };
      const next = successOf(round.units[b.holderId]!).find(
        (r) => r.spellId === b.spellId && r.timestamp >= q.ms,
      );
      return {
        id: c.id,
        holder: round.units[b.holderId]!.name,
        name: b.name,
        spellId: b.spellId,
        reads: {
          cooldown: say("cooldown"),
          control: say("control"),
          gcd: say("gcd"),
          life: say("life"),
          ...(b.targetId && b.targetId !== b.holderId && { reach: say("reach") }),
        },
        ...(next && { nextPressS: (next.timestamp - q.ms) / 1000 }),
        refused: (streams?.castFailed ?? [])
          .filter((h) => {
            const ago = h.tSeconds - (q.ms - round.startTime) / 1000;
            return (
              h.unitGuid === b.holderId &&
              String(h.spellId) === b.spellId &&
              ago > -3 &&
              ago < 6
            );
          })
          .slice(0, 6)
          .map((h) => [h.tSeconds, h.reason]),
      };
    }),
  );
}

function capture(
  manifest: string,
  out: string,
  config: CaptureConfig,
  invocation: string,
): void {
  const { arm, truth } = config;
  writeFileSync(out, "");
  const emit = (row: Row) => appendFileSync(out, JSON.stringify(row) + "\n");
  const entries = readManifest(manifest, {});
  const { switches } = switchTo(config);
  emit({ row: "run", invocation, manifest: manifestId(entries), truth, switches });
  for (const [n, path] of entries.entries()) {
    const file = entryKey(n, path);
    let log: ReturnType<typeof logRounds>;
    try {
      log = logRounds(path);
    } catch (e) {
      emit({ row: "file", file, rounds: 0, failed: String(e) });
      continue;
    }
    emit({ row: "file", file, rounds: log.rounds.length });
    for (const [i, m] of log.rounds.entries()) {
      const at = { file, round: i };
      const legacy = legacyOf(m);
      const layer = layerIn(legacy as never);
      if (truth) {
        try {
          const { combat, rawStreams } = prepareAnalysedRound(
            legacy as never,
            roundRawStreams(legacy, log.streams),
          );
          const { tally, examples } = truthOf(
            combat as never,
            rawStreams!,
            legacy.playerId as string,
          );
          emit({ row: "truth", ...at, tally, examples });
        } catch (e) {
          emit({ row: "truth", ...at, tally: {}, examples: [], failed: String((e as Error).stack) });
        }
        continue;
      }
      for (const m of Object.values(stackCounts)) if (m instanceof Map) m.clear();
      stackCounts.layerOf = layer;
      const { friends, enemies } = splitTeams(legacy);
      for (const o of friends) {
        const row: Extract<Row, { row: "menu" }> = {
          row: "menu",
          ...at,
          ownerId: o.id,
          owner: o.name,
          spec: String(o.spec),
          role: isHealerSpec(o.spec) ? "healer" : "dps",
          recorder: o.id === legacy.playerId,
          ms: 0,
          ctxMs: 0,
        };
        const failed: string[] = [];
        let t0 = performance.now();
        try {
          row.menu = candidatesAsTheAppRuns(legacy, o.id, log.streams);
        } catch (e) {
          failed.push(`menu: ${String(e)}`);
        }
        row.ms = Math.round(performance.now() - t0);
        t0 = performance.now();
        try {
          row.context = buildMatchContext(legacy, friends, enemies, {
            owner: o,
            rawStreams: roundRawStreams(legacy, log.streams),
          });
        } catch (e) {
          failed.push(`context: ${String(e)}`);
        }
        row.ctxMs = Math.round(performance.now() - t0);
        if (arm !== "off" && row.menu?.some((c) => c.accused?.length))
          try {
            const { combat, rawStreams } = prepareAnalysedRound(
              legacy as never,
              roundRawStreams(legacy, log.streams),
            );
            row.evidence = evidenceOf(combat as never, rawStreams, row.menu);
          } catch (e) {
            failed.push(`evidence: ${String(e)}`);
          }
        emit({ ...row, ...(failed.length && { failed: failed.join("; ") }) });
      }
      emit({
        row: "round",
        ...at,
        bracket: (legacy as { startInfo?: { bracket?: string } }).startInfo?.bracket,
        durationS: (legacy.endTime - legacy.startTime) / 1000,
        layers: Object.fromEntries(
          Object.values(legacy.units as Record<string, ICombatUnit>)
            .filter((u) => u.info)
            .map((u) => [u.id, layer(u.id)]),
        ),
        names: Object.fromEntries(
          Object.values(legacy.units as Record<string, ICombatUnit>)
            .filter((u) => u.info)
            .map((u) => [u.id, u.name]),
        ),
        counts: Object.fromEntries(
          COUNTED.map((k) => [k, Object.fromEntries(stackCounts[k])]),
        ),
      });
    }
  }
  emit({ row: "end", entries: entries.length });
}

/** Every arm and policy, each in a process of its own. */
async function all(
  dir: string,
  manifest: string,
  jobs: number,
  arms: readonly string[],
): Promise<void> {
  const paths = readManifest(manifest, {});
  const refused = [
    ...armProblems(arms),
    ...(paths.length ? [] : ["清单是空的"]),
    ...(Number.isInteger(jobs) && jobs > 0 ? [] : [`--jobs 要正整数,给的是 ${jobs}`]),
    ...(existsSync(dir) && readdirSync(dir).some((f) => /\.jsonl?$/.test(f))
      ? [`${dir} 里已有采集:换一个新目录`]
      : []),
  ];
  if (refused.length) {
    console.error(refused.join("\n"));
    process.exitCode = 1;
    return;
  }
  mkdirSync(dir, { recursive: true });
  const plan: CapturePlan = {
    invocation: randomUUID(),
    manifest: manifestId(paths),
    entries: paths.map((path, n) => entryKey(n, path)),
    arms: [...arms],
  };
  writeFileSync(join(dir, "plan.json"), JSON.stringify(plan));
  const runs = runsFor(arms);
  const done: CompletionRecord = {
    invocation: plan.invocation,
    plan: planId(plan),
    exits: {},
  };
  const next = async (): Promise<void> => {
    const run = runs.shift();
    if (!run) return;
    const [name, config] = run;
    done.exits[name] = await new Promise<number | null>((ended) => {
      const child = spawn(
        process.execPath,
        [
          ...process.execArgv,
          fileURLToPath(import.meta.url),
          ...cliOf(config),
          "--invocation",
          plan.invocation,
          "--manifest",
          manifest,
          "--out",
          join(dir, `${name}.jsonl`),
        ],
        { stdio: "inherit" },
      );
      child.on("exit", ended);
    });
    await next();
  };
  await Promise.all(Array.from({ length: jobs }, next));
  writeFileSync(join(dir, "done.json"), JSON.stringify(done));
  if (Object.values(done.exits).some((code) => code !== 0)) {
    console.error(JSON.stringify(done.exits));
    process.exitCode = 1;
  }
}

const keyed = (r: { file: string; round: number; ownerId: string }) =>
  perspectiveKey(r.file, r.round, r.ownerId);

function report(dir: string, examples: boolean): void {
  const read = (name: string): Row[] =>
    readFileSync(join(dir, `${name}.jsonl`), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Row);
  const of = <K extends Row["row"]>(rows: Row[], k: K) =>
    rows.filter((r): r is Extract<Row, { row: K }> => r.row === k);
  const names = readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => f.slice(0, -6))
    .sort();
  const kept = <T>(name: string): T | undefined =>
    existsSync(join(dir, name))
      ? (JSON.parse(readFileSync(join(dir, name), "utf8")) as T)
      : undefined;
  const plan = kept<CapturePlan>("plan.json");
  console.log(`采集 ${names.length} 份`);
  const table = (t: Tally) =>
    Object.entries(t)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .forEach(([k, n]) => console.log(`${k} ${Math.round(n)}`));
  /** the report is no verdict when any of these was said */
  const invalid: string[] = [];
  const labels = new Map<string, string>();
  const show = (key: string) => labels.get(key) ?? key;
  const menusOf = (rows: Row[]): CapturedMenu[] =>
    of(rows, "menu").map((r) => ({
      key: keyed(r),
      ...(r.menu && { menu: r.menu }),
      ...(r.context !== undefined && { context: r.context }),
      ...(r.failed && { failed: r.failed }),
    }));

  invalid.push(
    ...inventoryProblems(
      plan,
      new Map(names.map((n) => [n, read(n)])),
      kept<CompletionRecord>("done.json"),
    ),
  );
  const off = names.includes("off") ? read("off") : [];
  const base = menusOf(off);
  for (const r of of(off, "menu"))
    labels.set(
      keyed(r),
      `${r.file.split(":")[0]}:${shortName(r.file.slice(r.file.indexOf(":") + 1))} r${r.round} ${r.owner}`,
    );
  console.log("\n## 采集状态(文件 / 0 回合的文件 / 读不了 / 回合 / 视角 / 视角失败)");
  for (const n of names) {
    const rows = read(n);
    const files = of(rows, "file");
    console.log(
      n,
      files.length,
      files.filter((f) => !f.failed && !f.rounds).length,
      files.filter((f) => f.failed).length,
      n.startsWith("truth") ? of(rows, "truth").length : of(rows, "round").length,
      of(rows, "menu").length,
      [...of(rows, "menu"), ...of(rows, "truth")].filter((m) => m.failed).length,
    );
  }

  const arms = names.filter((n) => /^[A-D]-/.test(n));
  for (const n of arms) {
    const rows = read(n);
    const got = compareMenus(base, menusOf(rows));
    for (const [why, k] of Object.entries(got.excluded))
      invalid.push(`${n} 对关栈:${why} ${k} 个视角`);
    if (contextsMissing(got))
      invalid.push(`${n} 对关栈:${contextsMissing(got)} 个视角没有上下文可比`);
    const roundLayers = new Map(
      of(rows, "round").map((r) => [roundKey(r.file, r.round), r.layers]),
    );
    const roundOf = new Map(
      of(rows, "menu").map((r) => [keyed(r), roundKey(r.file, r.round)]),
    );
    const layersIn = (c: MenuChange, card: CandidateEvent) => {
      const layers = roundLayers.get(roundOf.get(c.key) ?? "") ?? {};
      return layersOf(card, (id) => layers[id] ?? "未带身份");
    };
    console.log(
      `\n## ${n} 对 关栈:比了 ${got.compared} 个视角(两侧都空 ${got.bothEmpty}),剔除 ${JSON.stringify(got.excluded)};上下文比了 ${got.contexts} 份,不同 ${got.contextsChanged.length}`,
    );
    const t: Tally = {};
    for (const c of got.changes) {
      bump(t, `总|${c.change}`);
      if (c.sharedId) bump(t, "总|同一菜单里共用 id");
      if (c.change === "same") continue;
      // the off side carries no identity: the arm's own card says whose
      for (const layer of layersIn(c, c.b ?? c.a!))
        bump(t, `${c.type}|${layer}|${c.change}`);
      for (const f of c.fields) bump(t, `字段|${c.type}.${f}`);
      if (examples)
        console.log(
          `例 ${show(c.key)} ${c.change} ${c.id} ${c.fields
            .map((f) => {
              const v = (e?: CandidateEvent) =>
                f.startsWith(".")
                  ? (e as unknown as Record<string, unknown>)?.[f.slice(1)]
                  : e?.facts?.[f];
              return `${f}: ${JSON.stringify(v(c.a))} → ${JSON.stringify(v(c.b))}`;
            })
            .join(" | ")}`.slice(0, 700),
        );
    }
    table(t);
  }

  console.log("\n## 三种未知处理之间(同一臂,按内容比)");
  const owners = new Map<string, MenuOwner>();
  const namesIn = new Map(
    of(off, "round").map((r) => [roundKey(r.file, r.round), r.names]),
  );
  for (const r of of(off, "menu")) {
    const unitNames = namesIn.get(roundKey(r.file, r.round)) ?? {};
    owners.set(keyed(r), {
      ownerId: r.ownerId,
      nameOf: (id) => unitNames[id],
    });
  }
  // by the plan, never by what files there are
  const families = armProblems(plan?.arms ?? []).length ? [] : familiesOf(plan!.arms);
  let [violations, judged, unjudged] = [0, 0, 0];
  for (const { name: family, runs: files } of families) {
    const runs = Object.fromEntries(
      POLICY_NAMES.flatMap((p) =>
        names.includes(files[p]) ? [[p, menusOf(read(files[p]))]] : [],
      ),
    );
    const got = comparePolicies(base, runs, (key) => owners.get(key)!);
    const t: Tally = {
      应有视角: got.expected,
      比了: got.compared,
      四份都空: got.allEmpty,
      违反: got.violations.length,
    };
    for (const [why, n] of Object.entries(got.incomplete)) bump(t, `缺|${why}`, n);
    for (const v of got.violations) bump(t, `违反|${v.type}|${v.field ?? v.what}`);
    for (const { menu } of runs.demote ?? [])
      for (const x of menu ?? []) if (x.readiness) bump(t, `降级 ${x.type}`);
    if (!got.valid) invalid.push(`${family}:三种未知处理没有比全`);
    const open = Object.values(got.unjudged).reduce((x, y) => x + y, 0);
    violations += got.violations.length;
    judged += got.judged;
    unjudged += open;
    console.log(
      `\n!! ${family} 身份级检查不可评:${open} 张卡没写指控谁的哪个按钮,能评 ${got.judged} 张${open ? `(${Object.entries(got.unjudged).map(([k, n]) => `${k} ${n}`).join(",")})。这些卡只核了印出来的名字` : ""}`,
    );
    const none = Object.entries(got.noneHeld).map(([k, n]) => `${k} ${n}`);
    if (none.length) console.log(`其中写明没有谁的按钮在手:${none.join(",")}`);
    console.log(`${family}${got.valid ? "" : "(无效:没有比全,下面的数不作结论)"}`);
    table(t);
    if (examples)
      for (const v of got.violations.slice(0, 40))
        console.log(`违反 ${show(v.key)} ${JSON.stringify({ ...v, key: undefined })}`.slice(0, 500));
  }

  for (const n of names.filter((x) => x.startsWith("truth"))) {
    const t: Tally = {};
    const rows = of(read(n), "truth");
    for (const r of rows)
      for (const [k, v] of Object.entries(r.tally)) bump(t, k, v);
    console.log(`\n## 日志真值 ${n}(${rows.length} 回合,失败 ${rows.filter((r) => r.failed).length})`);
    table(t);
  }
  for (const n of arms) {
    console.log(`\n## 计数 ${n}`);
    for (const name of COUNTED) {
      const t: Tally = {};
      for (const r of of(read(n), "round"))
        for (const [k, v] of Object.entries(r.counts[name] ?? {}))
          bump(t, `${name} ${k}`, v);
      table(t);
    }
  }
  console.log("\n## 每档耗时(秒:候选 / 上下文)");
  for (const n of names.filter((x) => !x.startsWith("truth"))) {
    const t = new Map<string, [number, number]>();
    for (const m of of(read(n), "menu")) {
      const [x, y] = t.get(m.file) ?? [0, 0];
      t.set(m.file, [x + m.ms / 1000, y + m.ctxMs / 1000]);
    }
    console.log(
      n,
      [...t].map(([f, [x, y]]) => `${f.slice(0, f.indexOf(":") + 9)} ${x.toFixed(1)}/${y.toFixed(1)}`).join(" "),
    );
  }
  const verdict = [
    `采集完整性:${invalid.length ? `无效(${invalid.length} 处),上面的数不作结论` : "齐全"}`,
    ...invalid.map((x) => `- ${x}`),
    `看得见的违反:${violations} 条(比了 ${families.length} 组三种处理)`,
    `身份级检查:评了 ${judged} 张,不可评 ${unjudged} 张${unjudged ? ",未完成" : ""}`,
  ];
  console.log(`\n## 结论\n${verdict.join("\n")}`);
  process.exitCode = gateExit({ invalid: invalid.length, violations, unjudged });
}

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};
const [foe, truth, examples] = [flag("--foe"), flag("--truth"), flag("--examples")];
const opt = (name: string) => takeOption(args, name);
const [manifest, out, arm, everything, reported] = [
  opt("--manifest"),
  opt("--out"),
  opt("--capture"),
  opt("--all"),
  opt("--report"),
];
if (reported) report(reported, examples);
else if (everything && manifest)
  await all(
    everything,
    manifest,
    Number(opt("--jobs") ?? 4),
    (opt("--arms") ?? "A,B,C,D").split(","),
  );
else if (manifest && out && (arm || truth)) {
  const odd = truth || arm === "off" ? [] : armProblems([arm!]);
  if (odd.length) {
    console.error(odd.join("\n"));
    process.exit(1);
  }
  await ensureAnalysisData();
  capture(
    manifest,
    out,
    {
      arm: truth ? "D" : (arm as ActionStackArm | "off"),
      unknown: (opt("--unknown") ?? "accuse") as UnknownPolicy,
      foe,
      truth,
    },
    opt("--invocation") ?? "",
  );
} else {
  console.error(
    "usage: actionStackCompare.ts --all <dir> --manifest <m> [--jobs n] [--arms A,B,C,D] | --capture off|A|B|C|D [--unknown p] [--foe] --manifest <m> --out <f> | --truth [--foe] --manifest <m> --out <f> | --report <dir> [--examples]",
  );
  process.exit(1);
}
