import {
  analyzeKickAudit,
  annotateMissedPurgesWithKillWindows,
  type CandidateEvent,
  CARD_TYPES,
  fmtTime,
  getEnglishSpellName,
  isTimedCandidate,
  killWindowsTold,
  MENU_ONLY_TYPES,
  type MissedKickKind,
  missedKickKind,
  missedPurgeCharge,
  missedPurgeNotActionable,
  prepareAnalysedRound,
  type RawStreams,
  RETIRED_TYPES,
} from "@gladlog/analysis";
import {
  CD_HOARD_RESPONSE_S,
  parseSyncReadyCdEntry,
  refusedInLockPresses,
} from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";
import type { FactParts } from "@gladlog/analysis/src/analysis/phraseParts";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import {
  type Language,
  type MessageKey,
  translate,
} from "../../../../shared/i18n";
import { analysedEndSeconds } from "./analysedSpan";
import { resolveRecorder } from "./analysisInput";
import { dispelSummaryOf } from "./dispelSummary";
import { idMemo } from "./idMemo";
import { kickKindLabel } from "./kickText";
import { toLegacySafe } from "./legacySource";
import { factText } from "./phraseText";
import { getRawStreamsSync } from "./rawStreamsCache";
import { reportCandidates } from "./reportCandidates";
import { sourceMemo, sourceMemoWith } from "./sourceMemo";
import { shortUnitName } from "./teamSide";
import { type TimeRange, tInRange } from "./timeRange";
import type { ReportSource } from "./types";

/**
 * Deterministic mistake engine (phase 4 ③ / backlog #8, the WoWAnalyzer
 * suggestions pattern): rules are enumerable data objects (three severity
 * tiers) that consume only analysis's existing deterministic predicates
 * (candidateFindings / kickAudit / dispelSummary) and go straight to the UI
 * without an LLM.
 * Anti-rot: when upstream candidateFindings adds a new type, it must be
 * registered in `packages/analysis/src/data/candidateTypeRegistry.ts`
 * (status / surface / ruling) and, if its surface is "card", get a
 * MISTAKE_RULES row here — report.mistakes.test asserts the rule table equals
 * the registry's CARD_TYPES and that every emitted type is triaged.
 */

export type MistakeSeverity = "minor" | "average" | "major";

export interface MistakeRule {
  type: string;
  /** Dictionary key of the card label (`report.mistakes.rule.<type>`). */
  labelKey: MessageKey;
  /** The zh label (`translate("zh", labelKey)`). */
  label: string;
  severity: MistakeSeverity;
  source: "candidate" | "kick" | "dispel";
}

const ruleLabel = (
  labelKey: MessageKey,
): Pick<MistakeRule, "labelKey" | "label"> => ({
  labelKey,
  label: translate("zh", labelKey),
});

export const MISTAKE_RULES: readonly MistakeRule[] = [
  // juked-kick 已整体退役(2026-08-19,GH #15)—— 候选发射与本表规则同批
  // 摘除;kick 审计的统计表(landed/juked/missed 计数)不在本表体系,照常。
  // burst-into-immunity: RETIRED 2026-08-20(GH #17,用户裁定 —— 伪影修复后
  // 按爆发归一化仍持平 7.1% vs 6.8%,#13 同形;candidateFindings 已摘发射,
  // 类型移入下方 IGNORED_CANDIDATE_TYPES 容纳缓存回合)。
  {
    // OFFENSIVE-002 (2026-08-11, BACKLOG #18 second batch): a burst went into
    // a target with a major (non-immune) mitigation cooldown running, while a
    // softer target existed at that same moment. Same opportunity-cost framing
    // as burst-into-immunity, one tier down (mitigation is not full immunity).
    type: "burst-into-mitigation",
    ...ruleLabel("report.mistakes.rule.burst-into-mitigation"),
    severity: "average",
    source: "candidate",
  },
  // off-target-in-window: RETIRED 2026-08-19 (user ruling: 集火按全队算;
  // candidateFindings 已摘发射,类型不再抵达 —— 见那边的退役注释)。
  // dr-clipped-cc: RETIRED 2026-08-20(GH #17,用户裁定 —— 判据集
  // {25%, Immune} 无合法定义域:25% 档 12.0 已从游戏移除,Immune 档实测
  // 全是链窗模型伪影;candidateFindings 已摘发射,类型移入下方
  // IGNORED_CANDIDATE_TYPES 容纳缓存回合)。
  // unconverted-burst: RETIRED 2026-08-19(用户裁定 C —— 被 [KILL ATTEMPTS]
  // 的逐尝试结果/归因替代;candidateFindings 已摘发射,类型不再抵达)。
  {
    type: "cd-waste",
    ...ruleLabel("report.mistakes.rule.cd-waste"),
    severity: "minor",
    source: "candidate",
  },
  {
    type: "missed-kick",
    ...ruleLabel("report.mistakes.rule.missed-kick"),
    severity: "minor",
    source: "kick",
  },
  {
    type: "missed-purge-kill-window",
    ...ruleLabel("report.mistakes.rule.missed-purge-kill-window"),
    // major→average(2026-08-20,GH #19,用户裁定):12.1 正式重跑判别力仅
    // +2.6pp(弱正,#21 保留裁定口径),却占 major 桶 92%(1129 回合里
    // 1429 条 vs external-unused 81 / death-unused-defensive 43),把第一屏
    // 整个占掉。证据最弱的类型不该在最高档。
    severity: "average",
    source: "dispel",
  },
  // death-unused-defensive: RETIRED 2026-08-29(GH #58,用户裁定)—— 由
  // crisis-no-response 接替;规则移入 IGNORED_CANDIDATE_TYPES,candidateDetail
  // 分支保留供缓存回合渲染。
  {
    // Task 5 (spec 2026-08-29, healer-only): own HP crossed a crisis threshold
    // and nothing answered it for 3s while free to act. severity=major, same
    // tier as death-unused-defensive/external-unused — the crisis threshold
    // and free-to-act gate make this a real-consequence fact, not a pure
    // uptime one.
    type: "crisis-no-response",
    ...ruleLabel("report.mistakes.rule.crisis-no-response"),
    severity: "major",
    source: "candidate",
  },
  // GH #80 (2026-09-12, user approval): the owner dispelled Unstable
  // Affliction / Vampiric Touch in the archive-measured net-negative stratum
  // (UA ≤ 2 stacks at ≥ 60 % target HP: net ≈ −200k HP + 1.4 s unanswerable
  // CC per dispel; VT at ≥ 80 %: net ≈ −78k). "average": a real, per-event
  // cost (the dispeller's own 4 s numbers are in the facts), but the
  // discrimination has not been measured yet — not "major".
  {
    type: "backlash-dispel",
    ...ruleLabel("report.mistakes.rule.backlash-dispel"),
    severity: "average",
    source: "candidate",
  },
  // The mirror: a window where dispelling was worth it (VT at 40–60 % with
  // 3+ DoTs, or the owner was immune to the backlash) and nobody dispelled.
  // An alternative-line suggestion, so the lowest tier.
  {
    type: "backlash-dispel-window",
    ...ruleLabel("report.mistakes.rule.backlash-dispel-window"),
    severity: "minor",
    source: "candidate",
  },
  // GH #78 (2026-09-12, user rulings): the heal on the ≤ 50 % kill target
  // inside a kill window that the owner could have kicked (cooldown, lockout
  // and range all checked) and did not. Archive contrast +24 pp on the kill
  // target's death within 10 s — a real, target-referenced cost. "average"
  // until its discrimination is measured.
  {
    type: "kick-priority-missed",
    ...ruleLabel("report.mistakes.rule.kick-priority-missed"),
    severity: "average",
    source: "candidate",
  },
  // The team form: the owner could not, a teammate (in range) could. A
  // call-out, so the lowest tier.
  {
    type: "kick-priority-team",
    ...ruleLabel("report.mistakes.rule.kick-priority-team"),
    severity: "minor",
    source: "candidate",
  },
  {
    type: "external-unused",
    ...ruleLabel("report.mistakes.rule.external-unused"),
    severity: "major",
    source: "candidate",
  },
  // wasted-trinket: RETIRED 2026-08-19(GH #14 B 组复测,用户裁定 —— 出面
  // 事件 94.5% 是治疗解自己身上的控,按使用次数归一化后反向;candidateFindings
  // 已摘发射,类型移入下方 IGNORED_CANDIDATE_TYPES 容纳缓存回合)。
  {
    type: "questionable-external",
    ...ruleLabel("report.mistakes.rule.questionable-external"),
    // average→minor(2026-08-20,GH #16 severity 证据审计,用户裁定):判别力
    // 反向(赢 1.7% vs 输 1.1%)且样本显示在指控 burst 前 6.7–10.7s 的预判性
    // 外减 —— 证据最弱的档位不该居中档。
    severity: "minor",
    source: "candidate",
  },
  // Signal-expansion batch 1 (2026-08-06, BACKLOG #18 second batch).
  {
    type: "healing-gap",
    ...ruleLabel("report.mistakes.rule.healing-gap"),
    severity: "average",
    source: "candidate",
  },
  {
    type: "position-mistake",
    ...ruleLabel("report.mistakes.rule.position-mistake"),
    severity: "average",
    source: "candidate",
  },
  {
    // DEFENSIVE-001 (2026-08-07, BACKLOG #18 second batch): a healer ate a
    // hard CC with a non-trinket avoidance tool evidenced-and-available
    // beforehand. Same opportunity-cost framing as cc-held (a fact about kit
    // availability, not a proven "this would have saved you" claim — see the
    // no-causation guard on this type's prompt legend, buildFindingsPrompt.ts).
    type: "cc-avoidable",
    ...ruleLabel("report.mistakes.rule.cc-avoidable"),
    severity: "minor",
    source: "candidate",
  },
  {
    // DEFENSIVE-003 (rewritten 2026-09-01, GH #60 phase 2): the enemy opened
    // a bounded burst window, nobody answered inside 8 s although the
    // pressured friendly (or a teammate who could reach them) had a tool
    // ready, and that friendly dropped to the crisis HP line or died. A real
    // consequence context is attached (unlike cc-held's pure uptime fact),
    // hence "average" rather than "minor" — same tier as healing-gap.
    type: "slow-defensive-response",
    ...ruleLabel("report.mistakes.rule.slow-defensive-response"),
    severity: "average",
    source: "candidate",
  },
  // P1/P2 起爆候选(Task 9,2026-08-15): same "fact, not proven causation"
  // discipline as cd-waste above — B8 explicitly designed missed-sync-window
  // with NO HP gate (enemyMinHpPct is an accelerator-only fact, never a proof
  // of consequence).
  {
    type: "missed-sync-window",
    ...ruleLabel("report.mistakes.rule.missed-sync-window"),
    severity: "minor",
    source: "candidate",
  },
  // cd-hoarded cites a real consequence context (a teammate's crisis HP%)
  // rather than a pure uptime fact.
  {
    type: "cd-hoarded",
    ...ruleLabel("report.mistakes.rule.cd-hoarded"),
    // average→major(2026-08-20,GH #19,用户裁定):四次测量(12.1 前
    // +25.4 / 初测两队列 +24.7、+27.1 / 正式重跑 +22.7pp)全库最强非循环
    // 信号,却被 major 档的 missed-purge 压在折叠区。
    severity: "major",
    source: "candidate",
  },
] as const;

