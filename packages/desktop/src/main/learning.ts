/**
 * Cross-match learning service (spec §3/§5): ledger → deterministic
 * patternScan filtering → AI distillation (with placeholder-discipline audit)
 * → rules.json. The deterministic part of consolidation (stats/status) is
 * ALWAYS persisted; a failure in the AI text only affects description/advice,
 * which is lazily filled in on a later round — learning state never rolls back
 * because the model misbehaved.
 */
import { normalizeFindingCategory } from "@gladlog/analysis/src/analysis/findingCategories";
import { parseModelJsonArray } from "@gladlog/analysis/src/analysis/parseModelJson";
import type {
  CandidateEvent,
  Finding,
} from "@gladlog/analysis/src/analysis/types";
import {
  auditDistilledRules,
  buildDistillPrompt,
} from "@gladlog/analysis/src/learning/distillRules";
import {
  measureGroup,
  nextRuleStatus,
  PATTERN_MIN_HITS,
  scanPatterns,
} from "@gladlog/analysis/src/learning/patternScan";
import type {
  LearnedRule,
  LedgerRun,
  RulesDoc,
  StablePattern,
} from "@gladlog/analysis/src/learning/types";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "fs";
import { join } from "path";

import { type AiModelSelection, resolveAiModel } from "../shared/aiModels";
import { resolveActiveSlot, toSlottedDoc } from "../shared/analysisCache";
import {
  type AnalysisFallbackReason,
  countsForLearning,
} from "../shared/analysisFallback";
import type { Language } from "../shared/i18n/index";
import { matchOutcome, type StoredRound } from "../shared/matchOutcome";
import {
  OTHER_CATEGORY,
  pageCategory,
  pageFindings,
  usableFindings,
} from "../shared/pageFinding";
import {
  type AiBackend,
  type AnthropicLike,
  buildCoachSystemPrompt,
  PROMPT_VERSION,
  resolveAiClient,
} from "./ai";
import { API_MAX_TOKENS } from "./aiBudgets";
import { recordAiDebug } from "./aiDebugLog";
import { aiErrorDetail, publicAiError } from "./aiErrors";
import { byClick, mayAsk, withPermit } from "./aiQuit";
import { type BatchOwnership, createBatchOwnership } from "./batchOwnership";
import { createLearningLedger } from "./learningLedger";
import { asAiJob } from "./localAiBackends";
import type { RoundOfLobby } from "./matchStore";
import { quietEmit } from "./page";

/** Auto-consolidate once the ledger has grown by at least this many matches
 * since the last consolidation (spec §5). */
const CONSOLIDATE_EVERY_MATCHES = 10;

export interface LearningState {
  backfill: { running: boolean; scanned: number; total: number } | null;
  consolidating: boolean;
  ledgerMatches: number;
  badLines: number;
  lastConsolidatedAt: number | null;
}

