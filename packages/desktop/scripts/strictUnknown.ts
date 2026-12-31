/** strictUnknown.ts — 行动栈对每个问题都答「未知」时,产品说的话和关栈逐字段比(替换预演的验收尺子,2026-12-31)。
 *
 *   npx tsx packages/desktop/scripts/strictUnknown.ts [--reader 名字|each] [--halves k] [--arm D] [--out 文件] [--part i/n] [--manifest 清单] <日志> …
 *
 * 判定在 `test/support/strictUnknown.ts`。`--reader each`:一次只让一个读者拿到「未知」,其余沿用旧台账,
 * 用来定位是谁漏的。读者 = 问行动栈的那条调用链上,离开共用读数函数后的第一个函数。
 * `--halves k`:三种策略之外,每回合再跑 k 次「随机一半读者拿到未知」——两个读者的漏恰好互相抵消时,
 * 全部未知看不见,一半未知有四分之一的机会拆开它们;一有违例就在那一回合逐个读者定位。
 * 日志写成 `路径#n` 只跑它的第 n 回合(从 0 计)。
 * `--out` 每回合写一行收据,中断后同样的命令接着跑没写过的回合。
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
  stackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "fs";
import { basename } from "path";
import { gunzipSync } from "zlib";

import { productSurface, storedRounds, type Surface } from "../test/support/productSurface";
import {
  knowsNothing,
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
const halves = Number(opt("--halves") ?? 0);
const out = opt("--out");
const manifest = opt("--manifest");
if (manifest) args.push(...readFileSync(manifest, "utf8").split("\n").filter(Boolean));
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

/** 收据文件里的值只留开头,行仍是完整的 JSON */
const short = ({ was, now }: StrictViolation) =>
  Object.fromEntries(
    Object.entries({ was, now }).map(([k, v]) => {
      const text = JSON.stringify(v);
      return [k, text !== undefined && text.length > 1200 ? text.slice(0, 1200) : v];
    }),
  );

await ensureAnalysisData();
const real = stackProvider();
const readers = new Map<string, number>();
/** 哪些读者拿到未知;不写 = 全部,也不去查是谁在问 */
type Among = (who: string) => boolean;
const forced = (among: Among | undefined, count: boolean) =>
  knowsNothing(real, () => {
    if (!among && !count) return true;
    const who = askedBy();
    if (count) readers.set(who, (readers.get(who) ?? 0) + 1);
    return !among || among(who);
  });
const coin = (...of: unknown[]) => {
  let h = 2166136261;
  for (const ch of of.join("|")) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h ^ (h >>> 15)) >>> 0) % 2 === 0;
};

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
/** 读者 → 问过的回合数、在随机一半里单独未知过的次数 */
const seen = new Map<string, { rounds: number; dealt: number }>();
const done = new Set<string>();
interface Receipt {
  done: string;
  views: number;
  cards: number;
  readers: Record<string, number>;
}
const receipt = ({ done: where, ...r }: Receipt) => {
  done.add(where);
  compared++;
  views += r.views;
  cards += r.cards;
  for (const [who, dealt] of Object.entries(r.readers)) {
    const s = seen.get(who) ?? { rounds: 0, dealt: 0 };
    seen.set(who, { rounds: s.rounds + 1, dealt: s.dealt + dealt });
  }
};
if (out && existsSync(out)) {
  const lines = readFileSync(out, "utf8").split("\n").filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l) as Receipt & StrictViolation & { where: string; policy: Policy; reader?: string }];
    } catch {
      return []; // 断在半行
    }
  });
  for (const l of lines) if (l.done) receipt(l);
  const kept = lines.filter((l) => l.done || done.has(l.where));
  for (const l of kept)
    if (!l.done) {
      if (l.reader) byReader.set(l.reader, [...(byReader.get(l.reader) ?? []), l]);
      else found[l.policy].push(l);
    }
  writeFileSync(out, kept.map((l) => JSON.stringify(l) + "\n").join(""));
} else if (out) writeFileSync(out, "");

