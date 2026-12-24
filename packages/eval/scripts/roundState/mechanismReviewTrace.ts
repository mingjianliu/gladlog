/** Read-only provenance for one cached viewpoint, or verification of a complete
 * audit. No LLM, new candidate generation or mutation of the original run. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs, promisify } from "node:util";

import { ensureAnalysisData } from "@gladlog/analysis";
import effects from "@gladlog/analysis/src/actionWindows/actionEffects.json";
import { CONCENTRATION_AURA_ID } from "@gladlog/analysis/src/utils/auraMasteryBranch";
import { COMPLETED_BAR_MIN_S } from "@gladlog/analysis/src/utils/castBarOutcomes";
import { companionLeadMs, filterRealPresses, radianceTrigger } from "@gladlog/analysis/src/utils/castPress";
import { CAST_ROW_LAG_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import {
  isPressOfCooldown,
  talentReplacementsOf,
} from "@gladlog/analysis/src/utils/cooldowns";
import { mechanismRulesFor } from "@gladlog/analysis/src/utils/mechanismRegistry";
import {
  parseRawStreams,
  parseRawTimestamp,
  splitRawLine,
} from "@gladlog/analysis/src/utils/rawStreams";
import { RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import { vitalTimeline } from "@gladlog/analysis/src/utils/roundState";
import { parseLine } from "@gladlog/parser";
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";

import { readLogLines } from "../../src/corpus/logLines";
import { splitTeams } from "../../src/explore/storeAccess";
import { buildRound, parseLines } from "../verify/rounds";
import { isMainScan } from "../verify/scan";
import { areaReceipt } from "./actionAreaReceipt";
import { verifyAreaRefreshBatch } from "./actionAreaRefresh";
import { historyClock } from "./actionCooldown";
import { actionLife } from "./actionLife";
import { observedPair } from "./actionSequence";
import {
  alternativeConstraintStatus,
  type AlternativeOption,
  type analyzeAlternatives,
  reviewDirectHealWindow,
  reviewSeparateStarts,
} from "./alternatives";
import type { auditRound } from "./auditRound";
import type { MechanismRow } from "./mechanisms";
import {
  compareRounds,
  fingerprint,
  type RecordDigest,
} from "./reconciliation";

type Stamp = { identity: string; key: string };
type Entry = Stamp & { name: string; checksum: string };
type Source = { hash: string; file: string; id: string };
type Index = {
  schema: number;
  run: string;
  revision: string;
  version: string;
  sources: Source[];
  views: (Stamp & { digest: RecordDigest })[];
  stats: { windows: number; options: Record<string, number> };
};
type TraceView = Stamp &
  Pick<ReturnType<typeof auditRound>, "samples" | "findings"> & {
    start: number;
    owner: string;
    archive: string;
    round: number;
    digest: RecordDigest;
    alternatives: ReturnType<typeof analyzeAlternatives>;
    observations: MechanismRow[];
  };
type Filter = {
  start: number;
  actor?: string;
  spell?: string;
  target?: string;
  anchor?: number;
};
type Totals = Record<string, number>;
const add = (c: Totals, key: string) => {
  c[key] = (c[key] ?? 0) + 1;
};
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const digest = /^[0-9a-f]{64}$/;

export function traceSummary() {
  return {
    counts: {} as Totals,
    statuses: {} as Totals,
    failures: {} as Totals,
    examples: [] as { identity: string; code: string; ref: string }[],
  };
}

// Never interpret an arbitrary number (e.g. a timer) as a log line. Parser
// indices are zero based. Opening-roster references are explicitly one based.
export function lineIndex(ref: string): number | undefined {
  const raw = /^L(\d+)$/.exec(ref);
  if (raw) return Number(raw[1]);
  const subject = /^(?:ally|opponent|spiral|concentration|infusion|teammate)-relative-line:(\d+):[^:]+$/.exec(ref);
  if (subject) return Number(subject[1]) - 1;
  const opening = /^(?:arena|roster)-relative-line:(\d+)$/.exec(ref);
  if (opening) return Number(opening[1]) - 1;
  return undefined;
}

function rawEvent(lines: readonly string[], index: number) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= lines.length)
    return;
  const parts = splitRawLine(lines[index]);
  if (!parts) return;
  const at = parseRawTimestamp(parts.datePart);
  if (at === null) return;
  const { eventName: event, params } = parts;
  const actor =
    event === "COMBATANT_INFO" || params.length >= 8 ? params[0] : null;
  const target = event === "COMBATANT_INFO" ? null : params[4];
  return {
    line: index,
    at,
    event,
    actor,
    side: event === "COMBATANT_INFO" ? params[1] : null,
    target: target && !/^0+$/.test(target) ? target : null,
    spell: /^(SPELL_|RANGE_)/.test(event) ? params[8] : null,
  };
}

type Round = {
  rawLines: string[];
  combat?: AtomicArenaCombat;
  units: Record<string, ICombatUnit>;
  teams: Pick<ReturnType<typeof splitTeams>, "friends" | "enemies">;
  end: number;
};
type Event = ReturnType<typeof rawEvent>;
const level = {
  observed: "observed",
  blocked: "bounded",
  conditional: "bounded",
  unknown: "unknown",
  hypothesis: "hypothesis",
};

export function traceView(
  view: TraceView,
  round: Round,
  summary: ReturnType<typeof traceSummary>,
  query?: Filter,
) {
  const { identity, start, alternatives: a } = view;
  const counts = summary.counts;
  const traces: unknown[] = [];
  function check(valid: boolean, code: string, ref: string) {
    if (valid) return;
    add(summary.failures, code);
    if (summary.examples.length < 30)
      summary.examples.push({ identity, code, ref });
  }
  const memo = new Map<number, Event>();
  function raw(line: number | null, until: number, ref: string) {
    add(counts, "lineReferences");
    if (line === null) {
      check(false, "absent-line", ref);
      return;
    }
    if (!memo.has(line)) memo.set(line, rawEvent(round.rawLines, line));
    const e = memo.get(line);
    check(!!e, "invalid-line", ref);
    if (e) {
      check(e.at <= until, "future-line", ref);
      add(counts, "resolvedReferences");
    }
    return e;
  }
  function resolve(refs: string[], ms: number, actor: string, target?: string) {
    const rows = [];
    for (const ref of new Set(refs)) {
      if (ref.startsWith("free-pair:")) {
        const pair = /^free-pair:(\d+)\/(\d+)$/.exec(ref);
        check(!!pair, "pair-reference", ref);
        if (!pair) continue;
        const prefix = round.units[actor].spellCastEvents
          .filter(
            (r) =>
              r.srcUnitId === actor &&
              r.timestamp >= start &&
              r.timestamp < ms &&
              r.logLine.event === "SPELL_CAST_SUCCESS",
          )
          .sort(
            (a, b) =>
              a.timestamp - b.timestamp ||
              (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
          );
        const row = prefix.find((r) => r.logLine.lineIndex === Number(pair[1]));
        check(
          !!row &&
            radianceTrigger(row, prefix)?.logLine.lineIndex === Number(pair[2]),
          "radiance-pair",
          ref,
        );
        add(counts, "freePairs");
        for (const line of pair.slice(1)) {
          const e = raw(Number(line), ms - 1, ref);
          if (query) rows.push(e);
        }
        continue;
      }
      const index = lineIndex(ref);
      const ally = ref.startsWith("ally-relative-line:");
      const teammate = ref.startsWith("teammate-relative-line:");
      const spiral = ref.startsWith("spiral-relative-line:");
      const infusion = ref.startsWith("infusion-relative-line:");
      const provider = spiral || infusion || ref.startsWith("concentration-relative-line:");
      const sideLine = provider || teammate || ally || ref.startsWith("opponent-relative-line:");
      const failure = provider ? "provider-line" : teammate ? "teammate-line" : ally ? "ally-line" : "opponent-line";
      if (sideLine) check(index !== undefined, failure, ref);
      if (index === undefined) continue;
      const e = raw(index, ms, ref);
      if (!e) continue;
      if (ref.startsWith("arena-relative-"))
        check(
          e.event === "ARENA_MATCH_START" && e.at === start,
          "arena-line",
          ref,
        );
      if (ref.startsWith("roster-relative-"))
        check(
          e.event === "COMBATANT_INFO" && e.actor === actor,
          "roster-line",
          ref,
        );
      if (sideLine) {
        const holder = refs.find((r) => r.startsWith("roster-relative-line:"));
        const own = holder && rawEvent(round.rawLines, lineIndex(holder) ?? -1);
        // The player granting an aura need not be the rescue target.
        // Require a cited grant from that exact roster member to the actor.
        const grant = provider && refs.some((line) => {
          if (!/^L\d+$/.test(line)) return false;
          const row = rawEvent(round.rawLines, Number(line.slice(1)));
          return row?.event === "SPELL_AURA_APPLIED" && row.at <= ms &&
            row.actor === e.actor && row.target === actor &&
            row.spell === (spiral ? "375253" : infusion ? "10060" : CONCENTRATION_AURA_ID);
        });
        check(
          !!own && own.event === "COMBATANT_INFO" && own.actor === actor &&
            (own.side === "0" || own.side === "1") && e.event === "COMBATANT_INFO" &&
            e.actor === ref.split(":")[2] && e.actor !== actor &&
            (provider || teammate || ally
              ? e.side === own.side && (provider ? grant : teammate || e.actor === target)
              : e.side === (own.side === "0" ? "1" : "0")),
          failure,
          ref,
        );
      }
      if (query) rows.push(e);
    }
    return rows;
  }
  add(counts, "views");
  assert(
    a && a.startMs === start && Array.isArray(view.observations),
    "Expected alternatives + mechanisms audit",
  );
  check(a.endMs >= start && a.endMs <= round.end, "round-clock", view.key);
  const readers = new Map<string, ReturnType<typeof vitalTimeline>>();
  const vitals = (id: string) => {
    if (!readers.has(id))
      readers.set(id, vitalTimeline(round.units[id], round.end));
    return readers.get(id)!;
  };
  const readVitals = vitals(view.owner);
  const clock = historyClock(start, round.rawLines);
  const readLife = actionLife(round.units, clock, start, round.rawLines);
  for (const sample of view.samples) {
    const at = start + sample.offset;
    const v = readVitals(at);
    for (const key of ["hp", "position"] as const) {
      add(counts, "sampleFacts");
      const s = sample[key];
      const expected = key === "hp" ? v.hp : v.pos;
      const refs =
        v.sampleMs === null
          ? []
          : [view.owner + ":" + v.sampleMs + ":" + (v.sampleLine ?? "unknown")];
      check(
        isDeepStrictEqual(s.value, expected) &&
          isDeepStrictEqual(s.evidence.refs, refs),
        "sample-drift",
        key + "@" + at,
      );
      const source =
        v.sampleLine === null ? undefined : raw(v.sampleLine, at, key);
      if (source) check(source.at === v.sampleMs, "sample-clock", key);
      if (
        query &&
        !query.spell &&
        !query.target &&
        (!query.actor || query.actor === view.owner) &&
        (query.anchor === undefined || sample.offset === query.anchor)
      )
        traces.push({
          type: key,
          actor: view.owner,
          at,
          ...s,
          source,
          consumer: "systemReport.stats." + key,
        });
    }
  }
  const directHistories: Parameters<typeof reviewDirectHealWindow>[1] = new Map();
  const failures = parseRawStreams(round.rawLines.join("\n"), start, (round.end - start) / 1000).castFailed;
  if (a.actionChecks) {
    const expected = reviewSeparateStarts(
      [...round.teams.friends, ...round.teams.enemies].map(unit => ({ unit })),
      start, a.endMs, failures, round.rawLines, clock,
    );
    check(isDeepStrictEqual(a.actionChecks.separateStarts, expected.length ? expected : undefined),
      "separate-starts", view.key);
  }
  for (const w of a.windows) {
    add(counts, "windows");
    const anchor = w.anchorMs - start;
    // Reconstruct the pressured player's side from the parsed roster.
    // The cached selection or receipt must not determine membership.
    const team = [round.teams.friends, round.teams.enemies].find((players) =>
      players.some((u) => u.id === w.targetId),
    ) ?? [];
    const within = (ms: number) =>
      Number.isSafeInteger(ms) && ms >= w.fromMs && ms < w.toMs;
    check(
      start <= w.fromMs &&
        w.fromMs <= w.anchorMs &&
        w.anchorMs <= w.toMs &&
        w.toMs <= a.endMs,
      "window-clock",
      String(anchor),
    );
    const expected = reviewDirectHealWindow({
      team, options: w.options, rawLines: round.rawLines, roundStart: start, endMs: a.endMs,
      fromMs: w.fromMs, toMs: w.toMs, clock, failures,
    }, directHistories);
    check(isDeepStrictEqual(w.directHealRepeats, expected.length ? expected : undefined),
      "repeat-cast-replay", String(anchor));
    const directSeconds = new Set<number>();
    for (const pair of w.directHealRepeats ?? []) {
      const { actorId, spellId, first, second, confirmedThroughMs, closedBy } = pair;
      const ref = actorId + "/" + spellId + "/L" + second.success.line;
      const since = clock(confirmedThroughMs);
      const lag = Math.max(companionLeadMs(spellId), CAST_ROW_LAG_MAX_MS + RESYNC_BATCH_SPAN_MS);
      const watermark = raw(closedBy.line, w.toMs - 1, ref);
      const fold = [first, second].map(c => ({ spellId, logLine: { timestamp: c.success.atMs } }));
      check(team.some(u => u.id === actorId) &&
        w.options.some(o => o.kind === "heal" && o.actorId === actorId &&
          o.spellId === spellId && o.targetId === second.targetId) &&
        within(second.start.atMs) && within(confirmedThroughMs) &&
        since !== null && first.start.atMs >= since &&
        confirmedThroughMs === second.success.atMs + lag &&
        !!watermark && watermark.at === closedBy.atMs && watermark.at > confirmedThroughMs &&
        first.success.atMs <= second.start.atMs && first.success.atMs < second.success.atMs &&
        first.success.line < second.start.line && first.heal.line < second.success.line &&
        first.heal.atMs <= second.success.atMs && filterRealPresses(fold).length === 1 &&
        !w.actual.some(actual => actual.line === second.success.line) && !directSeconds.has(second.success.line),
        "repeat-cast-binding", ref);
      directSeconds.add(second.success.line);
      for (const cast of [first, second]) {
        const begin = raw(cast.start.line, confirmedThroughMs, ref);
        const completed = raw(cast.success.line, confirmedThroughMs, ref);
        const healed = raw(cast.heal.line, confirmedThroughMs, ref);
        const amount = healed && parseLine(round.rawLines[healed.line])?.heal?.amount;
        check(team.some(u => u.id === cast.targetId) && cast.start.atMs >= start &&
          cast.start.line < cast.success.line && cast.success.line < cast.heal.line && cast.heal.line < closedBy.line &&
          cast.success.atMs - cast.start.atMs > COMPLETED_BAR_MIN_S * 1000 &&
          cast.heal.atMs >= cast.success.atMs && cast.heal.atMs - cast.success.atMs <= CAST_ROW_LAG_MAX_MS &&
          !!begin && begin.event === "SPELL_CAST_START" && begin.at === cast.start.atMs &&
          (!begin.target || begin.target === "nil" || begin.target === cast.targetId) &&
          !!completed && completed.event === "SPELL_CAST_SUCCESS" && completed.at === cast.success.atMs &&
          completed.target === cast.targetId &&
          !!healed && healed.event === "SPELL_HEAL" && healed.at === cast.heal.atMs &&
          healed.target === cast.targetId && typeof amount === "number" && amount > 0 &&
          [begin, completed, healed].every(r => r.actor === actorId && r.spell === spellId),
          "repeat-cast-lines", ref);
      }
      add(counts, "directHealRepeats");
    }
    const anchorRows = resolve(w.evidence.refs, w.anchorMs, w.targetId);
    if (w.cause === "death") {
      const refs = w.evidence.refs
        .map(lineIndex)
        .filter((i) => i !== undefined);
      const death = memo.get(refs[0]);
      check(
        refs.length === 1 &&
          death?.event === "UNIT_DIED" &&
          death.target === w.targetId &&
          death.at === w.anchorMs,
        "death-origin",
        String(anchor),
      );
    }
    for (const p of w.actual) {
      add(counts, "presses");
      const e = raw(p.line, p.atMs, p.spellId);
      check(
        within(p.atMs) &&
          e?.event === "SPELL_CAST_SUCCESS" &&
          e.at === p.atMs &&
          e.actor === p.actorId &&
          e.spell === p.spellId &&
          e.target === p.selectedTargetId &&
          p.evidence.level === "observed" &&
          p.evidence.refs.includes("L" + p.line),
        "press-mismatch",
        p.spellId + "@L" + p.line,
      );
    }
    for (const chain of w.chains ?? []) {
      add(counts, "chains");
      check(
        within(chain.atMs) &&
          observedPair(chain, w.actual) === chain.observedDelayMs,
        "chain-delay",
        chain.breakId,
      );
      resolve(chain.step.refs, chain.atMs, chain.actorId, chain.step.targetId);
    }
    for (const swap of w.replacements ?? []) {
      add(counts, "substitutions");
      check(
        w.actual.some(
          (p) =>
            p.actorId === swap.actorId &&
            p.line === swap.line &&
            p.selectedTargetId === swap.targetId &&
            p.spellId === swap.original &&
            p.atMs === swap.atMs,
        ),
        "substitution-origin",
        swap.original,
      );
      resolve(swap.refs, swap.atMs, swap.actorId, swap.targetId);
    }
    const delivered = new Set<number>();
    for (const o of w.options) {
      add(counts, "options");
      add(summary.statuses, o.status);
      const key = [anchor, o.actorId, o.spellId, o.targetId].join("/");
      const matching =
        query &&
        (query.anchor === undefined || query.anchor === anchor) &&
        (!query.spell || query.spell === (o.spellId ?? "move")) &&
        (!query.actor || query.actor === o.actorId) &&
        (!query.target || query.target === o.targetId);
      const ms = o.snapshotMs;
      const price = o.gcdBudget?.best;
      if (price) {
        const trigger = raw(price.line, price.atMs - 1, key);
        check(
          !!trigger && trigger.at === price.startMs && trigger.actor === o.actorId &&
          trigger.spell === price.spellId && within(price.atMs) &&
          trigger.event === (price.kind === "instant" ? "SPELL_CAST_SUCCESS" : "SPELL_CAST_START"),
          "nominal-gcd-trigger", key,
        );
        add(counts, "gcdBudgetLines");
      }
      const direct = w.actual.find(
        (p) =>
          p.actorId === o.actorId &&
          p.spellId === o.spellId &&
          (p.selectedTargetId === o.targetId ||
            (o.actorId === o.targetId &&
              !p.selectedTargetId &&
              (o.kind !== "heal" ||
                (p.line !== null && effects.implicitSelfCasts.includes(p.spellId))))),
      );
      const receipt = !direct && o.actorId !== o.targetId
        ? areaReceipt(o.spellId, round.units[o.actorId]!, round.units[o.targetId]!, w.actual, w.toMs, team, round.rawLines, round.combat)
        : undefined;
      check(isDeepStrictEqual(receipt, o.areaReceipt), "area-binding", key);
      const actual = direct ?? (receipt && w.actual.find((p) => p.line === receipt.pressLine));
      if (o.areaReceipt?.refresh)
        check(!!actual && verifyAreaRefreshBatch(actual, o.targetId, o.areaReceipt, w.toMs, round.rawLines),
          "area-refresh-raw", key);
      if (receipt) {
        const e = raw(receipt.line, w.toMs - 1, key);
        const refresh = receipt.refresh;
        if (refresh) {
          const prior = raw(refresh.priorLine, w.toMs - 1, key);
          const peer = raw(refresh.peerLine, w.toMs - 1, key);
          const anchor = raw(refresh.anchorLine, w.toMs - 1, key);
          check(!!actual && actual.selectedTargetId === null &&
            prior?.event === "SPELL_AURA_APPLIED" && prior.at === refresh.priorMs &&
            prior.actor === o.actorId && prior.target === o.targetId && prior.spell === o.spellId &&
            peer?.event === "SPELL_AURA_APPLIED" && peer.at === refresh.peerMs &&
            peer.actor === o.actorId && peer.target === refresh.peerId && peer.spell === o.spellId &&
            refresh.peerId !== o.targetId && team.some(u => u.id === refresh.peerId) &&
            anchor?.event === refresh.anchorEvent && anchor.at === refresh.anchorMs && anchor.actor === o.actorId &&
            (refresh.anchorEvent === "SPELL_CAST_START"
              ? anchor.spell === o.spellId && anchor.target === null
              : anchor.spell === "1253591" && anchor.target === o.actorId) &&
            !delivered.has(receipt.line), "area-refresh-batch", key);
          delivered.add(receipt.line);
        }
        if (receipt.germination) {
          const proof = receipt.germination;
          const companion = raw(proof.companionLine, w.toMs - 1, key);
          const cast = raw(proof.castLine, w.toMs - 1, key);
          check(!!actual && actual.selectedTargetId === proof.selected && proof.recipient === o.targetId &&
            cast?.event === "SPELL_CAST_SUCCESS" && cast.actor === o.actorId && cast.target === o.targetId &&
            cast.spell === o.spellId && cast.at === proof.castMs &&
            companion?.event === "SPELL_CAST_SUCCESS" && companion.spell === "774" &&
            companion.actor === o.actorId && companion.target === o.targetId && companion.at === proof.companionMs &&
            !delivered.has(receipt.line), "germination-batch", key);
          delivered.add(receipt.line);
        }
        const summon = receipt.summon;
        if (summon) {
          const source = raw(summon.line, w.toMs - 1, key);
          check(!!source && !!actual && actual.selectedTargetId === null &&
            source.event === "SPELL_SUMMON" && source.spell === o.spellId && source.actor === o.actorId &&
            source.target === summon.creature && source.at === summon.atMs &&
            receipt.pressLine < summon.line && summon.line < receipt.line &&
            actual.atMs <= source.at && source.at <= receipt.atMs, "area-summon", key);
        }
        check(
          !!actual && !!e && e.at === receipt.atMs && e.event === receipt.event &&
          e.spell === receipt.spellId && e.actor === (summon?.creature ?? o.actorId) &&
          e.target === o.targetId && e.at >= actual.atMs,
          "area-delivery", key,
        );
        add(counts, "areaReceipts");
      }
      const implicit = o.kind === "heal" && direct?.selectedTargetId === null;
      check(
        o.implicitSelfLine === (implicit ? direct.line : undefined),
        "implicit-self-line", String(o.spellId),
      );
      if (implicit) add(counts, "implicitSelfCasts");
      const state = o.constraints.length
        ? alternativeConstraintStatus(o.constraints)
        : "unknown";
      const status: AlternativeOption["status"] = actual
        ? "observed"
        : state === "unknown" &&
            o.kind === "move" &&
            o.constraints.some(
              (r) => r.key === "movement-control" && r.state === "supported",
            )
          ? "hypothesis"
          : state;
      check(
        status === o.status && o.evidence.level === level[status],
        "action-state",
        key,
      );
      const first =
        state === "conditional" && ms !== null
          ? Math.min(ms, actual?.atMs ?? Infinity)
          : (actual?.atMs ?? null);
      check(
        (ms === null ? !o.constraints.length : within(ms)) &&
          o.firstEvidenceMs === first &&
          o.firstObservedMs === (actual?.atMs ?? null),
        "action-clock",
        key,
      );
      check(
        !!o.evidence.reason &&
          (actual
            ? isDeepStrictEqual(o.evidence, actual.evidence)
            : o.evidence.source === "live-round-state" &&
              (ms === null ||
                o.evidence.refs.includes(
                  o.actorId + "@" + ms + (o.spellId ? "/" + o.spellId : ""),
                ))),
        "action-source",
        key,
      );
      if (ms !== null) {
        const life = o.constraints.find((c) => c.key === "life");
        const ids = o.kind === "move" ? [o.targetId] : [o.actorId, o.targetId];
        const units = ids.map((id) => vitals(id)(ms));
        const expected = readLife(ms, units.map((u, i) => [ids[i]!, u]));
        const refs = units.flatMap((u) =>
          u.sampleLine === null ? [] : ["L" + u.sampleLine],
        );
        const lethal = "lethal" in expected ? expected.lethal : undefined;
        if (lethal?.killLine != null) refs.push("L" + lethal.killLine);
        if (o.firstLethal || lethal) {
          const at = o.firstLethal?.atMs;
          const proof = at != null && at >= w.fromMs && at < w.toMs &&
            readLife(at, ids.map(id => [id, vitals(id)(at)]));
          check(!!proof && "lethal" in proof && isDeepStrictEqual(proof.lethal, o.firstLethal) &&
            (!lethal || proof.lethal.atMs <= ms) && o.blockingCounts.life > 0,
          "action-lethal", key);
        }
        check(
          life?.state === expected.state &&
            life.code === expected.code && isDeepStrictEqual(life.lethal, lethal) &&
            (expected.since === undefined || life.refs.includes("history:" + expected.since)) &&
            life.refs.includes(o.targetId + "@" + ms) &&
            isDeepStrictEqual(
              life.refs.filter((r) => /^L\d+$/.test(r)),
              refs,
            ),
          "action-life",
          key,
        );
      }
      const inputs = [];
      for (const c of o.constraints) {
        add(counts, "constraints");
        check(
          !!c.reason &&
            ["supported", "restricted", "unknown"].includes(c.state) &&
            (actual !== undefined ||
              c.refs.every((ref) => o.evidence.refs.includes(ref))),
          "constraint-evidence",
          key + "/" + c.key,
        );
        if (
          !c.refs.some(
            (ref) =>
              lineIndex(ref) !== undefined || ref.startsWith("free-pair:"),
          )
        )
          add(counts, "constraintsWithoutDirectLine");
        const rows = resolve(c.refs, ms ?? w.fromMs, o.actorId, o.targetId);
        if (matching) inputs.push({ ...c, rows });
      }
      if (matching)
        traces.push({
          type: "action",
          anchor,
          anchorEvidence: w.evidence,
          anchorRows,
          cause: w.cause,
          windowMs: [w.fromMs, w.toMs],
          ...o,
          constraints: inputs,
          snapshotOffset: ms === null ? null : ms - start,
          observed: actual && rawEvent(round.rawLines, actual.line!),
          chains: w.chains?.filter(
            (p) =>
              p.actorId === o.actorId &&
              (p.breakId === o.spellId ||
                (p.step.spellId === o.spellId &&
                  p.step.targetId === o.targetId)),
          ),
          substitutions: w.replacements?.filter(
            (p) =>
              p.actorId === o.actorId &&
              p.targetId === o.targetId &&
              [p.original, p.substitute].includes(o.spellId ?? ""),
          ),
          consumers: [
            "systemReport.stats.options",
            "systemReport.stats.optionEvidence",
            "systemReport.stats.unknownConstraints",
          ],
        });
    }
  }
  const tokens: Record<string, string[]> = {
    cast: ["SPELL_CAST_SUCCESS"],
    interrupt: ["SPELL_INTERRUPT"],
    dispel: ["SPELL_DISPEL"],
    aura: ["SPELL_AURA_APPLIED", "SPELL_AURA_REFRESH"],
    "aura-end": ["SPELL_AURA_REMOVED"],
  };
  for (const m of view.observations) {
    add(counts, "mechanisms");
    const unit = round.units[m.actor];
    const key = [m.actor, m.spell, m.fromMs, m.toMs].join("/");
    check(
      m.fromMs >= 0 &&
        m.fromMs < m.toMs &&
        start + m.toMs <= round.end &&
        m.ref ===
          m.round +
            "|" +
            m.actor +
            "|" +
            m.spell +
            "|" +
            m.fromMs +
            "-" +
            m.toMs +
            "ms" &&
        m.round === m.archive + "#" + view.round &&
        !!m.reason,
      "mechanism-clock",
      key,
    );
    const endpoint = (line: number | null, time: number) => {
      const e = raw(line, start + time, key);
      check(
        !!unit &&
          e?.at === start + time &&
          e.actor === m.actor &&
          e.event === "SPELL_CAST_SUCCESS" &&
          (m.spell === e.spell ||
            isPressOfCooldown(
              {
                spellId: e.spell,
                logLine: { event: e.event, timestamp: e.at },
              },
              m.spell,
              m.name,
              talentReplacementsOf(unit),
              unit,
            )),
        "mechanism-press",
        key,
      );
      return e;
    };
    const from = endpoint(m.fromLine, m.fromMs);
    const to = endpoint(m.toLine, m.toMs);
    const events = [];
    for (const token of m.features ?? []) {
      if (!token.includes("@")) continue;
      const feature = /^([\w-]+):(\d+)@(\d+)ms:L(\d+)$/.exec(token);
      if (!feature) {
        check(false, "feature-ref", token);
        continue;
      }
      const [, kind, spell, offset, line] = feature;
      const e = raw(Number(line), start + m.toMs, token);
      check(
        !!e &&
          e.actor === m.actor &&
          e.spell === spell &&
          tokens[kind]?.includes(e.event) &&
          e.at === start + Number(offset) &&
          Number(offset) > m.fromMs &&
          (!kind.startsWith("aura") || e.target === m.actor),
        "feature-origin",
        token,
      );
      if (query) events.push(e);
      add(counts, "featureEvents");
    }
    if (
      query &&
      (!query.actor || query.actor === m.actor) &&
      (!query.spell ||
        [m.spell, from?.spell, to?.spell].includes(query.spell)) &&
      (!query.target || [from?.target, to?.target].includes(query.target)) &&
      (query.anchor === undefined ||
        (query.anchor >= m.fromMs && query.anchor <= m.toMs))
    )
      traces.push({
        type: "interval",
        actor: m.actor,
        spell: m.spell,
        name: m.name,
        from,
        to,
        state: m.state,
        reason: m.reason,
        staticMs: m.staticMs,
        modeledRemainingMs: m.modeledRemainingMs,
        capacity: m.capacity,
        features: m.features,
        events,
        consumers: ["discoverMechanisms"],
      });
  }
  if (
    query &&
    query.anchor === undefined &&
    !query.spell &&
    !query.target &&
    !query.actor
  )
    for (const finding of view.findings)
      traces.push({
        type: "finding",
        ...finding,
        consumers: ["systemReport.incidents"],
      });
  return traces;
}

type Shard = { part: number; total: number };
export async function runTrace(root: string, filter?: Filter, shard?: Shard) {
  const index: Index = read(join(root, "latest.json"));
  assert(
    index.schema === 1 && index.sources.length && index.views.length,
    "Missing completed run",
  );
  const expected = new Map(index.views.map((v) => [v.identity, v]));
  assert.equal(expected.size, index.views.length, "Duplicate index view");
  const selected = new Set(
    index.views
      .filter((v) => !filter || v.key.startsWith(filter.start + "-"))
      .map((v) => v.identity),
  );
  assert(selected.size, "No matching round start");
  await ensureAnalysisData();
  const summary = traceSummary();
  const matches = [];
  const hashes = new Set<string>();
  for (const [n, s] of index.sources.entries()) {
    assert(
      digest.test(s.id) && digest.test(s.hash) && !hashes.has(s.hash),
      "Invalid source",
    );
    hashes.add(s.hash);
    const dir = join(root, "cache", s.id);
    const entry: { id: string; hash: string; views: Entry[] } = read(
      join(dir, "complete.json"),
    );
    assert(
      entry.id === s.id && entry.hash === s.hash && entry.views.length,
      "Mismatched source",
    );
    if (shard && n % shard.total !== shard.part) {
      for (const item of entry.views)
        assert(selected.delete(item.identity), "Unexpected shard view");
      continue;
    }
    if (filter && !entry.views.some((item) => selected.has(item.identity)))
      continue;
    assert.equal(hash(readFileSync(s.file)), s.hash, "Changed raw archive");
    add(summary.counts, "archives");
    const items = parseLines(readLogLines(s.file));
    assert.equal(items.length, entry.views.length, "Round count mismatch");
    for (const [i, item] of entry.views.entries()) {
      if (filter && !selected.has(item.identity)) continue;
      const listed = expected.get(item.identity);
      assert(
        listed &&
          selected.delete(item.identity) &&
          listed.key === item.key &&
          digest.test(item.identity) &&
          item.name === item.identity + ".json",
        "Unexpected cache view",
      );
      const bytes = readFileSync(join(dir, item.name));
      assert.equal(hash(bytes), item.checksum, "Corrupt view");
      const v: TraceView = JSON.parse(bytes.toString());
      const r = buildRound(items[i], false);
      assert(
        v.identity === item.identity &&
          v.key === item.key &&
          v.archive === s.hash &&
          v.round === i + 1 &&
          v.start === r.start &&
          v.key.startsWith(v.start + "-") &&
          v.identity === fingerprint([v.start, v.owner]) &&
          r.legacy.units[v.owner]?.info,
        "Round identity mismatch",
      );
      compareRounds(v.digest, listed.digest);
      assert.deepEqual(v.digest, listed.digest, "Product digest mismatch");
      const traces = traceView(
        v,
        {
          rawLines: r.rawLines, units: r.legacy.units, end: r.roundEndAt,
          combat: { ...r.legacy, rawLines: r.rawLines },
          teams: splitTeams(r.legacy),
        },
        summary,
        filter,
      );
      if (filter && traces.length)
        matches.push({
          identity: v.identity,
          archive: s.hash,
          round: v.round,
          owner: v.owner,
          start: v.start,
          productDigests: v.digest.facts,
          traces,
        });
    }
  }
  assert(!selected.size, "Missing cache view");
  if (!filter && !shard) {
    assert.equal(
      summary.counts.windows ?? 0,
      index.stats.windows,
      "Window count mismatch",
    );
    assert.deepEqual(
      summary.statuses,
      index.stats.options,
      "Action totals mismatch",
    );
  }
  return {
    run: index.run,
    revision: index.revision,
    version: index.version,
    scope: filter ?? shard ?? "all",
    ...summary,
    ...(filter?.spell && filter.spell !== "move"
      ? {
          candidateRulesFromCurrentCheckout: mechanismRulesFor(filter.spell),
        }
      : {}),
    ...(filter ? { matches } : {}),
    limits: [
      "Times are epoch ms except anchor, snapshotOffset and sample offsets relative to the round. Lines are zero-based within that round.",
      "Registered mechanisms describe possible relations, not proof of activation or ownership.",
      "A modeled slot is not a guaranteed outcome. Recasts bound returns, not their cause. A selected target need not receive an effect.",
      "Only explicit line references are resolved. Other prerequisite semantics are not independently replayed. Product hashes do not establish per-action UI or prompt use.",
    ],
  };
}

type Result = Awaited<ReturnType<typeof runTrace>>;
export function mergeTrace(index: Index, results: Result[]) {
  const summary = traceSummary();
  assert(
    results.length &&
      new Set(index.sources.map((s) => s.hash)).size === index.sources.length,
  );
  for (const [part, result] of results.entries()) {
    assert(
      result.run === index.run && result.version === index.version,
      "Audit changed between parts",
    );
    assert.deepEqual(
      result.scope,
      { part, total: results.length },
      "Missing or duplicated part",
    );
    for (const type of ["counts", "statuses", "failures"] as const)
      for (const [key, count] of Object.entries(result[type]))
        summary[type][key] = (summary[type][key] ?? 0) + count;
    summary.examples.push(
      ...result.examples.slice(0, 30 - summary.examples.length),
    );
  }
  assert.equal(summary.counts.archives, index.sources.length);
  assert.equal(summary.counts.views, index.views.length);
  assert.equal(summary.counts.windows ?? 0, index.stats.windows);
  assert.deepEqual(summary.statuses, index.stats.options);
  return { ...results[0], scope: "all", ...summary };
}

async function parallel(root: string, jobs: number) {
  assert(
    Number.isInteger(jobs) && jobs >= 1 && jobs <= 16,
    "Expected 1-16 workers",
  );
  const index: Index = read(join(root, "latest.json"));
  const total = Math.min(jobs, index.sources.length);
  const parts = await Promise.all(
    Array.from({ length: total }, async (_, part) => {
      const { stdout } = await promisify(execFile)(process.execPath, [
        "--import",
        "tsx",
        fileURLToPath(import.meta.url),
        root,
        "--verify",
        "--part",
        part + "/" + total,
      ]);
      return JSON.parse(stdout) as Result;
    }),
  );
  return mergeTrace(index, parts);
}

if (isMainScan(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      jobs: { type: "string" },
      part: { type: "string" },
      verify: { type: "boolean" },
      start: { type: "string" },
      anchor: { type: "string" },
      actor: { type: "string" },
      target: { type: "string" },
      spell: { type: "string" },
    },
  });
  const { start, anchor, actor, target, spell, verify, jobs, part } = values;
  assert(
    positionals.length === 1 &&
      (verify
        ? !(jobs && part) &&
          Object.keys(values).every((k) =>
            ["jobs", "part", "verify"].includes(k),
          )
        : jobs === undefined &&
          part === undefined &&
          start &&
          /^\d+$/.test(start) &&
          (anchor === undefined || /^\d+$/.test(anchor))),
    "mechanismReviewTrace.ts AUDIT_ROOT (--verify [--jobs 4] | --start EPOCH_MS [--anchor OFFSET_MS] [--spell ID|move] [--actor GUID] [--target GUID])",
  );
  const pair = part?.split("/").map(Number);
  if (pair)
    assert(
      pair.length === 2 &&
        pair.every(Number.isSafeInteger) &&
        pair[0] >= 0 &&
        pair[0] < pair[1] &&
        pair[1] <= 16,
      "Invalid partition",
    );
  const result =
    jobs !== undefined
      ? await parallel(positionals[0], Number(jobs))
      : await runTrace(
          positionals[0],
          verify
            ? undefined
            : {
                start: Number(start),
                anchor: anchor === undefined ? undefined : Number(anchor),
                actor,
                target,
                spell,
              },
          pair && { part: pair[0], total: pair[1] },
        );
  console.log(JSON.stringify(result, null, 2));
  if (
    (!pair && Object.keys(result.failures).length) ||
    result.matches?.length === 0
  )
    process.exitCode = 1;
}