/** Types candidateFindings produces that are deliberately NOT mistakes (a death
 * is an outcome, not a mistake; death-setup is narrative-chain evidence that
 * goes into the AI pipeline but not the mistake list; juked-kick goes through
 * kickAudit).
 * The four 2026-07-24 teamwork types: missed-cleanse/missed-purge are supplied
 * directly by dispelSummary (the missed-cleanse / missed-purge rows of
 * DispelDashboard; the candidate version would double count).
 *
 * kick-eaten is "a thing that happened TO you" — coachable (fake-casting is a
 * real, discriminative skill: +6.8~+10.9pp win/loss gap in the right
 * direction), but not an assertion of a mistake. 2026-08-19 user ruling
 * (GH #14): this "coachable non-mistake" positioning is the DELIBERATE
 * product stance, not an inconsistency — the LLM coaches it, the mistake
 * list does not show it, and both are correct.
 *
 * cc-locked was retired from the candidate menu entirely (GH #14, v28:
 * opportunity-normalized breakout conversion is REVERSE — winners sit
 * through CC with the trinket in hand MORE than losers — so neither of its
 * coaching claims held). Its entry here stays so cached rounds analysed
 * before the retirement still derive cleanly (same reason juked-kick's entry
 * survives its own retirement above).
 *
 * wasted-trinket followed the same day (GH #14 B-group re-measurement, v29:
 * 94.5% of emitted events were the healer breaking CC on THEMSELVES — the
 * healerInCCAt-always-false blind spot made "trinketing at high team HP"
 * itself the accusation — and the waste-share of presses ran REVERSE, 12.0%
 * win vs 10.4% loss). Entry kept for cached rounds, same as the two above.
 *
 * ⚠ DERIVED, NOT EDITED HERE (GH #76, user ruling 2026-09-12). This set used
 * to be a hand list that conflated two reasons for "no card": retired
 * (cc-locked, wasted-trinket, …) and menu-only by design (kick-eaten,
 * md-cyclone-window, death*, missed-cleanse — the LLM coaches them, the card
 * list does not). Five of its members are the corpus's most-fired types
 * (kick-eaten 44 %, death 43 %, death-setup 31 %, missed-cleanse 16 %,
 * md-cyclone-window 2 %, 400 library rounds 2026-09-06), and the coach-corpus
 * tooling once read it as a retirement list (GH #74). md-cyclone-window was
 * paused on 2027-01-01 (user ruling 37); it stays in this set as retired.
 *
 * Now the two meanings are two exports of
 * `packages/analysis/src/data/candidateTypeRegistry.ts`:
 *   `MENU_ONLY_TYPES` — surface "menu-only": in the prompt, never a card;
 *   `RETIRED_TYPES`   — status retired | deleted: off entirely.
 * This set is their union MINUS `CARD_TYPES` (a flag-retired card type keeps
 * its MISTAKE_RULES row so an A/B flag flip renders without a code change;
 * none exists since 2026-11-18), which is exactly the hand list it
 * replaced, member for member (pinned in report.mistakes.test). Its only
 * consumer is that inventory test; the renderer never reads it. */
export const IGNORED_CANDIDATE_TYPES: ReadonlySet<string> = new Set(
  [...MENU_ONLY_TYPES, ...RETIRED_TYPES].filter((t) => !CARD_TYPES.has(t)),
);

