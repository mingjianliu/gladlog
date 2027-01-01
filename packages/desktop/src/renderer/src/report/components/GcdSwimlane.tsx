import { fmtTime } from "@gladlog/analysis";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useT } from "../../i18n/LangProvider";
import { classColor, classGlyph } from "../data/gameConstants";
import {
  auraCategory,
  deriveCasts,
  deriveGcdCasts,
  isMajorCd,
} from "../derive/casts";
import type { LaneNote } from "../derive/deathReasons";
import { clusterGcdCasts } from "../derive/gcdCluster";
import type { ReplayTrack } from "../derive/replay";
import { spellLabel } from "../derive/spellLabel";
import { shortUnitName, teamSideLabel } from "../derive/teamSide";
import type { ReportSource } from "../derive/types";
import type { VulnBand } from "../derive/vulnWindows";
import { SpellIcon } from "./SpellIcon";
import { TeamDot } from "./TeamDot";
import { UnitName } from "./UnitName";
import { useAnalysisDataEpoch } from "./useAnalysisData";

const PX_PER_SEC = 16;
const GCD_MS = 1500;
const TICK_SEC = 5; // 1f: ticks tightened from 15s to 5s (the background also has a divider every 5s)
const HEAD_H = 30; // Column-header height; the timeline/cursor must shift down by this much to line up with the column body
const CHIP_H = 23;
/** Max number of mini icons shown inline in a collapsed row; the rest fold
 * into +N. */
const MAX_MINIS = 3;

/** Whether this cast is a control (CC / root) — its target gets the prominent
 * treatment on chips (user request 2026-08-14). */
const isControlCast = (spellId: number): boolean => {
  const cat = auraCategory(spellId);
  return cat === "cc" || cat === "roots";
};

/** The visible target suffix for a chip: the target's short name (realm suffix
 * cut), hidden for self-casts and targetless casts. Returns null to render
 * nothing. */
const chipTarget = (
  m: { spellName: string; targetName: string },
  casterName: string,
): string | null => {
  if (!m.targetName || m.targetName === casterName) return null;
  return shortUnitName(m.targetName);
};
/** Fallback lane height, in px. NOT the rendered height any more — that is
 * `max(620px, 75vh)` in styles.css's .rpt-gcd-scroll, so a 4K screen shows
 * ~101s of lane instead of the 38.75s a fixed 620px allowed (620/16).
 * What is left here is the jsdom fallback: the tests have no ResizeObserver
 * and no layout, so `el.clientHeight` reads 0 and the windowing math below
 * would collapse to a zero-height window and mount nothing. */
const VIEWPORT_H = 620;
/** Overscan margin for vertical windowing: chips outside the window never
 * enter the DOM. In a long match laneH is 3500px+ while the viewport is only
 * 620px, so mounting everything = ~5000 elements reconciled per frame, 82% of
 * them off-screen (2026-07-26 audit). */
const OVERSCAN_PX = 600;
/** During playback, chips' elapsed/recent classification is quantized to
 * 250ms — re-rendering every chip each frame (60Hz) just to move a class-name
 * boundary by 1px is not worth it, and a 4Hz boundary step is invisible.
 * The paused/seek state uses the exact t: visual baseline screenshots must be
 * pixel-stable. */
const T_QUANT_MS = 250;

const sideRing = (side: string): string =>
  side === "friendly"
    ? "var(--win)"
    : side === "enemy"
      ? "var(--loss)"
      : "var(--mute)";

function Dot({ track }: { track: ReplayTrack }) {
  return (
    <span
      className="rpt-gcd-dot"
      style={{
        background: classColor(track.classId),
        borderColor: sideRing(track.side),
      }}
    >
      {classGlyph(track.classId)}
    </span>
  );
}

/** Notes of one lane grouped by death instant: each group is one stack that
 * ends just above that death line (the stack grows upward, so wrapped notes
 * never cover the line itself). */
