import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import {
  CHAT_STOPPED_MESSAGE,
  type ChatEvidence,
} from "../../../../shared/chatProtocol";
import type { Language } from "../../../../shared/i18n/index";
import { loadAnalysisData } from "../../analysisData";
import { bridge } from "../../bridge";
import { useT } from "../../i18n/LangProvider";
import { buildAnalysisInput } from "../derive/analysisInput";
import { buildChatEvidence } from "../derive/chatEvidence";
import { renderMarkdown } from "../derive/markdown";
import type { ReportSource } from "../derive/types";
import { ReloadWindowButton } from "./AnalysisDataNotice";
import { ContentLangBadge } from "./ContentLangBadge";
import { RoundInspector } from "./RoundInspector";

type ChatMessage = { role: "user" | "assistant"; content: string; at: number };
/** The other language's thread, read-only (main/coachChat.ts ChatHistory). */
type ChatHistory = {
  contentLang: Language;
  model: string;
  messages: ChatMessage[];
};
type ChatState =
  | { status: "unsupported" }
  | { status: "not-ready"; history?: ChatHistory }
  | {
      status: "ready";
      backend: string;
      model: string;
      messages: ChatMessage[];
      busy: boolean;
      history?: ChatHistory;
    };

/**
 * Coach follow-up card (spec 2026-08-02): mounted in the AI view, it continues
 * the conversation on top of this run's analysis session.
 * A small state machine — unsupported (non-CLI backend) / not-ready (no
 * resumable session yet) / ready (message list + input box). Stub discipline:
 * when the bridge().chat surface is missing the card renders null (rather than
 * blowing up the whole AI view).
 */
