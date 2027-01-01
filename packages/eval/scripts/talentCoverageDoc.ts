/**
 * talentCoverageDoc.ts — writes docs/talent-coverage-gaps.md: every talent
 * effect the audit found that the product's logic does NOT carry, with the
 * evidence and what a fix would need, so the next person debugging a
 * talent-shaped coaching error starts from the list instead of from scratch.
 *
 * User 2026-09-27: 「把没按进逻辑的问题至少document下来 之后可以不用从头debug」.
 *
 * Inputs (eval-private, talent impact audit; regenerate them first when the
 * game build or the code moves):
 *   <audit>/structured.json   talentImpactAudit.ts --out <audit>     (DB2 rows × consumers)
 *   <audit>/joined.json       talentClaimsJoin.ts --out <audit>      (tooltip reading × code)
 *   <audit>/mechanismAudit.json + mechanism-queue.json               (per-item code verdicts)
 *   <audit>/impossible.final.json(l)  ledgerImpossibleCastScan.ts    (corpus forward check)
 *   <audit>/mitigation-scan.txt       mitigationTalentScan.ts output
 *   reports/talent-integration-2026-09-13/durationTalent.*.json      (duration corpus split)
 * Coverage is re-derived from the CURRENT code tables (imports below), not
 * trusted from the inputs: an effect counts as carried when a product table
 * names the (talent, spell) pair.
 *
 * Usage: npx tsx packages/eval/scripts/talentCoverageDoc.ts [--audit <dir>]
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import CONDITIONAL from "@gladlog/analysis/src/data/conditionalCooldownsGenerated.json";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { TALENT_MITIGATION_MODIFIERS } from "@gladlog/analysis/src/data/talentMitigationModifiers";
import {
  CONSUMED_BUFF_PRESS_COOLDOWNS,
  EVENT_COOLDOWN_REDUCTIONS,
  eventReductionOwner,
  FREE_RECAST_WINDOWS,
  IDLE_COOLDOWN_CREDITS,
  ON_INTERRUPT_COOLDOWN_REDUCTIONS,
} from "@gladlog/analysis/src/data/talentScriptedCooldowns";
import {
  CD_TALENT_MODIFIERS,
  PER_RANK_COOLDOWN_TALENTS,
  RULED_COOLDOWN_VALUES,
} from "@gladlog/analysis/src/utils/talentModifiers";

import { durationPairCarriedBy } from "./lib/durationCarried";

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(k);
  return i >= 0 ? process.argv[i + 1]! : d;
};
const HOME =
  process.env.GLADLOG_EVAL_HOME ??
  join(process.env.HOME ?? "", "code/gladlog-eval-private");
const AUDIT = arg(
  "--audit",
  join(HOME, "reports/talent-impact-audit-2026-11-11"),
);
const OUT = resolve("docs/talent-coverage-gaps.md");
const DATA = resolve("packages/analysis/src/data");
const read = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;

/**
 * Section 5, why each open mitigation row is open: one status per (aura,
 * talent, DB2 modifier), read row by row from DB2 in T77 (GH #125 item 5).
 * A row without an entry prints the default and is one nobody has read yet.
 * A row the audit input (2026-11-11) still lists open that the code has
 * connected since, through `MITIGATION_OVERRIDES`' `wholeReductionTalentId`
 * rather than `TALENT_MITIGATION_MODIFIERS`, names its commit here, so a
 * regeneration keeps it (GH #125 item 4, pipeline T681).
 */
const MITIGATION_OPEN_DEFAULT =
  "未接(未逐条读;多数改的不是减伤那一项:受疗 / 移速 / 耐力,见 structured.json)";
const mitigationNotesUsed = new Set<string>();
const MITIGATION_OPEN_NOTES: Record<string, string> = {
  "22812|301768|points#4 20": "不接:改的是树皮术的受到治疗(aura 118,效果 #4)",
  "473909|468743|points#1 0": "不接:0 点,落在变形效果位(aura 36)",
  "473909|343223|points#1 0": "不接:0 点,落在变形效果位(aura 36)",
  "22812|439901|points#5 10": "不接:改的是移速(aura 31,效果 #5)",
  "102342|197061|points#2 20": "不接:改的是来自施法者的治疗(aura 283,效果 #2)",
  "363916|441705|damage/heal 20":
    "不接:按标签加黑系法术的伤害 / 治疗量(aura 218),不是鳞片的减伤",
  "363916|441705|periodic 20":
    "不接:按标签加黑系法术的伤害 / 治疗量(aura 218),不是鳞片的减伤",
  "204018|387801|points#3 -15":
    "不接:op 23 指向效果 #3,破咒祝福没有这个效果位(空操作;保护祝福那一行已接)",
  "204018|387801|points#2 15":
    "不接:落在 aura 79 上,不是减伤;605 实测持有者承伤比 1.053(9 个单位,带外)",
  "1022|469770|points#4 15":
    "不接:改的是移速(保护祝福效果 #4,aura 31;破咒祝福没有这个效果位)",
  "204018|469770|points#4 15":
    "不接:改的是移速(保护祝福效果 #4,aura 31;破咒祝福没有这个效果位)",
  "1966|79008|points#2 -20":
    "已接(2026-11-05,ff53cc390):`MITIGATION_OVERRIDES` 1966 20 %,`wholeReductionTalentId` 79008;持有者 0.800,非持有者 0.999",
  "5277|79008|points#2 -20":
    "已接(2026-11-05,ff53cc390):`MITIGATION_OVERRIDES` 5277 20 %,`wholeReductionTalentId` 79008;持有者 0.800,非持有者 1.000",
  "6940|387801|points#4 -15":
    "已接(2026-11-08,918d98054):队友那端 15 %(`wholeReductionTalentId` 387801);605 持有者 0.854(72 个单位),非持有者 1.000;圣骑士自己那端 1.002,按 0 计",
  "6940|469770|points#5 15":
    "不接:改的是移速(469770 aura 107 op 33 = 效果 #5,牺牲祝福效果 #5 是 aura 31;T681 2026-12-15 逐条读)",
  "31850|469439|points#4 15": "不接:改的是受到治疗(aura 118)",
  "498|469439|points#2 15": "不接:改的是受到治疗(aura 118)",
  "403876|469439|points#2 15": "不接:改的是受到治疗(aura 118)",
  "31850|393114|points#5 20": "不接:改的是耐力(aura 137,效果 #5)",
  "386208|452494|points#3 -8":
    "未接:是减伤项(效果 #3,魔法 aura 87 −8);605 与 1,814 文件上持有者都是 0 个单位,无语料可验",
  "386208|1235047|points#1 -6":
    "未接:是减伤项(效果 #1,aura 87 −6);605 与 1,814 文件上持有者都是 0 个单位,无语料可验",
};

