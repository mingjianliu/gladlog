/** acceptanceCapture.ts — 归档日志上的验收采集(常驻,2026-09-02 从 scratchpad 的
 * tmp-capture 转正;同日 GH #44 / #61 / #62 六轮验收都用它)。
 *
 * acceptanceHash.ts 只看本机库、只看治疗 owner、只看 findings prompt;本工具补上
 * 它明说看不见的那半边:**归档 .gz 日志**(新赛季语料)、**每个友方 owner**(治疗 +
 * 每个 DPS 视角,per-type 计数按 healer:/dps: 前缀分开)、**完整 match context**
 * (哈希 + 含关键字的行逐条落盘)。同代码前后各跑一遍,diff 两份输出:findings 哈希
 * 与 context 哈希都不动 = 逐字节不变;动了则逐类计数指认候选层落点,关键字行
 * (如 "[CC BROKEN]" / "[kick]" / "Polymorph")指认上下文层落点 —— 每个非零 delta
 * 都要解释到机制(CLAUDE.md 验证规则)。
 *
 * 两项改动混在一批时的归因法:把其中一项临时禁用再跑一次,三份计数两两相减
 * (GH #61/#62 的隔离对照就是这么做的)。
 *
 * 用法:
 *   npx tsx packages/eval/scripts/acceptanceCapture.ts \
 *     --manifest $GLADLOG_EVAL_HOME/corpus/manifest-archive-<date>.txt [--every 30] \
 *     --needle "[CC BROKEN]" --lines-out /tmp/before-lines.txt > /tmp/before.txt
 *   manifest 行可以是绝对路径或相对 --archive-dir 的路径;--every 30 ≈ 600 场,单进程约 10 分钟。
 *
 * `--context-dir <dir>`(2026-09-23):把每个 owner 的完整 match context 逐个落盘
 * (`<文件序号>-<回合序号>-<owner 序号>.txt`),前后两次 `diff -r` 就能把一个哈希变化
 * 落到具体行上 —— GH #100 环境伤害修复时 context 哈希动了而 needle 没抓到,靠它定位。
 *
 * 替换预演(2026-12-30):`--action-stack A|B|C|D` 让读者改读 0.4.0 行动推演栈
 * (各档条件见 `actionWindows/enable.ts`),`--stack-unknown accuse|demote|drop` 选
 * 未知怎么处理,`--foe-opening` 打开对敌技能的开场证明。不带这些参数 = 旧台账,哈希
 * 不变。`--candidates-dir <dir>`:每个 owner 的候选逐条落 JSON,给逐条配对用。
 *
 * 原始流(2026-09-25,可靠性审计 E1):按 app 的方式给候选层传原始流
 * (SPELL_CAST_FAILED + 法力,`parseRawStreams`,经 `src/corpus/appCandidates.ts`)。
 * 用户 2026-09-25 裁定默认开;`--no-raw-streams` 关掉,和 2026-09-25 之前的旧基线
 * 逐字节可比(`--raw-streams` 仍接受,已是默认)。app 一直传原始流而本工具从不传,所以「按了被拒」这一层(cd-hoarded 的
 * 意图守护、A1 kick-eaten 的被拒按键)在所有历史验收里都没被量到;A1 的 605 场数字
 * (矛盾的「零施法 / 等满锁定」≥162 → 0)就是用这条路径量的。
 */
import { createHash } from "node:crypto";