export interface Mistake {
  tS: number;
  /** who the row is headed with — the first of `mistakeActors` */
  unitName: string;
  /** every unit the row is headed with, when that is more than one
   * (read through `mistakeActors`) */
  actors?: string[];
  type: string;
  label: string;
  severity: MistakeSeverity;
  detail: string;
  /** ▶ Units the replay camera should focus on when jumping. */
  seekNames: string[];
  /**
   * 这条是不是关于**你自己**的。失误卡默认只展开 owner 的,队友的整块折叠 ——
   * 2026-08-17 实测:UI 每回合中位 28 条,其中近 30% 是 DPS 专属类型
   * (off-target-in-window / unconverted-burst),owner 视角下一条都不会出,
   * 全部来自 mistakes.ts 对每个友方各跑一遍候选提取;position-mistake 更是被
   * 放大 8.2×。收敛到 owner 视角后每回合 9.9 条。
   *
   * 归属判定走共享谓词 `resolveRecorder`(docs/predicate-index.md 已登记),
   * 不另起一套「谁是本场主角」的判断。哪一行算谁的由 `mistakeAttribution`
   * 一处定;卡片计数、「你本人未检出失误」、KPI、导出都读它的结果。
   */
  isOwner: boolean;
  /**
   * Whether tS is a real time anchor (rather than the sentinel of a
   * "whole-round observation"). The only fake anchor today is cd-waste
   * (`candidateFindings.ts`: `t: 0, // whole-round observation, not
   * time-specific`) — it has no `facts.t`. StructuredAnalysisPanel's
   * splitFindings distinguishes "whole round" from "has a moment" with the same
   * predicate (`facts.t !== undefined`); this mirrors that judgement rather
   * than starting a second one. The kick/dispel sources are always real moments
   * (a missed interrupt or dispel happens at a specific instant), hence always
   * true.
   *
   * Consumers (e.g. the sliding-window dedup of uncovered highlights, BACKLOG
   * #13) filter the anchor set on this — whole-round observations have no
   * specific moment and must not be treated as "covering a time span", or the
   * opening window gets falsely marked covered (cd-waste's t=0 falls exactly
   * inside the tolerance of the sliding window's first window).
   */
  timed: boolean;
  /**
   * The language-neutral inputs `label` and `detail` were written from, so a
   * list derived (and cached, possibly off the main thread) in zh can be
   * re-worded in another UI language without running the engine again
   * (`localizeMistakes`). Absent on hand-built rows, which keep their text.
   */
  text?: MistakeText;
  /** Action-stack rehearsal, on a row that is no candidate's: the same as
   * `CandidateEvent`'s. Never shown. */
  accused?: CandidateEvent["accused"];
  readiness?: CandidateEvent["readiness"];
}

/** What a mistake row's label and detail say, before wording. */
export type MistakeText =
  | {
      kind: "candidate";
      facts: Record<string, string | undefined>;
      /** the facts that are phrases, structured (`CandidateEvent.factParts`,
       * GH #229) — absent on a round cached before they existed */
      parts?: FactParts;
      /** `CandidateEvent.provenNotPressed` — absent (a teammate, someone
       * else's log, a cached round): only "no successful cast" is said */
      provenNotPressed?: true;
      /** the friendly this row was derived for, when that is not the page
       * owner: the sentence names them where it would say "you". Absent = the
       * page owner's row (or one cached before the field existed) */
      derivedFor?: string;
    }
  | {
      kind: "kick";
      /** analysis `missedKickKind`: a kick the log refused (immune /
       * reflected) is worded as the miss row says, a plain miss by its rule. */
      kickKind: MissedKickKind;
      kickSpell: string;
      castSpell: string;
    }
  | { kind: "purge"; spell: string; enemy: string; durationS: number };

const RULE_BY_TYPE = new Map(MISTAKE_RULES.map((r) => [r.type, r]));

/** Display-only facts of a cd-hoarded row that carries the analysis'
 * save-allocation evidence (`saveAllocationDecisions`): written here from
 * that evidence, never by the engine, and read only by this file's label and
 * sentence. `SAVE_ALLOCATION_FACT` is the marker; the rest are the readings. */
export const SAVE_ALLOCATION_FACT = "allocation";
function saveAllocationFacts(
  c: CandidateEvent,
): Record<string, string> | undefined {
  const e = c.decisionEvidence?.find((x) => x.kind === "saveAllocation");
  // the teammate was dead at the press: no choice between the two to title
  if (
    !e ||
    e.kind !== "saveAllocation" ||
    e.crisisDiedBeforeS !== undefined ||
    // …or died in the press's own millisecond, the order not shown
    e.crisisDiedAtPressS !== undefined
  )
    return undefined;
  const pct = (v: number | undefined) => (v === undefined ? undefined : String(v));
  return Object.fromEntries(
    Object.entries({
      [SAVE_ALLOCATION_FACT]: "self",
      // the row can list other casts too: the sentence names its own
      allocationSpell: getEnglishSpellName(e.spellId),
      allocationOwnPct: pct(e.presserHp.atPress),
      allocationCrisisLowPct: pct(e.crisisHp.before?.pct),
      allocationCrisisAfterPct: pct(e.crisisHp.after?.pct),
      allocationCrisisDied: e.crisisHp.diedS !== undefined ? "yes" : undefined,
    }).filter((kv): kv is [string, string] => kv[1] !== undefined),
  );
}

/** A row's label in `lang`: a refused kick says what the miss row says
 * (`kickKindLabel`, the wording `missedKickLabel` prints), everything else
 * its rule's label. */
function mistakeLabel(
  rule: MistakeRule,
  text: MistakeText,
  lang: Language,
): string {
  if (text.kind === "kick" && text.kickKind !== "missed")
    return kickKindLabel(text.kickKind, lang);
  // user ruling 2026-12-27 (advice repair, question 9, C): a save that went
  // to the presser while a teammate was in crisis is a question of whom it
  // should have gone to, not a cooldown held
  if (
    rule.type === "cd-hoarded" &&
    text.kind === "candidate" &&
    text.facts[SAVE_ALLOCATION_FACT] !== undefined
  )
    return translate(lang, "report.mistakes.rule.cd-hoarded.allocation");
  return translate(lang, rule.labelKey);
}

/** Whose mistake a row is: the units it is headed with (at least one, the
 * first is `Mistake.unitName`) and whether it goes in the recorder's own part
 * of the card. */
export interface MistakeAttribution {
  actors: [string, ...string[]];
  isOwner: boolean;
  /** the recorder's own row already says it: the page leaves this one out */
  duplicate?: true;
}

/** A friendly as the attribution tells them apart: by GUID. Two players of
 * one team can carry the same stored name. */
type Friend = { id: string; name: string };

/** Who a candidate's id names — the player it was made for (`type:GUID:…`),
 * or the caster of a questionable external. */
const idHolder = (
  c: Pick<CandidateEvent, "id">,
  friends: readonly Friend[],
): Friend | undefined => {
  const guid = c.id.split(":")[1];
  return friends.find((f) => f.id === guid);
};

/** One enemy cast, as the two kick-priority rows name it: when it started,
 * who cast it, what it was. */
const castKey = (c: CandidateEvent): string =>
  `${c.t}|${c.unitNames[0] ?? ""}|${c.spellId ?? c.spell ?? ""}`;

