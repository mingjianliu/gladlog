import { randomUUID } from "node:crypto";

import {
  type AiBackend,
  type AiModelSelection,
  hasApiKey,
  isCliAiBackend,
  resolveAiModel,
} from "../shared/aiModels";
import {
  ALL_MATCH_CAP,
  type CoachAsk,
  type CoachAskResult,
  type CoachConversation,
  type CoachConversationSummary,
  type CoachConversationView,
  type CoachMoment,
  type CoachMomentDetail,
  type CoachProgress,
  type CoachScope,
  type CoachTurn,
  emptyCoachLedger,
  nameHider,
  showNames,
} from "../shared/globalCoach";
import { type Language, translate } from "../shared/i18n/index";
import { PROMPT_VERSION } from "../shared/promptVersion";
import type { AiClientSettings } from "./ai";
import { aiErrorDetail, publicAiError } from "./aiErrors";
import { aiQuitting, byClick } from "./aiQuit";
import type { FactsSource } from "./globalCoachDb";
import type { CoachDbClient, QueryResult } from "./globalCoachDbClient";
import { openTalk as realOpenTalk, trimTranscript } from "./globalCoachModel";
import {
  checkMessage,
  MAX_REPLIES,
  parseReply,
  questionMessage,
  resultsMessage,
  systemPrompt,
} from "./globalCoachProtocol";
import { type CoachStore, titleOf } from "./globalCoachStore";
import { asAiJob } from "./localAiBackends";
import { appendMatchTurn } from "./matchRecord";

const MAX_QUESTION = 4_000;
/** Replies the check may take beyond the draft. */
const CHECK_REPLIES = 4;

type Match = { id: string; startTime: number };
type Settings = AiClientSettings & {
  aiModels?: AiModelSelection | null;
  language?: Language | null;
};

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The page's scope, or null when it is none. */
function readScope(v: unknown): CoachScope | null {
  const s = (v ?? {}) as Record<string, unknown>;
  switch (s.kind) {
    case "last":
      return { kind: "last", n: 10 };
    case "yesterday":
    case "all":
      return { kind: s.kind };
    case "match":
      return typeof s.matchId === "string"
        ? { kind: "match", matchId: s.matchId }
        : null;
    case "round":
      return typeof s.matchId === "string" && Number.isInteger(s.roundIndex)
        ? {
            kind: "round",
            matchId: s.matchId,
            roundIndex: s.roundIndex as number,
          }
        : null;
    default:
      return null;
  }
}

