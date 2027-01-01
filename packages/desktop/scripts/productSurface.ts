/** productSurface.ts — 两棵代码树算同一批日志,产品的每个入口逐字段比(复核 2026-12-31)。
 *
 *   npx tsx packages/desktop/scripts/productSurface.ts --out <目录> [--step 秒] <日志> …
 *     [--stack drop|accuse:行动栈四条都开、未知照这样答(默认关);比同一棵树改性能前后]
 *     [--evidence lines:原始行证据带上回合的行(默认按存储给页面的样子)。两种都要跑]
 *   npx tsx packages/desktop/scripts/productSurface.ts --diff <旧目录> <新目录>
 *
 * 旧树没有这份脚本时,把它和 `test/support/productSurface.ts` 拷过去跑。一棵树一个进程。
 */
import {
  parseRawStreamsAbsolute,
  rawStreamsForRound,
} from "@gladlog/analysis/src/utils/rawStreams";
import { readLogLines } from "@gladlog/parser/src/logFile";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { basename, join } from "path";

import {
  productSurface,
  storedRounds,
  surfaceDifferences,
} from "../test/support/productSurface";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const read = (dir: string, f: string) =>
  JSON.parse(readFileSync(join(dir, f), "utf8")) as Record<string, unknown>;

if (args[0] === "--diff") {
  const [, was, now] = args as [string, string, string];
  // 编号(单位、秒)去掉之后才是「入口」
  const entry = (k: string) => k.replace(/\.(Player-[^.]+|\d+)/g, "");
  const seen = new Map<string, [same: number, all: number]>();
  let rounds = 0;
  for (const f of readdirSync(was).filter((x) => x.endsWith(".json"))) {
    rounds++;
    const [a, b] = [read(was, f), read(now, f)];
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = surfaceDifferences(a[k], b[k], k);
      const n = seen.get(entry(k)) ?? [0, 0];
      seen.set(entry(k), [n[0] + Number(!found.length), n[1] + 1]);
      for (const d of found.slice(0, 3))
        console.log("不同", f.slice(0, 40), d.path, JSON.stringify(d.was)?.slice(0, 160), "→", JSON.stringify(d.now)?.slice(0, 160));
    }
  }
  console.log(`${rounds} 回合`);
  if (!rounds) throw new Error(`${was}: no .json round to compare`);
  for (const [k, [same, all]] of [...seen].sort()) console.log(`${same === all ? "同" : "不同"} ${k} ${same}/${all}`);
  process.exitCode = [...seen.values()].some(([same, all]) => same !== all) ? 1 : 0;
} else {
  const out = opt("--out")!;
  const stepS = Number(opt("--step") ?? 5);
  const stack = opt("--stack");
  const reportErrors = async () => {
    const { stackCounts } = await import(
      "@gladlog/analysis/src/utils/stackReadiness"
    );
    for (const [what, n] of stackCounts.errors) {
      console.log("栈报错", what, n);
      process.exitCode = 2;
    }
    // (a tree from before the count has none)
    for (const [what, n] of stackCounts.undated ?? []) console.log("没有转好日期", what, n);
    stackCounts.errors.clear();
    stackCounts.undated?.clear();
  };
  if (stack) {
    // (a tree from before the stack has no such module)
    const { setActionStack } = (await import(
      "@gladlog/analysis/src/actionWindows/enable"
    )) as { setActionStack(arm: string, o: object): unknown };
    setActionStack("D", { unknown: stack });
  }
  // what the page gets of the raw lines: as the store hands them over, or with
  // the round's lines in them, which is what the stack proves an opening on
  const withLines = opt("--evidence") === "lines";
  mkdirSync(out, { recursive: true });
  for (const file of args) {
    const rawText = readLogLines(file).join("\n").replaceAll("\r", "");
    const whole = withLines
      ? parseRawStreamsAbsolute(rawText, { roundLines: true })
      : undefined;
    for (const [i, { item, source }] of storedRounds(rawText).entries()) {
      const surface = await productSurface(source, {
        item,
        rawText,
        stepS,
        menus: true,
        bytes: true,
        ...(whole && {
          streams: (baseMs: number, spanS?: number) =>
            rawStreamsForRound(whole, baseMs, spanS),
        }),
      });
      writeFileSync(join(out, `${basename(file)}.r${i}.json`), JSON.stringify(surface));
      console.log(basename(file), i, Object.keys(surface).length);
      // (a stack that could not answer is a surface that says what it did
      // without one: no proof of anything)
      if (stack) await reportErrors();
    }
  }
}