import {
  buildFindingsPrompt,
  ensureAnalysisData,
  extractCandidateFindings,
  isHealerSpec,
} from "@gladlog/analysis";
import {
  ACTION_STACK_ARMS,
  type ActionStackArm,
  setActionStack,
} from "@gladlog/analysis/src/actionWindows/enable";
import { buildMatchContext } from "@gladlog/analysis/src/context/buildMatchContext";
import { ProductionDiagnostics } from "@gladlog/analysis/src/utils/productionDiagnostics";
import {
  type RawStreamsAbsolute,
  rawStreamsAbsoluteCollector,
} from "@gladlog/analysis/src/utils/rawStreams";
import {
  stackCounts,
  stackOn,
  type UnknownPolicy,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { GladLogParser, type GladMatch } from "@gladlog/parser";
import { toLegacyMatch } from "@gladlog/parser-compat";
import { mkdirSync, writeFileSync } from "fs";
import { resolve } from "path";

import {
  candidatesAsTheAppRuns,
  roundRawStreams,
} from "../src/corpus/appCandidates";
import {
  forEachLogFileLine,
  readManifest,
  unreadableLog,
} from "../src/corpus/logLines";
import { splitTeams } from "../src/explore/storeAccess";

function parseArgs() {
  const a = process.argv.slice(2);
  const out = {
    manifest: "",
    every: 1,
    archiveDir: "",
    needle: "",
    linesOut: "",
    findingsDir: "",
    contextDir: "",
    candidatesDir: "",
    actionStack: "",
    stackUnknown: "accuse",
    foeOpening: false,
    // E1 (2026-09-25): on by default — the menu as the app builds it.
    rawStreams: true,
    // verify/capture.ts hands an idle shard an empty manifest (T452)
    allowEmptyManifest: false,
  };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--manifest") out.manifest = a[++i] ?? "";
    else if (a[i] === "--every") out.every = Number(a[++i]);
    else if (a[i] === "--archive-dir") out.archiveDir = a[++i] ?? "";
    else if (a[i] === "--needle") out.needle = a[++i] ?? "";
    else if (a[i] === "--lines-out") out.linesOut = a[++i] ?? "";
    else if (a[i] === "--findings-dir") out.findingsDir = a[++i] ?? "";
    else if (a[i] === "--context-dir") out.contextDir = a[++i] ?? "";
    else if (a[i] === "--candidates-dir") out.candidatesDir = a[++i] ?? "";
    else if (a[i] === "--action-stack") out.actionStack = a[++i] ?? "";
    else if (a[i] === "--stack-unknown") out.stackUnknown = a[++i] ?? "";
    else if (a[i] === "--foe-opening") out.foeOpening = true;
    else if (a[i] === "--raw-streams") out.rawStreams = true;
    else if (a[i] === "--no-raw-streams") out.rawStreams = false;
    else if (a[i] === "--allow-empty-manifest") out.allowEmptyManifest = true;
  }
  if (
    !out.manifest ||
    !Number.isFinite(out.every) ||
    out.every < 1 ||
    (out.actionStack && !(out.actionStack in ACTION_STACK_ARMS)) ||
    !["accuse", "demote", "drop"].includes(out.stackUnknown)
  ) {
    console.error(
      "usage: acceptanceCapture.ts --manifest <path> [--every N] [--archive-dir <dir>] [--needle <text> --lines-out <file>] [--context-dir <dir>] [--findings-dir <dir>] [--no-raw-streams] [--action-stack A|B|C|D [--stack-unknown accuse|demote|drop] [--foe-opening]] [--candidates-dir <dir>]",
    );
    process.exit(1);
  }
  return out;
}

const args = parseArgs();
await ensureAnalysisData();
if (args.actionStack)
  setActionStack(args.actionStack as ActionStackArm, {
    unknown: args.stackUnknown as UnknownPolicy,
    foeOpening: args.foeOpening,
  });
const files = readManifest(args.manifest, {
  allowEmpty: args.allowEmptyManifest,
}).filter((_, i) => i % args.every === 0);

const typeCounts = new Map<string, number>();
const findingsHash = createHash("sha256");
const contextHash = createHash("sha256");
let rounds = 0;
let owners = 0;
let needleLines = 0;
const out: string[] = [];
// what the walk below leaves out, said in the summary: `verify/capture.ts`
// fails on an archive it could not read
const unreadable: string[] = [];
const skipped = { legacy: 0, candidates: 0, context: 0 };

