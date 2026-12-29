import type { CandidateEvent, Finding } from "@gladlog/analysis";
import { fmtTime } from "@gladlog/analysis";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";

import { findingKey } from "../../../../shared/findingKey";
import { makeT, type MessageKey } from "../../../../shared/i18n";
import {
  candidateShortLabel,
  categoryLabel,
  severityLabel,
} from "../derive/findingDisplay";
import { splitEvidence } from "../derive/jumpTarget";
import type { KeyMoment } from "../derive/keyMoments";
import { ChipIcon } from "./SpellInline";

const GAP_S = 30;
/** Adjacent minors of the same kind within ≤5s collapse into one burst row. */
const CLUSTER_GAP_S = 5;
/** Long-match valve: above this total entry count, minor runs collapse into a
 * "+N minor moments" row by default. */
const VALVE_MAX_ENTRIES = 40;

/** Unified text glyphs (no emoji: 🛡♱ render inconsistently across
 * platforms). */
const KIND_ICON: Record<KeyMoment["kind"], string> = {
  death: "✕",
  "burst-band": "▮",
  defensive: "◆",
  dispel: "✛",
  cc: "◎",
  "heal-gap": "∅",
  position: "⇄",
};

const KIND_LABEL: Record<KeyMoment["kind"], MessageKey> = {
  death: "report.axis.kind.death",
  "burst-band": "report.axis.kind.burst-band",
  defensive: "report.axis.kind.defensive",
  dispel: "report.axis.kind.dispel",
  cc: "report.axis.kind.cc",
  "heal-gap": "report.axis.kind.heal-gap",
  position: "report.axis.kind.position",
};

type Entry =
  | { at: number; kind: "moment"; m: KeyMoment }
  | { at: number; kind: "cluster"; mkind: KeyMoment["kind"]; ms: KeyMoment[] }
  | { at: number; kind: "finding"; f: Finding };
type KeyedEntry = Entry & { key: string };
type Row =
  | KeyedEntry
  | { at: number; kind: "more"; key: string; items: KeyedEntry[] };

const isMinorRow = (e: KeyedEntry): boolean =>
  e.kind === "cluster" || (e.kind === "moment" && e.m.weight === "minor");

/** Key-moment axis: the static narrative spine, interleaving system events and
 * finding cards by time, each clickable to jump into the replay.
 * P0-2: death/burst-band + finding cards are major (full pills); defensive /
 * dispel / CC are minor small-text rows with same-kind bursts collapsed; long
 * matches additionally fold behind the "+N minor moments" valve. */
