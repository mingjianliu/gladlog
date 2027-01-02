import { recordProductionFailure } from "@gladlog/analysis/src/utils/productionDiagnostics";
import { randomUUID } from "crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { join } from "path";

import {
  type AiBackend,
  type AiModelSelection,
  isCliAiBackend,
  isKnownModel,
  resolveAiModel,
} from "../shared/aiModels";
import {
  analysisCachePath,
  splitSlotKey,
  toSlottedDoc,
} from "../shared/analysisCache";
import {
  CHAT_STOPPED_MESSAGE,
  type ChatEvidence,
} from "../shared/chatProtocol";
import { type Language, translate } from "../shared/i18n/index";
import { PROMPT_VERSION } from "../shared/promptVersion";
import {
  type AiLanguage,
  type AnthropicLike,
  buildCoachSystemPrompt,
} from "./ai";
import { API_MAX_TOKENS } from "./aiBudgets";
import { byClick } from "./aiQuit";
import { type AnalysisResult, selfReviewMatches } from "./analysis";
import {
  chatEventMenu,
  citedByTurn,
  parseAnalysisSteps,
  readChatEvidence,
  splitAnalysisBlock,
  withAnalysisBlockInstruction,
} from "./coachChatAnalysis";
import {
  agyClientFactory,
  asAiJob,
  claudeCliClientFactory,
  type CliChatBackend,
  codebuddyClientFactory,
  codexClientFactory,
  continueCliChat,
  mayStillRun,
} from "./localAiBackends";
import { appendMatchTurn } from "./matchRecord";

export type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  at: number;
};
/** This backend's thread in the other language's chat file, shown read-only
 * with a language label when the current language has no thread yet (spec
 * §6.13, codex A#5). New sends still go to the current language's thread. */
export type ChatHistory = {
  contentLang: Language;
  model: string;
  messages: ChatMessage[];
};
export type ChatState =
  | { status: "unsupported" } // the current backend is not a CLI
  | { status: "not-ready"; history?: ChatHistory } // this CLI has neither an analysis of this round carrying a sessionId nor an existing thread
  | {
      status: "ready";
      backend: string;
      model: string;
      messages: ChatMessage[];
      busy: boolean;
      /** Only when `messages` is empty (no current-language thread). */
      history?: ChatHistory;
    };
export type ChatSendResult =
  | { status: "ok"; reply: string }
  | { status: "need-reseed" } // resume failed and this call carried no seed: the renderer builds a seed and calls again
  // the language pinned when the user sent is not the language of the thread
  // main would write (the setting changed in between): nothing was written
  | { status: "lang-mismatch" }
  | { status: "busy" | "unsupported" | "not-ready" }
  | { status: "error"; message: string };
type ChatSeed = {
  richContext: string;
  spec: string;
  ownerName?: string;
  findingsSummary: string;
};

/** Cap on messages spliced into a re-sent seed / history (spec: anything older
 * is truncated with a note). */
const SEED_HISTORY_MAX = 30;

const chatPath = (matchesDir: string, matchId: string, lang: string) =>
  join(matchesDir, matchId, `coachChat.${lang}.json`);

type ChatThread = {
  sessionId: string;
  model: string;
  messages: ChatMessage[];
};
type ChatDoc = { version: 1; threads: Record<string, ChatThread> };

function readDoc(p: string): ChatDoc {
  try {
    const raw = JSON.parse(readFileSync(p, "utf-8"));
    if (raw?.version === 1 && raw.threads) return raw as ChatDoc;
  } catch {
    /* first time */
  }
  return { version: 1, threads: {} };
}

function writeDoc(
  matchesDir: string,
  matchId: string,
  p: string,
  doc: ChatDoc,
) {
  mkdirSync(join(matchesDir, matchId), { recursive: true });
  const tmp = p + ".tmp";
  writeFileSync(tmp, JSON.stringify(doc), "utf-8");
  renameSync(tmp, p);
}

/** The newest analysis slot for this CLI backend that carries a sessionId and is
 * on the current prompt version — and of the kind the AI self-review setting
 * asks for (selfReviewMatches, the analysis panel's own cache predicate):
 * otherwise, after the setting is toggled, the panel shows "not analyzed"
 * while chat resumes the other kind's session (codex review 50-SR-01 #4). */
