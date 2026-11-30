import type { Language } from "../../../../shared/i18n";
import { deriveKeyMoments, type KeyMomentKind } from "./keyMoments";
import { deriveMistakes } from "./mistakes";
import { shortUnitName } from "./teamSide";
import type { ReportSource } from "./types";

/** The single moment source for the recording tab (shared by the marker bar and
 * the event feed): keyMoments (deaths / burst bands / defensives / dispels /
 * CC) + deterministic mistakes ⚠ + AI deep-dive chips.
 * tS is always in seconds relative to this match (this round, for shuffle); the
 * caller converts to video seconds (+ (source.startTime - startedAt)/1000). */
export interface VideoMoment {
  /** Language-independent identity (T382-2): the feed keys its rows by it
   * and re-reads a resident row's text from it after a language switch. */
  id: string;
  tS: number;
  /** burst-band only: end of the interval. */
  toS?: number;
  kind: KeyMomentKind | "mistake" | "ai";
  weight: "major" | "minor";
  label: string;
  unitNames: string[];
}

export interface AiChipLike {
  t: number;
  label: string;
  unitNames?: string[];
}

export function deriveVideoMoments(
  source: ReportSource,
  aiChips?: AiChipLike[],
  lang: Language = "zh",
): VideoMoment[] {
  const out: VideoMoment[] = [];
  try {
    for (const k of deriveKeyMoments(source, undefined, lang)) {
      out.push({
        id: `km:${k.id}`,
        tS: k.t,
        toS: k.toT,
        kind: k.kind,
        weight: k.weight,
        label: k.detail ? `${k.title} · ${k.detail}` : k.title,
        unitNames: k.unitNames,
      });
    }
  } catch {
    /* one failing source must not take the rest down */
  }
  try {
    for (const mk of deriveMistakes(source, undefined, lang)) {
      out.push({
        id: `mk:${mk.type}:${mk.unitName}:${mk.tS}`,
        tS: mk.tS,
        kind: "mistake",
        weight: "major",
        label: `${mk.label} · ${shortUnitName(mk.unitName)}`,
        unitNames: mk.seekNames,
      });
    }
  } catch {
    /* as above */
  }
  const aiSeen = new Set<string>();
  for (const c of aiChips ?? []) {
    if (!Number.isFinite(c?.t) || !c.label) continue;
    // the AI's own text and units, not the UI language's. JSON-quoted, so a
    // "#" in the label cannot read as the repeat suffix (codex
    // 85-claude-b-T382-3 #2) and a malformed label cannot throw (-4 #2); the
    // units keep two same-label chips apart, so one leaving a refreshed result
    // does not renumber the other (-4 #1). Identical chips (same time, label
    // and units) are one moment — they were one feed row under the old label
    // key too, and numbering them let a refresh to one drop it (-5 #1).
    // units sorted: a refreshed finding citing the same players in another
    // order is the same chip (codex -7 #1)
    const id = `ai:${c.t}:${JSON.stringify([c.label, [...(c.unitNames ?? [])].sort()])}`;
    if (aiSeen.has(id)) continue;
    aiSeen.add(id);
    out.push({
      id,
      tS: c.t,
      kind: "ai",
      weight: "major",
      label: c.label,
      unitNames: c.unitNames ?? [],
    });
  }
  // a repeat (two mistakes of one type on one unit in one instant) gets #n;
  // AI chips never repeat (deduplicated above)
  const seen = new Map<string, number>();
  return out
    .sort((a, b) => a.tS - b.tS)
    .map((m) => {
      const n = seen.get(m.id) ?? 0;
      seen.set(m.id, n + 1);
      return n ? { ...m, id: `${m.id}#${n}` } : m;
    });
}
