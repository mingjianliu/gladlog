import "./coach.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { StoredMatchMeta } from "../../../main/matchStore";
import {
  ALL_MATCH_CAP,
  type CoachConversationSummary,
  type CoachConversationView,
  type CoachProgress,
  type CoachRound,
  type CoachScope,
} from "../../../shared/globalCoach";
import { bridge } from "../bridge";
import { formatDateTime } from "../i18n/format";
import { useT } from "../i18n/LangProvider";
import { CoachComposer } from "./CoachComposer";
import { useCoach } from "./coachContext";
import { CoachHistory } from "./CoachHistory";
import { WHEN } from "./coachText";
import { CoachThread } from "./CoachThread";
import { CloseIcon, DockIcon, ExpandIcon, ListIcon, NewIcon } from "./icons";
import { sharedTurns } from "./share";
import { ShareDialog } from "./ShareDialog";

const LAST: CoachScope = { kind: "last", n: 10 };
const keyOf = (s: CoachScope) =>
  s.kind === "round"
    ? `round:${s.matchId}:${s.roundIndex}`
    : s.kind === "match"
      ? `match:${s.matchId}`
      : s.kind;

const api = () => {
  try {
    return bridge().coach as typeof window.gladlog.coach | undefined;
  } catch {
    return undefined; // a test stub without the surface
  }
};

/** The coach. Stays mounted while it is closed or the page has none, so that
 * the conversation, the draft and the scope are as they were left. */