for (const arg of args) {
  const [, file, only] = /^(.*?)(?:#(\d+))?$/.exec(arg) as unknown as [string, string, string?];
  const raw = readFileSync(file);
  const rawText = (file.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8").replaceAll("\r", "");
  if (n++ % parts !== part) continue;
  const whole = parseRawStreamsAbsolute(rawText, { roundLines: true });
  for (const [i, { source }] of storedRounds(rawText).entries()) {
    if (only !== undefined && i !== Number(only)) continue;
    let runs = 0;
    const surface = async (
      policy: Policy | "off",
      { among, count = false, madeOf }: { among?: Among; count?: boolean; madeOf?: Surface } = {},
    ): Promise<Surface> => {
      const back = setActionStack(policy === "off" ? "off" : arm, policy === "off" ? {} : { unknown: policy });
      if (policy !== "off") registerStackProvider(forced(among, count));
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
    if (done.has(where)) continue;
    const threw = (s: Surface) => Object.entries(s).filter(([, v]) => typeof v === "string" && v.startsWith("[threw]"));
    try {
      readers.clear();
      const off = await surface("off");
      const accuse = await surface("accuse", { count: reader === "each" || halves > 0 });
      const note = (policy: Policy, v: StrictViolation[], who?: string) => {
        if (out)
          for (const x of v)
            appendFileSync(out, JSON.stringify({ where, policy, ...(who && { reader: who }), ...x, ...short(x) }) + "\n");
      };
      for (const [k, v] of threw(off)) throw new Error(`${k} ${String(v)}`);
      const roundViews = Object.keys(off).filter((k) => k.startsWith("coach.input")).length;
      const roundCards = Object.entries(off)
        .filter(([k]) => k.startsWith("coach.input"))
        .reduce((s, [, v]) => s + ((v as { candidates?: unknown[] })?.candidates?.length ?? 0), 0);
      const dealt = Object.fromEntries([...readers.keys()].sort().map((who) => [who, 0]));
      const blame = (who: string, v: StrictViolation[]) => {
        note("accuse", v, who);
        byReader.set(who, [...(byReader.get(who) ?? []), ...v]);
      };
      const one = async (who: string) =>
        strictViolations(off, await surface("accuse", { among: (w) => w === who }), "accuse");
      const everyOne = async () => {
        for (const who of Object.keys(dealt)) blame(who, await one(who));
      };
      if (reader && reader !== "each") blame(reader, await one(reader));
      else if (reader === "each") await everyOne();
      else {
        for (const policy of POLICIES) {
          const on = policy === "accuse" ? accuse : await surface(policy);
          const left = policy === "drop" ? await surface("off", { madeOf: on }) : {};
          const v = strictViolations({ ...off, ...left }, on, policy, accuse);
          note(policy, v);
          found[policy].push(...v);
        }
        let masked = 0;
        for (let k = 0; k < halves; k++) {
          const among: Among = (who) => coin(where, k, who);
          const v = strictViolations(off, await surface("accuse", { among }), "accuse");
          for (const who of Object.keys(dealt)) if (among(who)) dealt[who]!++;
          if (v.length) blame(`half ${k}`, v);
          masked += v.length;
        }
        if (masked) await everyOne();
      }
      const row: Receipt = { done: where, views: roundViews, cards: roundCards, readers: dealt };
      if (out) appendFileSync(out, JSON.stringify(row) + "\n");
      receipt(row);
      console.log(
        where,
        reader ? Object.keys(dealt).length : POLICIES.map((p) => found[p].length).join(" "),
        [...byReader.values()].reduce((s, v) => s + v.length, 0),
      );
    } catch (e) {
      failed++;
      console.log(where, "采集失败", String((e as Error).stack ?? e).slice(0, 600));
    }
  }
}
console.log(`--- ${compared} 回合,${views} 个视角,关栈 ${cards} 张卡,采集失败 ${failed}`);
if (byReader.size)
  for (const [who, v] of [...byReader].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`${v.length}\t${who}`);
    for (const [k, c] of tallied(v).slice(0, 6)) console.log(`\t\t${c}\t${k}`);
  }
if (seen.size) {
  console.log(`## 问过行动栈的读者 ${seen.size} 个:回合数、随机一半里拿到未知的次数`);
  for (const [who, s] of [...seen].sort((a, b) => a[1].dealt - b[1].dealt || a[1].rounds - b[1].rounds))
    console.log(`${s.rounds}\t${s.dealt}\t${who}`);
}
if (!reader)
  for (const p of POLICIES) {
    console.log(`## ${p} 违例 ${found[p].length}`);
    for (const [k, c] of tallied(found[p])) console.log(`${c}\t${k}`);
  }
process.exitCode = failed || !compared ? 1 : [...Object.values(found), ...byReader.values()].some((v) => v.length) ? 2 : 0;