/**
 * Mechanism-audit items (mechanismAudit.json `n`) resolved since the audit
 * ran, with how. Everything else with a GAP / UNCLEAR verdict is open.
 */
/** §4: scan rows with at least this many holder cells on the expected value
 *  are listed even when no product table names their target. */
const DURATION_EVIDENCE_MIN_NEAR = 5;
/** §4: why a DB2 duration row is not connected, from the scan's own verdict. */
function durationOpenReason(verdict: string | undefined): string {
  if (!verdict) return "不在这次扫描的候选里(目标没有可量的光环)";
  if (/value 0/.test(verdict)) return "DB2 数值是 0(脚本里算的量),读不到秒数";
  if (/no base duration/.test(verdict))
    return "目标在 DB2 里没有基础时长(不是有时限的光环)";
  if (/REDUCTION-CONFIRMED/.test(verdict))
    return "缩短,语料已证实;向下改要逐条过(只在有机制时才下调)";
  if (/reduction/.test(verdict)) return "缩短,语料没证实;没有机制证据不下调";
  if (/ 0 holder cells/.test(verdict)) return "605 场里没有持有者施放";
  if (/holder cells/.test(verdict))
    return "持有者样本不到 20 格,不够定(扫描门槛)";
  if (/holders at base/.test(verdict))
    return "持有者的时长停在基础值上,修改没有体现";
  if (/holders elsewhere/.test(verdict))
    return "持有者的时长既不在基础值也不在预期值上,另有因素";
  if (/PROMOTE/.test(verdict)) return "语料支持,待接";
  return verdict;
}
/** §4: per-pair notes ("talent|target") that override the generic reason. */
const DURATION_OPEN_NOTES: Record<string, string> = {
  "429639|46968":
    "控制光环:时长走 ccFullDurationSeconds 的官方值(用户裁决),不按语料改",
};
const MECHANISM_RESOLVED: Record<number, string> = {
  143: "已修 18b648ea(驱散类型按天赋判断)",
  161: "已修 18b648ea(危机应对认控制施法 id)",
  165: "已修 18b648ea(驱散类型按天赋判断)",
  172: "已修 18b648ea(驱散类型按天赋判断)",
  188: "已修 18b648ea(复仇者之盾移出打断套件)",
  204: "已修 18b648ea(驱散类型按天赋判断)",
  244: "已修 18b648ea(打断优先级认免疫打断光环)",
  250: "已修 18b648ea(驱散类型按天赋判断)",
  291: "已修 18b648ea(剑刃风暴施法锁定)",
  292: "已修 18b648ea(剑刃风暴施法锁定)",
  151: "不做 —— 用户 2026-09-26「碎玉闪电击退有点太tricky了」",
  260: "不做 —— 用户 2026-09-26「地震的击倒我怎么没见过 好像没人用」",
  261: "不做 —— 同 #260",
  171: "已修 918d98054(牺牲祝福在队友身上按回响祝福的 15 % 计价,GH #126 row 171)",
  232: "已修 ff53cc390(用户 2026-11-05 裁定，飘忽不定的 20 % 按持有者进表)",
  233: "已修 ff53cc390(同 #232)",
  234: "已修 918d98054(闪避的魔法减伤:持飘忽不定 0.80 × 0.85,不持只有 0.85,GH #126 row 234)",
};

interface Unit {
  talent: string;
  talentName: string;
  className: string;
  hop: number;
  carrier: string;
  carrierName: string;
  activation: string;
  kind: string;
  opName?: string;
  pvpValue: number;
  target: string;
  targetName: string;
  via: string;
  targetTables: string[];
  targetObserved: boolean;
  pickRate: number | null;
  status: string;
  reason?: string;
}
interface Joined {
  talent: string;
  talentZh: string;
  talentEn: string;
  className: string;
  pick: number | null;
  effect: {
    target?: string;
    kind?: string;
    change?: string;
    value?: string | null;
    condition?: string;
    coachFact?: string;
  };
  ids: string[];
  tables: string[];
  status: string;
}

const pct = (p: number | null | undefined) =>
  p == null ? "?" : `${Math.round(p * 100)}%`;
const cell = (s: unknown) =>
  String(s ?? "")
    .replace(/\|/g, "／")
    .replace(/\s+/g, " ")
    .trim();