/**
 * The one place that decides it, for every source of rows (user rulings
 * 2026-12-31, nos. 19 and 20). A candidate's `unitNames` is the unit the
 * EVENT is about, which for five types is not who should have acted:
 *  - a kick not pressed, a dispel (made or left): the player the row was
 *    derived for. They named the enemy healer or the dispelled unit, so the
 *    recorder's own rows sat folded away with the teammates', and a
 *    teammate's dispel off the recorder read as the recorder's;
 *  - "a teammate could have kicked": the teammates who could. Never the
 *    recorder's row: it exists because its player could not kick. When the
 *    only one who could is the recorder and their own part has the "not
 *    kicked" row of that cast, it is that row said twice (`duplicate`);
 *  - a lock nobody bursted into keeps the locked healer, and is the
 *    recorder's only when one of the ready cooldowns is theirs.
 */
export function mistakeAttribution(
  row:
    | {
        source: "candidate";
        id: string;
        type: CandidateEvent["type"];
        unitNames: readonly string[];
        facts: Readonly<Record<string, string | undefined>>;
        parts?: FactParts;
        /** the friendly the row was derived for */
        derivedFor: Friend;
        /** the recorder has a kick-priority-missed row of the same cast */
        ownerMissedSameCast?: boolean;
      }
    | { source: "kick"; kicker: Friend }
    | { source: "dispel"; enemy: string },
  /** our side, the recorder among them */
  friends: readonly Friend[],
  /** `resolveRecorder`'s GUID; undefined = the log does not say who recorded
   * it, and no row is theirs */
  recorderId: string | undefined,
): MistakeAttribution {
  const of = (who: Friend): MistakeAttribution => ({
    actors: [who.name],
    isOwner: recorderId !== undefined && who.id === recorderId,
  });
  if (row.source === "kick") return of(row.kicker);
  // 漏剥离是整队责任、不归属某个友方 —— 归到 owner 侧,否则它会掉进
  // 「队友」折叠区里消失(行首是敌人名,不是任何友方)。
  if (row.source === "dispel")
    return { actors: [row.enemy], isOwner: recorderId !== undefined };
  const subject = row.unitNames[0] ?? row.derivedFor.name;
  /** a name a fact gives for somebody other than the row's own player */
  const isRecorder = (name: string | null | undefined): boolean => {
    const named = friends.filter(
      (f) => f.name === name && f.id !== row.derivedFor.id,
    );
    return named.length === 1 && named[0]!.id === recorderId;
  };
  switch (row.type) {
    case "kick-priority-missed":
    case "backlash-dispel":
    case "backlash-dispel-window":
      return of(row.derivedFor);
    case "kick-priority-team": {
      const part = row.parts?.teammates;
      const [first, ...rest] =
        part?.kind === "teammates" ? part.params.items.map((i) => i.name) : [];
      return {
        actors: [first ?? subject, ...rest],
        isOwner: false,
        ...(row.ownerMissedSameCast && isRecorder(first) && !rest.length
          ? { duplicate: true as const }
          : {}),
      };
    }
    case "missed-sync-window":
      return {
        actors: [subject],
        isOwner: (row.facts.readyCds ?? "").split("、").some((entry) => {
          const e = parseSyncReadyCdEntry(entry);
          return e.yours ? of(row.derivedFor).isOwner : isRecorder(e.holder);
        }),
      };
    default: {
      const holder = idHolder(row, friends);
      return {
        actors: [subject],
        isOwner: holder !== undefined && of(holder).isOwner,
      };
    }
  }
}

/** The names a row is headed with, in order. */
export const mistakeActors = (
  mk: Pick<Mistake, "unitName" | "actors">,
): readonly string[] => mk.actors ?? [mk.unitName];

/** An attribution as the row's fields. */
const attributed = ({ actors, isOwner }: MistakeAttribution) => ({
  unitName: actors[0],
  ...(actors.length > 1 ? { actors } : {}),
  isOwner,
});

/** A row's detail sentence in `lang`. */
function mistakeDetail(
  type: string,
  text: MistakeText,
  lang: Language,
): string {
  switch (text.kind) {
    case "candidate":
      return candidateDetail(
        {
          type,
          facts: text.facts,
          parts: text.parts,
          provenNotPressed: text.provenNotPressed,
          derivedFor: text.derivedFor,
        },
        lang,
      );
    case "kick":
      return text.kickKind !== "missed"
        ? translate(lang, "report.mistakes.kickRefused", {
            kick: text.kickSpell,
            castSpell: text.castSpell,
          })
        : translate(lang, "report.mistakes.kickMissed", {
            kick: text.kickSpell,
          });
    case "purge":
      return translate(lang, "report.mistakes.purgeMissed", {
        spell: text.spell,
        enemy: text.enemy,
        s: Math.round(text.durationS),
      });
  }
}

/** kick-priority: "N 次施法合计" beside the kill target's heal amount — only
 *  when that amount is not zero (a heal that went to another unit sums in
 *  `healedWhom`, which this card does not print). */
const healCastsNote = (
  f: Record<string, string | undefined>,
  lang: Language,
): string =>
  f.healCasts && f.healK !== "0"
    ? translate(lang, "report.mistakes.healCasts", { n: f.healCasts })
    : "";

/**
 * missed-sync-window's `readyCds` for the card. The row states whose each
 * cooldown is in the prompt's words — `The Hunt (Name-Realm's)`,
 * `Touch of the Magi (yours)` (`syncReadyCdEntry`) — and the card is a
 * sentence in the UI language: each entry is read back with the producer's
 * own `parseSyncReadyCdEntry` and the holder said in the card's language. The
 * spell and the unit name stay as the row has them, like every other name on
 * these cards; an entry that states no holder is the bare name.
 *
 * `(yours)` is the player the row was derived for. On a teammate's row
 * (`derivedFor`) that is not the reader: the entry names the teammate, and the
 * row's holders are all said by the page's short name.
 */
export function syncReadyCdsText(
  readyCds: string | undefined,
  lang: Language = "zh",
  derivedFor?: string,
): string {
  if (!readyCds) return "";
  return (
    readyCds
      // the producer's entry separator: data, written whatever the UI language
      .split("、")
      .map((entry) => {
        const e = parseSyncReadyCdEntry(entry);
        if (e.yours && derivedFor === undefined)
          return translate(lang, "report.mistakes.syncYours", {
            spell: e.spell,
          });
        const holder = e.yours ? derivedFor : e.holder;
        return holder
          ? translate(lang, "report.mistakes.syncHolder", {
              spell: e.spell,
              holder:
                derivedFor === undefined ? holder : shortUnitName(holder),
            })
          : e.spell;
      })
      .join(translate(lang, "report.mistakes.listSep"))
  );
}

/**
 * A candidate's card sentence in `lang`. The sentence frame is translated;
 * spell and unit names are embedded as they are (spec §6.14); a fact that is
 * one of the analysis layer's phrases (`refTop`, `ownerWhy`, `teammates`,
 * `othersFeasible`, the backlash trends, `extras`, `leadCd`, a shared-cooldown
 * `spell`, `readyCds`) is worded from its part (`phraseText`, GH #229) — the
 * English fact when the round carries no part.
 */
export function candidateDetail(
  c: {
    type: CandidateEvent["type"];
    facts: Readonly<Record<string, string | undefined>>;
    parts?: FactParts;
    provenNotPressed?: true;
    derivedFor?: string;
  },
  lang: Language = "zh",
): string {
  const proven = c.provenNotPressed === true;
  if (!c.parts)
    return candidateSentence(c.type, c.facts, lang, proven, c.derivedFor);
  // the phrase facts in `lang`; every other fact as it is
  const worded = Object.keys(c.parts).map(
    (k) => [k, factText(c.facts, c.parts, k, lang)] as const,
  );
  const sentence = candidateSentence(
    c.type,
    { ...c.facts, ...Object.fromEntries(worded) },
    lang,
    proven,
    c.derivedFor,
  );
  if (lang !== "zh") return sentence;
  // A zh phrase that closes on its own note — `Mindgames(未见按键)`,
  // `A / B(共用冷却)` — runs straight into the Chinese after it, as the
  // approved renders read (T355 inventory); the frame's space after a name
  // stays everywhere else.
  return worded.reduce(
    (out, [, v]) =>
      v && ZH_NOTE_END.test(v) ? out.replace(zhTightAfter(v), "$1") : out,
    sentence,
  );
}