function findAnalysisSession(
  matchesDir: string,
  matchId: string,
  lang: AiLanguage,
  backend: string,
  selfReviewOn: boolean,
): { sessionId: string; model: string } | null {
  let raw: unknown = null;
  try {
    raw = JSON.parse(
      readFileSync(analysisCachePath(matchesDir, matchId, lang), "utf-8"),
    );
  } catch {
    return null;
  }
  const doc = toSlottedDoc<AnalysisResult>(raw, "legacy:unknown");
  if (!doc) return null;
  let best: { sessionId: string; model: string; createdAt: number } | null =
    null;
  for (const [key, slot] of Object.entries(doc.slots)) {
    const split = splitSlotKey(key);
    if (!split || split.backend !== backend) continue;
    if (slot.promptVersion !== PROMPT_VERSION) continue;
    if (!selfReviewMatches(slot.result, selfReviewOn)) continue;
    // A reviewed result stores no session when the review call's own was not
    // captured (analysis.ts: the first round's would remember the unreviewed
    // wording). It is still an analysis to chat about: "" = ready, but the
    // first question goes through reseeding (send → need-reseed) — codex
    // review 50-SR-02 #3. Older results without a session stay not-ready.
    // `||`: a stored "" is no session either (codex review 50-SR-03 #3).
    const sid =
      slot.result?.sessionId ||
      (slot.result?.selfReview?.status === "reviewed" ? "" : undefined);
    if (sid === undefined) continue;
    if (!best || slot.createdAt > best.createdAt)
      best = { sessionId: sid, model: split.model, createdAt: slot.createdAt };
  }
  return best ? { sessionId: best.sessionId, model: best.model } : null;
}

