/**
 * `postKick="switched"` 语义体检:**它到底在说「打穿了锁定」,还是「按了个瞬发」?**
 *
 * 由来(2026-09-06):`kickEatenCostScan.ts` 量出 `switched` 占 `kick-eaten` 全部
 * 发射的 65.9%(174/264)、占触发回合的 59.3%(105/177)。`candidateFindings.ts`
 * 的 `POST_KICK_SEVERITY` 注释自陈它「几乎不用教」,Skill Capped 教练语料也两次
 * 明确表扬该行为。于是候选结论是「`switched` 不该发射」。
 *
 * **本脚本验证那条结论的唯一软肋。** 该注释的语料锚是「切换率跟专精能力上限走
 * (戒律 76–80% vs 神骑 8%)」。推论「switched ⇒ 不可教」跨专精成立的前提是:
 * 各专精的 `switched` 指的是同一件事。而 `ccTrinketAnalysis.ts:944-970` 的判据是
 * **被踢后 5s 内任何 `SPELL_CAST_SUCCESS`、学派掩码与被锁学派零重叠** ——
 * **它不要求硬读条**。按个瞬发位移(物理学派)同样被判 `switched`,并在 prompt 里
 * 渲染成 “kept playing through the lockout”。
 *
 * 判据(日志可观测,不新写规则):硬读条会发 `SPELL_CAST_START`,瞬发不发
 * (`parser-compat/src/types.ts` 的 `castStartEvents` 注释原话)。所以对每条
 * production 判为 `switched` 的事件,看**触发切换的那一发**有没有配对的
 * CAST_START。
 *
 * **不重写判据**:`interruptInstances`(含 `postKick`)直接取自 production 的
 * `analyzePlayerCCAndTrinket`;学派比较用 production 自己的 `spellSchoolMask`。
 * 本脚本只在 production 已判定的 `switched` 上做**诊断性归类**,不重新判定。
 *
 * **陷阱:`castStartEvents` 是 optional**,旧归档写作 `[]`。缺失 ≠ 瞬发,
 * 这类回合单独计入 `unknown` 并报覆盖率,绝不并进「瞬发」。
 *
 * 用法:
 *   npx tsx packages/eval/scripts/postKickSwitchAudit.ts [--n 400] [--json]
 *   npx tsx packages/eval/scripts/postKickSwitchAudit.ts --examples 8 [--n 200]
 *
 * `--examples` 打印**真实 prompt 里那一行的原文**(由 production 的
 * `buildFindingsPrompt` 生成后按 id 抓出,不是本脚本拼的字符串),
 * 连同触发切换的那一发是什么、有没有 CAST_START,以及建议改法的对照行。
 */
import { ensureAnalysisData, specToString } from "@gladlog/analysis";
import { buildFindingsPrompt, extractCandidateFindings } from "@gladlog/analysis";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  schoolLockedBy,
  spellSchoolMask,
} from "@gladlog/analysis/src/data/spellSchools";
import {
  analyzePlayerCCAndTrinket,
  barStopRowsOf,
  CAST_START_LOOKBACK_S,
  castStartOpensBar,
  castSuccessKey,
  COMPANION_SUCCESS_MS,
  type IInterruptInstance,
  pairCastStartsInLogOrder,
  postKickSeverityRank,
} from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import { LogEvent } from "@gladlog/parser-compat";

import {
  DEFAULT_MATCH_DIR,
  loadIndex,
  loadLegacyRound,
  pickRows,
  splitTeams,
} from "../src/explore/storeAccess";
import { argOf } from "./lib/cli";

/** Same window production classifies in (`POST_KICK_WINDOW_S`). */
const WINDOW_S = 5;
// CAST_START_LOOKBACK_S is IMPORTED, never redeclared: production's
// `switchWasHardCast` now decides hard-cast-ness with this same number
// (ccTrinketAnalysis.ts), and this audit exists to check that field. Two
// copies would let the audit and the thing it audits drift apart —
// CLAUDE.md shared-predicate rule.

