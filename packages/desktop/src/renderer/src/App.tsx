import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { StoredMatchMeta } from "../../main/matchStore";
import type { LogsStatusSnapshot } from "../../preload/api";
import type { CoachRound } from "../../shared/globalCoach";
import type { MessageKey } from "../../shared/i18n";
import { storedRoundOutcomes } from "../../shared/matchOutcome";
import { startAutoAnalyzeListener } from "./batch/autoAnalyze";
import { bridge } from "./bridge";
import { CoachProvider, useCoach } from "./coach/coachContext";
import { CoachPanel } from "./coach/CoachPanel";
import { SpeechIcon } from "./coach/icons";
import { AdvancedLoggingHelp } from "./components/AdvancedLoggingHelp";
import { BatchAnalyzeBar } from "./components/BatchAnalyzeBar";
import { deriveRatingDeltas, matchOutcome } from "./components/dashboard";
import { DevPanel } from "./components/DevPanel";
import { ImportButton } from "./components/ImportButton";
import {
  applyFilter,
  EMPTY_FILTER,
  type ListFilter,
  MatchListFilter,
} from "./components/MatchListFilter";
import { MatchListRow } from "./components/MatchListRow";
import { SettingsPanel } from "./components/SettingsPanel";
import { SidebarSplitter } from "./components/SidebarSplitter";
import { StatsDashboard } from "./components/StatsDashboard";
import { UpdateBanner } from "./components/UpdateBanner";
import { useListWindow } from "./components/useListWindow";
import { formatDateTime } from "./i18n/format";
import { useT } from "./i18n/LangProvider";
import {
  canOpenRound,
  keepLoadedRounds,
  openMatchDoc,
  openMatchRound,
  openWholeDoc,
  withRound,
} from "./matchDocLoader";
import {
  beginOpen,
  cancelOpen,
  cancelUnarrived,
  currentOpen,
  matchDocCommitted,
  openAt,
  openDocArrived,
  openOnce,
  openPaintAt,
  openRoundsArrived,
  type OpenTraceToken,
} from "./openTrace";
import { SpecTimingRadar } from "./radar/SpecTimingRadar";
import {
  matchWasRecorded,
  RECORDER_LIGHT_LABEL,
  RECORDER_LIGHT_TONE,
  recorderLight,
  type RecorderLightInput,
} from "./recorderLight";
import { MatchReport } from "./report/components/MatchReport";
import {
  ReportShell,
  skeletonTeamSizes,
} from "./report/components/ReportSkeleton";
import {
  OUTCOME_RESULT,
  ShuffleHead,
  ShuffleReport,
} from "./report/components/ShuffleReport";
import { MatchPageActiveContext } from "./report/pageActive";
import { useSidebarWidth } from "./sidebarWidth";
import { applyUiZoom } from "./uiZoom";

type AppView = "matches" | "stats" | "radar" | "settings" | "dev";
const APP_VIEW_LABEL: Record<AppView, MessageKey> = {
  matches: "nav.tab.matches",
  stats: "nav.tab.stats",
  radar: "nav.tab.radar",
  settings: "nav.tab.settings",
  dev: "nav.tab.dev",
};

interface AppProps {
  initialAppView?: AppView;
  /** For visual-regression scenes: jump straight to one zone of the dev page. */
  initialDevZone?: "watch" | "inspect" | "ai" | "diag";
}

/** Where the coach can be open: beside what it talks about. */
const COACH_VIEWS: readonly AppView[] = ["matches", "stats"];
const COACH_KEY = /mac/i.test(navigator.platform) ? "⌘K" : "Ctrl K";

export default function App(props: AppProps = {}) {
  return (
    <CoachProvider>
      <AppShell {...props} />
    </CoachProvider>
  );
}