export function CoachPanel({
  shown,
  metas,
  selected,
  onOpenMoment,
  onOpenSettings,
}: {
  /** The current page has a coach. */
  shown: boolean;
  metas: readonly StoredMatchMeta[];
  /** The match open in the report. */
  selected: StoredMatchMeta | null;
  onOpenMoment: (round: CoachRound, tS: number) => void;
  onOpenSettings: () => void;
}) {
  const { t, lang } = useT();
  const { mode, page, narrow, setMode, request } = useCoach();
  const [items, setItems] = useState<CoachConversationSummary[]>([]);
  const [current, setCurrent] = useState<CoachConversationView | null>(null);
  const [listing, setListing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [draft, setDraft] = useState("");
  const [scope, setScope] = useState<CoachScope>(LAST);
  const [progress, setProgress] = useState<CoachProgress | null>(null);
  /** The conversation being answered, wherever the reader is. */
  const [answering, setAnswering] = useState<string | null>(null);
  const [notice, setNotice] = useState<
    "busy" | "notStarted" | "needsBackend" | null
  >(null);
  const input = useRef<HTMLTextAreaElement | null>(null);
  const currentId = useRef<string | null>(null);
  currentId.current = current?.id ?? null;
  /** As pushed by main: an answer can come before `ask` has returned. */
  const pushed = useRef(new Map<string, CoachConversationView>());

  const visible = shown && mode !== "closed";

  const refresh = useCallback(async () => {
    try {
      setItems((await api()?.list()) ?? []);
    } catch {
      /* the list stays as it was */
    }
  }, []);

  useEffect(() => {
    const coach = api();
    if (!coach) return;
    const offs = [
      coach.onProgress((p) => {
        setAnswering(p.id);
        setProgress(p);
      }),
      coach.onChange((c) => {
        pushed.current.set(c.id, c);
        const pending = c.turns.at(-1)?.status === "pending";
        setAnswering((a) => (pending ? c.id : a === c.id ? null : a));
        if (!pending) {
          setProgress(null);
          setNotice((n) => (n === "busy" ? null : n));
        }
        if (currentId.current === c.id) setCurrent(c);
        void refresh();
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [refresh]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    void (async () => {
      try {
        const ok = (await api()?.available()) ?? false;
        setNotice((n) =>
          ok ? (n === "needsBackend" ? null : n) : "needsBackend",
        );
      } catch {
        /* asked again when a question is sent */
      }
    })();
  }, [visible, refresh]);

  useEffect(() => {
    if (!request) return;
    setListing(false);
    if (request.scope) setScope(request.scope);
    if (request.draft)
      setDraft((d) => (d ? `${d}\n${request.draft}` : request.draft!));
  }, [request]);
  // after the panel is on screen: a hidden field takes no focus
  useEffect(() => {
    if (visible && request) input.current?.focus();
  }, [visible, request]);

  const known = useMemo(() => new Set(metas.map((m) => m.id)), [metas]);
  const inLibrary = useCallback((id: string) => known.has(id), [known]);
  const scopeLabel = (s: CoachScope): string => {
    if (s.kind === "last") return t("coach.scope.last");
    if (s.kind === "yesterday") return t("coach.scope.yesterday");
    if (s.kind === "all")
      return metas.length > ALL_MATCH_CAP
        ? t("coach.scope.newest", { n: ALL_MATCH_CAP })
        : t("coach.scope.all");
    const m = metas.find((x) => x.id === s.matchId);
    if (!m) return t("coach.scope.single");
    const when = formatDateTime(m.startTime, lang, WHEN);
    return s.kind === "round"
      ? t("coach.scope.round", { i: s.roundIndex + 1, when })
      : t("coach.scope.match", { when });
  };
  const choices = useMemo(() => {
    const out: CoachScope[] = [LAST, { kind: "yesterday" }];
    if (selected) out.push({ kind: "match", matchId: selected.id });
    out.push({ kind: "all" });
    // chosen earlier, and the report has moved on since
    if (!out.some((s) => keyOf(s) === keyOf(scope))) out.splice(2, 0, scope);
    return out;
  }, [selected, scope]);

  const show = (c: CoachConversationView | null) => {
    currentId.current = c?.id ?? null;
    setCurrent(c);
    setListing(false);
    setNotice((n) => (n === "needsBackend" ? n : null));
  };
  const startNew = () => {
    show(null);
    input.current?.focus();
  };
  const pick = async (id: string) => {
    try {
      const c = (await api()?.get(id)) ?? null;
      show(c);
      // told by no event when the page was loaded in the middle of it
      if (c?.turns.at(-1)?.status === "pending") setAnswering(c.id);
      // going on with it is about what it was last about
      const last = c?.turns.at(-1)?.scope;
      if (last) setScope(last);
    } catch {
      void refresh();
    }
  };
  const remove = async (id: string) => {
    try {
      await api()?.remove(id);
    } catch {
      /* the list says whether it is gone */
    }
    if (currentId.current === id) {
      currentId.current = null;
      setCurrent(null);
    }
    setAnswering((a) => (a === id ? null : a));
    void refresh();
  };

  const ask = async (question: string, retry?: string) => {
    const from = currentId.current;
    try {
      const r = (await api()?.ask({ id: from, question, scope, retry })) ?? {
        status: "invalid" as const,
      };
      if (r.status === "started") {
        setNotice(null);
        setAnswering((a) => a ?? r.id);
        const c = pushed.current.get(r.id) ?? (await api()!.get(r.id));
        // unless the reader has gone elsewhere meanwhile
        if (c && currentId.current === from) show(c);
        if (c?.turns.at(-1)?.status !== "pending") setAnswering(null);
        return true;
      }
      setNotice(
        r.status === "busy"
          ? "busy"
          : r.status === "unsupported"
            ? "needsBackend"
            : "notStarted",
      );
    } catch {
      setNotice("notStarted");
    }
    return false;
  };
  const send = async () => {
    const question = draft.trim();
    if (!question) return;
    setDraft("");
    // what is typed meanwhile is not lost either
    if (!(await ask(question)))
      setDraft((d) => (d ? `${question}\n${d}` : question));
  };

  const title = current?.title ?? t("coach.newTitle");
  const answeringHere = answering !== null && answering === current?.id;
  const history = (
    <CoachHistory
      items={items}
      current={current?.id ?? null}
      scopeLabel={scopeLabel}
      onPick={(id) => void pick(id)}
      onNew={startNew}
      onRemove={(id) => void remove(id)}
      onBack={page ? undefined : () => setListing(false)}
    />
  );

  return (
    <section
      className={`coach-panel ${page ? "is-page" : "is-dock"}`}
      aria-label={t("coach.region")}
      hidden={!visible}
    >
      {(page || listing) && history}
      <div className="coach-main" hidden={listing && !page}>
        <header>
          {!page && (
            <button
              type="button"
              className="coach-icon"
              aria-label={t("coach.history")}
              title={t("coach.history")}
              onClick={() => setListing(true)}
            >
              <ListIcon />
            </button>
          )}
          <h2 title={title}>{title}</h2>
          {current && sharedTurns(current, null).length > 0 && (
            <button
              type="button"
              className="coach-quiet"
              onClick={() => setSharing(true)}
            >
              {t("coach.share")}
            </button>
          )}
          <button
            type="button"
            className="coach-icon"
            aria-label={t("coach.new")}
            title={t("coach.new")}
            onClick={startNew}
          >
            <NewIcon />
          </button>
          {!narrow && (
            <button
              type="button"
              className="coach-icon"
              aria-label={t(page ? "coach.dock" : "coach.expand")}
              title={t(page ? "coach.dock" : "coach.expand")}
              onClick={() => {
                setListing(false);
                setMode(page ? "dock" : "page");
              }}
            >
              {page ? <DockIcon /> : <ExpandIcon />}
            </button>
          )}
          <button
            type="button"
            className="coach-icon"
            aria-label={t("coach.close")}
            title={t("coach.close")}
            onClick={() => setMode("closed")}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="coach-scroll" tabIndex={-1}>
          <CoachThread
            conversation={current}
            progress={progress?.id === current?.id ? progress : null}
            inLibrary={inLibrary}
            onOpenMoment={onOpenMoment}
            onRetry={(turn) => void ask("", turn.id)}
            onIdea={(q) => void ask(q)}
          />
        </div>
        <footer>
          {notice && (
            <p className="coach-notice" role="status">
              {t(`coach.${notice}`)}
              {notice === "needsBackend" && (
                <button type="button" onClick={onOpenSettings}>
                  {t("coach.toSettings")}
                </button>
              )}
            </p>
          )}
          <CoachComposer
            draft={draft}
            setDraft={setDraft}
            first={!current}
            scopes={choices.map((s) => ({
              key: keyOf(s),
              label: scopeLabel(s),
            }))}
            scope={keyOf(scope)}
            setScope={(key) =>
              setScope(choices.find((s) => keyOf(s) === key) ?? LAST)
            }
            answering={answeringHere}
            onSend={() => void send()}
            onStop={() => void api()?.stop()}
            inputRef={input}
          />
        </footer>
      </div>
      {sharing && visible && current && (
        <ShareDialog conversation={current} onClose={() => setSharing(false)} />
      )}
    </section>
  );
}