async function main(): Promise<void> {
  await ensureAnalysisData();
  const zh = read<Record<string, string>>(
    join(DATA, "spellNamesZhGenerated.json"),
  );
  const en = read<Record<string, string>>(join(DATA, "spellNames.json"));
  const nm = (id: string) =>
    `${zh[id] ?? ""}${zh[id] && en[id] ? " / " : ""}${en[id] ?? ""} (${id})`;
  const structured = read<{ build: string; units: Unit[] }>(
    join(AUDIT, "structured.json"),
  );
  const joined = read<Joined[]>(join(AUDIT, "joined.json"));
  const mech = read<
    Array<{ n: number; verdict: string; evidence: string; consequence: string }>
  >(join(AUDIT, "mechanismAudit.json"));
  const queue = read<
    Array<{
      n: number;
      talent: string;
      talentName: string;
      class: string;
      pick: number | null;
      kind: string;
      target: string;
      change: string;
    }>
  >(join(AUDIT, "mechanism-queue.json"));
  const impossible = read<{
    files: number;
    totalCasts: number;
    totalImpossible: number;
    spells: Array<{
      id: string;
      name: string;
      casts: number;
      impossible: number;
      floorExplained: number;
      cooldowns: Record<string, number>;
      specs: Record<string, number>;
    }>;
  }>(join(AUDIT, "impossible.final.json"));
  const floors = read<{ floors: Record<string, unknown> }>(
    join(DATA, "cdRecastFloorGenerated.json"),
  ).floors;
  const floorSpells = new Set(Object.keys(floors).map((k) => k.split("|")[0]!));
  const durationScan = new Map<
    string,
    {
      verdict: string;
      holders: number;
      near: number;
      non: number;
      measuredAura?: string;
    }
  >();
  for (const f of [
    "durationTalent.full-2026-09-14.json",
    "durationTalent.cc-every3.json",
    "durationTalent.inventory-2026-09-22.json",
    // T76: both encodings again on the 605, summons read as their owner's
    "durationTalent.inventory-2026-11-11.json",
  ])
    try {
      for (const r of read<{
        rows: Array<{
          talent: string;
          target: string;
          verdict: string;
          measuredAura?: string;
          holders: { cells: number; near?: number };
          nonHolders: { cells: number };
        }>;
      }>(join(HOME, "reports/talent-integration-2026-09-13", f)).rows)
        durationScan.set(`${r.talent}|${r.target}`, {
          verdict: r.verdict,
          holders: r.holders.cells,
          near: r.holders.near ?? 0,
          non: r.nonHolders.cells,
          ...(r.measuredAura ? { measuredAura: r.measuredAura } : {}),
        });
    } catch {
      /* optional input */
    }

  // current-code coverage
  const conditional = (
    CONDITIONAL as { byTarget: Record<string, Array<{ carrier: string }>> }
  ).byTarget;
  const cdCarried = (target: string, talent: string) =>
    (CD_TALENT_MODIFIERS[target] ?? []).some((m) => m.talentSpellId === talent);
  const scriptedCarried = (talent: string, ids: string[]) =>
    (FREE_RECAST_WINDOWS[talent] &&
      ids.includes(FREE_RECAST_WINDOWS[talent]!.spellId)) ||
    Object.entries(EVENT_COOLDOWN_REDUCTIONS).some(
      ([k, r]) =>
        eventReductionOwner(k, r) === talent &&
        ids.some((i) => r.targets.includes(i)),
    ) ||
    ids.some(
      (i) => CONSUMED_BUFF_PRESS_COOLDOWNS[i]?.ownerSpellId === talent,
    ) ||
    (ON_INTERRUPT_COOLDOWN_REDUCTIONS[talent] &&
      ids.includes(ON_INTERRUPT_COOLDOWN_REDUCTIONS[talent]!.spellId)) ||
    (IDLE_COOLDOWN_CREDITS[talent] &&
      ids.some((i) => IDLE_COOLDOWN_CREDITS[talent]!.targets.includes(i)));
  // the hand tables and the tooltip tables alike; a row whose target is a
  // cast id is carried when the aura the scan measured for it is (Rallying
  // Cry 97462 → 97463)
  const durationCarried = (target: string, talent: string) =>
    durationPairCarriedBy(target, talent) !== undefined ||
    durationPairCarriedBy(
      durationScan.get(`${talent}|${target}`)?.measuredAura ?? target,
      talent,
    ) !== undefined;
  const mitigationCarried = (aura: string, talent: string) =>
    TALENT_MITIGATION_MODIFIERS.some(
      (m) => m.auraSpellId === aura && m.talentSpellId === talent,
    );
  const impossibleBySpell = new Map(impossible.spells.map((s) => [s.id, s]));
  const relevant = (p: number | null) => (p ?? 1) >= 0.05;

  const L: string[] = [];
  const h = (s: string) => L.push("", s, "");
  L.push(
    "# 天赋覆盖缺口",
    "",
    "> 由 `packages/eval/scripts/talentCoverageDoc.ts` 生成,**不要手改**;改完代码或换赛季后按文末「重跑」一节重新生成。",
    "",
    `DB2 build ${structured.build}。这份清单回答一个问题:**哪些天赋效果产品的逻辑没接住**。遇到「教练说技能好了但其实没好」「说能驱散但其实不能」这类现象,先在这里按天赋名或技能名搜;每条都写了证据和修它需要什么。已经接住的效果不在这里(见 \`docs/predicate-index.md\` 与各手工表)。`,
    "",
    "判断「接住」的口径是**当前代码里的表**:冷却 / 充能看 `CD_TALENT_MODIFIERS`、`PER_RANK_COOLDOWN_TALENTS`、`RULED_COOLDOWN_VALUES`、`talentScriptedCooldowns.ts`、`conditionalCooldownsGenerated.json`、最早可用下限 `cdRecastFloorGenerated.json`;持续看 `BUFF_DURATION_TALENT_MODIFIERS` / `CC_DURATION_TALENT_MODIFIERS` / `TOOLTIP_DURATION_ROWS` / `TOOLTIP_PER_EVENT_DURATIONS`;减伤看 `TALENT_MITIGATION_MODIFIERS`;机制类看逐条代码核对(`mechanismAudit.json`)。",
  );

  // ---- 1. corpus: what still misfires
  h("## 1. 语料里仍然会误判的冷却(按「不可能施放」数排序)");
  L.push(
    `\`ledgerImpossibleCastScan.ts\`:${impossible.files} 场、${impossible.totalCasts.toLocaleString()} 次施放里,产品认为「还在冷却」但玩家按出来了的 **${impossible.totalImpossible}** 次(同一切片上:修复前 752,2026-09-27 为 311,T76 分支末 222,T77 提交 424e3311f 上 197 —— 下表是 197 那一次,在 T77 的提交上量的,不含 T76 的时长改动)。每一行都是一个没被模型解释的冷却来源;「下限兜住」是被最早可用下限归为「可能已好」的次数(不算误判)。`,
    "",
    "| 技能 | 施放 | 不可能施放 | 下限兜住 | 模型冷却 | 阅读到的相关天赋(未接) |",
    "|---|---|---|---|---|---|",
  );
  const claimsBySpell = new Map<string, Joined[]>();
  for (const j of joined)
    for (const i of j.ids)
      (claimsBySpell.get(i) ?? claimsBySpell.set(i, []).get(i)!).push(j);
  for (const s of impossible.spells
    .filter((x) => x.impossible > 0)
    .slice(0, 40)) {
    const related = (claimsBySpell.get(s.id) ?? [])
      .filter((j) => /^cooldown|^charges/.test(j.effect.kind ?? ""))
      .filter(
        (j) => !cdCarried(s.id, j.talent) && !scriptedCarried(j.talent, j.ids),
      )
      .map(
        (j) =>
          `${j.talentZh}(${j.effect.kind}${j.effect.value ? " " + j.effect.value : ""}${j.effect.condition && j.effect.condition !== "always" ? ";" + j.effect.condition : ""})`,
      );
    L.push(
      `| ${cell(nm(s.id))} | ${s.casts} | ${s.impossible} | ${s.floorExplained} | ${cell(Object.keys(s.cooldowns).slice(0, 3).join(" "))} | ${cell([...new Set(related)].slice(0, 4).join(";") || "—")} |`,
    );
  }

  // ---- 2. cooldown effects read but not in the model
  h("## 2. 读到了、但冷却模型里没有的冷却效果");
  L.push(
    "逐条阅读(工具提示)里的按事件减 CD / 重置 / 恢复速率 / 静态改冷却 / 加充能,目标技能被产品某张表点名、天赋选取率 ≥ 5%。「兜底」列:下限表里有这个技能 = 动态缩短已被「可能已好」吸收,只是不精确;空 = 模型完全不知道。",
    "",
    "| 职业 | 天赋 | 选取率 | 类型 | 目标 → id | 效果 | 条件 | 兜底 | 语料不可能施放 |",
    "|---|---|---|---|---|---|---|---|---|",
  );
  const seenCd = new Set<string>();
  for (const j of joined
    .filter((x) =>
      [
        "cooldownOnEvent",
        "cooldownReset",
        "cooldownRate",
        "cooldownFlat",
        "cooldownPct",
        "charges",
      ].includes(x.effect.kind ?? ""),
    )
    .filter((x) => x.tables.length && relevant(x.pick))
    .sort((a, b) => (b.pick ?? 0) - (a.pick ?? 0))) {
    const ids = j.ids;
    if (ids.some((i) => cdCarried(i, j.talent))) continue;
    if (scriptedCarried(j.talent, ids)) continue;
    if (
      PER_RANK_COOLDOWN_TALENTS.has(j.talent) ||
      RULED_COOLDOWN_VALUES[j.talent]
    )
      continue;
    if (
      ids.some((i) =>
        (conditional[i] ?? []).some((m) => m.carrier === j.talent),
      )
    )
      continue;
    const key = `${j.talent}|${j.effect.target}|${j.effect.kind}`;
    if (seenCd.has(key)) continue;
    seenCd.add(key);
    const imp = ids.map((i) => impossibleBySpell.get(i)).find((x) => x);
    L.push(
      `| ${cell(j.className)} | ${cell(`${j.talentZh} / ${j.talentEn} (${j.talent})`)} | ${pct(j.pick)} | ${j.effect.kind} | ${cell(j.effect.target)} → ${cell(ids.slice(0, 3).join(","))} | ${cell(j.effect.change)} ${cell(j.effect.value ?? "")} | ${cell(j.effect.condition === "always" ? "" : j.effect.condition)} | ${ids.some((i) => floorSpells.has(i)) ? "下限" : ""} | ${imp ? `${imp.impossible}/${imp.casts}` : "不在台账"} |`,
    );
  }

  // ---- 3. buff-conditional DB2 rows
  h("## 3. 只在 buff 期间生效、而模型没收的冷却行(DB2)");
  L.push(
    "`genConditionalCooldowns.ts` 只收目标在冷却台账里、且能归为「恢复速率」或「单层施放快照」的行;下面是剩下的(目标不在台账,或是充能技能上的快照型修改 —— 后者按设计不收,见该脚本头注释)。",
    "",
    "| 携带 buff | 目标 | 修改 | 状态 |",
    "|---|---|---|---|",
  );
  const seenCond = new Set<string>();
  for (const u of structured.units.filter(
    (x) =>
      (x.kind === "cooldown" || x.kind === "charges") &&
      x.status === "conditional",
  )) {
    const k = `${u.carrier}|${u.target}|${u.opName}|${u.pvpValue}`;
    if (seenCond.has(k)) continue;
    seenCond.add(k);
    const carried = (conditional[u.target] ?? []).some(
      (m) => m.carrier === u.carrier,
    );
    if (carried) continue;
    L.push(
      `| ${cell(nm(u.carrier))} | ${cell(u.target === "(unresolved)" ? "(无追踪目标)" : nm(u.target))} | ${u.kind}${u.opName ? "/" + u.opName : ""} ${u.pvpValue} | ${impossibleBySpell.has(u.target) ? "目标在台账,未收(充能快照或速率外编码)" : "目标不在冷却台账"} |`,
    );
  }

  // ---- 4. duration
  h("## 4. 持续时间修改(DB2 行,没进持续表)");
  L.push(
    "只影响「日志缺 REMOVED 时按模型时长回退」的光环区间(约 11% 的光环应用没有 REMOVED)。扫描 = `durationTalentScan.ts` 在 605 场上的判定(两种编码;召唤物施加的光环记在主人名下)。按 605 场里量到的施放者格数从多到少排;「为什么没接」是判定对应的原因,不是否决 —— 样本够了、方向向上的行会被扫描标成 PROMOTE。",
    "",
    "| 天赋 | 选取率 | 目标 | 修改 | 605 格数(持有 / 非持有) | 扫描判定 | 为什么没接 |",
    "|---|---|---|---|---|---|---|",
  );
  const seenDur = new Set<string>();
  const cellsOf = (k: string) => {
    const sc = durationScan.get(k);
    return sc ? sc.holders + sc.non : -1;
  };
  for (const u of structured.units
    .filter((x) => x.kind === "duration" && x.status === "gap")
    .filter(
      (x) => x.targetTables.length && x.targetObserved && relevant(x.pickRate),
    )
    .sort(
      (a, b) =>
        cellsOf(`${b.talent}|${b.target}`) -
          cellsOf(`${a.talent}|${a.target}`) ||
        (b.pickRate ?? 0) - (a.pickRate ?? 0),
    )) {
    if (durationCarried(u.target, u.talent)) continue;
    const k = `${u.talent}|${u.target}`;
    if (seenDur.has(k)) continue;
    seenDur.add(k);
    const sc = durationScan.get(k);
    L.push(
      `| ${cell(u.talentName)} (${u.talent}) | ${pct(u.pickRate)} | ${cell(nm(u.target))} | ${u.pvpValue} | ${sc ? `${sc.holders} / ${sc.non}` : "—"} | ${cell(sc?.verdict ?? "未扫")} | ${cell(DURATION_OPEN_NOTES[k] ?? durationOpenReason(sc?.verdict))} |`,
    );
  }
  // scan rows with holder evidence whose target no product table names: the
  // table above cannot show them (it lists product-read targets only)
  const productReads = new Set(
    structured.units
      .filter((x) => x.kind === "duration" && x.targetTables.length)
      .map((x) => `${x.talent}|${x.target}`),
  );
  const evidenced = [...durationScan.entries()]
    .filter(([k, sc]) => {
      const [talent, target] = k.split("|") as [string, string];
      return (
        sc.near >= DURATION_EVIDENCE_MIN_NEAR &&
        sc.near * 2 >= sc.holders &&
        talent !== target &&
        !/reduction|REDUCTION|value 0/.test(sc.verdict) &&
        !seenDur.has(k) &&
        !durationCarried(target, talent)
      );
    })
    .sort((a, b) => b[1].near - a[1].near);
  if (evidenced.length) {
    L.push(
      "",
      `扫描里持有者有 ≥ ${DURATION_EVIDENCE_MIN_NEAR} 格、且至少一半落在「DB2 基础 + 修改」上、但不在上表的行(目标光环没有被任何产品表点名,或选取率不到 5 %):`,
      "",
      "| 天赋 → 目标 | 持有者格数(落在预期值的) | 非持有者格数 | 扫描判定 | 为什么没接 |",
      "|---|---|---|---|---|",
    );
    for (const [k, sc] of evidenced) {
      const [talent, target] = k.split("|") as [string, string];
      L.push(
        `| ${cell(nm(talent))} → ${cell(nm(target))} | ${sc.holders} (${sc.near}) | ${sc.non} | ${cell(sc.verdict)} | ${cell(DURATION_OPEN_NOTES[k] ?? (productReads.has(k) ? `产品读这个光环;${durationOpenReason(sc.verdict)}` : "目标光环不在任何产品表里,没有读它时长的地方"))} |`,
      );
    }
  }

  // ---- 5. mitigation
  h("## 5. 减伤数值");
  L.push(
    "DB2 在减伤光环的「减伤那一项」上的修改,以及 `mitigationTalentScan.ts` 的语料结果(预期 = 持有者承伤比)。「在带内」才会被提升进 `TALENT_MITIGATION_MODIFIERS`。",
    "",
    "| 光环 | 天赋 | DB2 修改 | 状态 |",
    "|---|---|---|---|",
  );
  for (const u of structured.units.filter(
    (x) => x.kind === "value" && x.status === "gap" && relevant(x.pickRate),
  )) {
    if (mitigationCarried(u.target, u.talent)) continue;
    const noteKey = `${u.target}|${u.talent}|${u.opName} ${u.pvpValue}`;
    mitigationNotesUsed.add(noteKey);
    L.push(
      `| ${cell(nm(u.target))} | ${cell(u.talentName)} (${u.talent}) | ${u.opName} ${u.pvpValue} | ${cell(MITIGATION_OPEN_NOTES[noteKey] ?? MITIGATION_OPEN_DEFAULT)} |`,
    );
  }
  // a status keyed on a row the table no longer prints is a note nobody
  // reads: the DB2 value moved, the row was taken into the model, or the key
  // was mistyped — and the row it meant prints the "nobody has read this"
  // default instead (T208 / GH #218 10.8: nothing held the keys to the rows)
  const staleNotes = Object.keys(MITIGATION_OPEN_NOTES).filter(
    (k) => !mitigationNotesUsed.has(k),
  );
  if (staleNotes.length > 0)
    throw new Error(
      `talentCoverageDoc: ${staleNotes.length} MITIGATION_OPEN_NOTES key(s) match no open mitigation row — ${staleNotes.join("; ")}`,
    );
  L.push("", "语料扫描(新赛季归档每 10 场,2026-09-26):", "", "```");
  for (const line of readFileSync(
    join(AUDIT, "mitigation-scan.txt"),
    "utf8",
  ).split("\n"))
    if (/stay unvalidated/.test(line))
      L.push(line.replace(/\s+/g, " ").slice(0, 240));
  L.push("```");

  // ---- 6. mechanisms
  const open = mech.filter(
    (m) => !["MODELLED", "NOT-MODELLED-HARMLESS"].includes(m.verdict),
  );
  h("## 6. 机制类(控制中可用、驱散、打断、触发、额外效果……)");
  const counts: Record<string, number> = {};
  for (const m of mech) counts[m.verdict] = (counts[m.verdict] ?? 0) + 1;
  L.push(
    `297 条与教练判断相关、选取率 ≥ 5% 的机制效果逐条对到代码(2026-09-26,agy 核对前 15 条 CONFIRMED):${Object.entries(
      counts,
    )
      .map(([k, v]) => `${k} ${v}`)
      .join(
        "、",
      )}。下面是有缺口 / 待查的,带当前处理状态;\`NOT-MODELLED-HARMLESS\`(没建模、但没有任何判断依赖它)的 187 条见 \`mechanismAudit.json\`。`,
    "",
    "| # | 天赋 | 目标 | 判定 | 会怎样错 | 处理 |",
    "|---|---|---|---|---|---|",
  );
  for (const m of open) {
    const q = queue[m.n]!;
    L.push(
      `| ${m.n} | ${cell(q.talentName)} (${q.talent}) | ${cell(q.target)} | ${m.verdict} | ${cell(m.consequence).slice(0, 220)} | ${cell(MECHANISM_RESOLVED[m.n] ?? "**未修**")} |`,
    );
  }

  // ---- 7. no consumer at all
  h("## 7. 产品没有消费方的修改类型");
  const noCons: Record<string, number> = {};
  for (const u of structured.units)
    if (u.status === "noConsumer") {
      const k = `${u.kind}${u.opName ? "/" + u.opName : ""}`;
      noCons[k] = (noCons[k] ?? 0) + 1;
    }
  L.push(
    "这些修改 DB2 里有,但产品没有任何地方预测对应的量,所以谈不上「读错」;一旦有新功能开始预测它们(比如按施法时间判断能不能读完),要先回来接。",
    "",
    ...Object.entries(noCons)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `- ${k}:${v} 行`),
    "",
    "射程 / 半径的缺口(`spellReachGenerated` 没收)大多命中的是没有射程的自身技能;实质的只有滚石 → 震荡波半径 +6 码、星界支配 → 台风半径 +5 码。",
  );

  // ---- 8. rulings + how to rerun
  h("## 8. 裁决与待办");
  L.push(
    "- 静电充能 265046:每级 −10 秒(用户 2026-09-26「嗯 改成10」,语料 55 / 45.0 / 35.0 秒),`RULED_COOLDOWN_VALUES`。",
    "- 圣光决断 146956:自律期间可开圣盾(用户确认;语料持有者 90 / 1,100 次圣盾在自律中,非持有者 0 / 93)。",
    "- 正义召唤 → 复仇十字军(模型 30 秒,语料地板 45 秒):BACKLOG §62,用户自查。",
    "- 闪避 / 佯攻 + 飘忽不定 20%:语料确凿,待减伤裁定(BACKLOG §63)。",
    "- 碎玉闪电击退算控制应对、地震击倒:用户裁不做。",
    "- 恢复德鲁伊的冷却天赋(GH #154,2026-10-20,用户指出「不按的话之后的冷却会减」):Control of the Dream 434249 —— 技能闲置可用的时间从下一次按下开始的冷却里扣,最多 15 秒(`IDLE_COOLDOWN_CREDITS`,逐次计算;一轮第一次按下直接扣满 15 秒 —— 准备阶段技能也是好的,平衡德自然之力开局后第二次按下最早 30.0 秒 = 45 − 15;多充能的超凡之盟不扣);Cenarius' Guidance 393371 —— 每只林地守护者(102693)消失时生命之树 −5 秒,消失按召唤后 8 秒算(`EVENT_COOLDOWN_REDUCTIONS`,`triggerSummonIds`);Call of Ohn'ahra 1246126 —— 自然迅捷 +30 秒(2026-09-22 hotfix 之前的日志)/ +60 秒(之后,DB2 现值)(`DATED_COOLDOWN_VALUES`,按单位第一条事件的时间经 `logDatedNumberAt` 取)。证据写在各表注释里。",
    "- 参照表过期(未逐次重跑,GH #115):`behaviorPriorGenerated`、打断优先级参照、爆发 / 同步窗口参照。",
    "- **FLAG** Storm Conduit 1217092(恢复萨满,FT F20 2026-10-11;**用户裁决 2026-10-11:按日志日期建模**):恢复专精的持有者每次闪电箭 / 闪电链,日志时间早于 2026-08-18 00:00 UTC 的返还 4 秒,此后 2 秒(`STORM_CONDUIT_HOTFIX_EPOCH_MS`,经 `logIsFrom` 问,取触发那一行自己的时间戳;不是数字的时间戳取现行的 2 秒);其他持有者(元素)仍是 DB2 dummy 1000 ms 的 1 秒。**不是三方证据,保持 FLAG**:秒数不在 DB2 里(服务器脚本,无掩码无标签,不分专精);DB2 只显示这个天赋那时被改过 —— 伴随光环 1223529(被打断时长)在 12.1.0.69382 → 69404 之间由 −65 变 −40;日期和「恢复 4 秒 → 2 秒」来自社区 wiki(warcraft.wiki.gg/wiki/Storm_Conduit,读的是抓取摘要而非原页);数值由语料承担 —— 605 场(`fix-FT/scripts/n6_storm_conduit_fit.py` → `n6-stormConduit-fit-605.txt`):11 个持有者文件有 Healing Tide / Capacitor / Spirit Link / Astral Shift 的复放对(78 对),其中 9 个文件(70 对)有短于未减冷却的间隔;按 1 秒有 28 对早于模型就绪时刻(早 0.5 秒以上);08-18 之前的日志(4 个文件 50 对)按 2 秒 19 对早,全在两个 08-14 文件(要 ≥ 3.56 / 4.26 秒 / 次),按 4 秒 1 对早 2.4 秒(未解释);08-18 及之后(5 个文件 20 对)按 2 秒 0 对早(最紧的文件要 ≥ 1.95 秒)。产品自己的谓词(`ledgerImpossibleCastScan`,其中五个文件,持有者对目标技能的 59 次复放):「台账说没好却按了」27 → 1,同文件其他台账条目 2 / 933 不变。**元素量过了(2026-10-11),证据太薄,不动,仍是 1 秒**(Game-Behaviour Rule 第 7 条:只凭语料往上调):同样的拟合放到每个单冷却目标上、按专精和切点两侧分开(`fix-FT/scripts/scl_elemental_fit.ts` → `scl-elemental-fit-605.txt`),605 场里元素持有者只有**一个人**、hotfix 之后同一晚的三个文件,28 对复放,5 对短于未减冷却;其中 4 对按 1 秒说得通(按键落在 1 秒模型就绪之后 0.4–1.4 秒),1 对早了 1.2 秒 —— 20 秒冷却的 Gust of Wind 隔 17.8 秒再放,中间只有一发闪电箭。这一对按「每次 2 秒」说得通,按「每次 1 秒、那发闪电箭打出的两次闪电箭过载各再 1 秒」也同样说得通(那是另一种**触发**,恢复专精没有过载,它的拟合对此无话可说)。hotfix 之前没有元素持有者;对照:元素非持有者 804 对,没有一对短于冷却。增强点不了这个天赋(PvP 天赋池;语料 113 个单位回合里 0 个)。同一次扫描里恢复专精的全部目标:切点之前 281 对,按 2 秒 52 对早、按 4 秒 3 对早(同一个文件的两对 Grounding Totem 要 6.7 秒 / 次,另有来源,没查;以及已知的那对 Healing Tide 2.4 秒);切点之后 124 对,按 1 秒 2 对早、按 2 秒 0 对。Wind Shear、Earthgrab、Grounding、Static Field 已在这些计数里(切点之前 Wind Shear 32 对:按 2 秒 4 对早、按 4 秒 0 对)。**仍没量过**:Healing Stream / Stormstream Totem(充能制,没有单一冷却可拟合);语料里早于 08-13 的日志 —— 语料之外读过的一场 07-27 恢复专精对局按 4 秒说得通(29 对,按 2 秒 5 对早、按 4 秒 0 对)。切点取该日 UTC 零点:日期来自社区来源,小时未知;日志行带有带符号的 UTC 偏移时是精确时刻,否则按解析器的时区读(`utils/logEra.ts`)。同一个 hotfix 还动了被打断锁定的倍率(DB2 光环 1223529:−65 → −40),那一半 2026-10-11 也按同一个切点建模了(`kickLockout.ts`:之前 ×0.35、此后 ×0.6)。605 场里持有者被打断闪电箭的 15 对:切点之前 8 对在 ×0.344–×0.456,切点之后 7 对里 6 对在 ×0.622 以上、1 对在 ×0.351 —— 那一对是 hotfix 当天的大洋洲日志(08-18 18:56,UTC+10,即 08:56 UTC),说明 hotfix 实际上线晚于这个切点(该日 UTC 零点)、不晚于 08-19 04:37 UTC。切点两半共用,没有挪;小时仍未知,记在 `docs/predicate-index.md`「Not yet unified」。",
    "- **FLAG** Anger Management 152278(Colossus Smash / Bladestorm / Avatar / Shockwave,605 场 40 次「不可能施放」):全部是持有者,且全部落在最早可用下限之下 —— 下限是 p2 分位,按定义放过约 2 %(Bladestorm 13 / 1,000,Colossus Smash 13 / 1,444)。不是新机制;精确建模要逐次怒气消耗账;日志的消耗字段 parser 自 2026-10-11 起存了(`casts[].powerCosts`,见下面法力一条),但它写的是百分比减免之前的消耗,不一定是实扣。没改码。",
    "- **FLAG** Heart of the Jade Serpent 443294 → Strike of the Windlord 392983(605 场 13 次里 12 次是同一个 Conduit of the Celestials 武僧,间隔 18.6–28.9 秒 < 30):DB2 增益 443421 的光环 148(恢复速率 +75 %)只点名充能类别 1517 / 1518 / 2198 / 2294,Strike of the Windlord 的类别与充能类别都是 0 —— 掩码腿不成立,没改码。",
    "- **FLAG** Aspect of the Turtle:Born To Be Wild 按级之后(`PER_RANK_COOLDOWN_TALENTS`),仍有两个 Marksmanship 2 级间隔 101.9 / 107.4 秒 < 120 秒未解释(1,814 场)。",
    "- **已修(T77,2026-11-11)** Ascendance 114052(恢复萨满,605 场 13 次「施放」4 次「不可能」,间隔 18.1 / 48.0 / 68.5 / 110.6 秒):9 条台账记录全部持有 Deeply Rooted Elements 378270,4 次「不可能」全是没有施法行的 6 秒光环 —— 触发,不是按键(DB2 Spell 378270:「施放激流有几率激活升腾 6.0 秒」;按键是 15 秒且带施法行;触发不占冷却:两次触发相隔 18 秒,触发后 81 秒有一次真按键,冷却 120 秒)。`auraOnlyActivationSeconds` 现在按光环长度把它排除(`isTalentProcRun`):605 采集上它读成按键的 437 次里 427 次 6 秒、3 次 12.0 秒(两次触发相连)、7 次日志没有 REMOVED(仍按按键读,保守一侧)。",
    "- **FLAG** Ardent Defender 31850:手写 120 秒改回 DB2 的 90 秒(FT F20),语料只有一个防护骑士的三个间隔(79.8 / 84.0 / 157.2 秒,Unbreakable Spirit −30 %:手写 84 秒被 79.8 驳倒一次,官方 63 秒没被驳倒也没有地板)。",
    "- **FLAG** 法力消耗(FT F09a 2026-10-11;T17 2026-11-09):DB2 按百分比计价的技能,代价一律是百分比 × **基础法力 250,000**(`BASE_MANA`,`manaCostForCast`),不再乘读数的法力上限;本轮放过的技能仍先读施放行写明的消耗(`statedManaCostInRound`,两者在实测里全部相等)。实测(584 份下载日志,GH #129 Q3 的验证条件):百分比施放行写明的消耗 401,548 / 401,548 条等于百分比 × 250,000,其中 230,952 条上限 ≠ 250,000;对照实扣(下一读数的降幅加回回蓝),百分比 × 250,000 在容差内 284,775 / 352,476,百分比 × 上限 176,297;上限被抬高的施法者 163,674 vs 55,196 / 205,283;有减免的 16,872 次按键里,实扣落在 250,000 价的 5 % 整档上 13,687 次、落在上限价上 7,254 次。**还开着的一处**:施放行与 `BASE_MANA` 都是百分比减免之前的消耗,不是实扣(Echo 写 4,750、实扣 3,325;Holy Light 写 17,500、实扣 7,341;Apotheosis 下 Holy Word: Serenity 实扣约三成),有减免的玩家仍被高估。",
  );
  h("## 重跑");
  L.push(
    "```bash",
    "# 1. 天赋总表(新 build 时)",
    "DATAGEN_BUILD=<build> TALENT_CATALOG_OUT=$GLADLOG_EVAL_HOME/reports/<dir>/catalog npx tsx packages/eval/scripts/talentCatalog.ts",
    "# 1b. 选取率(只读 COMBATANT_INFO;2026-11-11 这版用的是 605 场,之前是 1,814 场切片 —— 5% 门槛附近的行会因此进出)",
    "npx tsx packages/eval/scripts/talentPickRateScan.ts --manifest <manifest> --every 1",
    "# 2. 结构化对账 + 阅读结论合并(阅读用 method/READER.md 分包派子代理,产出 <dir>/claims/*.jsonl)",
    "npx tsx packages/eval/scripts/talentImpactAudit.ts --out $GLADLOG_EVAL_HOME/reports/<dir>",
    "npx tsx packages/eval/scripts/talentClaimsJoin.ts --out $GLADLOG_EVAL_HOME/reports/<dir>",
    "# 3. 语料前向检查(一次只跑一个全库扫描)",
    "npx tsx packages/eval/scripts/ledgerImpossibleCastScan.ts --manifest <manifest> --every 10 --out <dir>/impossible.final.jsonl > <dir>/impossible.final.json",
    "# 4. 本文档",
    "npx tsx packages/eval/scripts/talentCoverageDoc.ts --audit $GLADLOG_EVAL_HOME/reports/<dir>",
    "```",
    "",
    "产物(私有仓):`reports/talent-impact-audit-2026-09-26/`(修复前快照,含阅读方法与校准)、`reports/talent-impact-audit-2026-09-27-postfix/`(上一版的输入)、`reports/talent-impact-audit-2026-11-11/`(本文档的输入:同一份 catalog / claims / 机制核对,对账、冷却前向检查、减伤与时长扫描按当前代码重跑)、`runs/talent-impact-fixes-2026-09-26/`(验收采集)。",
    "",
  );
  writeFileSync(OUT, L.join("\n"));
  // repo formatting, so a regenerated file diffs only where content moved
  execFileSync("npx", ["prettier", "--write", OUT], { stdio: "ignore" });
  console.log(`wrote ${OUT} (${L.length} lines)`);
}

void main();