function groupNotes(notes: LaneNote[] | undefined): Array<[number, LaneNote[]]> {
  if (!notes || notes.length === 0) return [];
  const m = new Map<number, LaneNote[]>();
  for (const n of notes) (m.get(n.tMs) ?? m.set(n.tMs, []).get(n.tMs)!).push(n);
  return [...m.entries()];
}
/** Horizontal inset of every cast block inside its lane (left and right). */
export const CHIP_INSET = 4;
/** The death-note marker is a dot this wide centred on the lane's left edge:
 * it lives in the 2 × CHIP_INSET gutter between two lanes' blocks, so it
 * never covers a cast (user ruling 2026-12-02, GH #255 M5). */
export const NOTE_MARK = 2 * CHIP_INSET;
const NOTE_KEY = {
  unpressed: "report.gcd.noteUnseen",
  missed: "report.gcd.noteMissed",
  blocked: "report.gcd.noteBlocked",
} as const;

/**
 * One death's notes in a lane: a NOTE_MARK dot on the death line, the text
 * in a tooltip (user ruling 2026-12-02, GH #255 M5). WCAG 2.1 SC 1.4.13
 * (codex T461-1b #3): the text shows while the dot or the text itself is
 * hovered or focused — the tooltip sits flush under the dot, so the pointer
 * can move onto it — and Escape dismisses it until hover and focus leave.
 */