export function CoachChatCard({
  source,
  matchId,
  rich,
  registerDraft,
}: {
  registerDraft?: (write: ((text: string) => void) | null) => void;
  source: ReportSource;
  matchId: string;
  /** Optional per-passage rich-text renderer (inlineRich.makeRichText) so spell
   * names inside Markdown keep their icons. Without it the reply still renders
   * as Markdown, just without icons. */
  rich?: (text?: string | null) => ReactNode;
}) {
  const { lang, t } = useT();
  const [chatState, setChatState] = useState<ChatState | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** the failed question never left: the analysis tables did not load */
  const [notSent, setNotSent] = useState(false);
  const [draft, setDraft] = useState("");
  const [available, setAvailable] = useState(true);
  const msgsRef = useRef<HTMLDivElement | null>(null);
  // "Stop" pressed during a send. main can only cancel a request it has;
  // while doSend is still preparing one (loading the analysis tables,
  // building the evidence or the seed) the press is remembered on that
  // send's own token and checked before each call to main. One token per
  // send: the card stays mounted across Solo Shuffle rounds, and a stop in
  // one round must not reach a send still preparing in another.
  const sendRef = useRef<{ stopped: boolean } | null>(null);

  async function refresh() {
    try {
      const s = await bridge().chat.getState(matchId);
      setChatState(s);
      setAvailable(true);
    } catch {
      setAvailable(false);
    }
  }

  useEffect(() => {
    // Fix for state leaking across matches (final review F4): when matchId
    // changes, the leftover in-flight marker / failure marker / unsent draft all
    // belong to the previous conversation and must be cleared — otherwise
    // match1's failure/pending renders inside match2's chat card.
    setPending(null);
    setFailed(null);
    setDraft("");
    void refresh();
    let off: (() => void) | undefined;
    try {
      off = bridge().analysis?.onDone?.(() => void refresh());
    } catch {
      /* Silent when the surface is missing — degrade to refreshing on
         mount / matchId change */
    }
    return () => off?.();
    // `lang`: main reads the chat file of the current language, so a switch
    // must re-read it (codex B2#6) -- otherwise the old language's messages
    // stay on screen unlabelled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId, lang]);

  useEffect(() => {
    if (msgsRef.current)
      msgsRef.current.scrollTop = msgsRef.current.scrollHeight;
  }, [chatState, pending]);

  const writable = available && chatState?.status === "ready" && !pending;
  useEffect(() => {
    if (!registerDraft || !writable) return;
    registerDraft((text) =>
      setDraft((old) => (old ? old + "\n" + text : text)),
    );
    return () => registerDraft(null);
  }, [registerDraft, writable, matchId, lang]);
  if (!available) return null;
  if (!chatState) return null;

  /**
   * `fromDraft` (final review B1): whether this call is a "send from the
   * current draft box" — only that entry point is allowed to touch the draft
   * state. The retry button passes false: it sends the old text captured in
   * `failed`, not the current draft. The old implementation called
   * `setDraft("")` unconditionally at the top of doSend, so a new question the
   * user typed while a failure bubble was showing got wiped the instant they
   * hit "retry" — the same defect F6a fixed, reopened through the retry entry
   * point. This time "clear the draft" is scoped to the call site that actually
   * owns the draft.
   */
  async function doSend(question: string, fromDraft: boolean) {
    // The language is pinned at send (codex B2#1): the need-reseed retry
    // reuses it, and main refuses it when it is no longer the language of the
    // thread it would write -- a switch mid-flight must not put this
    // question, or a seed from the other language, into the new thread.
    const sendLang: Language = lang;
    const thisSend = { stopped: false };
    sendRef.current = thisSend;
    // Same outcome as a stop main reports (see the branch below).
    const stoppedEarly = () => {
      if (!thisSend.stopped) return false;
      if (fromDraft) setDraft(question);
      else setFailed(question);
      setPending(null);
      return true;
    };
    setPending(question);
    setFailed(null);
    setNotSent(false);
    // Fix for the in-flight draft being wiped (final review F6a): the clear
    // moved to the start of the send instead of waiting for a successful
    // response — the local parameter `question` already captured the text to
    // send and is used throughout, so we no longer depend on the draft state
    // surviving. That way a new draft the user types while the request is in
    // flight is not overwritten after the fact by "send succeeded". We clear
    // only when this send came from the draft (fromDraft) — see the note above.
    if (fromDraft) setDraft("");
    try {
      // Without the tables there is no evidence to cite and none to check the
      // answer against, and the turn is paid for and kept: nothing is sent.
      try {
        await loadAnalysisData();
      } catch {
        setNotSent(true);
        setFailed(question);
        setPending(null);
        return;
      }
      // What the answer may cite (GH #262): built once per send from the
      // same analysis input the findings prompt came from, and sent with
      // both the first call and the reseed retry. null (no owner, a trimmed
      // document) only means the turn is stored without citations.
      let evidence: ChatEvidence | undefined;
      try {
        evidence = buildChatEvidence(source, matchId) ?? undefined;
      } catch {
        /* the question is still sent */
      }
      if (stoppedEarly()) return;
      let r = await bridge().chat.send({
        matchId,
        question,
        lang: sendLang,
        evidence,
      });
      if (r.status === "need-reseed") {
        const input = buildAnalysisInput(source, matchId);
        const cached = (await bridge().analysis.getCached(matchId)) as {
          findings?: Array<{ title: string; explanation?: string }>;
          contentLang?: string;
        } | null;
        // getCached may hand back the other language's result for display
        // (spec §6.13); a coach thread in the pinned language must not be
        // seeded with it.
        const sameLang = (cached?.contentLang ?? sendLang) === sendLang;
        const findingsSummary =
          ((sameLang ? cached?.findings : undefined) ?? [])
            .map((f, i) => `${i + 1}. ${f.title} — ${f.explanation ?? ""}`)
            .join("\n") || "(none)";
        if (!input) {
          setFailed(question);
          setPending(null);
          return;
        }
        if (stoppedEarly()) return;
        r = await bridge().chat.send({
          matchId,
          question,
          lang: sendLang,
          seed: {
            richContext: input.richContext,
            spec: input.spec,
            ownerName: input.ownerName,
            findingsSummary,
          },
          evidence,
        });
      }
      if (r.status === "ok") {
        // Optimistic-echo lifecycle (final review F5, round-two B2 fix): we no
        // longer keep a separate `optimistic` array. That design assumed only
        // doSend's own refresh() would pull in the turn that was just
        // persisted, but the analysis:onDone listener (see the effect above)
        // triggers refresh() too; if it lands between setOptimistic(add) and
        // setOptimistic([]), the server messages already contain the turn while
        // optimistic has not been cleared, so `[...messages, ...optimistic]`
        // flashes a duplicated bubble for one frame. The fix: never go through
        // optimistic at all — keep `pending` (the question bubble + "coach is
        // thinking") up until this call's own refresh() completes
        // (the setPending(null) before the finally below). Any concurrent
        // refresh() landing then merely refreshes chatState early and cannot
        // fight a separately maintained optimistic array.
        await refresh();
      } else if (r.status === "error" && r.message === CHAT_STOPPED_MESSAGE) {
        // Fix for cancels being mislabeled as failures (final review F6b):
        // pressing "stop" is a neutral action, not a failure — it must not
        // enter the failed+retry UI; we just drop this pending bubble. When the
        // send came from the draft we hand the question text back to the input
        // box so the user can edit/resend it directly; when it came from
        // "retry" (final review B1) we do NOT touch the draft — that is another
        // message's draft — and fall back to the failed state so the user can
        // press "retry" again.
        if (fromDraft) setDraft(question);
        else setFailed(question);
      } else {
        setFailed(question);
      }
    } catch {
      setFailed(question);
    }
    setPending(null);
  }

  if (chatState.status === "unsupported") {
    return (
      <div className="coach-chat-card" data-testid="coach-chat-card">
        <div className="coach-chat-empty">{t("report.chat.needsCli")}</div>
      </div>
    );
  }
  // Coach replies are Markdown (see derive/markdown): they routinely come back
  // with **bold** / headings / lists / tables, which used to reach the user as
  // literal characters. The user's own turn stays plain text — what they typed
  // is what they should see, not something re-interpreted as markup.
  const renderCoachReply = (content: string) =>
    renderMarkdown(content, rich ? (s: string) => rich(s) : undefined);
  const renderMessage = (m: ChatMessage, i: number) => (
    <div
      key={i}
      className={
        m.role === "user"
          ? "coach-chat-msg coach-chat-msg--user"
          : "coach-chat-msg coach-chat-msg--coach"
      }
    >
      {m.role === "assistant" ? renderCoachReply(m.content) : m.content}
    </div>
  );
  // The other language's conversation (spec §6.13): shown as stored, read-only,
  // under its language label; new sends start this language's thread.
  const history = chatState.history;
  const historyBlock = history ? (
    <div
      className="coach-chat-history"
      data-testid="coach-chat-history"
      data-content-lang={history.contentLang}
    >
      <ContentLangBadge contentLang={history.contentLang} />
      {history.messages.map(renderMessage)}
    </div>
  ) : null;

  if (chatState.status === "not-ready") {
    return (
      <div className="coach-chat-card" data-testid="coach-chat-card">
        {historyBlock && <div className="coach-chat-msgs">{historyBlock}</div>}
        <div className="coach-chat-empty">{t("report.chat.notReady")}</div>
      </div>
    );
  }

  return (
    <div className="coach-chat-card" data-testid="coach-chat-card">
      <div className="coach-chat-head">
        {chatState.backend} · {chatState.model}{" "}
        <RoundInspector
          source={source}
          append={(text) => setDraft((old) => (old ? old + "\n" + text : text))}
        />
      </div>
      <div className="coach-chat-msgs" ref={msgsRef} tabIndex={0}>
        {historyBlock}
        {chatState.messages.map(renderMessage)}
        {pending && (
          <div className="coach-chat-msg coach-chat-msg--user">{pending}</div>
        )}
        {pending && (
          <div className="coach-chat-msg coach-chat-msg--coach coach-chat-thinking">
            {t("report.chat.thinking")}
          </div>
        )}
        {failed && (
          <div className="coach-chat-msg coach-chat-msg--user coach-chat-failed">
            {failed}
            <span className="coach-chat-fail-text">
              {t(notSent ? "report.data.notSent" : "report.chat.sendFailed")}
            </span>
            {notSent && <ReloadWindowButton />}
            <button
              className="coach-chat-retry"
              onClick={() => void doSend(failed, false)}
            >
              {t("report.common.retry")}
            </button>
          </div>
        )}
      </div>
      <div className="coach-chat-input-row">
        {/* A placeholder is not a label (axe: form elements must have labels).
            This card was never part of any visual/axe scene, which is why it
            went unnoticed. */}
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={t("report.chat.placeholder")}
          aria-label={t("report.chat.inputAria")}
        />
        {pending ? (
          <button
            onClick={() => {
              if (sendRef.current) sendRef.current.stopped = true;
              void bridge().chat.cancel(matchId);
            }}
          >
            {t("report.chat.stop")}
          </button>
        ) : (
          <button
            disabled={!draft.trim()}
            onClick={() => {
              const q = draft.trim();
              if (q) void doSend(q, true);
            }}
          >
            {t("report.chat.send")}
          </button>
        )}
      </div>
      <div className="coach-chat-disclaimer">{t("report.chat.disclaimer")}</div>
    </div>
  );
}
