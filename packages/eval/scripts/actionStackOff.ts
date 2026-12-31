/** actionStackOff.ts — 总开关关着时,整条路和基线逐字节相同吗(复核 P1-8,2026-12-31)。
 *
 * 只比 prompt / context 的哈希不够:解析返回的对象、过进程边界的载荷、行动窗口接口、耗时、
 * 内存都可能变而输出不变。同一份脚本分别载入两棵代码树的源码,各写一份结果,再逐条比。
 * 一棵树一个进程。
 *
 *   node --expose-gc --import tsx packages/eval/scripts/actionStackOff.ts --repo <代码树> --out <目录> <日志> …
 *   npx tsx packages/eval/scripts/actionStackOff.ts --diff <旧目录> <新目录>
 */
import { createHash } from "crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { basename, join, resolve } from "path";

const args = process.argv.slice(2);
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

async function capture(repo: string, out: string, files: string[]) {
  const from = (p: string) => import(join(resolve(repo), "packages", p));
  const A = await from("analysis/src/index.ts");
  await A.ensureAnalysisData();
  const RS = await from("analysis/src/utils/rawStreams.ts");
  const AW = await from("analysis/src/actionWindows/alternatives.ts");
  const { buildMatchContext } = await from("analysis/src/context/buildMatchContext.ts");
  const { buildFindingsPrompt } = await from("analysis/src/analysis/buildFindingsPrompt.ts");
  const { candidatesAsTheAppRuns, roundRawStreams } = await from("eval/src/corpus/appCandidates.ts");
  const { forEachLogFileLine } = await from("eval/src/corpus/logLines.ts");
  const { splitTeams } = await from("eval/src/explore/storeAccess.ts");
  const { GladLogParser } = await from("parser/src/index.ts");
  const { toLegacyMatch } = await from("parser-compat/src/index.ts");
  mkdirSync(out, { recursive: true });
  const heap = () => {
    (globalThis as { gc?: () => void }).gc?.();
    return process.memoryUsage().heapUsed;
  };
  for (const file of files) {
    const name = basename(file).slice(0, 8);
    const items: Array<{ rawLines: string[] }> = [];
    const parser = new GladLogParser();
    parser.on("match", (m: never) => items.push(m));
    parser.on("shuffle", (s: { rounds: never[] }) => items.push(...s.rounds));
    const text: string[] = [];
    forEachLogFileLine(file, (line: string) => {
      parser.push(line);
      text.push(line);
    });
    parser.end();
    const joined = text.join("\n");
    const same: Record<string, string> = {};
    const cost: Record<string, number> = {};
    const before = heap();
    let pass = RS.parseRawStreamsAbsolute(joined);
    cost.passHeapKB = Math.round((heap() - before) / 1024);
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t0 = performance.now();
      pass = RS.parseRawStreamsAbsolute(joined);
      times.push(performance.now() - t0);
    }
    cost.passMs = Math.round(times.sort((a, b) => a - b)[3]! * 10) / 10;
    same.pass = sha(JSON.stringify(pass));
    let viewMs = 0;
    for (const [r, m] of items.entries()) {
      const legacy = toLegacyMatch({ ...m, rawLines: [] });
      const seconds = (legacy.endTime - legacy.startTime) / 1000;
      const streams = RS.parseRawStreams(joined, legacy.startTime, seconds);
      // what `gladlog:matches:getRawStreams` hands to the renderer
      const sent = JSON.stringify(RS.streamsWithoutLines?.(streams) ?? streams);
      same[`r${r}.streams`] = sha(JSON.stringify(streams));
      same[`r${r}.ipc`] = `${sha(sent)}:${sent.length}`;
      if (r === 0) {
        const whole = toLegacyMatch(m);
        same[`r${r}.actionWindows`] = sha(
          JSON.stringify(
            AW.evaluateActionWindows({
              legacy: whole,
              rawLines: m.rawLines,
              rawStreams: () => streams,
              roundEndAt: whole.endTime,
              start: whole.startTime,
            }).windows,
          ),
        );
      }
      const { friends, enemies } = splitTeams(legacy);
      for (const owner of friends) {
        const t0 = performance.now();
        const menu = candidatesAsTheAppRuns(legacy, owner.id, pass);
        const context = buildMatchContext(legacy, friends, enemies, {
          owner,
          rawStreams: roundRawStreams(legacy, pass),
        });
        viewMs += performance.now() - t0;
        const v = `r${r}.${owner.id}`;
        same[`${v}.menu`] = sha(JSON.stringify(menu));
        same[`${v}.context`] = sha(context);
        same[`${v}.prompt`] = sha(buildFindingsPrompt(menu, context, owner.spec));
        writeFileSync(
          join(out, `${name}.${v}.txt`),
          `${menu.map((c: unknown) => JSON.stringify(c)).join("\n")}\n\n${context}`,
        );
      }
    }
    cost.viewsMs = Math.round(viewMs);
    writeFileSync(join(out, `${name}.json`), JSON.stringify({ same, cost }, null, 1));
  }
}

function diff(was: string, now: string) {
  const kinds = new Map<string, [same: number, all: number]>();
  const cost: Record<string, [number, number]> = {};
  for (const f of readdirSync(was).filter((x) => x.endsWith(".json"))) {
    const [a, b] = [was, now].map((d) => JSON.parse(readFileSync(join(d, f), "utf8")));
    for (const k of new Set([...Object.keys(a.same), ...Object.keys(b.same)])) {
      const kind = k.split(".").pop()!;
      const n = kinds.get(kind) ?? [0, 0];
      const equal = a.same[k] === b.same[k];
      kinds.set(kind, [n[0] + Number(equal), n[1] + 1]);
      if (!equal) console.log("不同", f.slice(0, 8), k);
    }
    for (const k of Object.keys(a.cost)) {
      const c = (cost[k] ??= [0, 0]);
      c[0] += a.cost[k];
      c[1] += b.cost[k];
    }
  }
  for (const [k, [same, all]] of kinds) console.log(`${k}: 相同 ${same}/${all}`);
  for (const [k, [a, b]] of Object.entries(cost))
    console.log(`${k}: ${a.toFixed(0)} → ${b.toFixed(0)} (${(((b - a) / a) * 100).toFixed(1)}%)`);
}

if (args[0] === "--diff") diff(args[1]!, args[2]!);
else {
  const opt = (name: string) => args.splice(args.indexOf(name), 2)[1]!;
  await capture(opt("--repo"), opt("--out"), args);
}