export function KeyMomentAxis({
  moments,
  findings,
  candidates,
  onSeek,
  onSelectEvidence,
  flags,
  onFlag,
  lang = "zh",
  habitOf,
  rich,
}: {
  moments: KeyMoment[];
  findings: Finding[];
  candidates: CandidateEvent[];
  onSeek?: (tSeconds: number, unitNames: string[]) => void;
  /** Open the raw events behind the first timed citation. */
  onSelectEvidence?: (eventIds: string[]) => void;
  flags?: Record<string, string>;
  onFlag?: (key: string, flag: "done" | "recurring" | null) => void;
  /** Localizes severity (stays English in EN reply mode); category is left as
   * is (it is an aggregation key — do not map it). */
  lang?: "zh" | "en";
  /** Cross-match habit badge (spec §4): returns the badge text or null. The
   * text is interpolated from deterministic stats (habitBadgeText) and never
   * goes through the model. */
  habitOf?: (f: Finding) => string | null;
  /** Rich rendering of AI body text (#15 inline icons); plain text by
   * default. */
  rich?: (text?: string | null) => ReactNode;
}) {
  const t = makeT(lang);
  const byId = useMemo(
    () => new Map(candidates.map((c) => [c.id, c])),
    [candidates],
  );
  // Merge + sort + collapse same-kind minor bursts (1g: single left rail, no
  // more left/right interleaving)
  const entries = useMemo(() => {
    const merged: Entry[] = [
      ...moments.map((m): Entry => ({ at: m.t, kind: "moment", m })),
      ...findings.flatMap((f): Entry[] => {
        // only the referenced events that have a moment place the card: a
        // whole-round observation's t is a placeholder 0 (advice repair F1)
        const first = splitEvidence(candidates, f.eventIds ?? []).timed[0];
        return first ? [{ at: first.t, kind: "finding", f }] : [];
      }),
    ].sort((a, b) => a.at - b.at);

    // Adjacent same-kind minors within ≤5s → one burst row
    const clustered: Entry[] = [];
    let i = 0;
    while (i < merged.length) {
      const e = merged[i]!;
      if (e.kind === "moment" && e.m.weight === "minor") {
        const run = [e.m];
        let j = i + 1;
        while (j < merged.length) {
          const n = merged[j]!;
          if (
            n.kind !== "moment" ||
            n.m.weight !== "minor" ||
            n.m.kind !== e.m.kind ||
            // Same kind but different side (being CC'd vs landing CC) has
            // opposite polarity — never merge those
            n.m.side !== e.m.side ||
            n.at - merged[j - 1]!.at > CLUSTER_GAP_S
          )
            break;
          run.push(n.m);
          j++;
        }
        if (run.length >= 2) {
          clustered.push({
            at: e.at,
            kind: "cluster",
            mkind: e.m.kind,
            ms: run,
          });
          i = j;
          continue;
        }
      }
      clustered.push(e);
      i++;
    }

    return clustered.map((e): KeyedEntry => {
      const key =
        e.kind === "finding"
          ? `f:${findingKey(e.f)}`
          : e.kind === "cluster"
            ? `c:${e.mkind}:${e.at}:${e.ms.length}`
            : `m:${e.m.id}`; // language-independent (T382-2)
      return { ...e, key };
    });
  }, [moments, findings, candidates]);

  // Long-match valve: >40 total entries → each run of consecutive minors
  // collapses into a "+N minor moments" row, expandable on click
  const [openSegs, setOpenSegs] = useState<Set<string>>(new Set());
  const rows = useMemo((): Row[] => {
    if (entries.length <= VALVE_MAX_ENTRIES) return entries;
    const out: Row[] = [];
    let i = 0;
    while (i < entries.length) {
      const e = entries[i]!;
      if (isMinorRow(e)) {
        let j = i;
        while (j < entries.length && isMinorRow(entries[j]!)) j++;
        const items = entries.slice(i, j);
        out.push({ at: e.at, kind: "more", key: `seg:${e.key}`, items });
        i = j;
        continue;
      }
      out.push(e);
      i++;
    }
    return out;
  }, [entries]);

  // Node ring color (1g): kill window / burst band = gold, deaths by
  // friend-or-foe, findings by severity
  const nodeColor = (e: Row): string => {
    if (e.kind === "more") return "var(--hairline)";
    if (e.kind === "finding")
      return e.f.severity === "high"
        ? "var(--loss)"
        : e.f.severity === "med"
          ? "var(--gold)"
          : "var(--mute)";
    if (e.kind === "cluster") return "var(--accent-line)";
    if (e.m.kind === "burst-band") return "var(--gold)";
    if (e.m.kind === "death" || e.m.kind === "cc")
      return e.m.side === "friendly" ? "var(--loss)" : "var(--win)";
    if (e.m.kind === "heal-gap") return "var(--loss)";
    return "var(--accent-line)";
  };

  // T507 / R137: a moment after the analysed end is listed and tagged
  const outsideTag = (
    <span
      className="rpt-outside-tag"
      data-testid="outside-span-tag"
      title={t("report.outsideSpan.title")}
    >
      {t("report.outsideSpan.tag")}
    </span>
  );

  const minorNode = (m: KeyMoment, key: string) => (
    <button
      key={key}
      className={`rpt-axis-node-minor k-${m.kind} s-${m.side}${m.afterAnalysedEnd ? " rpt-axis-outside" : ""}`}
      data-testid="axis-node-minor"
      title={
        onSeek ? t("report.finding.jumpTo", { t: fmtTime(m.jumpT) }) : undefined
      }
      onClick={onSeek ? () => onSeek(m.jumpT, m.unitNames) : undefined}
    >
      <span className="rpt-axis-icon">{KIND_ICON[m.kind]}</span>
      <span className="rpt-axis-title">{m.title}</span>
      {m.detail && <span className="rpt-axis-detail">{m.detail}</span>}
      {m.afterAnalysedEnd && outsideTag}
    </button>
  );

  const clusterNode = (e: Extract<Entry, { kind: "cluster" }>, key: string) => {
    const titles = e.ms.map((m) => m.title);
    return (
      <button
        key={key}
        className="rpt-axis-node-minor rpt-axis-cluster"
        data-testid="axis-node-minor"
        title={titles.join(" · ")}
        onClick={
          onSeek ? () => onSeek(e.ms[0]!.jumpT, e.ms[0]!.unitNames) : undefined
        }
      >
        <span className="rpt-axis-icon">{KIND_ICON[e.mkind]}</span>
        <span className="rpt-axis-title">
          {t(KIND_LABEL[e.mkind])} ×{e.ms.length}:
          {titles.slice(0, 2).join(" · ")}
          {titles.length > 2 ? " …" : ""}
        </span>
        {e.ms.some((m) => m.afterAnalysedEnd) && outsideTag}
      </button>
    );
  };

  const renderEntry = (e: KeyedEntry) => {
    if (e.kind === "cluster") return clusterNode(e, e.key);
    if (e.kind === "moment" && e.m.weight === "minor")
      return minorNode(e.m, e.key);
    if (e.kind === "moment")
      return (
        <button
          key={e.key}
          className={`rpt-axis-node k-${e.m.kind} s-${e.m.side}${e.m.afterAnalysedEnd ? " rpt-axis-outside" : ""}`}
          data-testid="axis-node"
          title={
            onSeek
              ? t("report.finding.jumpTo", { t: fmtTime(e.m.jumpT) })
              : undefined
          }
          onClick={onSeek ? () => onSeek(e.m.jumpT, e.m.unitNames) : undefined}
        >
          <span className="rpt-axis-icon">{KIND_ICON[e.m.kind]}</span>
          <span className="rpt-axis-title">{e.m.title}</span>
          {e.m.kind === "burst-band" && e.m.toT != null && (
            <span className="rpt-axis-detail">
              {fmtTime(e.at)}–{fmtTime(e.m.toT)}
            </span>
          )}
          {e.m.detail && <span className="rpt-axis-detail">{e.m.detail}</span>}
          {e.m.afterAnalysedEnd && outsideTag}
        </button>
      );
    return (
      <div
        key={e.key}
        className={`rpt-finding rpt-finding-${e.f.severity} rpt-axis-finding`}
        data-testid="axis-node"
      >
        <div className="rpt-finding-head">
          <span className="rpt-finding-sev">
            {severityLabel(e.f.severity, lang)} ·{" "}
            {categoryLabel(e.f.category, lang)}
          </span>
          <span className="rpt-finding-title">
            {rich ? rich(e.f.title) : e.f.title}
          </span>
          {(() => {
            const habit = habitOf?.(e.f);
            return habit ? (
              <span
                className="rpt-finding-habit"
                title={t("report.finding.habitTitle")}
              >
                {habit}
              </span>
            ) : null;
          })()}
        </div>
        <p className="rpt-finding-body">
          {rich ? rich(e.f.explanation) : e.f.explanation}
        </p>
        {e.f.deepDive && (
          <div className="rpt-finding-deep" data-testid="finding-deepdive">
            <span className="rpt-finding-deep-tag">
              {t("report.finding.deepTag")}
            </span>
            <p className="rpt-finding-deep-text">
              {rich ? rich(e.f.deepDive.text) : e.f.deepDive.text}
            </p>
            <span className="rpt-finding-deep-chips">
              {e.f.deepDive.chips.map((c, ci) => (
                <button
                  key={ci}
                  className="rpt-finding-evt"
                  title={c.label}
                  onClick={onSeek ? () => onSeek(c.t, c.unitNames) : undefined}
                >
                  <ChipIcon spellId={c.spellId} />⏱ {fmtTime(c.t)} {c.label}
                </button>
              ))}
            </span>
          </div>
        )}
        <div className="rpt-finding-ev">
          {onSelectEvidence ? (
            <button
              type="button"
              title={t("report.finding.inspectTitle")}
              onClick={() => onSelectEvidence(e.f.eventIds)}
            >
              {t("report.finding.evidence")}
            </button>
          ) : (
            <span>{t("report.finding.evidence")}</span>
          )}
          {/* One chip per evidence item with its timestamp + short label (same
              as FindingsList; each one is individually clickable to jump) */}
          {splitEvidence(candidates, e.f.eventIds ?? []).timed.map((c) => (
            <button
              key={c.id}
              className="rpt-finding-evt"
              title={
                (c.spell ? `${c.spell} · ` : "") +
                (onSeek
                  ? t("report.finding.jumpTo", { t: fmtTime(c.t) })
                  : fmtTime(c.t))
              }
              onClick={onSeek ? () => onSeek(c.t, c.unitNames) : undefined}
            >
              ⏱ {fmtTime(c.t)} {candidateShortLabel(c, lang)}
            </button>
          ))}
          {/* A whole-round observation has no moment: a label, with no clock
              and nothing to press (same as FindingsList) */}
          {splitEvidence(candidates, e.f.eventIds ?? []).wholeRound.map((c) => (
            <span
              key={c.id}
              className="rpt-finding-evt rpt-finding-evt-whole"
              data-testid="finding-evt-wholeround"
              title={
                (c.spell ? `${c.spell} · ` : "") + t("report.ai.wholeRound")
              }
            >
              {candidateShortLabel(c, lang)}
            </span>
          ))}
          {onSeek && (
            <button
              className="rpt-finding-jump"
              onClick={() => {
                const evs = (e.f.eventIds ?? [])
                  .map((id) => byId.get(id))
                  .filter((c): c is CandidateEvent => !!c);
                onSeek(e.at, [...new Set(evs.flatMap((c) => c.unitNames))]);
              }}
            >
              {t("report.finding.replayHere")}
            </button>
          )}
          {onFlag &&
            (() => {
              const key = findingKey(e.f);
              const cur = flags?.[key];
              return (
                <span className="rpt-finding-flags">
                  <button
                    className={cur === "done" ? "active" : ""}
                    title={t("report.finding.markDone")}
                    onClick={() => onFlag(key, cur === "done" ? null : "done")}
                  >
                    {t("report.finding.done")}
                  </button>
                  <button
                    className={cur === "recurring" ? "active rec" : ""}
                    title={t("report.finding.markRecurring")}
                    onClick={() =>
                      onFlag(key, cur === "recurring" ? null : "recurring")
                    }
                  >
                    {t("report.finding.recurring")}
                  </button>
                </span>
              );
            })()}
        </div>
      </div>
    );
  };

  return (
    <div className="rpt-axis" data-testid="key-moment-axis">
      {rows.map((e, i) => {
        const prev = rows[i - 1];
        const gap = prev && e.at - prev.at > GAP_S ? e.at - prev.at : null;
        const expanded = e.kind === "more" && openSegs.has(e.key);
        return (
          <div key={e.key} className="rpt-axis-item">
            {gap !== null && (
              <div className="rpt-axis-gap" data-testid="axis-gap">
                {t("report.axis.gap", { s: Math.round(gap) })}
              </div>
            )}
            <span className="rpt-axis-t">{fmtTime(e.at)}</span>
            <div
              className={
                i === rows.length - 1 ? "rpt-axis-entry last" : "rpt-axis-entry"
              }
            >
              <span
                className="rpt-axis-dot"
                style={{ borderColor: nodeColor(e) }}
              />
              {e.kind === "more" ? (
                expanded ? (
                  <span className="rpt-axis-seg">
                    {e.items.map((it) => renderEntry(it))}
                    <button
                      className="rpt-axis-more"
                      data-testid="axis-collapse"
                      onClick={() =>
                        setOpenSegs((cur) => {
                          const next = new Set(cur);
                          next.delete(e.key);
                          return next;
                        })
                      }
                    >
                      {t("report.axis.collapseMinor")}
                    </button>
                  </span>
                ) : (
                  <button
                    className="rpt-axis-more"
                    data-testid="axis-more"
                    onClick={() =>
                      setOpenSegs((cur) => new Set(cur).add(e.key))
                    }
                  >
                    {t("report.axis.moreMinor", {
                      n: e.items.reduce(
                        (s, it) =>
                          s + (it.kind === "cluster" ? it.ms.length : 1),
                        0,
                      ),
                    })}
                  </button>
                )
              ) : (
                renderEntry(e)
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