const diagnostics = new ProductionDiagnostics();
let fileNo = 0;
for (const f of files) {
  fileNo++;
  const p = f.startsWith("/") ? f : resolve(args.archiveDir, f);
  const parser = new GladLogParser();
  const items: GladMatch[] = [];
  parser.on("match", (m) => items.push(m));
  parser.on("shuffle", (s) => items.push(...(s.rounds as never[])));
  // Line by line off the Buffer, never one whole-file string (GH #228: a log
  // decompressing past V8's 536,870,888-char string limit was "unreadable"
  // on every machine). The raw-streams file pass rides the same walk.
  const streams = args.rawStreams
    ? rawStreamsAbsoluteCollector({ roundLines: args.actionStack !== "" })
    : null;
  try {
    // a single line past the string limit throws here: that file is
    // unreadable, the rest of the manifest still runs (codex review)
    // (`forEachLogFileLine` also throws on a file with no usable log line,
    // T452: an empty or non-log archive is unreadable, never zero rounds)
    forEachLogFileLine(p, (line) => {
      parser.push(line);
      streams?.push(line);
    });
  } catch (e) {
    // named on stderr and the exit status (codex 85-tk-L2-T451-1 #1: a
    // manifest of only unreadable logs exited 0 with the empty hashes);
    // `verify/capture.ts` still reads the `unreadable:` lines below
    unreadableLog(p, e);
    unreadable.push(f);
    continue;
  }
  parser.end();
  // (An empty file no longer gets here: it has no usable line, T452.)
  const pass = streams?.result();
  const fileStreams: RawStreamsAbsolute | null = pass?.available ? pass : null;
  let idx = 0;
  for (const m of items) {
    idx++;
    let legacy: ReturnType<typeof toLegacyMatch>;
    try {
      legacy = toLegacyMatch({ ...m, rawLines: [] } as GladMatch);
    } catch {
      skipped.legacy++;
      continue;
    }
    rounds++;
    const { friends, enemies } = splitTeams(legacy);
    for (const owner of friends) {
      owners++;
      let cands: ReturnType<typeof extractCandidateFindings> = [];
      try {
        cands = diagnostics.run(() => candidatesAsTheAppRuns(legacy, owner.id, fileStreams));
      } catch {
        diagnostics.record("capture.candidates");
        skipped.candidates++;
        continue;
      }
      const role = isHealerSpec(owner.spec) ? "healer" : "dps";
      if (args.candidatesDir) {
        mkdirSync(args.candidatesDir, { recursive: true });
        writeFileSync(
          resolve(args.candidatesDir, `${fileNo}-${idx}-${owners}.json`),
          JSON.stringify({
            file: f,
            round: idx,
            ownerId: owner.id,
            spec: String(owner.spec),
            recorder: owner.id === legacy.playerId,
            role,
            candidates: cands,
          }),
        );
      }
      for (const c of cands)
        typeCounts.set(
          `${role}:${c.type}`,
          (typeCounts.get(`${role}:${c.type}`) ?? 0) + 1,
        );
      try {
        const prompt = diagnostics.run(() => buildFindingsPrompt(cands, "", owner.spec));
        findingsHash.update(`${f}:${idx}:${owner.id}\n`);
        findingsHash.update(prompt);
        // `--findings-dir` (2026-09-23): per-owner findings prompt, so a
        // candidate-count delta can be pinned to the rounds that moved.
        if (args.findingsDir) {
          mkdirSync(args.findingsDir, { recursive: true });
          writeFileSync(
            resolve(args.findingsDir, `${fileNo}-${idx}-${owners}.txt`),
            `${f}\n${owner.name}\n${prompt}`,
          );
        }
      } catch {
        diagnostics.record("capture.findingsPrompt");
      }
      let ctx = "";
      try {
        // the app hands the context builder the same raw pass
        // (analysisInput.ts); without it the timeline's raw-stream lines
        // ([REJECTED], the [MANA] fallback) never appeared in a capture
        // (found 2026-09-26, reliability leftovers batch 13)
        ctx = diagnostics.run(() => buildMatchContext(legacy, friends, enemies, {
          owner,
          rawStreams: roundRawStreams(legacy, fileStreams),
        }));
      } catch {
        diagnostics.record("capture.context");
        skipped.context++;
        continue;
      }
      contextHash.update(`${f}:${idx}:${owner.id}\n`);
      contextHash.update(ctx);
      if (args.contextDir) {
        mkdirSync(args.contextDir, { recursive: true });
        writeFileSync(
          resolve(args.contextDir, `${fileNo}-${idx}-${owners}.txt`),
          `${f}\n${owner.name}\n${ctx}`,
        );
      }
      // `--needle "a|b"`: several needles in one run (2026-09-22) — a change
      // that touches two line kinds no longer needs two 10-minute captures.
      const needles = args.needle.split("|").filter(Boolean);
      if (needles.length)
        for (const line of ctx.split("\n"))
          if (needles.some((n) => line.includes(n))) {
            needleLines++;
            out.push(`${f} ${owner.name}: ${line.trim()}`);
          }
    }
  }
}

if (args.linesOut) writeFileSync(args.linesOut, out.join("\n") + "\n");
console.log(`files=${files.length} rounds=${rounds} owners=${owners}`);
for (const f of unreadable) console.log(`unreadable: ${f}`);
console.log(
  `skipped: legacy=${skipped.legacy} candidates=${skipped.candidates} context=${skipped.context}`,
);
console.log(`findings-prompt SHA256: ${findingsHash.digest("hex")}`);
console.log(`match-context SHA256: ${contextHash.digest("hex")}`);
if (stackOn())
  for (const [name, m] of Object.entries(stackCounts))
    for (const [k, n] of [...(m as Map<string, number>)].sort())
      console.log(`stack ${name}: ${k} ${n}`);
if (args.needle)
  console.log(`context lines containing "${args.needle}": ${needleLines}`);
for (const [t, n] of [...typeCounts.entries()].sort((a, b) =>
  a[0].localeCompare(b[0]),
))
  console.log(`  ${t}: ${n}`);
diagnostics.assertComplete();
