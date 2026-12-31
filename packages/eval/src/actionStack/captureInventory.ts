/**
 * captureInventory.ts — is a directory of captures the whole set that was
 * asked for? What was asked is written down before the first capture starts
 * (`CapturePlan`: the manifest's entries and the arms); every capture is held
 * against that, none against itself or another one's own account of itself.
 */
import type { UnknownPolicy } from "@gladlog/analysis/src/utils/stackReadiness";

import { roundKey } from "./compareCaptures";

export const POLICIES: readonly UnknownPolicy[] = ["accuse", "demote", "drop"];

export interface CapturePlan {
  /** every manifest entry by its key, in order */
  entries: string[];
  arms: string[];
}

/** `<manifest index>:<file name>`: two logs can share all but the index. */
export const entryKey = (index: number, path: string): string =>
  `${index}:${path.split("/").pop()!}`;

/** The captures a plan asks for, with the arguments that make each. */
export function runsFor(arms: readonly string[]): [string, string[]][] {
  return [
    ["off", ["--capture", "off"]],
    ["truth", ["--truth"]],
    ["truth-foe", ["--truth", "--foe"]],
    ...arms.flatMap((arm) =>
      [
        ...POLICIES.map((p) => ({ p, foe: false })),
        ...(arm === "D" ? POLICIES.map((p) => ({ p, foe: true })) : []),
      ].map(({ p, foe }): [string, string[]] => [
        `${arm}-${p}${foe ? "-foe" : ""}`,
        ["--capture", arm, "--unknown", p, ...(foe ? ["--foe"] : [])],
      ]),
    ),
  ];
}

/** What of a capture's lines the inventory reads. */
export interface InventoryRow {
  row: string;
  file?: string;
  rounds?: number;
  round?: number;
  entries?: number;
  failed?: string;
}

/** Everything that keeps the captures from being the planned set. */
export function inventoryProblems(
  plan: CapturePlan | undefined,
  captures: ReadonlyMap<string, readonly InventoryRow[]>,
): string[] {
  if (!plan) return ["没有 plan.json:不知道该有哪些日志、哪几份采集"];
  const out: string[] = [];
  if (!plan.entries.length) out.push("清单是空的");
  if (!plan.arms.length) out.push("一个臂也没要:没有可比的");
  const wanted = new Set(runsFor(plan.arms).map(([name]) => name));
  for (const name of wanted)
    if (!captures.has(name)) out.push(`${name}:没有采集文件`);
  for (const name of captures.keys())
    if (!wanted.has(name)) out.push(`${name}:不在计划里`);

  // How many rounds a log holds is the parser's to say, the same to everyone
  // who read it: the most any capture found is what each must have.
  const rounds = new Map<string, number>();
  for (const rows of captures.values())
    for (const r of rows)
      if (r.row === "file")
        rounds.set(r.file!, Math.max(rounds.get(r.file!) ?? 0, r.rounds ?? 0));
  if (plan.entries.length && ![...rounds.values()].some(Boolean))
    out.push("一个回合也没有");

  for (const [name, rows] of captures) {
    const say = (what: string) => out.push(`${name}:${what}`);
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