/** A worded value closing on a zh note (`(未见按键)`, `(共用冷却)`): only
 * those sit tight against the next word; a name's own parentheses
 * (`Fatebound Coin (Tails)`) keep the frame's space (codex T383-1 #6). */
const ZH_NOTE_END = /\([^()]*\p{Script=Han}[^()]*\)$/u;

/** `v` followed by a space and a CJK character, the space captured out. */
const zhTightAfter = (v: string): RegExp =>
  new RegExp(
    `(${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}) (?=\\p{Script=Han})`,
    "gu",
  );

function candidateSentence(
  type: CandidateEvent["type"],
  f: Readonly<Record<string, string | undefined>>,
  lang: Language,
  provenNotPressed: boolean,
  derivedFor: string | undefined,
): string {
  const t = (key: MessageKey, params?: Record<string, string | number>) =>
    translate(lang, key, params);
  // "you" on this page is the recorder: a teammate's row says their name
  const mate =
    derivedFor === undefined ? undefined : shortUnitName(derivedFor);
  const who =
    mate === undefined
      ? t("report.mistakes.whoYou")
      : t("report.mistakes.whoMate", { name: mate });
  switch (type) {
    case "burst-into-mitigation":
      return t("report.mistakes.burstIntoMitigation", {
        spell: f.spell ?? "",
        target: f.target ?? "",
        mitSpell: f.mitSpell ?? "",
        mit: f.mitDefers
          ? t("report.mistakes.mitDefers", {
              amount: f.mitDefers.replace(/^defers /, ""),
            })
          : t("report.mistakes.mitPct", { pct: f.mitPct ?? "?" }),
        betterTarget: f.betterTarget ?? "",
      });
    case "cd-waste":
      return t(
        provenNotPressed
          ? "report.mistakes.cdWaste"
          : f.attempted
            ? "report.mistakes.cdWasteRefused"
            : "report.mistakes.cdWasteUnseen",
        { spell: f.spell ?? "" },
      );
    case "crisis-no-response": {
      // spec §1c: Solo Shuffle's reference counts ANY friendly death within
      // 15 s; everything else counts the owner's own death within 10 s —
      // same fact, two wordings. Branch on facts.refOutcomeKey (the enum),
      // the SAME field the gate (checkBehaviorPriorConsistency) cross-checks
      // against lookupBehaviorPrior — facts.refOutcome is prose now (a human
      // phrase, single-sourced from data/behaviorPrior.ts's outcomePhrase)
      // and must never be branched on. Fall back to facts.refOutcome for a
      // cached round produced before refOutcomeKey existed (pre-PROMPT_VERSION
      // 40), where refOutcome was still the bare enum token.
      const outcomeKey = f.refOutcomeKey ?? f.refOutcome;
      const outcome = t(
        outcomeKey === "teamDeath15s"
          ? "report.mistakes.crisisOutcomeTeam"
          : "report.mistakes.crisisOutcomeOwn",
        { noResp: f.refDeathNoResp ?? "?", resp: f.refDeathResp ?? "?" },
      );
      return t("report.mistakes.crisisNoResponse", {
        hpPct: f.hpPct ?? "?",
        outcome,
        refTop: f.refTop ?? "",
      });
    }
    case "external-unused":
      return (
        t("report.mistakes.externalUnused", {
          victim: f.victim ?? "",
          external: f.external ?? "",
        }) +
        (f.freeGapS
          ? t("report.mistakes.saveGap", { seconds: f.freeGapS })
          : "") +
        (f.rangeEvidence
          ? t("report.mistakes.saveRange", { evidence: f.rangeEvidence })
          : "")
      );
    case "questionable-external":
      return (
        t("report.mistakes.questionableExternal", {
          spell: f.spell ?? "",
          target: f.target ?? "",
          targetHp: f.targetHp ?? "?",
          gap: f.nearestBurstGapS ?? "?",
        }) +
        (f.redirectedHits
          ? t("report.mistakes.saveRedirected", { count: f.redirectedHits })
          : "")
      );
    case "slow-defensive-response":
      // 2026-09-01 decision-point rewrite (GH #60 phase 2): the facts moved
      // from enemyCds/reacted/delayS/damageK/dmgRatio to
      // leadCd/extras/pressured/pressuredHpPct/diedInWindow — the criterion
      // went from "the owner reacted slowly" to "nobody on the team answered
      // the pressured unit within 8 s".
      return t("report.mistakes.slowDefensiveResponse", {
        leadCd: f.leadCd ?? "",
        extras: f.extras
          ? t("report.mistakes.extras", { extras: f.extras })
          : "",
        pressured: f.pressured ?? "",
        hpPct: f.pressuredHpPct ?? "?",
        died: f.diedInWindow === "yes" ? t("report.mistakes.diedInWindow") : "",
      });
    case "missed-sync-window":
      return (
        t(
          provenNotPressed
            ? "report.mistakes.missedSyncWindow"
            : "report.mistakes.missedSyncWindowUnseen",
          {
            healer: f.healer ?? "",
            cc: f.cc ?? "",
            durationS: f.durationS ?? "?",
            readyCds: syncReadyCdsText(f.readyCds, lang, derivedFor),
          },
        ) +
        (f.refusedInLock
          ? t("report.mistakes.syncRefused", {
              // a press in a later lock of `alsoHeldAt` is not one in the
              // lock this card is about
              presses: refusedInLockPresses(f.refusedInLock)
                .map(({ lockS, presses }) => {
                  const list = presses.join(t("report.mistakes.listSep"));
                  return String(lockS) === f.t
                    ? list
                    : t("report.mistakes.syncRefusedLater", {
                        at: fmtTime(lockS),
                        presses: list,
                      });
                })
                .join(t("report.mistakes.clauseSep")),
            })
          : "")
      );
    case "cd-hoarded": {
      const parts = [
        t("report.mistakes.cdHoarded", {
          crisisUnit: f.crisisUnit ?? "",
          t: f.t ?? "?",
          hpPct: f.crisisHpPct ?? "?",
          own:
            f.own !== "yes"
              ? ""
              : t(
                  mate === undefined
                    ? "report.mistakes.ownSelf"
                    : "report.mistakes.ownSelfMate",
                ),
          readyCds: f.readyCds ?? "",
          seconds: f.windowS ?? CD_HOARD_RESPONSE_S,
        }),
      ];
      if (f.attempted) {
        parts.push(
          t("report.mistakes.saveRejected", { when: f.attemptedAt ?? "" }),
        );
        if (f.freeAfterAttemptS)
          parts.push(
            t("report.mistakes.saveRetry", { seconds: f.freeAfterAttemptS }),
          );
      } else if (f.ownerFreeS) {
        parts.push(t("report.mistakes.saveFree", { seconds: f.ownerFreeS }));
      }
      if (f.rangeEvidence)
        parts.push(
          t("report.mistakes.saveRange", { evidence: f.rangeEvidence }),
        );
      if (f.crisisUnitSaved)
        parts.push(
          t("report.mistakes.saveSelf", { action: f.crisisUnitSaved }),
        );
      if (f.teamAnswered)
        parts.push(t("report.mistakes.saveTeam", { action: f.teamAnswered }));
      if (f.spentElsewhere)
        parts.push(
          t("report.mistakes.saveOther", { action: f.spentElsewhere }),
        );
      if (f.pressedLate)
        parts.push(t("report.mistakes.saveLate", { action: f.pressedLate }));
      if (f[SAVE_ALLOCATION_FACT] !== undefined)
        parts.push(
          t("report.mistakes.saveAllocation", {
            spell: f.allocationSpell ?? "",
            crisisUnit: f.crisisUnit ?? "",
            ownPct: f.allocationOwnPct ?? "?",
            lowPct: f.allocationCrisisLowPct ?? "?",
            afterPct: f.allocationCrisisAfterPct ?? "?",
            died:
              f.allocationCrisisDied === "yes"
                ? t("report.mistakes.diedInWindow")
                : "",
          }),
        );
      return parts.join("");
    }
    case "backlash-dispel":
      return t("report.mistakes.backlashDispel", {
        t: f.t ?? "?",
        targetHpPct: f.targetHpPct ?? "?",
        target: f.target ?? "",
        debuff: f.debuff ?? "",
        stacks: f.stacks && f.stacks !== "1" ? `×${f.stacks}` : "",
        backlash: f.backlash ?? "",
        selfDmgTrend: f.selfDmgTrend ?? "?",
        healTrend: f.healTrend ?? "?",
        cdCc: f.cdCcSpell
          ? t("report.mistakes.backlashCdCc", {
              target: f.cdCcTarget ?? "",
              durationS: f.cdCcDurationS ?? "?",
              spell: f.cdCcSpell,
            })
          : "",
      });
    case "kick-priority-missed":
      return t("report.mistakes.kickPriorityMissed", {
        t: f.t ?? "?",
        healer: f.healer ?? "",
        castS: f.castS ?? "?",
        heal: f.heal ?? "",
        targetHpPct: f.targetHpPct ?? "?",
        target: f.target ?? "",
        healK: f.healK ?? "?",
        healCasts: healCastsNote(f, lang),
        kick:
          mate === undefined
            ? t("report.mistakes.kickYours", { kick: f.kick ?? "" })
            : t("report.mistakes.kickMates", { name: mate, kick: f.kick ?? "" }),
        // A melee kick is let through on "could run into range during the
        // cast", not on standing in range (triage kick-priority F-P3); a
        // pet's kick (Spell Lock) has the pet's distance (T26 codex B10 #4).
        reach: f.kicker
          ? t("report.mistakes.reachPet", {
              kicker: f.kicker,
              yd: f.kickerYd ?? "?",
            })
          : f.reachYd
            ? t("report.mistakes.reachMelee", {
                yd: f.distanceYd ?? "?",
                range: f.kickRangeYd ?? "?",
              })
            : t("report.mistakes.reachInRange", { yd: f.distanceYd ?? "?" }),
        others:
          f.othersFeasible && f.othersFeasible !== "none"
            ? t("report.mistakes.othersFeasible", { others: f.othersFeasible })
            : "",
      });
    case "kick-priority-team":
      return t("report.mistakes.kickPriorityTeam", {
        t: f.t ?? "?",
        healer: f.healer ?? "",
        castS: f.castS ?? "?",
        heal: f.heal ?? "",
        targetHpPct: f.targetHpPct ?? "?",
        target: f.target ?? "",
        healK: f.healK ?? "?",
        healCasts: healCastsNote(f, lang),
        who,
        ownerWhy: f.ownerWhy ?? "",
        teammates: f.teammates ?? "",
      });
    case "backlash-dispel-window":
      return f.reason === "immune"
        ? t("report.mistakes.backlashWindowImmune", {
            t: f.t ?? "?",
            target: f.target ?? "",
            targetHpPct: f.targetHpPct ?? "?",
            debuff: f.debuff ?? "",
            who,
            immuneBuff: f.immuneBuff ?? "",
          })
        : t("report.mistakes.backlashWindowWorth", {
            t: f.t ?? "?",
            target: f.target ?? "",
            targetHpPct: f.targetHpPct ?? "?",
            dots: f.dots ?? "?",
            debuff: f.debuff ?? "",
            k: f.casterDmgAfterK ?? "?",
          });
    default:
      return "";
  }
}

