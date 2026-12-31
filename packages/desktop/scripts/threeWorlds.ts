/** threeWorlds.ts — 行动栈不知道的事,读者有没有被告知(替换预演的验收尺子,2026-12-31 第三版)。
 *
 *   npx tsx packages/desktop/scripts/threeWorlds.ts [--seeds 3] [--ask cooldown,…] [--arm D] [--leave-on 归一化,…] [--out 文件] [--part i/n] [--manifest 清单] <日志[#回合]> …
 *
 * 每一回合每个种子:同一批(单位, 按钮)未知,完整读三遍——全答「好了」、全答「没好」、答「未知」(drop)。
 * 读的是整段提示词和每一个页面(`test/support/productSurface.ts`),不截断、不合并(`utils/wholeLists.ts`)。
 * 未知时说的每一句必须两个世界都说;两个世界都说的一句都不能少(`test/support/threeWorlds.ts`),没有具名例外。
 * 种子 0 = 全部未知;其余随机一半。另查 accuse 与关栈逐字节相同、同一份数据换策略后不用旧结果。
 * `--leave-on` 关掉某条归一化,看它放过了什么。退出码:0 没有违例;1 没采到;2 有违例。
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
  stackProvider,
  type UnknownPolicy,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { readWholeLists } from "@gladlog/analysis/src/utils/wholeLists";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "fs";
import { basename } from "path";
import { gunzipSync } from "zlib";

import {
  productSurface,
  storedRounds,
  type Surface,
  surfaceDifferences,
} from "../test/support/productSurface";
import type { Norm } from "../test/support/readerStatements";
import { withoutInternal } from "../test/support/readerStatements";
import { inWorld, notInFull, staleAfterSwitch, type Which, type World, worldViolations } from "../test/support/threeWorlds";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const seeds = Number(opt("--seeds") ?? 3);
const asks = new Set((opt("--ask") ?? "cooldown").split(","));
const arm = (opt("--arm") ?? "D") as ActionStackArm;
const leaveOn = new Set((opt("--leave-on") ?? "").split(",").filter(Boolean) as Norm[]);
const out = opt("--out");
const manifest = opt("--manifest");
if (manifest) args.push(...readFileSync(manifest, "utf8").split("\n").filter(Boolean));
const [part, parts] = (opt("--part") ?? "0/1").split("/").map(Number) as [number, number];

const coin = (...of: unknown[]) => {
  let h = 2166136261;
  for (const ch of of.join("|")) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h ^ (h >>> 15)) >>> 0) % 2 === 0;
};
// 检查器和行动复核直接读行动栈,不向换过的读者提问,自己有总测试
const EVERY = (entry: string) => !/^(inspector|actionReview|cold)/.test(entry);

await ensureAnalysisData();
const real = stackProvider();
interface Line {
  where: string;
  seed: string;
  rule: string;
  entry: string;
  what?: string;
  about?: string;
  says?: string;
}
interface Receipt {
  done: string;
  compared: number;
  asked: number;
  used: Record<string, number>;
}
const lines: Line[] = [];
const receipts: Receipt[] = [];
if (out && existsSync(out)) {
  const old = readFileSync(out, "utf8").split("\n").filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l) as Line & Receipt];
    } catch {
      return []; // 断在半行
    }
  });
  receipts.push(...old.filter((l) => l.done));
  const done = new Set(receipts.map((r) => r.done));
  lines.push(...old.filter((l) => !l.done && done.has(l.where)));
  writeFileSync(out, [...lines, ...receipts].map((l) => JSON.stringify(l) + "\n").join(""));
}
let failed = 0;
let n = 0;
for (const arg of args) {
  const [, file, only] = /^(.*?)(?:#(\d+))?$/.exec(arg) as unknown as [string, string, string?];
  if (n++ % parts !== part) continue;
  const raw = readFileSync(file);
  const rawText = (file.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8").replaceAll("\r", "");
  const whole = parseRawStreamsAbsolute(rawText, { roundLines: true });
  for (const [i, { source }] of storedRounds(rawText).entries()) {
    if (only !== undefined && i !== Number(only)) continue;
    const where = `${basename(file).slice(0, 12)} r${i}`;
    if (receipts.some((r) => r.done === where)) continue;
    let runs = 0;
    const read = async (
      how: { world: World; which: Which; policy: UnknownPolicy } | "off",
      { full, asked }: { full: boolean; asked?: Set<string> },
    ): Promise<Surface> => {
      const undo = [setActionStack(how === "off" ? "off" : arm, how === "off" ? {} : { unknown: how.policy })];
      if (how !== "off")
        registerStackProvider(
          inWorld(real, how.world, how.which, (...q) => asked?.add(q.join("|"))),
        );
      if (full) undo.push(readWholeLists());
      try {
        const copy = structuredClone(source);
        (copy as { id: string }).id = `${source.id}~${runs++}`;
        const s = await productSurface(copy, {
          rawText,
          streams: (baseMs, spanS) => rawStreamsForRound(whole, baseMs, spanS),
          menus: true,
          want: EVERY,
        });
        const threw = Object.entries(s).find(([, v]) => typeof v === "string" && v.startsWith("[threw]"));
        if (threw) throw new Error(threw.join(" "));
        return s;
      } finally {
        registerStackProvider(real);
        for (const back of undo.reverse()) back();
      }
    };
    try {
      const mine: Line[] = [];
      const used: Record<string, number> = {};
      const asked = new Set<string>();
      let compared = 0;
      for (let seed = 0; seed < seeds; seed++) {
        const which: Which = (q, u, id) => asks.has(q) && (seed === 0 || coin(seed, u, id));
        const say = (world: World, policy: UnknownPolicy) =>
          read({ world, which, policy }, { full: true, asked });
        const got = worldViolations(
          await say("ready", "accuse"),
          await say("down", "accuse"),
          await say("unknown", "drop"),
          leaveOn,
        );
        compared += got.compared;
        for (const [k, c] of got.used) used[k] = (used[k] ?? 0) + c;
        for (const v of got.violations) mine.push({ where, seed: String(seed), rule: "drop", ...v });
      }
      // 照旧 = 关栈,逐字节;同一份数据先关栈读过一遍,再换策略
      const all: Which = (q) => asks.has(q);
      const off = await read("off", { full: false });
      const accuse = await read({ world: "unknown", which: all, policy: "accuse" }, { full: false });
      for (const d of surfaceDifferences(withoutInternal(off), withoutInternal(accuse)))
        mine.push({ where, seed: "all", rule: "accuse", entry: d.path, about: JSON.stringify(d.was)?.slice(0, 300), says: JSON.stringify(d.now)?.slice(0, 300) });
      // 截断和合并只能少说,不能改口
      const drop = { world: "unknown", which: all, policy: "drop" } as const;
      for (const v of notInFull(await read(drop, { full: false }), await read(drop, { full: true })))
        mine.push({ where, seed: "all", rule: "in full", ...v });
      for (const path of await staleAfterSwitch(source, rawText, (b, s) => rawStreamsForRound(whole, b, s), () => {
        const back = setActionStack(arm, { unknown: "drop" });
        registerStackProvider(inWorld(real, "unknown", all));
        return () => {
          registerStackProvider(real);
          back();
        };
      }))
        mine.push({ where, seed: "all", rule: "same source", entry: path });
      const receipt = { done: where, compared, asked: asked.size, used };
      lines.push(...mine);
      receipts.push(receipt);
      if (out) appendFileSync(out, [...mine, receipt].map((l) => JSON.stringify(l) + "\n").join(""));
      const of = (rule: string) => mine.filter((l) => l.rule === rule).length;
      console.log(where, `drop ${of("drop")} accuse ${of("accuse")} full ${of("in full")} same ${of("same source")} · ${compared} 句,${asked.size} 个按钮`);
    } catch (e) {
      failed++;
      console.log(where, "采集失败", String((e as Error).stack ?? e).slice(0, 600));
    }
  }
}
const kind = (l: Line) =>
  [l.rule, l.what ?? "", l.entry.replace(/\.(Player-[^. ]+|\d+)/g, ""), /^(?:card|note on card) \S+|\[[A-Z][A-Z ?/-]+\]|^[A-Z][A-Z ]{5,}/.exec(`${l.about ?? ""} ${l.says ?? ""}`)?.[0] ?? ""].join(" | ");
const tally = new Map<string, number>();
for (const l of lines) tally.set(kind(l), (tally.get(kind(l)) ?? 0) + 1);
const sum = (k: "compared" | "asked") => receipts.reduce((s, r) => s + r[k], 0);
console.log(`--- ${receipts.length} 回合 × ${seeds} 种子,${sum("compared")} 句,${sum("asked")} 个按钮;采集失败 ${failed};违例 ${lines.length}`);
for (const [k, c] of [...tally].sort((a, b) => b[1] - a[1])) console.log(`${c}\t${k}`);
const norms = new Map<string, number>();
for (const r of receipts) for (const [k, c] of Object.entries(r.used)) norms.set(k, (norms.get(k) ?? 0) + c);
console.log("归一化用了", JSON.stringify(Object.fromEntries(norms)));
process.exitCode = failed || !receipts.length ? 1 : lines.length ? 2 : 0;