/** Answers questions across the stored matches, one at a time. */
export function createGlobalCoach(deps: {
  getSettings: () => Settings;
  matchesDir: string;
  /** Every stored match. */
  matches: () => Match[];
  dirOf: (id: string) => string | null;
  store: CoachStore;
  db: CoachDbClient;
  log: (line: string) => void;
  onProgress: (p: CoachProgress) => void;
  onChange: (c: CoachConversationView) => void;
  now?: () => Date;
  openTalk?: typeof realOpenTalk;
}) {
  const openTalk = deps.openTalk ?? realOpenTalk;
  const now = deps.now ?? (() => new Date());
  let running: { id: string; stop: AbortController } | null = null;
  /** Deleted while it was being answered. */
  const removed = new Set<string>();

  const backendOf = (s: Settings): AiBackend => s.aiBackend ?? "anthropic";
  const available = () => {
    const s = deps.getSettings();
    const backend = backendOf(s);
    if (isCliAiBackend(backend)) return true;
    return hasApiKey(s, backend);
  };

  const view = (c: CoachConversation): CoachConversationView => {
    const { transcript: _t, session: _s, ...rest } = c;
    return rest;
  };
  const save = (c: CoachConversation) => {
    if (removed.has(c.id)) return;
    deps.store.save(c);
    deps.onChange(view(c));
  };

  /** The matches of a scope, newest first, and what to call it. */
  const resolve = (scope: CoachScope) => {
    const all = [...deps.matches()].sort((a, b) => b.startTime - a.startTime);
    const yesterday = new Date(now());
    yesterday.setDate(yesterday.getDate() - 1);
    const one = (id: string) => all.filter((m) => m.id === id);
    const pick = (): [Match[], string] => {
      switch (scope.kind) {
        case "last":
          return [
            all.slice(0, scope.n),
            `the last ${scope.n} matches (a Solo Shuffle lobby is one match)`,
          ];
        case "yesterday":
          return [
            all.filter((m) => sameDay(new Date(m.startTime), yesterday)),
            "yesterday's matches",
          ];
        case "match":
          return [one(scope.matchId), "one match"];
        case "round":
          return [
            one(scope.matchId),
            `round ${scope.roundIndex + 1} of one match`,
          ];
        case "all":
          return [
            all.slice(0, ALL_MATCH_CAP),
            all.length > ALL_MATCH_CAP
              ? `the newest ${ALL_MATCH_CAP} of ${all.length} stored matches`
              : "all stored matches",
          ];
      }
    };
    const [matches, label] = pick();
    const sources = matches.flatMap((m): FactsSource[] => {
      const dir = deps.dirOf(m.id);
      return dir
        ? [
            {
              matchId: m.id,
              dir,
              startMs: m.startTime,
              ...(scope.kind === "round"
                ? { roundIndex: scope.roundIndex }
                : {}),
            },
          ]
        : [];
    });
    return { sources, label, latest: all[0], yesterday };
  };

  const noMatches = (
    scope: CoachScope,
    lang: Language,
    latest: Match | undefined,
    yesterday: Date,
  ) => {
    if (!latest) return translate(lang, "coach.noMatches.none");
    if (scope.kind !== "yesterday")
      return translate(lang, "coach.noMatches.gone");
    const date = (d: Date) =>
      d.toLocaleDateString(lang === "zh" ? "zh-CN" : "en-US", {
        month: "long",
        day: "numeric",
      });
    return translate(lang, "coach.noMatches.yesterday", {
      date: date(yesterday),
      last: date(new Date(latest.startTime)),
    });
  };

  /** Returns the tags of the players who were in it, for a question about a
   * single round. */
  async function answer(
    c: CoachConversation,
    turn: CoachTurn,
    signal: AbortSignal,
  ): Promise<Set<string>> {
    const settings = deps.getSettings();
    const lang = settings.language ?? "zh";
    let step = 0;
    const progress = (phase: CoachProgress["phase"]) =>
      deps.onProgress({ id: c.id, phase, step });

    let here = new Set<string>();
    progress("loading");
    // a player an earlier question met; the rest once the matches are read
    const hideNames = () => {
      turn.question = nameHider(c.ledger, { typed: true })(turn.question);
    };
    hideNames();
    const { sources, label, latest, yesterday } = resolve(turn.scope);
    if (sources.length === 0) {
      turn.answer = noMatches(turn.scope, lang, latest, yesterday);
      return here;
    }
    const opened = await deps.db.open(
      { matchesDir: deps.matchesDir, sources, ledger: c.ledger },
      signal,
    );
    signal.throwIfAborted();
    c.ledger = opened.ledger;
    turn.coverage = opened.coverage;
    hideNames();
    if (opened.coverage.matches === 0) {
      turn.answer = translate(lang, "coach.notReady", {
        n: opened.coverage.missing,
      });
      return here;
    }
    // an app in another language is told so by other instructions
    if (c.lang !== lang) c.session = null;
    c.lang = lang;
    c.transcript = trimTranscript(c.transcript, turn.id);

    const talk = openTalk({
      backend: turn.backend as AiBackend,
      model: turn.model,
      lang,
      system: systemPrompt({ lang, schema: opened.schema }),
      turnId: turn.id,
      session: c.session,
      transcript: c.transcript,
      settings,
      cmd: settings.aiBackendCommand || undefined,
      onUsage: (u) =>
        deps.log(
          `[coach] tokens: ${u.input} new, ${u.cached} from cache, ${u.written} to cache, ${u.output} out`,
        ),
    });
    if (!talk) throw new Error("no backend");
    const say = async (text: string, phase: "thinking" | "checking") => {
      step++;
      progress(phase);
      try {
        return parseReply(await talk.say(text, signal));
      } finally {
        c.session = talk.session();
      }
    };
    const run = async (sql: string): Promise<QueryResult | { error: string }> => {
      try {
        return await deps.db.query(sql, signal);
      } catch (e) {
        return { error: errorText(e) };
      }
    };
    const readMoments = async (sql: string | null) => {
      if (!sql) return null;
      try {
        return await deps.db.moments(sql, signal);
      } catch (e) {
        return { error: errorText(e) };
      }
    };

    const matches = await deps.db.query(
      "SELECT MIN(r) AS r, match_start, bracket, rounds_in_match, my_spec, allies || enemies FROM rounds GROUP BY match_id ORDER BY match_start DESC",
      signal,
    );
    here = new Set(String(matches.rows[0]?.[5]).match(/\{p\d+\}/g));
    let message = questionMessage({
      question: turn.question,
      now: now(),
      scope: label,
      coverage: opened.coverage,
      matches: matches.rows.map(([r, start, bracket, rounds, spec]) => ({
        r: r as number,
        start: start as string,
        bracket: bracket as string | null,
        rounds: rounds as number,
        spec: spec as string | null,
      })),
    });
    let phase: "thinking" | "checking" = "thinking";
    let asked = false;
    let limit = MAX_REPLIES;
    let draft: { text: string; moments: CoachMoment[] | null } | null = null;
    for (;;) {
      let reply: Awaited<ReturnType<typeof say>>;
      try {
        reply = await say(message, phase);
      } catch (e) {
        // the app is closing: an unchecked answer is better than none
        if (draft && aiQuitting() && !signal.aborted) break;
        throw e;
      }
      signal.throwIfAborted();
      if (reply.kind === "queries") {
        if (step >= limit) break;
        asked = true;
        progress("querying");
        const results = [];
        for (const sql of reply.sql) {
          signal.throwIfAborted();
          results.push(await run(sql));
        }
        signal.throwIfAborted();
        message = resultsMessage(results, step + 1 >= limit);
        continue;
      }
      if (!reply.text) break;
      const moments = await readMoments(reply.momentsSql);
      signal.throwIfAborted();
      const first = draft === null;
      draft = {
        text: reply.text,
        moments: moments && !("error" in moments) ? moments.moments : null,
      };
      if (!first || !asked) break;
      message = checkMessage(moments);
      phase = "checking";
      limit = step + CHECK_REPLIES;
    }
    if (!draft) {
      turn.status = "failed";
      turn.error = translate(lang, "coach.failed.noAnswer");
      return here;
    }
    turn.answer = draft.text;
    if (draft.moments && draft.moments.length > 0) turn.moments = draft.moments;
    return here;
  }

  const work = asAiJob(
    byClick(
      "global coach",
      async (c: CoachConversation, turn: CoachTurn, signal: AbortSignal) => {
        let here = new Set<string>();
        try {
          here = await answer(c, turn, signal);
          signal.throwIfAborted();
          if (turn.status === "pending") turn.status = "done";
        } catch (e) {
          // closing: stays as stored, and is offered again next time
          if (aiQuitting() && !signal.aborted) return;
          turn.status = signal.aborted ? "stopped" : "failed";
          if (!signal.aborted) {
            deps.log(`[coach] ${aiErrorDetail(e)}`);
            turn.error = publicAiError(
              e,
              turn.backend as AiBackend,
              deps.getSettings().language ?? "zh",
            ).message;
          }
        }
        if (turn.status !== "done") {
          delete turn.answer;
          delete turn.moments;
        }
        running = null;
        c.updatedAt = now().getTime();
        try {
          save(c);
          if (turn.status === "done") keepInMatch(c, turn, here);
        } catch (e) {
          deps.log(`[coach] could not save: ${errorText(e)}`);
          deps.onChange(view(c));
        }
      },
    ),
  );

  /** A question about one round also belongs to that round's own record. */
  const keepInMatch = (
    c: CoachConversation,
    turn: CoachTurn,
    here: Set<string>,
  ) => {
    const { scope } = turn;
    if (removed.has(c.id)) return;
    const round = c.ledger.rounds.find((r) =>
      scope.kind === "round"
        ? r.matchId === scope.matchId && r.roundIndex === scope.roundIndex
        : // a 2v2 or 3v3 has one round only
          scope.kind === "match" &&
          r.matchId === scope.matchId &&
          r.roundsInMatch === 1,
    );
    if (!round) return;
    // Names, as the record has always had them. Someone from another match
    // stays nameless: read back with this round's players only, the name
    // would reach the model (globalCoachDb.ts, `talks`).
    const named = (text: string) =>
      showNames(
        text.replace(/\{p\d+\}/g, (tag) =>
          here.has(tag) ? tag : translate(c.lang, "coach.someone"),
        ),
        c.ledger,
      );
    appendMatchTurn(deps.matchesDir, round.roundId, {
      turnId: turn.id,
      askedAt: turn.askedAt,
      backend: turn.backend,
      model: turn.model,
      question: named(turn.question),
      answer: named(turn.answer ?? ""),
      promptVersion: PROMPT_VERSION,
    });
  };

  return {
    available,
    list: (): CoachConversationSummary[] => deps.store.list(),
    get(id: string): CoachConversationView | null {
      const c = deps.store.get(id);
      return c && view(c);
    },
    remove(id: string): void {
      if (running?.id === id) {
        removed.add(id);
        running.stop.abort(new Error("aborted"));
      }
      deps.store.remove(id);
    },
    /** Answers at once; the answer itself comes through `onChange`. */
    async ask(input: CoachAsk): Promise<CoachAskResult> {
      const scope = readScope(input?.scope);
      const question =
        typeof input?.question === "string" ? input.question.trim() : null;
      if (!scope || question === null || question.length > MAX_QUESTION)
        return { status: "invalid" };
      const old = input.id === null ? null : deps.store.get(String(input.id));
      if (input.id !== null && !old) return { status: "invalid" };
      const again = input.retry
        ? old?.turns.find((t) => t.id === input.retry && t.status !== "done")
        : undefined;
      if (input.retry ? !again : question === "") return { status: "invalid" };
      if (!available()) return { status: "unsupported" };
      if (running) return { status: "busy" };

      const settings = deps.getSettings();
      const backend = backendOf(settings);
      const model = resolveAiModel(settings);
      const at = now().getTime();
      const c: CoachConversation = old ?? {
        v: 1,
        id: randomUUID(),
        title: titleOf(question),
        createdAt: at,
        updatedAt: at,
        lang: settings.language ?? "zh",
        session: null,
        ledger: emptyCoachLedger(),
        turns: [],
        transcript: [],
      };
      const turn: CoachTurn = again ?? {
        id: randomUUID(),
        askedAt: at,
        question,
        scope,
        status: "pending",
        backend,
        model,
      };
      if (again) {
        Object.assign(again, { status: "pending", backend, model });
        delete again.error;
      } else c.turns.push(turn);
      c.updatedAt = at;

      const stop = new AbortController();
      running = { id: c.id, stop };
      try {
        save(c);
      } catch (e) {
        running = null;
        deps.log(`[coach] could not save: ${errorText(e)}`);
        return { status: "invalid" };
      }
      void work(c, turn, stop.signal);
      return { status: "started", id: c.id, turnId: turn.id };
    },
    /** What happened around every moment of an answer, in their order. */
    async details(
      id: string,
      turnId: string,
    ): Promise<(CoachMomentDetail | null)[]> {
      const c = deps.store.get(id);
      const moments = c?.turns.find((t) => t.id === turnId)?.moments;
      if (!c || !moments) return [];
      const dirs: Record<string, string> = {};
      for (const m of moments) {
        const matchId = c.ledger.rounds[m.r - 1]?.matchId;
        const dir = matchId && deps.dirOf(matchId);
        if (dir) dirs[matchId] = dir;
      }
      return deps.db.details({ dirs, ledger: c.ledger, moments });
    },
    /** The player pressed stop. */
    stop(): void {
      running?.stop.abort(new Error("aborted"));
    },
  };
}

export type GlobalCoach = ReturnType<typeof createGlobalCoach>;