/**
 * Anchor extraction for the uncovered-highlights sliding-window dedup (BACKLOG
 * #13): take only rows with `timed=true`.
 * The tS of a "whole-round observation" (e.g. cd-waste) is a sentinel, not a
 * real time anchor — used as an anchor it falsely marks whichever sliding
 * window it happens to fall into within tolerance as "covered" (review-round
 * fix: the caller previously folded all of
 * `deriveMistakes(source).map(mk => mk.tS)` into the anchors, unfiltered).
 * Exported as its own small function so the consumer (MatchReport) and the
 * tests both import it, instead of each writing the same
 * `.filter((mk) => mk.timed)`.
 */
export function timedAnchorsFromMistakes(
  mistakes: readonly Mistake[],
): number[] {
  return mistakes.filter((mk) => mk.timed).map((mk) => mk.tS);
}

/** The whole computation, uncached — also what the off-thread derive worker
 * runs (offThreadDerive.ts), so the page and the worker share one body. */
export function deriveMistakesUncached(
  source: ReportSource,
  range?: TimeRange | null,
  lang: Language = "zh",
  rawStreams: RawStreams | null | undefined = getRawStreamsSync(source),
): Mistake[] {
  try {
    const { combat: legacy, rawStreams: raw } = prepareAnalysedRound(
      toLegacySafe(source),
      rawStreams?.available ? rawStreams : undefined,
    );
    const endS = analysedEndSeconds(source);
    const players = Object.values(legacy.units).filter((u) => u.info);
    const friends = players.filter(
      (u) => u.reaction === CombatUnitReaction.Friendly,
    );
    const enemies = players.filter(
      (u) => u.reaction === CombatUnitReaction.Hostile,
    );
    if (friends.length === 0 || enemies.length === 0) return [];
    // 共享谓词(docs/predicate-index.md 已登记),不另起一套主角判断。
    // By GUID from here on; undefined when the log does not say.
    const recorderId = resolveRecorder(legacy)?.id;
    const out: Mistake[] = [];
    const seen = new Set<string>();

    // candidate source: run once per friendly as the owner; dedup by candidate
    // id. A missed-sync-window row has one id whoever it was derived for, and
    // only the page owner's version says "yours" of the owner's cooldowns and
    // carries their refused presses, so that version stands in for the others.
    // Every other row was derived with a teammate as "you" (`derivedFor`).
    const owner = friends.find((p) => p.id === recorderId);
    const ownerRows = new Map(
      owner
        ? reportCandidates(source, owner.id, rawStreams).map((c) => [c.id, c])
        : [],
    );
    const ownerMissedCasts = new Set(
      [...ownerRows.values()]
        .filter((c) => c.type === "kick-priority-missed")
        .map(castKey),
    );
    for (const p of friends) {
      for (const row of reportCandidates(source, p.id, rawStreams)) {
        const c = ownerRows.get(row.id) ?? row;
        const rule = RULE_BY_TYPE.get(c.type);
        if (!rule || rule.source !== "candidate") continue;
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        const whose = mistakeAttribution(
          {
            source: "candidate",
            id: c.id,
            type: c.type,
            unitNames: c.unitNames,
            facts: c.facts,
            parts: c.factParts,
            derivedFor: owner && ownerRows.has(row.id) ? owner : p,
            ownerMissedSameCast: ownerMissedCasts.has(castKey(c)),
          },
          friends,
          recorderId,
        );
        if (whose.duplicate) continue;
        const text: MistakeText = {
          kind: "candidate",
          facts: {
            ...(c.facts as Record<string, string | undefined>),
            ...saveAllocationFacts(c),
          },
          ...(c.factParts ? { parts: c.factParts } : {}),
          ...(c.provenNotPressed ? { provenNotPressed: true as const } : {}),
          ...(ownerRows.has(row.id) ? {} : { derivedFor: p.name }),
        };
        out.push({
          tS: c.t,
          ...attributed(whose),
          type: c.type,
          label: mistakeLabel(rule, text, lang),
          severity: rule.severity,
          detail: mistakeDetail(c.type, text, lang),
          seekNames: c.unitNames.slice(0, 1),
          timed: isTimedCandidate(c),
          text,
        });
      }
    }

    // kick source: all friendlies (the candidate version only covers DPS owners)
    for (const p of friends) {
      for (const k of analyzeKickAudit(p, enemies, legacy, raw)) {
        // juked 分支已随 GH #15 退役(2026-08-19)—— 旧写法在这里
        // RULE_BY_TYPE.get("juked-kick")! 非空断言,规则删除后 undefined
        // 会把整个 deriveMistakes 在外层 try 里炸掉(连别的来源一起消失),
        // 退役时差点复现这个事故,故收窄成只取 missed 一种。
        if (k.result !== "missed") continue;
        // pipeline T279: a kick refused IMMUNE at a bar with no end row
        // read `juked` until then and was never listed; it stays out
        if (k.unfinishedCastSpellName) continue;
        const rule = RULE_BY_TYPE.get("missed-kick")!;
        // A12 (user ruling 2026-11-17): a kick the log refused at a live
        // cast stays listed, and is not called missed — the card says what
        // the miss row says (`kickKindLabel` — `missedKickLabel`'s wording,
        // the one the ledger chip and the kick dashboard print too)
        const text: MistakeText = {
          kind: "kick",
          kickKind: missedKickKind(k),
          kickSpell: k.kickSpellName,
          castSpell: k.refusedAtCastSpellName ?? "",
        };
        out.push({
          tS: k.atSeconds,
          ...attributed(
            mistakeAttribution({ source: "kick", kicker: p }, friends, recorderId),
          ),
          type: rule.type,
          label: mistakeLabel(rule, text, lang),
          severity: rule.severity,
          detail: mistakeDetail(rule.type, text, lang),
          seekNames: [p.name],
          timed: true, // an interrupt happens at a specific instant, not over the whole round
          text,
        });
      }
    }

    // dispel source: missed purges inside a kill window (same annotation
    // predicate as the prompt side), off the summary the prompt and the
    // dispel panel read (`dispelSummaryOf`: the round itself, both sides'
    // pets) — a window ends at the round's end, and a purge by our pet
    // answers one
    const dispels = dispelSummaryOf(legacy, friends, enemies);
    annotateMissedPurgesWithKillWindows(
      dispels.missedPurgeWindows,
      ...killWindowsTold(enemies, friends, legacy).ways,
    );
    for (const w of dispels.missedPurgeWindows) {
      if (!w.duringKillWindow || w.untold) continue;
      // C3 (user 2026-10-24): a window nobody could have answered is no
      // mistake — every purger locked out, none in range / line of sight,
      // or the purge on cooldown for the whole buff: the prompt's `not
      // actionable` (`missedPurgeNotActionable`, the dispel panel's notes).
      // Before: 73 of 206 cards on 31 rounds sat on such a window.
      const why = missedPurgeNotActionable(w);
      if (why.lockedOut || w.lockUntold || why.noReach || why.onCooldownThroughout) continue;
      // …nor one whose purge was down, and back nobody knows when
      if (w.purgeReadyAtSeconds === Infinity || w.cdUntold) continue;
      const charge = missedPurgeCharge(w);
      if (!charge) continue;
      const rule = RULE_BY_TYPE.get("missed-purge-kill-window")!;
      const text: MistakeText = {
        kind: "purge",
        spell: w.spellName,
        enemy: w.enemyName,
        durationS: w.durationSeconds,
      };
      out.push({
        tS: w.timeSeconds,
        ...attributed(
          mistakeAttribution(
            { source: "dispel", enemy: w.enemyName },
            friends,
            recorderId,
          ),
        ),
        type: rule.type,
        label: mistakeLabel(rule, text, lang),
        severity: rule.severity,
        detail: mistakeDetail(rule.type, text, lang),
        text,
        seekNames: [w.enemyName],
        ...charge,
        timed: true, // a missed purge happens at a specific instant, not over the whole round
      });
    }

    return out
      .filter(
        (mk) =>
          (!mk.timed || endS === undefined || mk.tS <= endS) &&
          // a whole-round observation is in no time window: with a window
          // chosen it is left out, whether or not the window starts at 0
          // (its placeholder tS of 0 used to put it in exactly those)
          (mk.timed ? tInRange(mk.tS, range) : !range),
      )
      .sort((a, b) => a.tS - b.tS);
  } catch {
    return [];
  }
}