export function createLearningService(deps: {
  getSettings: () => {
    anthropicApiKey: string | null;
    aiModels?: AiModelSelection | null;
    wowDirectory: string | null;
    aiBackend?: AiBackend;
    aiBackendCommand?: string | null;
    language?: Language | null;
  };
  clientFactory?: (key: string) => AnthropicLike;
  matchesDir: string;
  learningDir: string;
  roundLobbies?: () => Map<string, RoundOfLobby>;
  emit: (channel: string, payload: unknown) => void;
  ownership?: Pick<BatchOwnership, "unasked">;
}) {
  const ownership = deps.ownership ?? createBatchOwnership();
  const emit = quietEmit(deps.emit);
  const ledger = createLearningLedger(deps.learningDir);
  const rulesPath = join(deps.learningDir, "rules.json");
  const backfillMarker = join(deps.learningDir, "backfill-done.json");

  let consolidating = false;
  let backfill: { running: boolean; scanned: number; total: number } | null =
    null;

  const readRulesDoc = (): RulesDoc | null => {
    try {
      const doc = JSON.parse(readFileSync(rulesPath, "utf-8")) as RulesDoc;
      return doc.schemaVersion === 1 ? doc : null;
    } catch {
      return null;
    }
  };
  const writeRulesDoc = (doc: RulesDoc): void => {
    mkdirSync(deps.learningDir, { recursive: true });
    const tmp = `${rulesPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc), "utf-8");
    renameSync(tmp, rulesPath);
  };

  /** Mint a ledger row from meta.json + findings/candidates. Returns null when
   * meta is missing (without startTime the row cannot be ordered into a
   * window; better to omit it than to record it wrong). */
  const buildRun = (
    matchId: string,
    findings: Finding[],
    typeOf: (eventId: string) => string | undefined,
    createdAt: number,
    promptVersion: number,
    round?: RoundOfLobby,
  ): LedgerRun | null => {
    let meta: {
      id?: string;
      startTime?: number;
      result?: string;
      kind?: string;
      roundStats?: Array<StoredRound>;
      roundOutcomesMarked?: boolean;
      zoneId?: string;
      bracket?: string;
      teams?: Array<Array<{ specId: number }>>;
    };
    try {
      meta = JSON.parse(
        readFileSync(
          join(deps.matchesDir, round?.lobbyId ?? matchId, "meta.json"),
          "utf-8",
        ),
      );
    } catch {
      return null;
    }
    // Shuffle analyses belong to the round (including round one, whose ID
    // equals the lobby ID). Never borrow a lobby result or round one's team.
    if (!round && deps.roundLobbies && meta.kind === "shuffle") return null;
    const startTime = round ? round.startTime : meta.startTime;
    if (typeof startTime !== "number") return null;
    const firstTeam = (meta.teams?.[1] ?? []).map((t) => t.specId);
    const specs = round
      ? (meta.roundStats?.[round.index]?.enemySpecIds ??
        (round.index === 0 ? firstTeam : []))
      : firstTeam;
    return {
      v: 1,
      matchId: round ? matchId : (meta.id ?? matchId),
      startTime,
      win: round ? round.win : ledgerWin(meta),
      zoneId: meta.zoneId,
      bracket: meta.bracket,
      enemySpecs: specs.filter((s) => typeof s === "number" && s > 0),
      promptVersion,
      createdAt,
      findings: usableFindings(findings).map((f) => ({
        category:
          typeof f.category === "string"
            ? normalizeFindingCategory(f.category)
            : "",
        severity: f.severity,
        eventTypes: [
          ...new Set(
            (f.eventIds ?? []).map(typeOf).filter((t): t is string => !!t),
          ),
        ].sort(),
      })),
    };
  };

  const maybeAutoConsolidate = (): void => {
    const { matches } = ledger.read();
    const prev = readRulesDoc();
    const due = prev
      ? matches.length - prev.ledgerMatches >= CONSOLIDATE_EVERY_MATCHES
      : matches.length >= PATTERN_MIN_HITS && existsSync(backfillMarker);
    if (due && mayAsk()) void consolidate();
  };

  /** Distillation examples: pull explanation texts for that category out of
   * the analysis cache of the evidence matches (<=3 of them). */
  const collectExamples = (
    rules: LearnedRule[],
    lang: Language,
  ): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const r of rules) {
      const texts: string[] = [];
      for (const matchId of r.evidence) {
        if (texts.length >= 3) break;
        const base = join(deps.matchesDir, matchId);
        const file = [
          `analysis-v2.${lang}.json`,
          `analysis-v2.${lang === "zh" ? "en" : "zh"}.json`,
          "analysis-v2.json",
        ].find((f) => existsSync(join(base, f)));
        if (!file) continue;
        try {
          const raw = JSON.parse(readFileSync(join(base, file), "utf-8"));
          // Preserve the original version-gate semantics: collectExamples
          // never checked promptVersion to begin with; only the read path
          // changes (doc.result → the result of the lastSlotKey slot under
          // slotted reads).
          const doc2 = toSlottedDoc<{ findings?: Finding[] }>(
            raw,
            "legacy:unknown",
          );
          const slot = resolveActiveSlot(doc2);
          if (!slot?.result) continue;
          for (const f of pageFindings(slot.result.findings)) {
            if (texts.length >= 3) break;
            if (f.category === pageCategory(r.category) && f.explanation)
              texts.push(f.explanation);
          }
        } catch {
          /* skip bad caches: examples are a bonus, not a hard dependency */
        }
      }
      out[r.ruleId] = texts;
    }
    return out;
  };

  const consolidate = asAiJob(async function (): Promise<void> {
    if (consolidating) return;
    consolidating = true;
    try {
      const { matches } = ledger.read();
      // Unknown categories share "other" without being the same kind of
      // finding (pageFinding.ts), so many of them are no habit.
      const patterns = scanPatterns(
        matches.map((m) => ({
          ...m,
          findings: m.findings.filter((f) => f.category !== OTHER_CATEGORY),
        })),
      );
      const prev = readRulesDoc();
      const byId = new Map<string, LearnedRule>(
        (prev?.rules ?? []).map((r) => [r.ruleId, r]),
      );
      for (const p of patterns) {
        if (!byId.has(p.patternId))
          byId.set(p.patternId, {
            ruleId: p.patternId,
            status: "active",
            category: p.category,
            eventTypes: p.eventTypes,
            condition: p.condition,
            stats: {
              windowMatches: p.windowMatches,
              hits: p.hits,
              firstSeen: p.firstSeen,
              lastSeen: p.lastSeen,
              trend: p.trend,
            },
            description: {},
            advice: {},
            evidence: p.exampleMatchIds,
            distilledAt: 0,
            distillModel: "",
          });
      }
      // Deterministic part: recompute stats for every rule (including old
      // ones) against the current ledger, plus retire/revive
      for (const r of byId.values()) {
        const g = measureGroup(matches, r.category, r.eventTypes, r.condition);
        r.stats = {
          windowMatches: g.windowMatches,
          hits: g.hits,
          firstSeen: g.firstSeen,
          lastSeen: g.lastSeen,
          trend: g.trend,
        };
        r.evidence = g.exampleMatchIds.length ? g.exampleMatchIds : r.evidence;
        r.status = nextRuleStatus(r.status, g.hits);
      }
      const rules = [...byId.values()].sort(
        (a, b) => b.stats.hits - a.stats.hits,
      );

      // AI distillation: rules missing text in the current language (both
      // active AND improved are filled — improved rules are shown on the
      // report page too and need text. Restricting this to active once left a
      // blind spot: a rule persisted as active with empty text on the round
      // distillation failed would, once its hit count fell back to improved,
      // no longer satisfy the old filter and stay stuck forever on
      // "(description pending the next consolidation)". Lazy re-translation on
      // a language switch takes this same path.)
      // Isolated in its own try/catch — client.stream() can throw (401/429/
      // timeout), but the deterministic part (the stats/status recompute
      // above) is already done and must never be dragged into the outer catch
      // by a misbehaving model, leaving the whole round unpersisted (the
      // spec's core invariant).
      const settings = deps.getSettings();
      const lang: Language = settings.language ?? "zh";
      const need = rules.filter(
        (r) => !r.description[lang] && r.category !== OTHER_CATEGORY,
      );
      let distilled = 0;
      let droppedByAudit = 0;
      let distillError: { message: string; resetAt?: number } | undefined;
      try {
        const client = resolveAiClient(settings, deps.clientFactory);
        if (need.length > 0 && client) {
          const pats: StablePattern[] = need.map((r) => ({
            patternId: r.ruleId,
            category: r.category,
            eventTypes: r.eventTypes,
            condition: r.condition,
            windowMatches: r.stats.windowMatches,
            hits: r.stats.hits,
            firstSeen: r.stats.firstSeen,
            lastSeen: r.stats.lastSeen,
            trend: r.stats.trend,
            exampleMatchIds: r.evidence,
          }));
          const prompt = buildDistillPrompt(
            pats,
            collectExamples(need, lang),
            lang,
          );
          let raw = "";
          const stream = client.stream({
            model: resolveAiModel(settings),
            max_tokens: API_MAX_TOKENS.learning,
            system: buildCoachSystemPrompt(lang),
            messages: [{ role: "user", content: prompt }],
          });
          for await (const ev of stream) if (ev.delta) raw += ev.delta;
          recordAiDebug({
            kind: "analysis",
            matchId: "learning#consolidate",
            at: Date.now(),
            model: resolveAiModel(settings),
            prompt,
            raw,
          });
          const audit = auditDistilledRules(parseModelJsonArray(raw), pats);
          droppedByAudit = audit.dropped.length;
          for (const t of audit.texts) {
            const r = byId.get(t.patternId)!;
            r.description[lang] = t.description;
            r.advice[lang] = t.advice;
            r.distilledAt = Date.now();
            r.distillModel = resolveAiModel(settings);
            distilled++;
          }
        }
      } catch (err) {
        // A failed distillation only costs text: the rules are still there,
        // stats/status are already current, and the next consolidation lazily
        // fills in description/advice.
        recordAiDebug({
          kind: "analysis",
          matchId: "learning#consolidate",
          at: Date.now(),
          model: resolveAiModel(settings),
          prompt: "",
          raw: aiErrorDetail(err),
        });
        const { message, resetAt } = publicAiError(
          err,
          settings.aiBackend ?? "anthropic",
          lang,
        );
        distillError = { message, ...(resetAt ? { resetAt } : {}) };
        // Refused or cut off, by the quit or a cancelled batch: stored, it would be put off by
        // CONSOLIDATE_EVERY_MATCHES matches; the next one recorded asks again.
        if (!mayAsk()) return;
      }

      writeRulesDoc({
        schemaVersion: 1,
        updatedAt: Date.now(),
        ledgerMatches: matches.length,
        rules,
      });
      ledger.compact();
      emit("gladlog:learning:done", {
        rules: rules.length,
        distilled,
        dropped: droppedByAudit,
        ...(distillError ? { distillError } : {}),
      });
    } catch (err) {
      emit("gladlog:learning:error", {
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      consolidating = false;
    }
  });

  type LiveAnalysis = {
    matchId: string;
    findings: Finding[];
    candidates: CandidateEvent[];
  };
  const pending = new Map<string, { event: LiveAnalysis; at: number }>();
  function liveRun(event: LiveAnalysis, at: number, round?: RoundOfLobby) {
    const byId = new Map(event.candidates.map((c) => [c.id, c.type]));
    // A new row holds only known words. Rows backfilled from older caches keep
    // theirs: the category is part of a rule's id.
    return buildRun(
      event.matchId,
      pageFindings(event.findings),
      (id) => byId.get(id),
      at,
      PROMPT_VERSION,
      round,
    );
  }

  function cachedRun(dir: string, round?: RoundOfLobby) {
    const failed = new Set<string>(),
      successful = new Set<string>();
    const base = join(deps.matchesDir, dir);
    let latest: LedgerRun | null = null;
    for (const name of [
      "analysis-v2.zh.json",
      "analysis-v2.en.json",
      "analysis-v2.json",
    ]) {
      const path = join(base, name);
      if (!existsSync(path)) continue;
      try {
        const raw = JSON.parse(readFileSync(path, "utf-8"));
        const doc = toSlottedDoc<{
          findings?: Finding[];
          fallbackReason?: AnalysisFallbackReason;
        }>(raw, "legacy:unknown");
        if (!doc) continue;
        // A failing active slot must not erase a success from a different
        // model. The active slot breaks ties between simultaneous writes.
        const active = resolveActiveSlot(doc);
        const slots = round ? [active, ...Object.values(doc.slots)] : [active];
        for (const slot of slots) {
          if (!slot?.result || !Array.isArray(slot.result.findings)) continue;
          const at = slot.createdAt ?? 0,
            version = slot.promptVersion ?? 0;
          const key = version + "@" + at;
          if (!countsForLearning(slot.result.fallbackReason)) {
            if (at > 0 && !slot.result.findings.length) failed.add(key);
            continue;
          }
          successful.add(key);
          if (!latest || latest.createdAt < at)
            latest = buildRun(
              dir,
              slot.result.findings,
              () => undefined,
              at,
              version,
              round,
            );
        }
      } catch {
        /* try the other language */
      }
    }
    return {
      latest,
      provesFailure: (prev: LedgerRun) => {
        const key = prev.promptVersion + "@" + prev.createdAt;
        return !prev.findings.length && failed.has(key) && !successful.has(key);
      },
    };
  }

  // Record which rounds were actually indexed. A sidecar can appear during
  // warm-up, before index maintenance even begins.
  const roundMarker = join(deps.learningDir, "rounds-backfilled.json");
  async function runBackfill(roundsOnly: boolean): Promise<void> {
    const rounds = deps.roundLobbies?.();
    // Revisit unversioned markers once to drop failed zero rows and recover
    // successful results hidden behind a newer failed cache slot.
    const coverage =
      rounds && JSON.stringify({ version: 2, ids: [...rounds.keys()].sort() });
    if (
      roundsOnly &&
      !pending.size &&
      existsSync(roundMarker) &&
      readFileSync(roundMarker, "utf8") === coverage
    )
      return;
    let existing = ledger.latestRuns();
    const dirs = roundsOnly
      ? [...(rounds?.keys() ?? [])]
      : existsSync(deps.matchesDir)
        ? readdirSync(deps.matchesDir).filter(
            (d) => !d.startsWith(".") && !d.startsWith("_"),
          )
        : [];
    backfill = { running: true, scanned: 0, total: dirs.length };
    let batch: LedgerRun[] = [];
    for (const dir of dirs) {
      backfill.scanned++;
      const round = rounds?.get(dir);
      let previous = existing.get(dir);
      const waiting = pending.get(dir);
      let run =
        waiting && round ? liveRun(waiting.event, waiting.at, round) : null;
      if (run) pending.delete(dir);
      else if (!previous || round) {
        const cached = cachedRun(dir, round);
        run = cached.latest;
        if (previous && round && cached.provesFailure(previous)) {
          ledger.excludeFailedBackfills([previous]);
          existing = ledger.latestRuns();
          previous = existing.get(dir);
        }
      }
      if (run && (!previous || run.createdAt > previous.createdAt))
        batch.push(run);
      else if (previous && round) {
        const corrected = buildRun(
          dir,
          [],
          () => undefined,
          previous.createdAt,
          previous.promptVersion,
          round,
        );
        if (corrected) {
          if (round.index === 0 && !corrected.enemySpecs.length)
            corrected.enemySpecs = previous.enemySpecs;
          if (
            corrected.win !== previous.win ||
            corrected.startTime !== previous.startTime ||
            JSON.stringify(corrected.enemySpecs) !==
              JSON.stringify(previous.enemySpecs)
          )
            batch.push({ ...corrected, findings: previous.findings });
        }
      }
      if (batch.length >= 50) {
        ledger.append(batch);
        batch = [];
        emit("gladlog:learning:progress", {
          scanned: backfill.scanned,
          total: backfill.total,
        });
        // Yield to other IPC (same idea as the App's background backfill)
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    ledger.append(batch);
    writeFileSync(
      backfillMarker,
      JSON.stringify({ at: Date.now(), scanned: backfill.scanned }),
      "utf-8",
    );
    if (coverage) writeFileSync(roundMarker, coverage, "utf8");
    backfill = { ...backfill, running: false };
    emit("gladlog:learning:progress", {
      scanned: backfill.scanned,
      total: backfill.total,
    });
    // backfill finished → first consolidation
    withPermit(ownership.unasked(), maybeAutoConsolidate);
  }

  let pendingRefresh = false;
  function refreshRounds(): void {
    if (!deps.roundLobbies) return;
    if (backfill?.running) {
      pendingRefresh = true;
      return;
    }
    launch(true);
  }
  function launch(roundsOnly: boolean): void {
    mkdirSync(deps.learningDir, { recursive: true });
    void runBackfill(roundsOnly)
      .then(() => {
        if (pendingRefresh) {
          pendingRefresh = false;
          refreshRounds();
        }
      })
      .catch((err) => {
        if (backfill) backfill.running = false;
        emit("gladlog:learning:error", {
          message: err instanceof Error ? err.message : String(err),
        });
      });
  }
  return {
    init(): void {
      if (!existsSync(backfillMarker)) launch(false);
      else refreshRounds();
    },
    refreshRounds,
    /** analysis write hook (spec §1): called after a round analysis is
     * persisted. Fails silently — a ledger write must never disturb the main
     * analysis flow. */
    hasPendingRounds: () => pending.size > 0,
    recordAnalysis(e: LiveAnalysis): void {
      try {
        const at = Date.now();
        const round = deps.roundLobbies?.().get(e.matchId);
        const run = liveRun(e, at, round);
        if (!run) {
          if (deps.roundLobbies && !round)
            pending.set(e.matchId, { event: e, at });
          return;
        }
        pending.delete(e.matchId);
        ledger.append([run]);
        maybeAutoConsolidate();
      } catch {
        /* best-effort */
      }
    },
    /** The user's click. */
    consolidate: byClick("learning again", consolidate),
    async getRules(): Promise<RulesDoc | null> {
      const stored = readRulesDoc();
      if (!stored) return null;
      // The page's copy: a category main does not know leaves as "other", and
      // so does the rule id minted from it (patternId).
      const doc: RulesDoc = {
        ...stored,
        rules: stored.rules
          .filter((r) => typeof r === "object" && r !== null)
          .map((r, i) => {
            const category = pageCategory(r.category);
            return category === OTHER_CATEGORY
              ? { ...r, category, ruleId: `${category}#${i}` }
              : r;
          }),
      };
      if (!doc.rules.length || !deps.roundLobbies) return doc;
      const rounds = deps.roundLobbies();
      const evidenceRounds: NonNullable<RulesDoc["evidenceRounds"]> = {};
      for (const rule of doc.rules) {
        for (const id of rule.evidence) {
          const round = rounds.get(id);
          if (round)
            evidenceRounds[id] = { lobbyId: round.lobbyId, index: round.index };
        }
      }
      return { ...doc, evidenceRounds };
    },
    async getState(): Promise<LearningState> {
      const { matches, badLines } = ledger.read();
      return {
        backfill,
        consolidating,
        ledgerMatches: matches.length,
        badLines,
        lastConsolidatedAt: readRulesDoc()?.updatedAt ?? null,
      };
    },
  };
}
export type LearningService = ReturnType<typeof createLearningService>;

/** The ledger's win flag for a meta.json: true / false / null (even). */
export function ledgerWin(meta: {
  result?: string;
  kind?: string;
  roundStats?: ReadonlyArray<StoredRound>;
  roundOutcomesMarked?: boolean;
}): boolean | null {
  const o = matchOutcome({
    kind: meta.kind,
    result: String(meta.result ?? ""),
    roundStats: meta.roundStats,
    roundOutcomesMarked: meta.roundOutcomesMarked,
  });
  return o === 0 ? null : o > 0;
}
