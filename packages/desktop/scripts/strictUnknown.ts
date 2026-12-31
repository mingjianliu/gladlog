/** strictUnknown.ts — 行动栈对每个问题都答「未知」时,产品说的话和关栈逐字段比(替换预演的验收尺子,2026-12-31)。
 *
 *   npx tsx packages/desktop/scripts/strictUnknown.ts [--reader 名字|each] [--arm D] [--out 文件] [--part i/n] <日志> …
 *
 * 判定在 `test/support/strictUnknown.ts`。`--reader each`:一次只让一个读者拿到「未知」,其余沿用旧台账,
 * 用来定位是谁漏的。读者 = 问行动栈的那条调用链上,离开共用读数函数后的第一个函数。
 * 退出码:0 没有违例;1 没采到;2 有违例。
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  type ActionStackArm,
  setActionStack,
} from "@gladlog/analysis/src/actionWindows/enable";
import {
  parseRawStreamsAbsolute,
  rawStreamsForRound,
} from "@gladlog/analysis/src/utils/rawStreams";
import {
  registerStackProvider,
  type StackProvider,
  stackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { appendFileSync, readFileSync, writeFileSync } from "fs";
import { basename } from "path";
import { gunzipSync } from "zlib";

import { productSurface, storedRounds, type Surface } from "../test/support/productSurface";
import {
  MADE_OF_MISTAKES,
  type Policy,
  type StrictViolation,
  strictViolations,
  tallied,
} from "../test/support/strictUnknown";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const reader = opt("--reader");
const arm = (opt("--arm") ?? "D") as ActionStackArm;
const out = opt("--out");
const [part, parts] = (opt("--part") ?? "0/1").split("/").map(Number) as [number, number];

// 共用的读数函数:它们替别人问
const SHARED = /\/(stackReadiness|cooldowns|cannotCastIntervals|combatMemo|strictUnknown)\.ts/;
Error.stackTraceLimit = 80;
function askedBy(): string {
  for (const line of new Error().stack!.split("\n").slice(1)) {
    const at = /at (?:(?:async )?(\S+) \()?(?:file:\/\/)?([^()]*?):(\d+):\d+\)?$/.exec(line.trim());
    if (!at || SHARED.test(at[2]!) || !/\/packages\//.test(at[2]!)) continue;
    const name = at[1]?.replace(/^(Object|Array)\./, "");
    if (!name || name === "<anonymous>" || at[1]!.startsWith("Array.")) continue;
    return `${basename(at[2]!, ".ts")}.${name}`;
  }
  return "?";
}

await ensureAnalysisData();
const real = stackProvider();
const readers = new Map<string, number>();
const unknown = { state: "unknown", code: "forced" } as const;
/** `only`:只有这个读者拿到未知。 */
function knowsNothing(only: string | undefined, count: boolean): StackProvider {
  const hit = () => {
    if (only === undefined && !count) return true;
    const who = askedBy();
    if (count) readers.set(who, (readers.get(who) ?? 0) + 1);
    return only === undefined || who === only;
  };
  return {
    cooldown: () => (hit() ? unknown : undefined),
    control: () => (hit() ? unknown : undefined),
    gcd: () => (hit() ? unknown : undefined),
    reach: () => (hit() ? unknown : undefined),
    life: () => (hit() ? unknown : undefined),
    ledger: () => undefined,
    // 在哪些地方问、哪一行结束了控制,照真的来
    controlPlaces: (...a) => real.controlPlaces(...a),
    controlEnds: (...a) => real.controlEnds(...a),
    cooldownPlaces: (...a) => real.cooldownPlaces(...a),
    everPlaces: (...a) => real.everPlaces(...a),
  };
}

// 检查器和行动复核不向旧台账的读者提问,自己有总测试
const EVERY = (entry: string) => !/^(inspector|actionReview|cold)/.test(entry);
const POLICIES: Policy[] = ["accuse", "drop", "demote"];
const found: Record<Policy, StrictViolation[]> = { accuse: [], drop: [], demote: [] };
const byReader = new Map<string, StrictViolation[]>();
let compared = 0;
let failed = 0;
let views = 0;
let cards = 0;
let n = 0;
if (out) writeFileSync(out, "");