// ─── 时刻分组(2026-08-17) ──────────────────────────────────────────────────

/**
 * 同一时刻内的失误合成一组的窗口(秒)。
 *
 * **这是展示参数,不是分析谓词** —— 它只决定「几条并成一行给人看」,不参与
 * 任何事实判断,所以证据标准与 `HP_SAMPLE_RADIUS_MS` 那类不同,不需要签字册。
 *
 * 依据(2026-08-17,200 回合 owner 视角实测,平均 11.0 条/回合):
 *   ±5s → 7.8 个时刻(压缩 28%) · **±10s → 6.1 个(44%)** · ±15s → 4.8 个(55%)
 * 取 10s:它落在压缩率曲线的拐点上,且与最常共现的类型对的语义跨度相符 ——
 * 实测最高频的共现是 `cc-locked + unsynced-burst`(51 次)、
 * `cc-locked + missed-sync-window`(45)、`cc-locked + missed-purge/cleanse`
 * (36/35),都是「你被控住的同一波」里的不同侧面,本来就该并成一件事讲。
 *
 * 历史注记:这里曾刻意**不复用** `SLOW_DEF_RESPONSE_DEDUP_SLACK_S`(同样是
 * 10)—— 那是候选层的去重松弛,是另一个事实。该常量已随 slow-defensive-response
 * 的决策点重写下线(2026-09-01,GH #60 phase 2),但结论照旧:数值相同不等于
 * 概念相同,不共享(审计记过 `POSITION_MAX_GAP_MS` 被当成 HP 半径用的教训)。
 */
export const MISTAKE_MOMENT_GAP_S = 10;

export interface MistakeMoment {
  /** 组内最早的时刻,用于排序与跳转。 */
  tS: number;
  /** 组内最高严重度 —— 一组里只要有一条重大,这一组就是重大。 */
  severity: MistakeSeverity;
  /** 组内是否有真实时间锚点(全是整场型观察时为 false)。 */
  timed: boolean;
  items: Mistake[];
}

const SEVERITY_RANK: Record<MistakeSeverity, number> = {
  major: 3,
  average: 2,
  minor: 1,
};