function AppShell({ initialAppView = "matches", initialDevZone }: AppProps) {
  const { t, lang } = useT();
  const coach = useCoach();
  const [appView, setAppView] = useState<AppView>(initialAppView);
  // The timing radar tab is hidden until it ships: main/specRadar.ts says
  // whether this run shows it (dev / GLADLOG_SPEC_RADAR=1). A bridge without
  // the surface (fixtures, the dev:ui bed) keeps it hidden.
  const [radarEnabled, setRadarEnabled] = useState(false);
  useEffect(() => {
    try {
      void bridge()
        .specRadar?.getConfig()
        .then((c) => setRadarEnabled(c.enabled))
        .catch(() => {});
    } catch {
      /* noop */
    }
  }, []);
  const [metas, setMetas] = useState<StoredMatchMeta[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [doc, setDoc] = useState<any | null>(null);
  // Which match `doc` is: the render after a click still holds the previous
  // match's doc, and must show the new match's shell, not the old report
  // under the new key.
  const [docId, setDocId] = useState<string | null>(null);
  const arrivedTrace = useRef<{ doc: unknown; token: OpenTraceToken } | null>(null);
  useLayoutEffect(() => {
    const pending = arrivedTrace.current;
    if (pending && pending.doc === doc) {
      arrivedTrace.current = null;
      matchDocCommitted(pending.token);
    }
  }, [doc, docId]);
  // the doc as the round loaders left it (they read and write it between
  // renders)
  const docRef = useRef<any | null>(null);
  docRef.current = doc;
  // counts selections: what a round request was asked under
  const openEpoch = useRef(0);
  const roundsInFlight = useRef(new Map<string, { trace: OpenTraceToken }>());
  const [hasMore, setHasMore] = useState(true);
  const [filter, setFilter] = useState<ListFilter>(EMPTY_FILTER);
  // Batch-selection checkmarks (meta ids; a shuffle id selects the whole
  // lobby). Lives here because both the batch bar (launch/clear) and every
  // list row (toggle) read it.
  const [batchSelected, setBatchSelected] = useState<Set<string>>(new Set());
  const [wowDir, setWowDir] = useState<string | null>(null);

  useEffect(() => {
    // The test stub may not have a settings surface
    try {
      void bridge()
        .settings.get()
        .then((s) => {
          setWowDir(s.wowDirectory);
          // UI scale: applied from App's mount rather than from main.tsx on
          // purpose — main.tsx also mounts the offscreen ExportReportPage
          // window, and zooming that one would bake the user's screen scale
          // into every exported image instead of only into what they look at.
          applyUiZoom(s.uiZoom);
        })
        .catch(() => {});
    } catch {
      /* noop */
    }
  }, []);

  const [quarantinedFile, setQuarantinedFile] = useState<string>();
  const [devZone, setDevZone] = useState(initialDevZone);
  useEffect(() => {
    const logs = bridge()?.logs;
    let useSnapshot = true;
    let dirKnown = false;
    const apply = (s: LogsStatusSnapshot | null) => {
      setQuarantinedFile(s?.watching ? s.latestQuarantinedFile : undefined);
      // T577: main looks for an install after the window opens, so the
      // folder can be found after the settings were first read; the watcher
      // starting is the moment to read it again (once).
      if (s?.watching && !dirKnown) {
        dirKnown = true;
        try {
          void bridge()
            .settings.get()
            .then((x) => setWowDir((cur) => cur ?? x.wowDirectory))
            .catch(() => {});
        } catch {
          /* the test stub may not have a settings surface */
        }
      }
    };
    const unsubscribe = logs?.onStatusChanged?.((s) => {
      useSnapshot = false;
      apply(s);
    });
    void logs?.getStatus?.().then((s) => {
      if (useSnapshot) apply(s);
    }).catch(() => {});
    return () => {
      useSnapshot = false;
      unsubscribe?.();
    };
  }, []);

  // Recorder state (T580): the top-bar light, the "not connected" banner (the
  // recorder thinks it's armed but isn't connected to OBS —— the exact
  // combination that previously meant "no video, and nobody finds out until
  // after the match") and the "played without recording" banner all read
  // recorderLight. null until the first status arrives / no recorder surface.
  const [recStatus, setRecStatus] = useState<RecorderLightInput | null>(null);
  const recLight = recStatus ? recorderLight(recStatus) : null;
  const recWarn = recLight === "notConnected";
  // The last match that ended while auto-record was on but overlapped no span
  // the recorder reported itself recording; null when none / dismissed.
  const [unrecorded, setUnrecorded] = useState<StoredMatchMeta | null>(null);

  useEffect(() => {
    const mountedAt = Date.now();
    let status: RecorderLightInput | null = null;
    // Spans the recorder reported itself recording: [from, to|null].
    const spans: Array<[number, number | null]> = [];
    const apply = (s: RecorderLightInput) => {
      status = s;
      setRecStatus(s);
      const open = spans.length > 0 && spans[spans.length - 1]![1] === null;
      if (s.recording && !open) spans.push([Date.now(), null]);
      if (!s.recording && open) spans[spans.length - 1]![1] = Date.now();
    };
    const offs: Array<() => void> = [];
    try {
      const api = bridge().recorder;
      if (!api?.getStatus) return undefined;
      void api.getStatus().then(apply);
      const off = api.onStatus?.(apply);
      if (off) offs.push(off);
    } catch {
      /* the test stub may not have a recorder surface */
      return undefined;
    }
    try {
      const off = bridge().logs.onMatchStored((m) => {
        // Only a match played while this window was open, delivered by the
        // live watcher (`live`: an import of another player's log or a
        // backfill is not "just played" — T580 review), with auto-record on.
        if (!status?.enabled || m.live !== true || m.endTime < mountedAt)
          return;
        setUnrecorded(
          matchWasRecorded(m.startTime, m.endTime, spans, Date.now())
            ? null
            : m,
        );
      });
      offs.push(off);
    } catch {
      /* the test stub may not have a logs surface */
    }
    return () => offs.forEach((off) => off());
  }, []);

  useEffect(() => {
    // Auto-analyze new matches (2026-08-01): subscribe on mount, unsubscribe on
    // unmount. When the stub lacks a logs surface, the bridge().logs.onMatchStored
    // call inside startAutoAnalyzeListener throws outright (same try/catch
    // precedent as the settings stub for wowDir above).
    try {
      return startAutoAnalyzeListener();
    } catch {
      return undefined;
    }
  }, []);
  const PAGE = 100;

  useEffect(() => {
    let cancelled = false;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // Background backfill (backlog #12) is the only pagination driver: the first
    // page renders immediately, then idle time pulls the whole meta index page by
    // page (meta rows are tiny, so keeping them all resident is affordable). It
    // does not coexist with scroll-triggered loading — two drivers trip over each
    // other on hasMore and the cursor (agy review, item 1).
    void (async () => {
      let first: StoredMatchMeta[];
      try {
        first = await bridge().matches.page({ limit: PAGE });
      } finally {
        // answered or failed, the library has been asked: the boot pane
        // gives way to the list / the onboarding / the empty state
        if (!cancelled) setListReady(true);
      }
      if (cancelled) return;
      setMetas(first);
      setHasMore(first.length === PAGE);
      // Show the most recent match right at startup, sparing a click out of the empty state
      setSelectedId((cur) => cur ?? first[0]?.id ?? null);
      let cursor = first[first.length - 1]?.startTime;
      let more = first.length === PAGE;
      while (more && !cancelled && cursor !== undefined) {
        await sleep(150); // yield between pages to user interaction and other IPC
        if (cancelled) return;
        const older = await bridge().matches.page({
          before: cursor,
          limit: PAGE,
        });
        if (cancelled) return;
        setMetas((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          const fresh = older.filter((m) => !seen.has(m.id));
          return fresh.length ? [...prev, ...fresh] : prev;
        });
        const next = older[older.length - 1]?.startTime;
        // The cursor must strictly decrease, otherwise stop (so bad data cannot
        // pin the loop to the same page forever)
        more = older.length === PAGE && next !== undefined && next < cursor;
        cursor = next;
        if (!more) setHasMore(false);
      }
    })();
    // Insert stored-match notifications in time order: a history import floods in
    // old matches, and a bare prepend would break the list's newest→oldest
    // ordering (agy review, item 2).
    let unMatchStored: (() => void) | undefined;
    try {
      unMatchStored = bridge().logs.onMatchStored((m) =>
        setMetas((prev) =>
          prev.some((p) => p.id === m.id)
            ? prev
            : [...prev, m].sort((a, b) => b.startTime - a.startTime),
        ),
      );
    } catch {
      /* the test stub has no logs surface */
    }
    return () => {
      cancelled = true;
      unMatchStored?.();
    };
  }, []);

  const [isLoading, setIsLoading] = useState(false);
  // false until the first page of the library has answered: until then an
  // empty `metas` means "not read yet", not "no matches" (the onboarding
  // used to flash here on every start of a non-empty library).
  const [listReady, setListReady] = useState(false);

  // perf-1: prefer the lazy per-round open (only round 0 parsed for a shuffle
  // with a ready sidecar); feature-detected so fixture/test bridge stubs that
  // only provide get() keep working unchanged.
  const { width: sidebarWidth, setWidth: setSidebarWidth } = useSidebarWidth();
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  useEffect(() => {
    // a new selection: answers to round requests of the one before are not
    // of this doc, even for the same match selected again (codex
    // 85-tk-G-T93-1e: a round asked before A -> B -> A answered after A's
    // fresh doc and wrote the stale, empty doc over it)
    const epoch = ++openEpoch.current;
    arrivedTrace.current = null;
    roundsInFlight.current = new Map();
    docRef.current = null;
    if (selectedId) {
      setDoc(null);
      setIsLoading(true);
      openAt("selectEffect");
      openPaintAt("loadingPainted");
      // the trace of THIS open: a late answer of an abandoned one writes
      // nothing into the next (codex 85-tk-G-T93-1 #2)
      const trace = currentOpen();
      const arrived = (d: unknown | null) => {
        if (selectedIdRef.current !== selectedId || openEpoch.current !== epoch) return; // 已切走
        // no doc (missing / corrupt file): no report mounts to end the
        // trace, so it ends here (codex #3)
        if (d == null) cancelOpen(trace);
        else {
          arrivedTrace.current = { doc: d, token: trace };
          openDocArrived(trace);
        }
        // the round loaders read it before the next render
        docRef.current = d;
        setDoc(d);
        setDocId(selectedId);
        setIsLoading(false);
      };
      // a loader that throws ends like a missing doc (codex 1b #3)
      void openMatchDoc(selectedId).then(arrived, () => arrived(null));
    } else {
      cancelOpen();
      setDoc(null);
      setIsLoading(false);
    }
  }, [selectedId]);

  // perf-2 hover warm-up: main ensures the per-round sidecar + OS page cache
  // are ready before the click. Dedup per id (mouseenter refires on every
  // row pass); fixture stubs may lack the surface.
  const prefetched = useRef<Set<string>>(new Set());
  const prefetchMatch = useCallback((id: string) => {
    if (prefetched.current.has(id)) return;
    prefetched.current.add(id);
    try {
      void (
        bridge().matches as { prefetch?: (id: string) => Promise<void> }
      ).prefetch?.(id);
    } catch {
      /* noop */
    }
  }, []);

  // A lazily-opened shuffle's unloaded round: fetch its bytes, splice the
  // parsed round into a fresh doc object (loaded rounds keep their identity —
  // the derive memo caches key off the round object). getRound coming back
  // null (stale sidecar) falls back to a whole-doc re-open.
  // One request per round at a time, traced as the latest click's open
  // (`openOnce`, codex 85-tk-G-T93-1b #1).
  const loadRound = useCallback((roundIndex: number) => {
    const id = selectedIdRef.current;
    if (!id) return;
    if (!canOpenRound()) return;
    const epoch = openEpoch.current;
    const current = () =>
      selectedIdRef.current === id && openEpoch.current === epoch;
    openOnce(
      roundsInFlight.current,
      `${id}#${roundIndex}`,
      "round",
      (traceOf) => openMatchRound(id, roundIndex, traceOf),
      (round, t, failed) => {
        // a loader that threw, or the selection moved off this match:
        // nothing of it is drawn, the trace ends here
        if (failed || !current()) {
          cancelOpen(t);
          return;
        }
        // The doc these rounds go into, read and written here so that two
        // answers in a row see each other's. The round open in flight is of
        // the object the doc ends up holding at its index — this answer's,
        // or one an earlier whole-doc fallback already put there (codex 1d)
        const accept = (next: any) => {
          // no doc to put rounds into: nothing to draw
          if (next == null) {
            cancelOpen(t);
            return;
          }
          docRef.current = next;
          openRoundsArrived(id, next?.data?.rounds, t);
          // this request's own open, if its round did not come with it
          cancelUnarrived(t);
          setDoc(next);
        };
        if (round == null) {
          // stale sidecar: the whole doc instead. It has arrived when IT
          // answers (codex 1c #1: the two-frame wait for a render ran out
          // during the read), and it brings new objects for every round —
          // the rounds already loaded keep theirs, or the report of one
          // would be torn down under its own open (codex 1c #2)
          void openWholeDoc(id)
            .catch(() => null)
            .then((full) => {
              if (!current() || !full) cancelOpen(t);
              else accept(keepLoadedRounds(docRef.current, full));
            });
          return;
        }
        accept(withRound(docRef.current, roundIndex, round));
      },
    );
  }, []);
  // Leaving the match page (settings, stats, the app closing) with an open
  // in flight: no report will end it (codex 1b #3)
  useEffect(() => () => cancelOpen(), [appView]);
  // The parked match page keeps its report mounted (see the layout below): a
  // recording left playing there would go on being heard behind the other tab.
  useEffect(() => {
    if (appView === "matches") return;
    layoutRef.current?.querySelectorAll("video").forEach((v) => v.pause());
  }, [appView]);
  // Settings (and the dev panel) can change what the open report shows — the
  // AI language, the configured backends — and its components read them once
  // when they mount. Coming back from there remounts the report (cheap: its
  // derives are cached per source) while the match list stays as it was
  // (codex review of the parked page, 2026-11-14 #4).
  const [reportEpoch, setReportEpoch] = useState(0);
  const prevViewRef = useRef(appView);
  useEffect(() => {
    const was = prevViewRef.current;
    prevViewRef.current = appView;
    if ((was === "settings" || was === "dev") && appView !== was)
      setReportEpoch((n) => n + 1);
  }, [appView]);
  // A notebook entry of a shuffle round opens its lobby on that round
  // (GH #255 M4): the request is part of the report key, so the report
  // remounts on the asked round even when the lobby is already open.
  const [openRound, setOpenRound] = useState<{
    id: string;
    index: number;
    seq: number;
  } | null>(null);
  // The request belongs to that one open: selecting anything else drops it,
  // so coming back to the lobby from the match list opens on round 1 as
  // usual (codex T461-1b #2).
  useEffect(() => {
    if (openRound && openRound.id !== selectedId) setOpenRound(null);
  }, [selectedId, openRound]);
  const roundAsk =
    openRound && openRound.id === selectedId ? openRound : null;
  // A moment the coach points at. The report goes there by itself, without
  // being built again: the next moment may be in the same round.
  const [moment, setMoment] = useState<{
    id: string;
    round: number;
    tSeconds: number;
    nonce: number;
  } | null>(null);
  useEffect(() => {
    if (moment && moment.id !== selectedId) setMoment(null);
  }, [selectedId, moment]);
  // Gone to once. A report that is built again (another tab, a round that had to
  // be loaded) and a later request for another round start without it.
  const forgetMoment = useCallback(() => setMoment(null), []);
  const momentNo = useRef(0);
  const goTo = moment && moment.id === selectedId ? moment : null;
  const {
    mode: coachMode,
    page: coachPage,
    narrow,
    setMode: setCoachMode,
    open: openCoach,
  } = coach;
  const openMoment = useCallback(
    (round: CoachRound, tSeconds: number) => {
      setSelectedId(round.matchId);
      setMoment({
        id: round.matchId,
        round: round.roundIndex,
        tSeconds,
        nonce: ++momentNo.current,
      });
      setAppView("matches");
      // the report is behind the coach: show it
      if (coachPage) setCoachMode(narrow ? "closed" : "dock");
    },
    [coachPage, narrow, setCoachMode],
  );
  const hasCoach = COACH_VIEWS.includes(appView);
  useEffect(() => {
    if (!hasCoach) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.ctrlKey || e.metaKey)) return;
      if (e.altKey || e.shiftKey) return;
      e.preventDefault();
      openCoach();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasCoach, openCoach]);
  const coachShown = hasCoach && coachMode !== "closed";
  const reportKey = selectedId
    ? `${selectedId}#${reportEpoch}${roundAsk ? `#r${roundAsk.index}@${roundAsk.seq}` : ""}`
    : undefined;

  // Rating deltas (1e): the algorithm lives in dashboard.ts's deriveRatingDeltas
  // (single-source, shared with the stats page's "recent matches" card)
  const ratingDeltas = useMemo(() => deriveRatingDeltas(metas), [metas]);
  const selectedMeta = useMemo(
    () => metas.find((m) => m.id === selectedId) ?? null,
    [metas, selectedId],
  );
  const shellTeamSizes = useMemo(
    () =>
      selectedMeta
        ? skeletonTeamSizes(selectedMeta.teams, selectedMeta.bracket)
        : undefined,
    [selectedMeta],
  );

  // Date grouping (1e): today / yesterday / month-day, plus a per-day summary of
  // "N matches · W-L"
  const grouped = useMemo(() => {
    const list = applyFilter(metas, filter);
    const groups: Array<{
      key: string;
      label: string;
      summary: string;
      items: StoredMatchMeta[];
    }> = [];
    const today = new Date();
    const dayLabel = (d: Date): string => {
      const sameDay = (a: Date, b: Date) =>
        a.getFullYear() === b.getFullYear() &&
        a.getMonth() === b.getMonth() &&
        a.getDate() === b.getDate();
      const yesterday = new Date(today.getTime() - 86_400_000);
      if (sameDay(d, today)) return t("matchList.group.today");
      if (sameDay(d, yesterday)) return t("matchList.group.yesterday");
      return t("common.monthDay", {
        month: d.getMonth() + 1,
        day: d.getDate(),
      });
    };
    for (const m of list) {
      const d = new Date(m.startTime);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      const cur = groups[groups.length - 1];
      if (cur && cur.key === key) cur.items.push(m);
      else groups.push({ key, label: dayLabel(d), summary: "", items: [m] });
    }
    for (const g of groups) {
      // T620: a lobby is won, lost or even by matchOutcome (a 3-3 Solo
      // Shuffle is neither); `n` still counts every match of the day
      const outcomes = g.items.map(matchOutcome);
      g.summary = t("matchList.group.summary", {
        n: g.items.length,
        wins: outcomes.filter((o) => o > 0).length,
        losses: outcomes.filter((o) => o < 0).length,
      });
    }
    return groups;
  }, [metas, filter, t]);

  // T575: the list renders only the rows in view (useListWindow); a filter
  // change or a backfill page no longer builds one row per match. Keys are
  // the React keys; the estimates are the rendered heights (row 57.75px: the
  // T80 measurement; date header 29.5px: 7 + 5 padding, 16.5 line, 1 border)
  // and only stand in until a row has been measured.
  const listEntries = useMemo(
    () =>
      grouped.flatMap((g) => [
        { key: `g:${g.key}`, group: g, meta: null },
        ...g.items.map((m) => ({ key: m.id, group: null, meta: m })),
      ]),
    [grouped],
  );
  const listKeys = useMemo(() => listEntries.map((e) => e.key), [listEntries]);
  // Match rows (date headers excluded) in the filtered list, and each row's
  // ordinal among them: with only the rows in view mounted, the DOM no longer
  // shows either (probes read `data-rows` / `data-row`).
  const listMatchCount = listEntries.length - grouped.length;
  const listRowOrdinal = useMemo(() => {
    const out = new Map<string, number>();
    for (const e of listEntries) if (e.meta) out.set(e.key, out.size);
    return out;
  }, [listEntries]);
  const estimateListEntry = useCallback(
    (i: number) => (listEntries[i]?.group ? 29.5 : 57.75),
    [listEntries],
  );
  const listRef = useRef<HTMLUListElement | null>(null);
  const listWindow = useListWindow(listRef, listKeys, estimateListEntry);

  return (
    <div className="app-container">
      <header className="app-topbar">
        <h1>gladlog</h1>
        <div className="rpt-view-tabs app-view-tabs">
          {(Object.keys(APP_VIEW_LABEL) as AppView[])
            .filter((v) => v !== "radar" || radarEnabled)
            .map((v) => (
              <button
                key={v}
                className={v === appView ? "active" : ""}
                onClick={() => setAppView(v)}
              >
                {t(APP_VIEW_LABEL[v])}
              </button>
            ))}
        </div>
        {hasCoach && (
          <button
            type="button"
            className="coach-button"
            aria-expanded={coachShown}
            onClick={() => (coachShown ? setCoachMode("closed") : openCoach())}
          >
            <SpeechIcon />
            {t("coach.open")} <kbd>{COACH_KEY}</kbd>
          </button>
        )}
        {recLight && (
          <button
            type="button"
            className={`rec-light rec-light-${RECORDER_LIGHT_TONE[recLight]}`}
            data-testid="rec-light"
            title={t("recorder.light.title", {
              status: t(RECORDER_LIGHT_LABEL[recLight]),
            })}
            onClick={() => setAppView("settings")}
          >
            <span className="rec-light-dot" aria-hidden />
            {t(RECORDER_LIGHT_LABEL[recLight])}
          </button>
        )}
        <UpdateBanner />
      </header>
      {recWarn && (
        <div className="app-rec-warn">{t("recorder.notConnectedBanner")}</div>
      )}
      {unrecorded && (
        <div className="app-rec-warn" role="status" data-testid="rec-unrecorded">
          {t("recorder.unrecordedBanner", {
            when: formatDateTime(unrecorded.startTime, lang, {
              month: "numeric",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            }),
          })}{" "}
          <button type="button" onClick={() => setUnrecorded(null)}>
            {t("recorder.unrecordedDismiss")}
          </button>
        </div>
      )}
      <div
        className={`app-body${coachShown ? " has-coach" : ""}${coachShown && coachPage ? " has-coach-page" : ""}`}
      >
      <div className="app-body-main">
      {appView === "dev" ? (
        <DevPanel initialZone={devZone} />
      ) : appView === "radar" ? (
        <SpecTimingRadar />
      ) : appView === "settings" ? (
        <SettingsPanel />
      ) : appView === "stats" ? (
        <StatsDashboard
          onCompClick={(specId) => {
            setFilter({ ...EMPTY_FILTER, specIds: [specId] });
            setAppView("matches");
          }}
          onZoneClick={(zoneId) => {
            setFilter({ ...EMPTY_FILTER, zoneId });
            setAppView("matches");
          }}
          onOpenMatch={(matchId, roundIndex) => {
            setMoment(null);
            setSelectedId(matchId);
            setOpenRound(
              roundIndex != null
                ? { id: matchId, index: roundIndex, seq: Date.now() }
                : null,
            );
            setAppView("matches");
          }}
        />
      ) : null}
      {
        // The match page stays mounted while another top tab is shown, only
        // parked out of sight: unmounting it threw away the 1,978-row list
        // and the open report, and coming back rebuilt both (Windows field
        // run 2026-11-14: 530-640 ms per return). Parked under its own class,
        // not as a hidden .app-layout: `.app-container:has(.app-layout)` turns
        // the container into a column flexbox, which narrows the stats page.
        <MatchPageActiveContext.Provider value={appView === "matches"}>
          <div
            className={
              appView === "matches" ? "app-layout" : "app-layout-parked"
            }
            ref={layoutRef}
            style={
              { "--sidebar-w": `${sidebarWidth}px` } as React.CSSProperties
            }
          >
            <aside className="app-sidebar">
              {quarantinedFile && (
                <div
                  className="app-rec-warn log-quarantine-notice"
                  role="status"
                >
                  {t("nav.quarantine.notice", { file: quarantinedFile })}{" "}
                  <button
                    onClick={() => {
                      setDevZone("watch");
                      setAppView("dev");
                    }}
                  >
                    {t("nav.quarantine.details")}
                  </button>
                </div>
              )}
              <BatchAnalyzeBar
                metas={metas}
                selected={batchSelected}
                onClearSelected={() => setBatchSelected(new Set())}
              />
              <MatchListFilter
                metas={metas}
                filter={filter}
                onChange={setFilter}
              />
              <ul
                data-testid="match-list"
                className="match-list"
                ref={listRef}
                data-rows={listMatchCount}
                data-backfill={hasMore ? "loading" : "done"}
                style={
                  {
                    "--vl-top": `${listWindow.padTop}px`,
                    "--vl-bottom": `${listWindow.padBottom}px`,
                  } as React.CSSProperties
                }
              >
                {listEntries
                  .slice(listWindow.start, listWindow.end)
                  .map(({ key, group: g, meta: m }) =>
                    g ? (
                      <li key={key} data-vkey={key} className="mlr-group">
                        <span>{g.label}</span>
                        <span className="mlr-group-sum">{g.summary}</span>
                      </li>
                    ) : m ? (
                      <li
                        key={key}
                        data-vkey={key}
                        data-row={listRowOrdinal.get(key)}
                        className={m.id === selectedId ? "sel" : ""}
                        onClick={() => {
                          if (m.id !== selectedId) beginOpen(m.id, "match");
                          setSelectedId(m.id);
                        }}
                        onMouseEnter={() => prefetchMatch(m.id)}
                      >
                        <MatchListRow
                          meta={m}
                          ratingDelta={ratingDeltas.get(m.id)}
                          checked={batchSelected.has(m.id)}
                          onToggleCheck={() =>
                            setBatchSelected((cur) => {
                              const next = new Set(cur);
                              if (next.has(m.id)) next.delete(m.id);
                              else next.add(m.id);
                              return next;
                            })
                          }
                        />
                      </li>
                    ) : null,
                  )}
                {/* only at the list's real end: past the window it would sit
                    above the bottom padding, in the middle of the list */}
                {hasMore && listWindow.end === listEntries.length && (
                  <li className="loading-more">{t("matchList.loadingMore")}</li>
                )}
              </ul>
            </aside>
            {/* 第三条栅格轨必须有真实 DOM 元素:.app-layout 是
              `var(--sidebar-w) 6px 1fr`,少了这个元素,栅格自动布局会把
              .app-main 放进那条 6px 轨,整个界面塌成 6px 宽。 */}
            <SidebarSplitter
              width={sidebarWidth}
              onWidthChange={setSidebarWidth}
              layoutRef={layoutRef}
            />
            <main className="app-main">
              {doc && doc.data && docId === selectedId ? (
                doc.kind === "shuffle" ? (
                  <ShuffleReport
                    key={reportKey}
                    shuffle={doc.data}
                    videoMatchId={selectedId ?? undefined}
                    ratingDelta={
                      selectedId ? ratingDeltas.get(selectedId) : null
                    }
                    roundStats={selectedMeta?.roundStats}
                    onNeedRound={loadRound}
                    initialRound={goTo?.round ?? roundAsk?.index}
                    goTo={goTo}
                    onSought={forgetMoment}
                    staged
                    skeletonTeamSizes={shellTeamSizes}
                    coachMarks
                  />
                ) : (
                  <MatchReport
                    key={reportKey}
                    source={doc.data}
                    matchId={selectedId ?? undefined}
                    externalSeek={goTo ? { ...goTo, unitNames: [] } : null}
                    onSought={forgetMoment}
                    coachScope={
                      selectedId
                        ? { kind: "match", matchId: selectedId }
                        : undefined
                    }
                    ratingDelta={
                      selectedId ? ratingDeltas.get(selectedId) : null
                    }
                    staged
                    skeletonTeamSizes={shellTeamSizes}
                    coachMarks
                  />
                )
              ) : (isLoading || docId !== selectedId) && selectedMeta ? (
                // T93: the page is never empty - from the click until the match
                // is read, the report's own frame, drawn from the list row.
                <MatchShell
                  meta={selectedMeta}
                  ratingDelta={ratingDeltas.get(selectedMeta.id) ?? null}
                />
              ) : isLoading ? (
                <div className="empty-state">{t("nav.loading")}</div>
              ) : !listReady ? (
                <div className="empty-state boot-pane" data-testid="boot-pane">
                  <span role="status">{t("nav.readingLibrary")}</span>
                  <span className="rpt-fill-line boot-pane-line" aria-hidden />
                </div>
              ) : metas.length === 0 ? (
                <div className="onboard" data-testid="onboard">
                  <h2>{t("nav.onboard.welcome")}</h2>
                  {wowDir == null ? (
                    <>
                      <ol>
                        <li>{t("nav.onboard.step1")}</li>
                        <li>{t("nav.onboard.step2")}</li>
                        <li>{t("nav.onboard.step3")}</li>
                      </ol>
                      <button
                        className="onboard-cta"
                        onClick={() =>
                          void bridge()
                            .app.selectDirectory()
                            .then((dir) => {
                              if (dir) setWowDir(dir);
                            })
                        }
                      >
                        {t("nav.onboard.pickDir")}
                      </button>{" "}
                      <ImportButton />
                      <p className="onboard-hint">{t("nav.onboard.hint")}</p>
                    </>
                  ) : (
                    <>
                      <p>
                        {t("nav.onboard.watchingBefore")}
                        <code>{wowDir}</code>
                        {t("nav.onboard.watchingAfter")}
                      </p>
                      <p>
                        <ImportButton />
                      </p>
                    </>
                  )}
                  {/* both empty-library states: a folder found at first run
                      (T577) still needs Advanced Combat Logging on (B290
                      review #3) */}
                  <AdvancedLoggingHelp />
                </div>
              ) : (
                <div className="empty-state">{t("nav.selectMatch")}</div>
              )}
            </main>
          </div>
        </MatchPageActiveContext.Provider>
      }
      </div>
      <CoachPanel
        shown={hasCoach}
        metas={metas}
        selected={selectedMeta}
        onOpenMoment={openMoment}
        onOpenSettings={() => setAppView("settings")}
      />
      </div>
    </div>
  );
}

