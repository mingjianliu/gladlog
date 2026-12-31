/**
 * captureInventory.ts — is a directory of captures the whole set that was
 * asked for? What was asked is written down before the first capture starts
 * (`CapturePlan`), under an id of its own; every capture states that id, the
 * manifest it read and the switches it really ran under, and is held against
 * the plan, none against itself or another one's account of itself.
 *
 * What this trusts, and so cannot see (coordinator, 2026-12-31: a limit, not a
 * thing to build on): nobody outside the directory keeps the id or the plan. A
 * whole run replaced by another that agrees with itself passes, and so does
 * one shortened by hand in every place at once — the plan's entries, the rows
 * and end of every capture, and the completion record's digest of the plan. It
 * catches runs mixed up or cut off, not somebody who edits them to agree.
 */
import {
  ACTION_STACK_ARMS,
  type ActionStackArm,
  setActionStack,
} from "@gladlog/analysis/src/actionWindows/enable";
import {
  ACTION_STACK_FLAGS,
  type UnknownPolicy,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { createHash } from "crypto";

import { POLICY_NAMES, type PolicyName, roundKey } from "./compareCaptures";

export interface CapturePlan {
  /** this call of `--all` */
  invocation: string;
  /** `manifestId` of the paths it was given */
  manifest: string;
  /** every manifest entry by its key, in order */
  entries: string[];
  arms: string[];
}

/** Written once every capture has ended: their exit codes, by name. */
export interface CompletionRecord {
  invocation: string;
  /** `planId` of the plan the captures were started from */
  plan: string;
  exits: Record<string, number | null>;
}

/** `<manifest index>:<file name>`: two logs can share all but the index. */
export const entryKey = (index: number, path: string): string =>
  `${index}:${path.split("/").pop()!}`;

export const manifestId = (paths: readonly string[]): string =>
  createHash("sha256").update(paths.join("\n")).digest("hex");

export const planId = (plan: CapturePlan): string =>
  createHash("sha256")
    .update(JSON.stringify([plan.invocation, plan.manifest, plan.entries, plan.arms]))
    .digest("hex");

export interface CaptureConfig {
  arm: ActionStackArm | "off";
  unknown: UnknownPolicy;
  foe: boolean;
  truth: boolean;
}
type Switches = typeof ACTION_STACK_FLAGS;

/** Throw the switches a capture runs under; returns what they then are. */
export function switchTo({ arm, unknown, foe }: CaptureConfig): {
  switches: Switches;
  back: () => void;
} {
  const back = setActionStack(arm, { unknown, foeOpening: foe });
  return { switches: { ...ACTION_STACK_FLAGS }, back };
}

export const cliOf = (c: CaptureConfig): string[] => [
  ...(c.truth ? ["--truth"] : ["--capture", c.arm, "--unknown", c.unknown]),
  ...(c.foe ? ["--foe"] : []),
];

export interface PolicyFamily {
  name: string;
  runs: Record<PolicyName, string>;
}
/** The comparisons a plan's arms ask for: three policies each, and for the
 * whole gate once more with the opening proof. */
export const familiesOf = (arms: readonly string[]): PolicyFamily[] =>
  arms.flatMap((arm) =>
    (arm === "D" ? ["", "-foe"] : [""]).map((foe) => ({
      name: `${arm}-*${foe}`,
      runs: Object.fromEntries(
        POLICY_NAMES.map((p) => [p, `${arm}-${p}${foe}`]),
      ) as Record<PolicyName, string>,
    })),
  );

/** The captures a plan asks for. */
export function runsFor(arms: readonly string[]): [string, CaptureConfig][] {
  const base = { arm: "off", unknown: "accuse", foe: false, truth: false } as const;
  return [
    ["off", base],
    ["truth", { ...base, arm: "D", truth: true }],
    ["truth-foe", { ...base, arm: "D", truth: true, foe: true }],
    ...familiesOf(arms).flatMap(({ name, runs }) =>
      POLICY_NAMES.map((unknown): [string, CaptureConfig] => [
        runs[unknown],
        {
          arm: name.split("-")[0] as ActionStackArm,
          unknown,
          foe: name.endsWith("-foe"),
          truth: false,
        },
      ]),
    ),
  ];
}

/** Arms nobody can be compared under. */
export function armProblems(arms: readonly string[]): string[] {
  const odd = arms.filter((a) => !Object.hasOwn(ACTION_STACK_ARMS, a));
  return [
    ...(arms.length ? [] : ["一个臂也没要:没有可比的"]),
    ...odd.map((a) => `没有这个臂:${JSON.stringify(a)}`),
    ...(new Set(arms).size < arms.length ? ["同一个臂要了两次"] : []),
  ];
}

/** What a gate over captures or menus ends with. */
export const GATE_EXIT = {
  ok: 0,
  /** something was not captured, or not compared: no verdict at all */
  invalid: 1,
  violated: 2,
  /** nothing seen to be wrong, and cards nobody could judge by identity */
  incomplete: 3,
} as const;
export const gateExit = (found: {
  invalid: number;
  violations: number;
  unjudged: number;
}): number =>
  found.invalid
    ? GATE_EXIT.invalid
    : found.violations
      ? GATE_EXIT.violated
      : found.unjudged
        ? GATE_EXIT.incomplete
        : GATE_EXIT.ok;

/** What of a capture's lines the inventory reads. */
export interface InventoryRow {
  row: string;
  file?: string;
  rounds?: number;
  round?: number;
  entries?: number;
  failed?: string;
  /** the first row's: what this capture is one of, and what it ran under */
  invocation?: string;
  manifest?: string;
  truth?: boolean;
  switches?: Switches;
}

function ranAs(run: InventoryRow, config: CaptureConfig): boolean {
  const { switches, back } = switchTo(config);
  back();
  const said = (s: object | undefined) => JSON.stringify(Object.entries(s ?? {}).sort());
  return run.truth === config.truth && said(run.switches) === said(switches);
}

/** Everything that keeps the captures from being the planned set. */
export function inventoryProblems(
  plan: CapturePlan | undefined,
  captures: ReadonlyMap<string, readonly InventoryRow[]>,
  done: CompletionRecord | undefined,
): string[] {
  if (!plan) return ["没有 plan.json:不知道该有哪些日志、哪几份采集"];
  const out = armProblems(plan.arms ?? []);
  if (!plan.invocation || !plan.manifest) out.push("计划没写是哪一次调用、哪份清单");
  if (!plan.entries?.length) out.push("清单是空的");
  // what the captures should be hangs on all of these
  if (out.length) return out;
  const wanted = new Map(runsFor(plan.arms));
  for (const name of wanted.keys())
    if (!captures.has(name)) out.push(`${name}:没有采集文件`);
  for (const name of captures.keys())
    if (!wanted.has(name)) out.push(`${name}:不在计划里`);
  if (!done) out.push("没有完成记录:这次调用没跑完");
  else {
    if (done.invocation !== plan.invocation) out.push("完成记录是另一次调用的");
    else if (done.plan !== planId(plan)) out.push("计划在采完以后改过");
    for (const name of wanted.keys())
      if (done.exits[name] !== 0)
        out.push(`${name}:退出码 ${done.exits[name] ?? "没有记录"}`);
  }

  // How many rounds a log holds is the parser's to say, the same to everyone
  // who read it: the most any capture found is what each must have.
  const rounds = new Map<string, number>();
  for (const rows of captures.values())
    for (const r of rows)
      if (r.row === "file")
        rounds.set(r.file!, Math.max(rounds.get(r.file!) ?? 0, r.rounds ?? 0));
  if (![...rounds.values()].some(Boolean))
    out.push("一个回合也没有");

  for (const [name, rows] of captures) {
    const say = (what: string) => out.push(`${name}:${what}`);
    const run = rows[0]?.row === "run" ? rows[0] : undefined;
    if (!run) say("没写自己是哪一次调用、什么配置");
    else {
      if (run.invocation !== plan.invocation) say("是另一次调用采的");
      if (run.manifest !== plan.manifest) say("采的是另一份清单");
      const config = wanted.get(name);
      if (config && !ranAs(run, config)) say("实际的臂、处理或开场配置和文件名不符");
    }
    const count = (keys: string[]) => {
      const n = new Map<string, number>();
      for (const k of keys) n.set(k, (n.get(k) ?? 0) + 1);
      return n;
    };
    const end = rows.filter((r) => r.row === "end");
    if (end.length !== 1 || rows.at(-1) !== end[0]) say("没采完就停了");
    else if (end[0]!.entries !== plan.entries.length)
      say(`给它的清单是 ${end[0]!.entries} 条,计划 ${plan.entries.length} 条`);
    const files = count(rows.flatMap((r) => (r.row === "file" ? [r.file!] : [])));
    const lost = plan.entries.filter((e) => files.get(e) !== 1);
    const extra = [...files.keys()].filter((f) => !plan.entries.includes(f));
    if (lost.length) say(`${lost.length} 份日志没有或重复(${lost[0]})`);
    if (extra.length) say(`${extra.length} 份日志不在计划里(${extra[0]})`);
    const unread = rows.filter((r) => r.row === "file" && r.failed).length;
    if (unread) say(`${unread} 份日志读不了`);
    const broken = rows.filter((r) => r.row !== "file" && r.failed).length;
    if (broken) say(`${broken} 个视角或回合采集失败`);
    // a truth capture answers with its truth row, any other with its menus
    const kinds = name.startsWith("truth") ? ["truth"] : ["round", "menu"];
    for (const kind of kinds) {
      const got = count(
        rows.flatMap((r) =>
          r.row === kind ? [roundKey(r.file!, r.round!)] : [],
        ),
      );
      const due = plan.entries.flatMap((e) =>
        Array.from({ length: rounds.get(e) ?? 0 }, (_, i) => roundKey(e, i)),
      );
      const absent = due.filter((k) => !got.has(k));
      const unknown = [...got.keys()].filter((k) => !due.includes(k));
      const twice =
        kind === "menu" ? [] : [...got].filter(([, n]) => n > 1).map(([k]) => k);
      if (absent.length) say(`${absent.length} 个回合没有 ${kind} 行(${absent[0]})`);
      if (unknown.length) say(`${unknown.length} 个回合不该有(${unknown[0]})`);
      if (twice.length) say(`${twice.length} 个回合重复(${twice[0]})`);
    }
  }
  return out;
}