for (const file of args) {
  const raw = readFileSync(file);
  const rawText = (file.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8").replaceAll("\r", "");
  if (n++ % parts !== part) continue;
  const whole = parseRawStreamsAbsolute(rawText, { roundLines: true });
  for (const [i, { source }] of storedRounds(rawText).entries()) {
    let runs = 0;
    const surface = async (
      policy: Policy | "off",
      { only, count = false, madeOf }: { only?: string; count?: boolean; madeOf?: Surface } = {},
    ): Promise<Surface> => {
      const back = setActionStack(policy === "off" ? "off" : arm, policy === "off" ? {} : { unknown: policy });
      if (policy !== "off") registerStackProvider(knowsNothing(only, count));
      try {
        const copy = structuredClone(source);
        (copy as { id: string }).id = `${source.id}~${runs++}`;
        return await productSurface(copy, {
          rawText,
          streams: (baseMs, spanS) => rawStreamsForRound(whole, baseMs, spanS),
          menus: !madeOf,
          want: madeOf ? (entry) => MADE_OF_MISTAKES.test(entry) : EVERY,
          ...(madeOf && { mistakesOf: (lang: string) => madeOf[`mistakes.${lang}`] }),
        });
      } finally {
        registerStackProvider(real);
        back();
      }
    };
    const where = `${basename(file).slice(0, 12)} r${i}`;
    const threw = (s: Surface) => Object.entries(s).filter(([, v]) => typeof v === "string" && v.startsWith("[threw]"));
    try {
      readers.clear();
      const off = await surface("off");
      const accuse = await surface("accuse", { count: reader === "each" });
      const note = (policy: Policy, v: StrictViolation[], who?: string) => {
        if (out)
          for (const x of v)
            appendFileSync(out, JSON.stringify({ where, policy, ...(who && { reader: who }), ...x }).slice(0, 3000) + "\n");
      };
      for (const [k, v] of threw(off)) throw new Error(`${k} ${String(v)}`);
      views += Object.keys(off).filter((k) => k.startsWith("coach.input")).length;
      cards += Object.entries(off)
        .filter(([k]) => k.startsWith("coach.input"))
        .reduce((s, [, v]) => s + ((v as { candidates?: unknown[] })?.candidates?.length ?? 0), 0);
      if (reader === "each") {
        for (const who of [...readers.keys()].sort()) {
          const v = strictViolations(off, await surface("accuse", { only: who }), "accuse");
          note("accuse", v, who);
          byReader.set(who, [...(byReader.get(who) ?? []), ...v]);
        }
      } else
        for (const policy of POLICIES) {
          const on = policy === "accuse" ? accuse : await surface(policy);
          const left = policy === "drop" ? await surface("off", { madeOf: on }) : {};
          const v = strictViolations({ ...off, ...left }, on, policy, accuse);
          note(policy, v);
          found[policy].push(...v);
        }
      compared++;
      console.log(where, reader === "each" ? readers.size : POLICIES.map((p) => found[p].length).join(" "));
    } catch (e) {
      failed++;
      console.log(where, "采集失败", String((e as Error).stack ?? e).slice(0, 600));
    }
  }
}
console.log(`--- ${compared} 回合,${views} 个视角,关栈 ${cards} 张卡,采集失败 ${failed}`);
if (reader === "each")
  for (const [who, v] of [...byReader].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`${v.length}\t${who}`);
    for (const [k, c] of tallied(v).slice(0, 6)) console.log(`\t\t${c}\t${k}`);
  }
else
  for (const p of POLICIES) {
    console.log(`## ${p} 违例 ${found[p].length}`);
    for (const [k, c] of tallied(found[p])) console.log(`${c}\t${k}`);
  }
process.exitCode = failed || !compared ? 1 : [...Object.values(found), ...byReader.values()].some((v) => v.length) ? 2 : 0;