function NoteMarker({
  id,
  top,
  notes,
  texts,
}: {
  id: string;
  top: number;
  notes: LaneNote[];
  texts: string[];
}) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const open = (hover || focus) && !dismissed;
  useEffect(() => {
    if (!hover && !focus) setDismissed(false);
  }, [hover, focus]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDismissed(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <div
      className="rpt-gcd-notes"
      style={{ top, left: -NOTE_MARK / 2 }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <button
        type="button"
        className={
          notes.some((n) => n.kind === "blocked")
            ? "rpt-gcd-note-mark rpt-gcd-note-mark-blocked"
            : "rpt-gcd-note-mark"
        }
        style={{ width: NOTE_MARK, height: NOTE_MARK }}
        aria-label={texts.join("; ")}
        aria-describedby={id}
        aria-expanded={open}
        data-testid="gcd-note-mark"
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
      />
      <div
        id={id}
        role="tooltip"
        className={open ? "rpt-gcd-note-pop open" : "rpt-gcd-note-pop"}
        style={{ top: NOTE_MARK }}
      >
        {notes.map((n, k) => (
          <div
            key={k}
            className={`rpt-gcd-note rpt-gcd-note-${n.kind}`}
            data-testid="gcd-note"
          >
            {texts[k]}
          </div>
        ))}
      </div>
    </div>
  );
}

type Laid = { cl: import("../derive/gcdCluster").GcdCluster; y: number };

type FlashReq = { tMs: number; unitNames: string[]; nonce: number } | null;

/**
 * The memo boundary for the column bodies (all chips): the replay clock t
 * changes at 60Hz, but this component only consumes the 250ms-quantized tQ and
 * the hysteresis-damped window [winFrom, winTo] — in steady state the
 * per-frame reconcile drops from ~5000 elements to 0, and at 4Hz to the ~900
 * inside the window. Handlers go through the parent's ref trampolines (stable
 * identity); otherwise the arrow-function props ReplayView recreates each
 * frame would make the memo useless.
 */
const LaneBody = memo(function LaneBody({
  cols,
  laidByUnit,
  contentH,
  compact,
  flash,
  tQ,
  playing,
  startTime,
  winFrom,
  winTo,
  friendlyColCount,
  hasSeek,
  hasDeathClick,
  onSeek,
  onDeath,
  yFor,
  notes,
}: {
  cols: ReplayTrack[];
  laidByUnit: Record<string, Laid[]>;
  contentH: number;
  compact: boolean;
  flash: FlashReq;
  tQ: number;
  playing: boolean;
  startTime: number;
  winFrom: number;
  winTo: number;
  friendlyColCount: number;
  hasSeek: boolean;
  hasDeathClick: boolean;
  onSeek: (tMs: number) => void;
  onDeath: (unitId: string, tMs: number) => void;
  yFor: (ts: number) => number;
  notes?: Record<string, LaneNote[]>;
}) {
  // a context consumer: re-renders through memo() when the language or the
  // English name table (namesVersion) changes, so the names below follow
  const { t: tt, lang } = useT();
  const name = (m: { spellId: number; spellName: string }) =>
    spellLabel(m.spellId, m.spellName, lang);
  const fmtT = (ms: number) => {
    const sec = Math.max(0, (ms - startTime) / 1000);
    return fmtTime(sec);
  };
  return (
    <>
      {cols.map((tr, colIdx) => {
        // Struck through once the replay clock has passed the death, not
        // from 0:00 on (a header crossed out at the opening read as "dead
        // from the start"); the lane's own 死亡 marker still shows when.
        const dead = tr.deathT != null && tr.deathT <= tQ;
        return (
          <div key={tr.unitId} className="rpt-gcd-col-wrap">
            {colIdx === friendlyColCount &&
              friendlyColCount > 0 &&
              colIdx < cols.length && (
                <div
                  className="rpt-gcd-divider"
                  data-testid="gcd-team-divider"
                  style={{ height: contentH + HEAD_H }}
                />
              )}
            <div className={compact ? "rpt-gcd-col compact" : "rpt-gcd-col"}>
              <div
                className={dead ? "rpt-gcd-col-head dead" : "rpt-gcd-col-head"}
              >
                <Dot track={tr} />
                <span className="rpt-gcd-col-name">
                  <UnitName name={tr.name} />
                </span>
              </div>
              <div className="rpt-gcd-col-body" style={{ height: contentH }}>
                {(laidByUnit[tr.unitId] ?? []).map(({ cl, y }, i) => {
                  // Windowing: chips outside viewport ± overscan never enter
                  // the DOM.
                  if (y < winFrom || y > winTo) return null;
                  const c = cl.primary;
                  const members = [c, ...cl.minis];
                  const elapsed = c.t <= tQ;
                  const recent = elapsed && c.t >= tQ - GCD_MS;
                  const major = members.some((m) =>
                    isMajorCd(m.spellId, tr.specId),
                  );
                  // Evidence-chain gold flash: any member within ±2s of the
                  // target instant, and (no named units, or this column is
                  // named).
                  const flashed =
                    !!flash &&
                    members.some((m) => Math.abs(m.t - flash.tMs) <= 2000) &&
                    (flash.unitNames.length === 0 ||
                      flash.unitNames.includes(tr.name));
                  const cls = [
                    "rpt-gcd-act",
                    isMajorCd(c.spellId, tr.specId) ? "major" : "",
                    playing && !elapsed ? "future" : "",
                    recent ? "recent" : "",
                    flashed ? "flash" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  const title =
                    members
                      .map(
                        (m) =>
                          `${fmtT(m.t)} ${name(m)}${m.targetName ? ` → ${m.targetName}` : ""}`,
                      )
                      .join("\n") +
                    (hasSeek
                      ? `\n${tt("report.common.clickToSeek").trim()}`
                      : "");
                  const visMinis = cl.minis.slice(0, MAX_MINIS);
                  const extra = cl.minis.length - visMinis.length;
                  return (
                    <div
                      key={flashed ? `${i}-f${flash.nonce}` : i}
                      className={hasSeek ? `${cls} seekable` : cls}
                      style={{
                        top: y,
                        left: CHIP_INSET,
                        right: CHIP_INSET,
                        zIndex: 1,
                      }}
                      onClick={hasSeek ? () => onSeek(c.t) : undefined}
                      title={title}
                    >
                      {c.icon ? (
                        <SpellIcon icon={c.icon} label={name(c)} size={14} />
                      ) : (
                        <span
                          className="rpt-gcd-act-dot"
                          style={{
                            background: isMajorCd(c.spellId, tr.specId)
                              ? "var(--gold)"
                              : classColor(tr.classId),
                          }}
                        />
                      )}
                      {/* Compact density: names move into the title, minis
                          fold into an ×N count */}
                      {!compact && (
                        <span className="rpt-gcd-act-name">{name(c)}</span>
                      )}
                      {/* Cast target (user request 2026-08-14): full density
                          shows every non-self target; compact keeps only
                          control targets (who got CC'd matters most there) */}
                      {(() => {
                        const control = isControlCast(c.spellId);
                        if (compact && !control) return null;
                        const tgt = chipTarget(c, tr.name);
                        if (!tgt) return null;
                        return (
                          <span
                            className={
                              control
                                ? "rpt-gcd-act-target cc"
                                : "rpt-gcd-act-target"
                            }
                          >
                            →{tgt}
                          </span>
                        );
                      })()}
                      {!compact &&
                        visMinis.map((m, j) => (
                          <span
                            key={j}
                            className={
                              isMajorCd(m.spellId, tr.specId)
                                ? "rpt-gcd-mini major"
                                : "rpt-gcd-mini"
                            }
                            title={`${fmtT(m.t)} ${name(m)}`}
                          >
                            {m.icon ? (
                              <SpellIcon
                                icon={m.icon}
                                label={name(m)}
                                size={12}
                              />
                            ) : (
                              <span className="rpt-gcd-mini-letter">
                                {name(m).slice(0, 1)}
                              </span>
                            )}
                          </span>
                        ))}
                      {!compact && extra > 0 && (
                        <span className="rpt-gcd-mini-more">+{extra}</span>
                      )}
                      {compact && cl.minis.length > 0 && (
                        <span className="rpt-gcd-mini-more">
                          ×{cl.minis.length}
                        </span>
                      )}
                      {major ? (
                        <span className="rpt-gcd-act-cd">CD</span>
                      ) : null}
                    </div>
                  );
                })}
                {/* Death-recap notes (direction pass 2026-11-27): what the
                    recap established — up and not given, CC'd, immunity
                    unpressed — in the lane of the player it is about. A
                    small marker on the death line, the text on hover or
                    focus (user ruling 2026-12-02, GH #255 M5): written out
                    above the line they covered the last casts before the
                    death in 99 of 181 note groups. */}
                {groupNotes(notes?.[tr.unitId]).map(([tMs, group]) => (
                  <NoteMarker
                    key={`notes${tMs}`}
                    id={`gcd-note-${tr.unitId}-${tMs}`}
                    top={yFor(tMs) - NOTE_MARK / 2}
                    notes={group}
                    texts={group.map((n) =>
                      tt(
                        n.provenNotPressed
                          ? "report.gcd.noteUnpressed"
                          : NOTE_KEY[n.kind],
                        { spell: n.spellName },
                      ),
                    )}
                  />
                ))}
                {tr.deathT != null && (
                  <div
                    className={
                      hasDeathClick
                        ? "rpt-gcd-death rpt-gcd-death-click"
                        : "rpt-gcd-death"
                    }
                    style={{ top: yFor(tr.deathT) }}
                    onClick={
                      hasDeathClick
                        ? () => onDeath(tr.unitId, tr.deathT!)
                        : undefined
                    }
                    title={
                      hasDeathClick
                        ? tt("report.common.clickDeathRecap")
                        : undefined
                    }
                  >
                    {tt("report.common.died")}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
});

/**
 * GCD lanes: share the same clock t as the arena map. One column per player,
 * casts laid out vertically by time; when dense, collision avoidance pushes
 * them down (no overlap), and a single gold time cursor spans all columns.
 * Elapsed actions are fully opaque, future ones .32, and the most recent GCD
 * gets a gold outline. During playback the view auto-scrolls with the cursor.
 */
export function GcdSwimlane({
  source,
  tracks,
  t,
  startTime,
  endTime,
  selUnits,
  onToggle,
  playing,
  flash,
  onSeekT,
  onDeathClick,
  bands,
  compact = false,
  onCompactChange,
  notes,
}: {
  source: ReportSource;
  tracks: ReplayTrack[];
  t: number;
  startTime: number;
  endTime: number;
  selUnits: Record<string, boolean>;
  onToggle: (unitId: string) => void;
  playing: boolean;
  /** Evidence-chain jump: gold-flash the chips within ±2s of that instant (in
   * the columns matching unitNames). */
  flash?: FlashReq;
  /** Click a chip → seek the shared clock to that cast instant (both panes
   * stay in sync). */
  onSeekT?: (tMs: number) => void;
  /** Click the death divider → death recap. */
  onDeathClick?: (unitId: string, tMs: number) => void;
  /** Kill / vulnerability windows (P1-6): gold jump chips under the lanes;
   * clicking seeks to the window start. */
  bands?: VulnBand[];
  /** Compact density (P1-6): narrower columns, chips keep only the icon + CD
   * badge, minis fold into ×N. */
  compact?: boolean;
  onCompactChange?: (v: boolean) => void;
  /** Death-recap notes keyed by unitId (laneNotesFromRecaps). */
  notes?: Record<string, LaneNote[]>;
}) {
  const { t: tt, lang } = useT();
  const durationSec = Math.max(1, (endTime - startTime) / 1000);
  const laneH = durationSec * PX_PER_SEC;
  // useCallback: the layout useMemo depends on this; a bare arrow function
  // would get a new identity each frame and invalidate that memo again.
  const yFor = useCallback(
    (ts: number): number => ((ts - startTime) / 1000) * PX_PER_SEC,
    [startTime],
  );
  const scrollRef = useRef<HTMLDivElement>(null);

  // Handler trampolines: ReplayView re-renders every frame and the arrow-
  // function props it passes get a new identity each time, so passing them
  // straight down would make LaneBody's memo useless. Wrap the current value
  // in a ref behind a stable identity.
  const onSeekTRef = useRef(onSeekT);
  onSeekTRef.current = onSeekT;
  const stableSeek = useCallback((ms: number) => onSeekTRef.current?.(ms), []);
  const onDeathRef = useRef(onDeathClick);
  onDeathRef.current = onDeathClick;
  const stableDeath = useCallback(
    (unitId: string, ms: number) => onDeathRef.current?.(unitId, ms),
    [],
  );

  const dataEpoch = useAnalysisDataEpoch();
  const castsByUnit = useMemo(() => {
    const map: Record<string, ReturnType<typeof deriveCasts>> = {};
    for (const tr of tracks) map[tr.unitId] = deriveGcdCasts(source, tr.unitId);
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, tracks, dataEpoch]);

  // Group by team: friendly columns on the left, enemy columns on the right,
  // with a divider drawn at the boundary.
  // useMemo is mandatory: these two arrays are dependencies of the layout
  // useMemo below, and a bare expression would get a new identity on every
  // render, recomputing that O(columns × casts) collision-avoidance layout
  // every frame (making the memo useless).
  const orderedTracks = useMemo(
    () => [
      ...tracks.filter((tr) => tr.side === "friendly"),
      ...tracks.filter((tr) => tr.side !== "friendly"),
    ],
    [tracks],
  );
  const cols = useMemo(
    () => orderedTracks.filter((tr) => selUnits[tr.unitId]),
    [orderedTracks, selUnits],
  );
  const friendlyColCount = cols.filter((tr) => tr.side === "friendly").length;

  // Layout (axis change + folding, 2026-07-25, user's design): rows are
  // anchored to real timestamps (with the old collision push-down, 10 measured
  // matches had 92% of chips drifting >0.5s, 15.8s on average, up to 106s);
  // multiple casts inside one GCD window (the seconds CHIP_H corresponds to)
  // fold into a single row — the primary chip = the first on-GCD cast, while
  // off-GCD actives (trinkets/kicks, per the official offGcdGenerated flag)
  // and anything else squeezed into the same window fold into mini icons, with
  // the overflow collapsed into +N. Zero overlap between rows, and vertical
  // deviation ≤ the window width.
  const { laidByUnit, contentH } = useMemo(() => {
    const windowMs = (CHIP_H / PX_PER_SEC) * 1000;
    const laidByUnit: Record<string, Laid[]> = {};
    for (const tr of cols) {
      const casts = (castsByUnit[tr.unitId] ?? []).filter(
        (c) => (tr.deathT == null || c.t <= tr.deathT) && c.t <= endTime,
      );
      laidByUnit[tr.unitId] = clusterGcdCasts(casts, windowMs).map((cl) => ({
        cl,
        y: Math.min(yFor(cl.t), laneH - CHIP_H),
      }));
    }
    return { laidByUnit, contentH: laneH + CHIP_H + 6 };
  }, [cols, castsByUnit, laneH, endTime, yFor]);

  // Real viewport height: measured off the render path by a ResizeObserver, so
  // the render/scroll paths do zero DOM reads — the old implementation's
  // per-frame clientHeight read + scrollTop write forced a reflow of the whole
  // 3500px container (audit ⑤c).
  const clientHRef = useRef(VIEWPORT_H);
  const [, setViewEpoch] = useState(0);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    clientHRef.current = el.clientHeight || VIEWPORT_H;
    if (typeof ResizeObserver === "undefined") return; // not available in jsdom
    const ro = new ResizeObserver(() => {
      clientHRef.current = el.clientHeight || VIEWPORT_H;
      // A ref does not trigger a re-render, so the window's upper bound would
      // not grow with the new height — force one via the epoch (agy F5)
      setViewEpoch((e) => e + 1);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Window anchor for manual scrolling (with hysteresis: setState only after
  // scrolling half an overscan, so scrolling does not re-render every frame).
  // During playback the window is derived directly from t (the scrollTop we
  // just wrote is a function of it) and scroll events are ignored entirely —
  // zero DOM reads on the playback path.
  const [manualTop, setManualTop] = useState(0);
  const manualTopRef = useRef(0);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const onScroll = useCallback(() => {
    if (playingRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const st = el.scrollTop;
    if (Math.abs(st - manualTopRef.current) > OVERSCAN_PX / 2) {
      manualTopRef.current = st;
      setManualTop(st);
    }
  }, []);

  // Keep the cursor at ~40% of the viewport during playback (clientHeight
  // comes from the cache, no longer read every frame)
  useEffect(() => {
    if (!playing || !scrollRef.current) return;
    const el = scrollRef.current;
    el.scrollTop = HEAD_H + yFor(t) - clientHRef.current * 0.4;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, playing]);

  // Playing → paused: the window anchor takes over from the current
  // scrollTop; otherwise, at the moment of pausing the window is still
  // anchored at the last manual position, every chip deep in the viewport gets
  // windowed out, and the pane goes blank.
  // useLayoutEffect: re-render synchronously before paint so no blank frame
  // flashes (agy review F3).
  useLayoutEffect(() => {
    if (playing) return;
    const el = scrollRef.current;
    if (!el) return;
    manualTopRef.current = el.scrollTop;
    setManualTop(el.scrollTop);
  }, [playing]);

  // Evidence-chain jump: on a new flash request, scroll to the target instant
  // (also works while paused).
  // useLayoutEffect: the window anchor and scrollTop land in the same batch,
  // so the target area never flashes blank for a frame.
  useLayoutEffect(() => {
    if (!flash || !scrollRef.current) return;
    const el = scrollRef.current;
    const top = HEAD_H + yFor(flash.tMs) - el.clientHeight * 0.4;
    el.scrollTop = top;
    manualTopRef.current = top;
    setManualTop(top);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flash?.nonce]);

  // Playing: quantize t to 250ms for chip classification / window derivation.
  // Paused: exact t (keeps visual baselines stable).
  const tQ = playing ? Math.floor(t / T_QUANT_MS) * T_QUANT_MS : t;
  const winCenter = playing
    ? HEAD_H + yFor(tQ) - clientHRef.current * 0.4
    : manualTop;
  // A chip's y is in col-body coordinates, while the scrollTop coordinate
  // system carries an extra HEAD_H column-header offset — convert into chip
  // coordinates before comparing (agy review F7).
  const winFrom = winCenter - OVERSCAN_PX - HEAD_H;
  const winTo = winCenter + clientHRef.current + OVERSCAN_PX - HEAD_H;

  const ticks: number[] = [];
  for (let s = 0; s <= durationSec; s += TICK_SEC) ticks.push(s);

  return (
    <div className="rpt-gcd">
      <div className="rpt-gcd-head">
        <span className="rpt-card-label">{tt("report.gcd.title")}</span>
        <span className="rpt-gcd-legend">{tt("report.gcd.legendMajor")}</span>
        {onCompactChange && (
          <span className="rpt-mode-seg rpt-gcd-density">
            {(
              [
                [false, tt("report.gcd.density.standard")],
                [true, tt("report.gcd.density.compact")],
              ] as const
            ).map(([v, label]) => (
              <button
                // the value, not the translated label: a language switch must
                // not remount the focused button (T385)
                key={String(v)}
                className={compact === v ? "active" : ""}
                onClick={() => onCompactChange(v)}
              >
                {label}
              </button>
            ))}
          </span>
        )}
        <span className="rpt-gcd-sub">{tt("report.gcd.sharedAxis")}</span>
      </div>

      {/* Player chips grouped by team (user feedback 2026-08-05): two labeled
          clusters instead of one flat row. The split predicate is the same
          `side === "friendly"` the lane columns and their divider already
          use, so the chip clusters always mirror the lane layout below. */}
      <div className="rpt-gcd-chips">
        {(
          [
            ["friendly", teamSideLabel("friendly", lang)],
            ["enemy", teamSideLabel("enemy", lang)],
          ] as const
        ).map(([side, label]) => {
          const group = orderedTracks.filter((tr) =>
            side === "friendly"
              ? tr.side === "friendly"
              : tr.side !== "friendly",
          );
          if (group.length === 0) return null;
          return (
            <div
              key={side}
              className="rpt-gcd-chipgroup"
              data-testid={`gcd-chips-${side}`}
            >
              <span className="rpt-gcd-chipgroup-head">
                <TeamDot side={side} />
                {label}
              </span>
              {group.map((tr) => (
                <button
                  key={tr.unitId}
                  className={
                    selUnits[tr.unitId] ? "rpt-gcd-chip active" : "rpt-gcd-chip"
                  }
                  onClick={() => onToggle(tr.unitId)}
                >
                  <Dot track={tr} />
                  <UnitName name={tr.name} />
                </button>
              ))}
            </div>
          );
        })}
      </div>

      {/* Window jump chips (P1-6): the gold chips from deriveVulnBands;
          clicking one moves the shared clock too */}
      {onSeekT && (bands?.length ?? 0) > 0 && (
        <div className="rpt-gcd-bands">
          {bands!.map((b, i) => {
            const fromMs = source.startTime + b.fromS * 1000;
            return (
              <button
                key={i}
                className="rpt-gcd-band-chip"
                onClick={() => onSeekT(fromMs)}
                title={tt("report.gcd.bandChipTitle")}
              >
                {fmtTime(Math.max(0, (fromMs - startTime) / 1000))}{" "}
                {tt(
                  b.kind === "burst"
                    ? "report.common.burstWindow"
                    : "report.common.vulnWindow",
                )}{" "}
                → {shortUnitName(b.targetName)}
              </button>
            );
          })}
        </div>
      )}

      <div
        className="rpt-gcd-scroll"
        ref={scrollRef}
        onScroll={onScroll}
        // A scrollable region must be keyboard-focusable, otherwise it can
        // only be scrolled with a mouse — keyboard users cannot reach it
        tabIndex={0}
        role="group"
        aria-label={tt("report.gcd.scrollAria")}
      >
        <div className="rpt-gcd-body" style={{ height: contentH + HEAD_H }}>
          {/* Timeline axis */}
          <div className="rpt-gcd-axis" style={{ height: contentH + HEAD_H }}>
            {ticks.map((s) => (
              <span
                key={s}
                className="rpt-gcd-tick"
                style={{ top: HEAD_H + s * PX_PER_SEC }}
              >
                {fmtTime(s)}
              </span>
            ))}
          </div>

          {/* One column per player; a vertical divider at the friendly/enemy
              boundary (the column bodies are the LaneBody memo boundary) */}
          <LaneBody
            cols={cols}
            laidByUnit={laidByUnit}
            contentH={contentH}
            compact={compact}
            flash={flash ?? null}
            tQ={tQ}
            playing={playing}
            startTime={startTime}
            winFrom={winFrom}
            winTo={winTo}
            friendlyColCount={friendlyColCount}
            hasSeek={!!onSeekT}
            hasDeathClick={!!onDeathClick}
            onSeek={stableSeek}
            onDeath={stableDeath}
            yFor={yFor}
            notes={notes}
          />

          {/* Shared time cursor (kept outside the memo boundary: smooth at
              60Hz, and only 2 elements to reconcile) */}
          <div
            className="rpt-gcd-cursor"
            style={{ top: HEAD_H + Math.min(contentH, Math.max(0, yFor(t))) }}
          >
            {/* Time badge at the right end (1f) */}
            <span className="rpt-gcd-cursor-badge">
              {fmtTime(Math.max(0, (t - startTime) / 1000))}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