/**
 * 把一串失误按时刻并成组。**先合并再截断** —— 反过来会把同一件事的碎片
 * 当成不同的事截掉一半。
 *
 * 只对有时间锚点的条目分组;整场型观察(`timed: false`,如 cd-waste)各自
 * 独立成组并排在最后,因为它们没有「发生在哪一刻」可言。
 */
export function groupMistakesByMoment(
  mistakes: readonly Mistake[],
): MistakeMoment[] {
  const timed = mistakes.filter((m) => m.timed).sort((a, b) => a.tS - b.tS);
  const untimed = mistakes.filter((m) => !m.timed);
  const groups: MistakeMoment[] = [];
  for (const m of timed) {
    const last = groups[groups.length - 1];
    if (
      last &&
      m.tS - last.items[last.items.length - 1]!.tS <= MISTAKE_MOMENT_GAP_S
    ) {
      last.items.push(m);
      if (SEVERITY_RANK[m.severity] > SEVERITY_RANK[last.severity]) {
        last.severity = m.severity;
      }
    } else {
      groups.push({ tS: m.tS, severity: m.severity, timed: true, items: [m] });
    }
  }
  for (const m of untimed) {
    groups.push({ tS: m.tS, severity: m.severity, timed: false, items: [m] });
  }
  return groups;
}

/**
 * 实测判别力(输−赢 触发率差,pp),同档内的排序键(GH #19,2026-08-20)。
 *
 * **来源**:`docs/coaching-grounding-audit.md` §C 正式重跑 —— 2026-08-20,
 * 459 场 / 2114 回合,外部 2100+ 队列,`packages/eval/scripts/discriminationScan.ts`;
 * 死亡锚定族(external-unused / death-unused-defensive)取同节「循环性质」行。
 * 没量过、或量出来是发生率伪影(slow-defensive-response 的 −4.1 已证实为
 * 分母伪影,转化率 +15.3pp 才是有效口径;unsynced-burst / attempt-into-trinket
 * 发生率 ≈0 但机会归一化有效)的类型**不登记** —— 缺席 = 0,退回按时间。
 * 不同口径的数字不能混进同一个排序键,宁可留空。
 *
 * **它只能证伪不能证实**(§C 自己的限制):所以它只在 severity 同档内打破平局,
 * 不做主序。表里的 key 必须是 MISTAKE_RULES 的 type(`missed-purge-kill-window`
 * 用候选 `missed-purge` 的数字 —— 击杀窗子集从未单独量过,这里取的是全集口径,
 * 已知偏差)。重跑 §C 后同步更新,测试钉住 key 都在规则表里。
 */
export const MISTAKE_DISCRIMINATION_PP: Readonly<Record<string, number>> = {
  "cd-hoarded": 22.7,
  "external-unused": 14.6,
  "cc-avoidable": 7.7,
  // death-unused-defensive (3.8) removed 2026-08-29 with its rule (GH #58 retirement) —
  // the discrimination table may only list types that still have a MISTAKE_RULES entry.
  "missed-purge-kill-window": 2.6,
};

function momentDiscrimination(m: MistakeMoment): number {
  let best = 0;
  for (const it of m.items) {
    const pp = MISTAKE_DISCRIMINATION_PP[it.type] ?? 0;
    if (pp > best) best = pp;
  }
  return best;
}

/**
 * 失误卡的展示顺序:严重度 → 同档内实测判别力 → 时间。纯函数,不改入参。
 * 之前卡片里是 `severity → 时间`,手工 severity 把判别力最差的类型排到
 * 第一屏(GH #19);现在 severity 仍是主序(它承载「死亡锚定」这类结构性
 * 判断),判别力只负责同档内谁先露面。
 */
export function rankMistakeMoments(
  moments: readonly MistakeMoment[],
): MistakeMoment[] {
  return [...moments].sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      momentDiscrimination(b) - momentDiscrimination(a) ||
      a.tS - b.tS,
  );
}

/** owner 的 / 队友的 —— 卡片默认只展开前者,后者整块折叠。 */
export function splitMistakesByOwner(mistakes: readonly Mistake[]): {
  own: Mistake[];
  teammates: Mistake[];
} {
  return {
    own: mistakes.filter((m) => m.isOwner),
    teammates: mistakes.filter((m) => !m.isOwner),
  };
}

/**
 * The moments a surface counts, filters and lists first, and the teammates'
 * moments it folds away. Without a recorder (`resolveRecorder`) there is no
 * "own" and no "teammates": one list of the whole side.
 */
export function mistakeMomentLists(
  mistakes: readonly Mistake[],
  recorderKnown: boolean,
): { main: MistakeMoment[]; mates: MistakeMoment[] } {
  if (!recorderKnown)
    return { main: groupMistakesByMoment(mistakes), mates: [] };
  const { own, teammates } = splitMistakesByOwner(mistakes);
  return {
    main: groupMistakesByMoment(own),
    mates: groupMistakesByMoment(teammates),
  };
}

/**
 * How many of those moments there are of each severity, worst first. The
 * header's findings chip and the card's filter both print these numbers: the
 * chip used to add minor to "average" and disagreed with the filter below it.
 */
export function countMomentsBySeverity(
  moments: readonly MistakeMoment[],
): { severity: MistakeSeverity; n: number }[] {
  return (["major", "average", "minor"] as const).map((severity) => ({
    severity,
    n: moments.filter((m) => m.severity === severity).length,
  }));
}

/** deriveMistakesUncached; the whole-match call (no range) is kept per source object
 * across mounts (see sourceMemo.ts). */
export function deriveMistakes(
  source: ReportSource,
  range?: TimeRange | null,
  lang: Language = "zh",
  rawStreams: RawStreams | null | undefined = getRawStreamsSync(source),
): ReturnType<typeof deriveMistakesUncached> {
  if (range != null)
    return deriveMistakesUncached(source, range, lang, rawStreams);
  if (rawStreams?.available) {
    const warm = sourceMemoWith(source, "deriveMistakesRaw", [rawStreams], () =>
      deriveMistakesUncached(source, range, "zh", rawStreams),
    );
    return localizeMistakes(warm, lang);
  }
  // per object (sourceMemo), and per match across re-opens (idMemo). The
  // cached list is the zh one — the one the off-thread worker fills
  // (prepareMistakes) — and another language re-words it (localizeMistakes).
  const zh = sourceMemo(source, "deriveMistakes", () =>
    idMemo(source, "deriveMistakes", [], () =>
      deriveMistakesUncached(source, range, "zh", null),
    ),
  );
  return localizeMistakes(zh, lang);
}

const localized = new WeakMap<readonly Mistake[], Map<Language, Mistake[]>>();

/**
 * `mistakes` with each row's label and detail re-worded in `lang` from the
 * row's `text` (rows without one keep theirs). zh returns the list itself —
 * every list is derived in zh first; other languages are kept per list, so
 * the same list always yields the same array.
 */
export function localizeMistakes(
  mistakes: Mistake[],
  lang: Language,
): Mistake[] {
  if (lang === "zh") return mistakes;
  let byLang = localized.get(mistakes);
  if (!byLang) {
    byLang = new Map();
    localized.set(mistakes, byLang);
  }
  let out = byLang.get(lang);
  if (!out) {
    out = mistakes.map((m) => {
      const rule = RULE_BY_TYPE.get(m.type);
      if (!m.text || !rule) return m;
      return {
        ...m,
        label: mistakeLabel(rule, m.text, lang),
        detail: mistakeDetail(m.type, m.text, lang),
      };
    });
    byLang.set(lang, out);
  }
  return out;
}