/** The loading shell for a list row (T93): only what the row itself knows.
 * A shuffle opens on round 1, whose result the row has and whose length it
 * does not; the rating change belongs to the last round and is left out. */
function MatchShell({
  meta,
  ratingDelta,
}: {
  meta: StoredMatchMeta;
  ratingDelta: number | null;
}) {
  const { t } = useT();
  const teamSizes = skeletonTeamSizes(meta.teams, meta.bracket);
  if (meta.kind !== "shuffle")
    return (
      <ReportShell
        facts={meta}
        ratingDelta={ratingDelta}
        teamSizes={teamSizes}
      />
    );
  const stats = meta.roundStats ?? [];
  // the one stored-round reading (B290 review 2)
  const outcomes = storedRoundOutcomes(meta).rounds;
  return (
    <div className="rpt-shuffle">
      <ReportShell
        facts={{
          result: stats[0] == null ? "" : OUTCOME_RESULT[outcomes[0]!],
          bracket: meta.bracket,
          zoneId: meta.zoneId,
          startTime: meta.startTime,
          endTime: null,
        }}
        roundLabel={
          stats.length > 0
            ? t("matchList.roundLabel", { i: 1, n: stats.length })
            : undefined
        }
        teamSizes={teamSizes}
      >
        {stats.length > 0 && (
          <ShuffleHead
            roundCount={stats.length}
            result={meta.result}
            outcomes={outcomes}
            active={0}
          />
        )}
      </ReportShell>
    </div>
  );
}
