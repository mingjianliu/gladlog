import { type Language, translate } from "../../../../shared/i18n";
import { deriveKeyMoments, type KeyMomentKind } from "./keyMoments";
import { deriveMistakes, type Mistake, mistakeActors } from "./mistakes";
import { shortUnitName } from "./teamSide";
import type { ReportSource } from "./types";

/** The single moment source for the recording tab (shared by the marker bar and
 * the event feed): keyMoments (deaths / burst bands / defensives / dispels /
 * CC) + deterministic mistakes ⚠ + AI deep-dive chips.
 * tS is always in seconds relative to this match (this round, for shuffle); the
 * caller converts to video seconds (+ (source.startTime - startedAt)/1000). */
export interface VideoMoment {
  /** Language-independent feed key (T382-2): the feed keys its rows by it
   * and re-reads a resident row's text from it after a language switch.
   * Unique for key moments and mistakes; an AI chip's is the base's
   * time + label, shared by same-label chips at one instant (one row). */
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
  mistakes?: readonly Mistake[],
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
    for (const mk of mistakes ?? deriveMistakes(source, undefined, lang)) {
      // a whole-round observation has no moment: its tS is a placeholder 0
      // (`Mistake.timed`), not a marker at the recording's start
      if (!mk.timed) continue;
      out.push({
        id: `mk:${mk.type}:${mk.unitName}:${mk.tS}`,
        tS: mk.tS,
        kind: "mistake",
        weight: "major",
        label: `${mk.label} · ${mistakeActors(mk).map(shortUnitName).join(translate(lang, "report.common.listSep"))}`,
        unitNames: mk.seekNames,
      });
    }
  } catch {
    /* as above */
  }
  for (const c of aiChips ?? []) {
    if (!Number.isFinite(c?.t) || !c.label) continue;
    out.push({
      // The base's feed key for an AI chip, time + the AI's own label (not
      // the UI language's), kept as is: two chips with one label at one
      // instant are one feed row, as before T382, so a refreshed result that
      // drops, adds or reorders a chip's players keeps its row (codex
      // 85-claude-b-T382-4 #1, -7 #1, -8 #1). JSON-quoted: a malformed label
      // cannot throw (-4 #2), and it never takes the `#n` below, so a "#" in
      // it cannot collide with one (-3 #2).
      id: `ai:${c.t}:${JSON.stringify(c.label)}`,
      tS: c.t,
      kind: "ai",
      weight: "major",
      label: c.label,
      unitNames: c.unitNames ?? [],
    });
  }
  // a repeat (two mistakes of one type on one unit in one instant) gets #n;
  // AI chips keep the shared key above
  const seen = new Map<string, number>();
  return out
    .sort((a, b) => a.tS - b.tS)
    .map((m) => {
      if (m.kind === "ai") return m;
      const n = seen.get(m.id) ?? 0;
      seen.set(m.id, n + 1);
      return n ? { ...m, id: `${m.id}#${n}` } : m;
    });
}
