/** Independent event-pair audit of the recorded live replay and review engine.
 * `tsx …/controlAudit.ts <run> s0` … `s3`, then `<run> merge`.
 * After a full run, append `casts` to a shard invocation to replace cast results. */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ensureAnalysisData } from "@gladlog/analysis";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { spellSchoolMask } from "@gladlog/analysis/src/data/spellSchools";
import { disarmSpellIds } from "@gladlog/analysis/src/data/spellTags";
import {
  isHardCcAura,
  isSilenceEffectAura,
} from "@gladlog/analysis/src/utils/cannotCastIntervals";
import {
  COMPLETED_BAR_MIN_S,
  JUKE_LOOKBACK_MS,
} from "@gladlog/analysis/src/utils/castBarOutcomes";
import { isNoPressRow } from "@gladlog/analysis/src/utils/castPress";
import { LOCK_IGNORING_CAST_IDS } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import { isStasisReplayCast } from "@gladlog/analysis/src/utils/combatStates";
import {
  drLevelNextAt,
  getDRCategory,
  isNamedDrCategory,
} from "@gladlog/analysis/src/utils/drAnalysis";
import { isLockLateOverrideCast } from "@gladlog/analysis/src/utils/lockLateOverride";
import { makeReplayControl } from "@gladlog/analysis/src/utils/replayControl";
import { ROOT_SPELL_IDS } from "@gladlog/analysis/src/utils/rootReachability";
import { isSchoolLockableCast } from "@gladlog/analysis/src/utils/spellMechanics";
import {
  type AtomicArenaCombat,
  type IAuraEvent,
  type ICombatUnit,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";

import {
  forEachContext,
  type IContext,
  listContextFiles,
} from "../verify/rounds";
import { isMainScan } from "../verify/scan";
import { readCapture } from "./readCapture";

type Audit = {
  counts: Record<string, number>;
  notes: string[];
  examples: unknown[];
};
type State = ReturnType<ReturnType<typeof makeReplayControl>>;
type Capture = {
  start: number;
  players: { id: string; spec: string; side: number }[];
  frames: { t: number; units: State[] }[];
};

export const auditControlId = (id: string) =>
  ROOT_SPELL_IDS.has(id) ||
  isHardCcAura(id) ||
  isSilenceEffectAura(id) ||
  disarmSpellIds.has(id);
const key = (e: Pick<IAuraEvent, "spellId" | "srcUnitId">) =>
  `${e.spellId}:${e.srcUnitId}`;
const rawLine = (
  lines: string[],
  e: { logLine: { event: string; lineIndex?: number } },
) =>
  e.logLine.lineIndex !== undefined &&
  lines[e.logLine.lineIndex]?.includes(`  ${e.logLine.event},`);

/** Pair only direct same-source APPLIED/REMOVED with unique opening. An
 * intervening reapplication is deliberately excluded from the denominator. */
export function strictPairs(auras: readonly IAuraEvent[], target: string) {
  const open = new Map<string, IAuraEvent | null>();
  const pairs: { begin: IAuraEvent; end: IAuraEvent }[] = [];
  for (const e of auras) {
    if (
      e.destUnitId !== target ||
      e.auraType !== "DEBUFF" ||
      !auditControlId(e.spellId)
    )
      continue;
    const id = key(e);
    if (e.logLine.event === LogEvent.SPELL_AURA_APPLIED)
      open.set(id, open.has(id) ? null : e);
    else if (e.logLine.event === LogEvent.SPELL_AURA_REMOVED) {
      const begin = open.get(id);
      if (begin && begin.timestamp < e.timestamp) pairs.push({ begin, end: e });
      open.delete(id);
    }
  }
  return pairs;
}

function rowOrder(a: ISpellEvent, b: ISpellEvent): number {
  return (
    a.timestamp - b.timestamp ||
    (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0)
  );
}

/** Pair the opening with its first possible close in log order. An instant
 * START+SUCCESS consumes its own opening even if a later cast has the same ID. */
export function strictCastPairs(
  starts: ISpellEvent[],
  successes: ISpellEvent[],
  kicks: ISpellEvent[],
  roundEndAt: number,
) {
  const closes = new Map<string, ISpellEvent[]>();
  function add(spell: string, event: ISpellEvent) {
    const rows = closes.get(spell) ?? [];
    rows.push(event);
    closes.set(spell, rows);
  }
  for (const e of successes) add(e.spellId, e);
  for (const e of kicks) if (e.extraSpellId) add(e.extraSpellId, e);
  const sorted = [...starts].sort(rowOrder);
  const paired: { begin: ISpellEvent; end: ISpellEvent }[] = [];
  for (const [i, begin] of sorted.entries()) {
    const next = sorted[i + 1];
    const horizon = Math.min(begin.timestamp + JUKE_LOOKBACK_MS, roundEndAt);
    const candidates = (closes.get(begin.spellId) ?? []).filter(
      (e) =>
        rowOrder(e, begin) >= 0 &&
        e.timestamp <= horizon &&
        (!next || rowOrder(e, next) < 0),
    );
    if (candidates.length !== 1) continue;
    const end = candidates[0]!;
    if (end.timestamp - begin.timestamp > COMPLETED_BAR_MIN_S * 1000)
      paired.push({ begin, end });
  }
  return paired;
}

function audit(c: IContext, data: Capture, castsOnly: boolean): Audit {
  const combat = c.legacy as AtomicArenaCombat;
  const units = data.players.map((p) => combat.units[p.id]);
  if (c.start !== data.start || units.some((u) => !u))
    throw new Error(`capture mismatch: ${c.where}`);
  const counts: Audit["counts"] = { views: 1 };
  const bump = (label: string) => {
    counts[label] = (counts[label] ?? 0) + 1;
  };
  const examples: unknown[] = [];
  const notes: string[] = [];
  const s = (ms: number) => ((ms - c.start) / 1000).toFixed(2);
  const label = (id: string, fallback: string) =>
    getEnglishSpellName(id, fallback);
  const line = (e: { logLine: { lineIndex?: number } }) =>
    e.logLine.lineIndex === undefined
      ? "未知"
      : String(e.logLine.lineIndex + 1);
  const prefix = data.frames.at(-1)?.t ?? 0;
  function example(
    type: string,
    u: ICombatUnit,
    ms: number,
    rows: { logLine: { lineIndex?: number } }[],
    result: unknown,
  ) {
    if (examples.length < 16)
      examples.push({
        type,
        unit: u.id,
        ms: ms - c.start,
        rows: rows.map((e) => e.logLine.lineIndex),
        result,
      });
  }
  for (const [idx, u] of units.entries()) {
    const player = data.players[idx]!;
    const rivals = units.filter(
      (_, i) => data.players[i]!.side !== player.side,
    );
    const state = makeReplayControl(combat, u, rivals);
    const pairs = castsOnly
      ? []
      : strictPairs(u.auraEvents, u.id).filter(
          (p) => rawLine(c.rawLines, p.begin) && rawLine(c.rawLines, p.end),
        );
    const histories = new Map<
      string,
      {
        applyMs: number;
        removeMs: number;
        spellId: string;
        srcUnitId: string;
      }[]
    >();
    for (const { begin, end } of pairs) {
      const category = getDRCategory(begin.spellId);
      if (!isNamedDrCategory(category)) continue;
      const h = histories.get(category) ?? [];
      h.push({
        applyMs: begin.timestamp,
        removeMs: end.timestamp,
        spellId: begin.spellId,
        srcUnitId: begin.srcUnitId,
      });
      histories.set(category, h);
    }
    for (const { begin, end } of pairs) {
      if (begin.timestamp < c.start || end.timestamp > c.roundEndAt) continue;
      bump("rawControlPairs");
      const frameIdx = Math.ceil(
        ((begin.timestamp + end.timestamp) / 2 - c.start) / 500,
      );
      const frame = data.frames[frameIdx];
      const atMs = frame ? c.start + frame.t * 1000 : 0;
      if (!frame || atMs <= begin.timestamp || atMs >= end.timestamp) continue;
      const live = frame.units[idx]!;
      const replay = state(atMs, "review");
      const contains = (x: State) =>
        x.controls.some(
          (a) => a.id === begin.spellId && a.source === begin.srcUnitId,
        );
      bump("controlInteriorQueries");
      if (contains(live)) bump("controlLivePresent");
      if (contains(replay)) bump("controlReviewPresent");
      if (contains(live) !== contains(replay)) {
        bump("controlLiveReviewDifference");
        example("control-presence-disagreement", u, atMs, [begin, end], {
          live: contains(live),
          review: contains(replay),
        });
      }
      if (
        replay.controls.some(
          (a) =>
            a.id === begin.spellId &&
            a.source === begin.srcUnitId &&
            a.to === end.timestamp,
        )
      )
        bump("controlReviewExactRawEnd");
      if (notes.length === 0 && contains(replay))
        notes.push(
          `控制核对 · ${player.spec} 的 ${label(begin.spellId, begin.spellName)}，原始施加 ${s(begin.timestamp)} 秒（第 ${line(begin)} 行），移除 ${s(end.timestamp)} 秒（第 ${line(end)} 行）。${s(atMs)} 秒实时${contains(live) ? "显示" : "缺少"}该控制，赛后显示。`,
        );
      const category = getDRCategory(begin.spellId);
      const history = histories.get(category);
      if (!history) continue;
      const began = u.auraEvents.filter(
        (e) =>
          e.timestamp >= c.start &&
          e.timestamp <= atMs &&
          e.auraType === "DEBUFF" &&
          e.destUnitId === u.id &&
          e.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          getDRCategory(e.spellId) === category,
      );
      if (began.length !== history.filter((e) => e.applyMs <= atMs).length)
        continue;
      const expected = drLevelNextAt(history, atMs);
      bump("drFullyPairedQueries");
      if (live.dr[category] === expected) bump("drLiveMatchesRawPairModel");
      if (replay.dr[category] === expected) bump("drReviewMatchesRawPairModel");
      if (live.dr[category] !== replay.dr[category])
        bump("drLiveReviewDifference");
    }
    const castRows = u.spellCastEvents.filter(
      (e) =>
        e.srcUnitId === u.id && e.logLine.event === LogEvent.SPELL_CAST_SUCCESS,
    );
    const starts = (u.castStartEvents ?? []).filter(
      (e) => e.srcUnitId === u.id && rawLine(c.rawLines, e),
    );
    const kicks = u.actionIn.filter(
      (e) =>
        e.destUnitId === u.id &&
        e.logLine.event === LogEvent.SPELL_INTERRUPT &&
        rawLine(c.rawLines, e),
    );
    const rawSuccesses = castRows.filter((e) => rawLine(c.rawLines, e));
    for (const { begin, end } of strictCastPairs(
      starts,
      rawSuccesses,
      kicks,
      c.roundEndAt,
    )) {
      if (begin.timestamp < c.start) continue;
      bump("rawCastPairs");
      const frameIndex = Math.ceil(
        ((begin.timestamp + end.timestamp) / 2 - c.start) / 500,
      );
      const frame = data.frames[frameIndex];
      const atMs = frame ? c.start + frame.t * 1000 : 0;
      if (!frame || atMs <= begin.timestamp || atMs >= end.timestamp) continue;
      const name = label(begin.spellId, begin.spellName);
      const live = frame.units[idx]!.casting;
      const review = state(atMs, "review").casting;
      bump("castInteriorQueries");
      if (live === name) bump("castLiveMatchesRawName");
      if (review === name) bump("castReviewMatchesRawName");
      if (live !== review) bump("castLiveReviewDifference");
      if (review !== name || live !== name)
        example("cast-name-disagreement", u, atMs, [begin, end], {
          live,
          review,
          expected: name,
        });
      if (notes.length < 2 && review === name)
        notes.push(
          `施法核对 · ${player.spec} 从 ${s(begin.timestamp)} 到 ${s(end.timestamp)} 秒读条 ${name}（开始第 ${line(begin)} 行，结束第 ${line(end)} 行）。`,
        );
    }
    for (const kick of castsOnly ? [] : kicks) {
      if (
        kick.timestamp < c.start ||
        kick.timestamp > c.start + prefix * 1000 ||
        !kick.extraSpellId
      )
        continue;
      const mask = spellSchoolMask(kick.extraSpellId);
      if (mask === undefined) {
        bump("interruptUnknownSchool");
        continue;
      }
      bump("interruptKnownSchool");
      const live = state(kick.timestamp, "live");
      const review = state(kick.timestamp, "review");
      const school = (x: State) =>
        x.locks.some((l) => l.id === kick.spellId && l.schoolMask === mask);
      if (school(live)) bump("interruptLiveSchoolMatches");
      if (school(review)) bump("interruptReviewSchoolMatches");
      if (!school(live) || !school(review))
        example("interrupt-school-disagreement", u, kick.timestamp, [kick], {
          mask,
          live: live.locks,
          review: review.locks,
        });
      const current = live.locks.find(
        (l) => l.id === kick.spellId && l.schoolMask === mask,
      );
      if (!current) continue;
      if (notes.length < 3)
        notes.push(
          `打断核对 · ${s(kick.timestamp)} 秒 ${player.spec} 的 ${label(kick.extraSpellId, kick.extraSpellName ?? kick.extraSpellId)} 被打断（第 ${line(kick)} 行），锁定模型为 ${current.school}。`,
        );
      const success = castRows.find(
        (e) =>
          e.spellId === kick.extraSpellId &&
          e.timestamp > kick.timestamp &&
          e.timestamp < current.to &&
          rawLine(c.rawLines, e) &&
          isSchoolLockableCast(e.spellId) &&
          !LOCK_IGNORING_CAST_IDS.has(e.spellId) &&
          !isNoPressRow(e, castRows) &&
          !isStasisReplayCast(u, e.spellId, e.timestamp, e.logLine.lineIndex) &&
          !isLockLateOverrideCast(u, e.spellId, e.timestamp, {
            atMs: kick.timestamp,
            interruptedSpellId: kick.extraSpellId!,
          }) &&
          !kicks.some(
            (other) =>
              other.timestamp > kick.timestamp &&
              other.timestamp <= e.timestamp &&
              other.extraSpellId === kick.extraSpellId,
          ),
      );
      if (!success) continue;
      bump("interruptExactSpellEarlySuccess");
      if (school(state(success.timestamp, "live")))
        bump("interruptLiveStillClaimsLockAtSuccess");
      if (school(state(success.timestamp, "review")))
        bump("interruptReviewStillClaimsLockAtSuccess");
    }
  }
  return { counts, notes, examples };
}

function main(run: string, shard: string, castsOnly: boolean) {
  const folder = join(run, "components");
  mkdirSync(folder, { recursive: true });
  if (shard === "merge") {
    const summary: Audit["counts"] = {};
    const views: Record<string, string[]> = {};
    const evidence: Record<string, unknown[]> = {};
    const fileNames = readdirSync(folder);
    const bases = fileNames.filter((p) => /^control-s\d+\.json$/.test(p));
    const casts = fileNames.filter((p) => /^control-casts-s\d+\.json$/.test(p));
    if (
      bases.length !== 4 ||
      (casts.length !== 0 && casts.length !== bases.length)
    )
      throw new Error("The control audit has incomplete shard output");
    for (const file of bases) {
      const value = JSON.parse(
        readFileSync(join(folder, file), "utf8"),
      ) as Record<string, Audit>;
      const castFile = join(folder, file.replace("control-", "control-casts-"));
      const corrected =
        casts.length > 0
          ? (JSON.parse(readFileSync(castFile, "utf8")) as Record<
              string,
              Audit
            >)
          : undefined;
      const isCast = (k: string) =>
        k === "rawCastPairs" || k.startsWith("cast");
      for (const [id, item] of Object.entries(value)) {
        const cast = corrected?.[id];
        views[id] = cast
          ? [
              ...item.notes.filter((n) => !n.startsWith("施法核对")),
              ...cast.notes,
            ]
          : item.notes;
        const examples = cast
          ? [
              ...item.examples.filter(
                (example) =>
                  !(example as { type: string }).type.startsWith("cast-"),
              ),
              ...cast.examples,
            ]
          : item.examples;
        if (examples.length) evidence[id] = examples;
        for (const [key, n] of Object.entries(item.counts)) {
          if (!cast || !isCast(key)) summary[key] = (summary[key] ?? 0) + n;
        }
        if (cast)
          for (const [key, n] of Object.entries(cast.counts)) {
            if (isCast(key)) summary[key] = (summary[key] ?? 0) + n;
          }
      }
    }
    writeFileSync(
      join(folder, "control.json"),
      JSON.stringify({ summary, views, evidence }, null, 2),
    );
    console.log(summary);
    return;
  }
  const sample = join(run, "sample");
  const shards = shard.split(",");
  const files = listContextFiles(sample).filter((f) =>
    shards.includes(f.shard),
  );
  const results = new Map(
    shards.map((part) => [part, {} as Record<string, Audit>]),
  );
  const unmapped: string[] = [];
  forEachContext(
    sample,
    files,
    (c) => {
      const id = c.f.fileNo;
      const data = JSON.parse(readCapture(run, id)) as Capture;
      results.get(c.f.shard)![id] = audit(c, data, castsOnly);
    },
    unmapped,
  );
  if (unmapped.length) throw new Error(unmapped.join("\n"));
  for (const [part, result] of results) {
    writeFileSync(
      join(folder, `control-${castsOnly ? "casts-" : ""}${part}.json`),
      JSON.stringify(result),
    );
    console.log(part, Object.keys(result).length);
  }
}

if (isMainScan(import.meta.url)) {
  const [run, shard, mode] = process.argv.slice(2);
  if (!run || !shard)
    throw new Error("Usage: controlAudit.ts <run> <shards|merge> [casts]");
  if (shard !== "merge") await ensureAnalysisData();
  main(run, shard, mode === "casts");
}