export function createCoachChatService(deps: {
  getSettings: () => {
    aiBackend?: AiBackend;
    aiBackendCommand?: string | null;
    aiModels?: AiModelSelection | null;
    language?: Language | null;
    aiSelfReview?: boolean;
  };
  matchesDir: string;
  /** Test injection; production uses the real localAiBackends function. */
  chatRunner?: typeof continueCliChat;
  seedClient?: (
    backend: CliChatBackend,
    cmd?: string,
    lang?: Language,
  ) => AnthropicLike;
}): {
  getState(matchId: string): Promise<ChatState>;
  send(input: {
    matchId: string;
    question: string;
    /** The UI language pinned when the user pressed send; the retry after
     * need-reseed reuses it. Refused when missing or not the language of the
     * thread main would write (codex B2#1). */
    lang: Language;
    seed?: ChatSeed;
    /** What the answer's analysis steps may cite (GH #262); citations are
     * stored only when this confirms them. */
    evidence?: ChatEvidence;
  }): Promise<ChatSendResult>;
  cancel(matchId: string): Promise<void>;
} {
  const inFlight = new Map<string, AbortController>();
  const factories: Record<
    CliChatBackend,
    (o: { cmd?: string; lang?: Language }) => AnthropicLike
  > = {
    claudeCli: claudeCliClientFactory,
    agy: agyClientFactory,
    codex: codexClientFactory,
    codebuddy: codebuddyClientFactory,
  };
  const seedClient =
    deps.seedClient ??
    ((backend: CliChatBackend, cmd?: string, lang?: Language) =>
      factories[backend]({ cmd, lang }));
  const chatRunner = deps.chatRunner ?? continueCliChat;

  const ctx = () => {
    const s = deps.getSettings();
    const backend = (s.aiBackend ?? "anthropic") as string;
    return {
      s,
      backend,
      lang: s.language ?? "zh",
      selfReviewOn: s.aiSelfReview === true,
      cmd: s.aiBackendCommand || undefined,
      // Single-source predicate (final review F3): shares the same
      // shared/aiModels.ts constant with analysis.ts's isCliBackend instead of
      // each maintaining its own claudeCli/agy/codex list.
      isCli: isCliAiBackend(backend),
    };
  };

  async function seedNewSession(p: {
    backend: CliChatBackend;
    cmd?: string;
    lang: AiLanguage;
    model: string;
    seed: ChatSeed;
    history: ChatMessage[];
    question: string;
    /** The event menu a new session needs to cite event ids ("" = none). */
    eventMenu: string;
    signal: AbortSignal;
  }): Promise<{ sessionId: string; reply: string }> {
    const hist = p.history.slice(-SEED_HISTORY_MAX);
    const histText = hist
      .map((m) => `${m.role === "user" ? "User" : "Coach"}: ${m.content}`)
      .join("\n");
    const prompt = [
      `You previously analyzed this ${p.seed.spec} match and produced these findings:`,
      p.seed.findingsSummary,
      ``,
      `Full match context:`,
      p.seed.richContext,
      ``,
      ...(p.eventMenu ? [`Event menu of this match:`, p.eventMenu, ``] : []),
      ...(histText
        ? [
            p.history.length > SEED_HISTORY_MAX
              ? `Earlier conversation (older turns omitted):`
              : `Earlier conversation:`,
            histText,
            ``,
          ]
        : []),
      `The user now asks: ${withAnalysisBlockInstruction(p.question)}`,
    ].join("\n");
    const client = seedClient(p.backend, p.cmd, p.lang);
    const hint = p.backend === "claudeCli" ? randomUUID() : undefined;
    let reply = "";
    let sessionId: string | undefined;
    for await (const ev of client.stream({
      model: p.model,
      max_tokens: API_MAX_TOKENS.coachChat,
      // Follow-up chat is rendered as Markdown in the bubble (derive/markdown),
      // so it asks for structure the renderer understands. The other call sites
      // of this prompt want JSON and leave the flag off.
      system: buildCoachSystemPrompt(p.lang, { markdown: true }),
      messages: [{ role: "user", content: prompt }],
      // Final review F1: stopping during the seeding phase used not to kill the
      // CLI child process — seedNewSession took a signal parameter but never
      // passed it down, so pressing "stop" left the child running to completion
      // in the background. It is now forwarded to client.stream; all three
      // local CLI factories relay it via the Runner's 4th argument to
      // defaultRun, which really does SIGKILL.
      signal: p.signal,
      ...(hint ? { sessionIdHint: hint } : { captureSession: true }),
    })) {
      if (ev.delta) reply += ev.delta;
      if (ev.sessionId) sessionId = ev.sessionId;
    }
    if (!sessionId)
      throw new Error(translate(p.lang, "errors.chat.seedNoSession"));
    return { sessionId, reply };
  }

  return {
    async getState(matchId: string): Promise<ChatState> {
      const { backend, lang, isCli, selfReviewOn } = ctx();
      if (!isCli) return { status: "unsupported" };
      const doc = readDoc(chatPath(deps.matchesDir, matchId, lang));
      const thread = doc.threads[backend];
      if (thread)
        return {
          status: "ready",
          backend,
          model: thread.model,
          messages: thread.messages,
          busy: inFlight.has(matchId),
        };
      // No thread in this language: this backend's thread from the other
      // language, as read-only labelled history (spec §6.13).
      const otherLang: Language = lang === "zh" ? "en" : "zh";
      const otherThread = readDoc(chatPath(deps.matchesDir, matchId, otherLang))
        .threads[backend];
      const history: ChatHistory | undefined =
        otherThread && otherThread.messages.length > 0
          ? {
              contentLang: otherLang,
              model: otherThread.model,
              messages: otherThread.messages,
            }
          : undefined;
      const sess = findAnalysisSession(
        deps.matchesDir,
        matchId,
        lang,
        backend,
        selfReviewOn,
      );
      if (!sess)
        return history
          ? { status: "not-ready", history }
          : { status: "not-ready" };
      return {
        status: "ready",
        backend,
        model: sess.model,
        messages: [],
        busy: inFlight.has(matchId),
        ...(history ? { history } : {}),
      };
    },

    send: asAiJob(
      byClick(
        "coach chat",
        async function (input: {
          matchId: string;
          question: string;
          lang: Language;
          seed?: ChatSeed;
          evidence?: ChatEvidence;
        }): Promise<ChatSendResult> {
          const { backend, lang, cmd, isCli, selfReviewOn } = ctx();
          if (!isCli) return { status: "unsupported" };
          // The thread written below is this language's: a question (and seed)
          // pinned in another language, or untagged, must not land in it.
          if (input.lang !== lang) return { status: "lang-mismatch" };
          // The input crosses the IPC untyped; a question that is not text would
          // be written into the thread and the match record as-is.
          if (typeof input.question !== "string")
            return { status: "error", message: "question must be a string" };
          if (inFlight.has(input.matchId)) return { status: "busy" };
          const askedAt = Date.now();
          const evidence = readChatEvidence(input.evidence);
          const path = chatPath(deps.matchesDir, input.matchId, lang);
          const doc = readDoc(path);
          let thread = doc.threads[backend];
          if (!thread) {
            const sess = findAnalysisSession(
              deps.matchesDir,
              input.matchId,
              lang,
              backend,
              selfReviewOn,
            );
            if (!sess && !input.seed) return { status: "not-ready" };
            thread = {
              sessionId: sess?.sessionId ?? "",
              model:
                sess?.model ??
                resolveAiModel({
                  aiBackend: backend as AiBackend,
                  aiModels: deps.getSettings().aiModels,
                }),
              messages: [],
            };
          }
          // The stored name goes on a command line. One this app does not offer
          // (retired, or a damaged file) is not resumed: a new session starts, on
          // the model in the settings, with the messages so far.
          if (!isKnownModel(backend, thread.model))
            thread = {
              ...thread,
              sessionId: "",
              model: resolveAiModel({
                aiBackend: backend as AiBackend,
                aiModels: deps.getSettings().aiModels,
              }),
            };
          const ac = new AbortController();
          inFlight.set(input.matchId, ac);
          try {
            let reply: string;
            if (input.seed) {
              // Self-healing / no-session seeding: a fresh session whose seed
              // carries context + conclusions + history + the new question
              const seeded = await seedNewSession({
                backend: backend as CliChatBackend,
                cmd,
                lang,
                model: thread.model,
                seed: input.seed,
                history: thread.messages,
                question: input.question,
                eventMenu: chatEventMenu(evidence),
                signal: ac.signal,
              });
              thread.sessionId = seeded.sessionId;
              reply = seeded.reply;
            } else if (!thread.sessionId) {
              // Nothing to resume (a reviewed analysis without a captured
              // session): the renderer builds a seed and calls again.
              return { status: "need-reseed" };
            } else {
              try {
                reply = await chatRunner({
                  backend: backend as CliChatBackend,
                  cmd,
                  sessionId: thread.sessionId,
                  question: withAnalysisBlockInstruction(input.question),
                  model: thread.model,
                  signal: ac.signal,
                  lang,
                });
              } catch (err) {
                if (ac.signal.aborted)
                  return { status: "error", message: CHAT_STOPPED_MESSAGE };
                // a new session would be a second call beside this one
                if (mayStillRun(err)) throw err;
                return { status: "need-reseed" }; // the renderer builds a seed and calls again
              }
            }
            if (ac.signal.aborted)
              return { status: "error", message: CHAT_STOPPED_MESSAGE };
            // The reply carries the analysis block the question asked for
            // (coachChatAnalysis.ts). The player sees, and the thread keeps, the
            // answer without it; the steps go into the match record below.
            const { answer, block } = splitAnalysisBlock(reply);
            const now = Date.now();
            thread.messages = [
              ...thread.messages,
              { role: "user", content: input.question, at: now },
              { role: "assistant", content: answer, at: now },
            ];
            doc.threads[backend] = thread;
            writeDoc(deps.matchesDir, input.matchId, path, doc);
            // The match record (GH #262): one turn per answered question, with
            // the backend and model that actually answered, the analysis steps
            // the reply's block gave (none when it is missing or unreadable) and
            // the citations the match confirms. Best-effort: the thread above is
            // what the chat itself reads.
            try {
              const steps = parseAnalysisSteps(block, evidence);
              appendMatchTurn(deps.matchesDir, input.matchId, {
                turnId: randomUUID(),
                askedAt,
                backend,
                model: thread.model,
                question: input.question,
                analysis: steps,
                answer,
                cited: citedByTurn(steps, evidence),
                promptVersion: PROMPT_VERSION,
              });
            } catch {
              recordProductionFailure("coachChat.writeTurn");
              /* a failed record write must not fail an answered question */
            }
            return { status: "ok", reply: answer };
          } catch (err) {
            return {
              status: "error",
              message: err instanceof Error ? err.message : String(err),
            };
          } finally {
            inFlight.delete(input.matchId);
          }
        },
      ),
    ),

    async cancel(matchId: string): Promise<void> {
      inFlight.get(matchId)?.abort();
    },
  };
}