interface SpecRow {
  switched: number;
  hard: number;
  /** Evoker empowered release — a HELD cast, not an instant. It emits
   * SPELL_EMPOWER_* rather than SPELL_CAST_START, so the CAST_START proxy
   * alone would miscall it "instant". Counted separately and reported with
   * `hard` so the headline cannot be inflated by this artifact. */
  empowered: number;
  instant: number;
  unknown: number;
  idle: number;
  acted: number;
  /** `acted` renders "waited out the lockout", but `acted` is the FALLBACK
   * bucket: `switched` needs BOTH the interrupted spell's school mask AND a
   * cast's mask to be known and disjoint, so any unknown silently lands
   * here. Only `actedSameSchool` is an actual observation of "same school";
   * the other two are unknowns being rendered as a claim. */
  actedLockedMaskUnknown: number;
  actedCastMasksUnknown: number;
  actedSameSchool: number;
}

export async function collect(limit: number): Promise<{
  rounds: number;
  roundsNoCastStarts: number;
  /** Coverage of the OPTIONAL `empowerEnds` field. A zero `empowered` count
   * means nothing unless this is non-zero — absence of the field is not
   * absence of empowered casts (same trap as `castStartEvents`). */
  roundsEmpowerFieldPresent: number;
  roundsEmpowerNonEmpty: number;
  bySpec: Map<string, SpecRow>;
  topSwitchSpells: Map<string, { hard: number; instant: number }>;
}> {
  await ensureAnalysisData();
  const rows = pickRows(loadIndex(DEFAULT_MATCH_DIR), { minDurationS: 60 }).slice(
    0,
    limit,
  );
  const bySpec = new Map<string, SpecRow>();
  const topSwitchSpells = new Map<string, { hard: number; instant: number }>();
  let rounds = 0;
  let roundsNoCastStarts = 0;
  let roundsEmpowerFieldPresent = 0;
  let roundsEmpowerNonEmpty = 0;

  for (const meta of rows) {
    let legacy;
    try {
      ({ legacy } = loadLegacyRound(DEFAULT_MATCH_DIR, meta.id));
    } catch {
      continue;
    }
    const { enemies, owner } = splitTeams(legacy);
    if (!owner) continue;
    rounds++;

    let summary;
    try {
      summary = analyzePlayerCCAndTrinket(owner, enemies, legacy, []);
    } catch {
      continue;
    }
    const insts = summary.interruptInstances;
    if (insts.length === 0) continue;

    const spec = specToString(owner.spec) || String(owner.spec ?? "Unknown");
    const row =
      bySpec.get(spec) ??
      {
        switched: 0,
        hard: 0,
        empowered: 0,
        instant: 0,
        unknown: 0,
        idle: 0,
        acted: 0,
        actedLockedMaskUnknown: 0,
        actedCastMasksUnknown: 0,
        actedSameSchool: 0,
      };

    const startMs = legacy.startTime;
    // castStartEvents is OPTIONAL — absent on old archives. Absence is
    // "unknown", never "instant".
    const rawStarts = (owner as { castStartEvents?: Array<{ spellId?: string; logLine: { timestamp: number } }> })
      .castStartEvents;
    const haveStarts = Array.isArray(rawStarts) && rawStarts.length > 0;
    if (!haveStarts) roundsNoCastStarts++;

    const rawEmp = (
      owner as { empowerEnds?: Array<{ spellId?: string; logLine: { timestamp: number } }> }
    ).empowerEnds;
    if (rawEmp !== undefined) roundsEmpowerFieldPresent++;
    if (Array.isArray(rawEmp) && rawEmp.length > 0) roundsEmpowerNonEmpty++;
    const empowers = (rawEmp ?? []).map((e) => ({
      t: (e.logLine.timestamp - startMs) / 1000,
      spellId: e.spellId ?? "",
    }));

    const successRows = owner.spellCastEvents.filter(
      (e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    );
    const casts = successRows
      .map((e) => ({
        t: (e.logLine.timestamp - startMs) / 1000,
        ms: e.logLine.timestamp,
        spellId: e.spellId ?? "",
        spellName: e.spellName ?? e.spellId ?? "?",
      }))
      .sort((a, b) => a.t - b.t);
    // production's own pairing: a SUCCESS's bar is its own start (T557)
    // no SPELL_CAST_FAILED stream here: the interrupts only
    const paired = pairCastStartsInLogOrder(
      rawStarts ?? [],
      successRows,
      barStopRowsOf(owner, [], startMs),
    );
    const isHardCast = (c: { ms: number; t: number; spellId: string }) => {
      const own = paired.get(castSuccessKey(c.spellId, c.ms));
      return own !== undefined && castStartOpensBar((own - startMs) / 1000, c.t);
    };

    for (const inst of insts) {
      if (inst.postKick === "idle") { row.idle++; continue; }
      if (inst.postKick === "acted") {
        row.acted++;
        // Why did it land in the fallback bucket?
        const lm = spellSchoolMask(inst.interruptedSpellId);
        const inWindow = casts.filter(
          (c) => c.t > inst.atSeconds && c.t <= inst.atSeconds + WINDOW_S,
        );
        if (lm === undefined) row.actedLockedMaskUnknown++;
        else if (inWindow.every((c) => spellSchoolMask(c.spellId) === undefined))
          row.actedCastMasksUnknown++;
        else row.actedSameSchool++;
        continue;
      }
      row.switched++;
      // Which cast made production say "switched"? Production's own rule,
      // production's own mask function — re-asked here only to NAME the cast,
      // never to re-decide the label.
      const trigger = switchTrigger(casts, inst);
      if (!trigger) { row.unknown++; continue; }
      if (!haveStarts) { row.unknown++; continue; }
      const isHard = isHardCast(trigger);
      const isEmpowered =
        !isHard &&
        empowers.some(
          (e) =>
            e.spellId === trigger.spellId &&
            Math.abs(e.t - trigger.t) <= CAST_START_LOOKBACK_S,
        );
      if (isHard) row.hard++;
      else if (isEmpowered) row.empowered++;
      else row.instant++;
      const cur =
        topSwitchSpells.get(trigger.spellName) ?? { hard: 0, instant: 0 };
      if (isHard || isEmpowered) cur.hard++;
      else cur.instant++;
      topSwitchSpells.set(trigger.spellName, cur);
    }
    bySpec.set(spec, row);
  }
  return {
    rounds,
    roundsNoCastStarts,
    roundsEmpowerFieldPresent,
    roundsEmpowerNonEmpty,
    bySpec,
    topSwitchSpells,
  };
}

/**
 * The switching cast to NAME for a "switched" instance: the one production
 * named (`switchSpellName`) first — it already folds a companion SUCCESS row
 * into the hard cast it belongs to (an Evoker's Living Flame row 2 ms before
 * its Chrono Flames SUCCESS; codex 61-POSTHOC-12b #2: the first off-school
 * row alone read hard=0 / instant=1). The mask search only when production
 * named none. Production's name is English (`getEnglishSpellName` by id), so
 * each cast is compared by its English name, never the logged one — a zhCN
 * log's localized Chrono Flames used to miss and fall back to the Living
 * Flame row (codex 30-RV-04 #3). The named cast may sit up to production's
 * `COMPANION_SUCCESS_MS` past the window's end — a Living Flame row at
 * 4.999 s, its Chrono Flames at 5.001 s (codex 30-RV-04 #4).
 */
export function switchTrigger<T extends { t: number; spellId: string; spellName: string }>(
  casts: readonly T[],
  inst: { atSeconds: number; interruptedSpellId: string; switchSpellName: string | null },
): T | undefined {
  const lockedMask = spellSchoolMask(inst.interruptedSpellId);
  const inWin = (c: T) => c.t > inst.atSeconds && c.t <= inst.atSeconds + WINDOW_S;
  // production's companion row may follow a switch cast at the window's end
  // by up to COMPANION_SUCCESS_MS — and is then the cast it names
  const inNamedWin = (c: T) =>
    c.t > inst.atSeconds &&
    c.t <= inst.atSeconds + WINDOW_S + COMPANION_SUCCESS_MS / 1000;
  return (
    (inst.switchSpellName !== null
      ? casts.find(
          (c) =>
            inNamedWin(c) &&
            getEnglishSpellName(c.spellId, c.spellName) ===
              inst.switchSpellName,
        )
      : undefined) ??
    casts.find(
      (c) =>
        inWin(c) &&
        lockedMask !== undefined &&
        spellSchoolMask(c.spellId) !== undefined &&
        !schoolLockedBy(spellSchoolMask(c.spellId)!, lockedMask),
    )
  );
}

/** 真实 prompt 前后对照:菜单行原文由 production 的 buildFindingsPrompt 产出,
 * 本脚本只按候选 id 把它抓出来 —— 绝不自己拼菜单字符串。 */
async function examples(limit: number, want: number): Promise<void> {
  await ensureAnalysisData();
  const rows = pickRows(loadIndex(DEFAULT_MATCH_DIR), { minDurationS: 60 }).slice(
    0,
    limit,
  );
  let shown = 0;
  for (const meta of rows) {
    if (shown >= want) break;
    let legacy;
    try {
      ({ legacy } = loadLegacyRound(DEFAULT_MATCH_DIR, meta.id));
    } catch {
      continue;
    }
    const { enemies, owner } = splitTeams(legacy);
    if (!owner) continue;
    let cands, summary;
    try {
      cands = extractCandidateFindings(legacy, owner.id);
      summary = analyzePlayerCCAndTrinket(owner, enemies, legacy, []);
    } catch {
      continue;
    }
    const kicks = cands.filter((c) => c.type === "kick-eaten");
    if (kicks.length === 0) continue;

    // The REAL prompt text, from production's own builder.
    const prompt = buildFindingsPrompt(cands, "", specToString(owner.spec) || "?");
    const promptLines = prompt.split("\n");

    const startMs = legacy.startTime;
    const rawStarts = (
      owner as { castStartEvents?: Array<{ spellId?: string; logLine: { timestamp: number } }> }
    ).castStartEvents;
    const successRows = owner.spellCastEvents.filter(
      (e) => e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    );
    const casts = successRows
      .map((e) => ({
        t: (e.logLine.timestamp - startMs) / 1000,
        ms: e.logLine.timestamp,
        spellId: e.spellId ?? "",
        spellName: e.spellName ?? e.spellId ?? "?",
      }))
      .sort((a, b) => a.t - b.t);
    // production's own pairing: a SUCCESS's bar is its own start (T557)
    // no SPELL_CAST_FAILED stream here: the interrupts only
    const paired = pairCastStartsInLogOrder(
      rawStarts ?? [],
      successRows,
      barStopRowsOf(owner, [], startMs),
    );
    const isHardCast = (c: { ms: number; t: number; spellId: string }) => {
      const own = paired.get(castSuccessKey(c.spellId, c.ms));
      return own !== undefined && castStartOpensBar((own - startMs) / 1000, c.t);
    };

    for (const k of kicks) {
      if (shown >= want) break;
      if (!String(k.facts?.postKick ?? "").startsWith("acted on another school")) continue;
      const line = promptLines.find((l) => l.includes(`id=${k.id} `));
      if (!line) continue;
      const inst = summary.interruptInstances.find(
        (i) => Math.abs(i.atSeconds - k.t) < 1.5 && i.postKick === "switched",
      );
      if (!inst) continue;
      const trigger = switchTrigger(casts, inst);
      if (!trigger) continue;
      const isHard = isHardCast(trigger);
      shown++;
      console.log(`\n${"=".repeat(78)}`);
      console.log(`#${shown}  match ${meta.id}  owner ${specToString(owner.spec)}`);
      console.log(`\nThe real menu line in the prompt (production buildFindingsPrompt):`);
      console.log(line.trimEnd());
      console.log(`\nWHAT ACTUALLY HAPPENED in that 5s window:`);
      console.log(
        `  the cast that made it "switched" = ${trigger.spellName} (id ${trigger.spellId}) at t=${trigger.t.toFixed(1)}s`,
      );
      console.log(
        `  SPELL_CAST_START for it?  ${isHard ? "YES — a real hard cast" : "NO — instant or channel"}`,
      );
      const others = casts
        .filter((c) => c.t > inst.atSeconds && c.t <= inst.atSeconds + WINDOW_S)
        .map((c) => `${c.spellName}@${c.t.toFixed(1)}s`);
      console.log(`  every cast in the window: ${others.join(", ") || "(none)"}`);
      console.log(
        `  ^ the line above must name THIS spell and this delay. Before` +
          ` 2026-09-06 it said "kept playing through the lockout" and took the` +
          ` delay from the window's FIRST cast, which is often a different one.`,
      );
    }
  }
  if (shown === 0) console.log("no switched kick-eaten examples found in range");
}

/** The RETIRED flat table (idle 0 / acted 1 / switched 2), kept here and
 * ONLY here purely to measure what replacing it changed. Never import this
 * shape into production — `postKickSeverityRank` is the live one. */
const RETIRED_RANK: Record<string, number> = { idle: 0, acted: 1, switched: 2 };

/** `kickEatenEvents` caps at 2 after sorting; mirrored here to compare the
 * two orderings' SELECTIONS, which is what the model actually sees. */
const CAP = 2;

function pick(
  insts: IInterruptInstance[],
  rank: (i: IInterruptInstance) => number,
): number[] {
  return [...insts]
    .sort((a, b) => rank(a) - rank(b) || a.atSeconds - b.atSeconds)
    .slice(0, CAP)
    .map((i) => i.atSeconds);
}

async function rerank(limit: number, want: number): Promise<void> {
  await ensureAnalysisData();
  const rows = pickRows(loadIndex(DEFAULT_MATCH_DIR), { minDurationS: 60 }).slice(
    0,
    limit,
  );
  let firing = 0;
  let overCap = 0;
  // Two very different things, deliberately not pooled: which kicks the
  // model SEES at all (set), vs the order it sees them in. kickEatenEvents
  // does not re-sort after the cap, so severity order IS emission order —
  // order matters, but far less than a kick disappearing from the menu.
  let setChanged = 0;
  let orderOnly = 0;
  let shown = 0;
  for (const meta of rows) {
    let legacy;
    try {
      ({ legacy } = loadLegacyRound(DEFAULT_MATCH_DIR, meta.id));
    } catch {
      continue;
    }
    const { enemies, owner } = splitTeams(legacy);
    if (!owner) continue;
    let summary;
    try {
      summary = analyzePlayerCCAndTrinket(owner, enemies, legacy, []);
    } catch {
      continue;
    }
    const insts = summary.interruptInstances;
    if (insts.length === 0) continue;
    firing++;
    if (insts.length > CAP) overCap++;
    const before = pick(insts, (i) => RETIRED_RANK[i.postKick] ?? 3);
    const after = pick(insts, postKickSeverityRank);
    const sameSet =
      JSON.stringify([...before].sort()) === JSON.stringify([...after].sort());
    if (sameSet && JSON.stringify(before) === JSON.stringify(after)) continue;
    if (sameSet) orderOnly++;
    else setChanged++;
    if (shown >= want) continue;
    shown++;
    const desc = (t: number) => {
      const i = insts.find((x) => x.atSeconds === t)!;
      const q =
        i.postKick !== "switched"
          ? ""
          : i.switchWasHardCast === true
            ? " hard cast"
            : i.switchWasHardCast === false
              ? " instant/channel"
              : " unknown";
      return `t=${t.toFixed(1)}s ${i.postKick}${q}${i.switchSpellName ? ` (${i.switchSpellName})` : ""}`;
    };
    console.log(`\n${"=".repeat(74)}`);
    console.log(`${meta.id}  ${specToString(owner.spec)}  (${insts.length} kicks, cap ${CAP})`);
    console.log(`  all: ${insts.map((i) => desc(i.atSeconds)).join("\n       ")}`);
    console.log(`  BEFORE picked: ${before.map(desc).join("  |  ")}`);
    console.log(`  AFTER  picked: ${after.map(desc).join("  |  ")}`);
  }
  const p = (a: number, b: number) => (b === 0 ? "n/a" : `${((a / b) * 100).toFixed(1)}%`);
  console.log(`\n${"-".repeat(74)}`);
  console.log(`rounds firing kick-eaten        ${firing}`);
  console.log(`  of which more kicks than cap  ${overCap}  (${p(overCap, firing)}) <- only these can change`);
  console.log(
    `  SET changed (a kick enters/leaves the menu) ${setChanged}  (${p(setChanged, firing)} of firing, ${p(setChanged, overCap)} of over-cap)`,
  );
  console.log(
    `  order only (same two kicks, different order) ${orderOnly}  (${p(orderOnly, firing)} of firing)`,
  );
}

async function main(): Promise<void> {
  const rrIdx = process.argv.indexOf("--rerank");
  if (rrIdx >= 0) {
    await rerank(argOf("--n", 400), argOf("--rerank", 6));
    return;
  }
  const exIdx = process.argv.indexOf("--examples");
  if (exIdx >= 0) {
    await examples(argOf("--n", 200), argOf("--examples", 6));
    return;
  }
  const r = await collect(argOf("--n", 400));
  if (process.argv.includes("--json")) {
    console.log(
      JSON.stringify(
        {
          rounds: r.rounds,
          roundsNoCastStarts: r.roundsNoCastStarts,
          roundsEmpowerFieldPresent: r.roundsEmpowerFieldPresent,
          roundsEmpowerNonEmpty: r.roundsEmpowerNonEmpty,
          bySpec: Object.fromEntries(r.bySpec),
          topSwitchSpells: Object.fromEntries(r.topSwitchSpells),
        },
        null,
        1,
      ),
    );
    return;
  }
  const pct = (a: number, b: number): string =>
    b === 0 ? "n/a" : `${((a / b) * 100).toFixed(0)}%`;
  console.log(`rounds scanned                 ${r.rounds}`);
  console.log(
    `rounds with NO castStartEvents  ${r.roundsNoCastStarts}  (these contribute only "unknown")`,
  );
  console.log(
    `empowerEnds field present       ${r.roundsEmpowerFieldPresent}/${r.rounds}   non-empty ${r.roundsEmpowerNonEmpty}`,
  );
  console.log(
    `  ^ a zero "empowered" count below is only meaningful if non-empty > 0.`,
  );
  console.log(
    `NOTE: parser-compat exposes NO channel events, so a channelled cast\n` +
      `      (Penance, Mana Tea, ...) is indistinguishable from an instant here.\n` +
      `      The "instant" bucket is therefore "no CAST_START and no empower" =\n` +
      `      instant OR channel, and is an UPPER bound on true instants.`,
  );

  let S = 0, H = 0, E = 0, I = 0, U = 0, ID = 0, AC = 0;
  let ALU = 0, ACU = 0, ASS = 0;
  for (const v of r.bySpec.values()) {
    S += v.switched; H += v.hard; E += v.empowered; I += v.instant;
    U += v.unknown; ID += v.idle; AC += v.acted;
    ALU += v.actedLockedMaskUnknown;
    ACU += v.actedCastMasksUnknown;
    ASS += v.actedSameSchool;
  }
  const known = H + E + I;
  console.log(`\nTOTAL  idle ${ID}  acted ${AC}  switched ${S}`);
  console.log(
    `  of the ${S} switched: hard-cast ${H}, empowered(held) ${E}, instant-only ${I}, unknown ${U}`,
  );
  console.log(
    `  among the ${known} classifiable: **${pct(I, known)} were an INSTANT**; ${pct(H + E, known)} a real held/hard cast`,
  );

  console.log(
    `\nthe "acted" bucket — it renders "waited out the lockout", but it is the FALLBACK:`,
  );
  console.log(`  total acted                              ${AC}`);
  console.log(
    `    interrupted spell's school mask UNKNOWN ${ALU}  (${pct(ALU, AC)})  <- every cast falls here regardless`,
  );
  console.log(
    `    all casts' masks UNKNOWN               ${ACU}  (${pct(ACU, AC)})`,
  );
  console.log(
    `    genuinely SAME school (a real observation) ${ASS}  (${pct(ASS, AC)})`,
  );

  console.log(`\nby owner spec (specs with >= 5 switched):`);
  console.log(
    `  ${"spec".padEnd(26)} ${"switched".padStart(8)} ${"held".padStart(5)} ${"inst".padStart(5)} ${"unk".padStart(4)}  instant%`,
  );
  for (const [spec, v] of [...r.bySpec].sort((a, b) => b[1].switched - a[1].switched)) {
    if (v.switched < 5) continue;
    console.log(
      `  ${spec.slice(0, 26).padEnd(26)} ${String(v.switched).padStart(8)} ${String(v.hard + v.empowered).padStart(5)} ${String(v.instant).padStart(5)} ${String(v.unknown).padStart(4)}  ${pct(v.instant, v.hard + v.empowered + v.instant)}`,
    );
  }

  console.log(`\ntop spells that triggered a "switched" verdict:`);
  for (const [name, v] of [...r.topSwitchSpells]
    .sort((a, b) => b[1].hard + b[1].instant - (a[1].hard + a[1].instant))
    .slice(0, 18)) {
    console.log(
      `  ${name.slice(0, 34).padEnd(34)} total ${String(v.hard + v.instant).padStart(4)}  hard ${String(v.hard).padStart(4)}  instant ${String(v.instant).padStart(4)}`,
    );
  }
}

if (process.argv[1]?.endsWith("postKickSwitchAudit.ts")) {
  void main();
}
