/**
 * The zh strings every report derive the UI calls puts on screen for one
 * round, and the names a Latin run may be (GH #229 step 3, T383). Shared by
 * test/zhLatinGate.test.ts (fixture rounds) and scripts/zhLatinScan.ts
 * (a corpus manifest), which read them with `zhLatinRuns`.
 */
import { getEnglishSpellName } from "@gladlog/analysis";
import spellData from "@gladlog/analysis/src/data/spellEffectGenerated.json";

import type { ReportSource } from "../../src/renderer/src/report/derive/types";
import { zhLatinRuns } from "../../src/shared/i18n/zhLatinRuns";

/** The derives, passed in so the script and the test import them once
 * (method signatures: each takes its own arguments). */
export interface ReportDerives {
  deriveMistakes(...a: unknown[]): unknown;
  deriveDeathRecaps(...a: unknown[]): unknown;
  deriveEventRows(...a: unknown[]): unknown;
  deriveKeyMoments(...a: unknown[]): unknown;
  deriveStatsTable(...a: unknown[]): unknown;
  deriveVideoMoments(...a: unknown[]): unknown;
  deriveCcBreakDash(...a: unknown[]): unknown;
  deriveDispelDash(...a: unknown[]): unknown;
  derivePressureLanes(...a: unknown[]): unknown;
}

let englishSpellNames: Set<string> | undefined;

/** The keys a name sits under: a unit's or pet's name, a spell's name, an
 * interrupted / dispelled spell's (`extraSpellName`), and an event's own
 * source and target (`srcName` / `destName`: the name a pet or a summon
 * carries in the log, which the renderer's legacy units take and print — a
 * Felhunter's `Spell Lock` kicker, T419). */
const NAME_KEYS = new Set([
  "spellName",
  "name",
  "extraSpellName",
  "petName",
  "srcName",
  "destName",
]);
/** The `NAME_KEYS` an event's own source and target sit under. */
const EVENT_NAME_KEYS = new Set(["srcName", "destName"]);
/** The keys a spell id sits under: the renderer names an id the log left
 * unnamed through `getEnglishSpellName` (`displaySpellName`), so that name
 * of every id the round carries is a name too (T419). */
const SPELL_ID_KEYS = new Set(["spellId", "extraSpellId"]);
/** The params of a phrase part that hold names (`PhrasePart`): what the
 * renderer itself prints as a name — a pet's species (`Felhunter`) included. */
const PART_NAME_KEYS = new Set([
  "spell",
  "spells",
  "name",
  "owner",
  "pet",
  "items",
]);

/** Unit names (full and without realm) and every name an event carries
 * (pets and summons included), every English spell name, every spell name
 * the round's log itself carries (its client language) and the English
 * name of every spell id it carries (`getEnglishSpellName`), and —
 * with the derives — every name a mistakes card's phrase parts hand the
 * renderer (codex T383-1 #3). */
export function zhRunNames(
  src: ReportSource,
  d?: Pick<ReportDerives, "deriveMistakes">,
): Set<string> {
  englishSpellNames ??= new Set(
    Object.values(spellData as Record<string, { name?: string }>)
      .map((v) => v?.name)
      .filter((n): n is string => !!n),
  );
  const names = new Set(englishSpellNames);
  const walk = (o: unknown, depth: number): void => {
    if (depth > 6 || o == null || typeof o !== "object") return;
    if (Array.isArray(o)) {
      for (const x of o) walk(x, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "string") {
        if (NAME_KEYS.has(k)) {
          names.add(v);
          // an event's name stays whole: a pet's carries no realm, and a
          // player's is the unit's own, split there — splitting any event
          // name would make `Exposed` of `Exposed-Claw` a name (codex
          // T419-1 #1)
          if (!EVENT_NAME_KEYS.has(k)) names.add(v.split("-")[0]!);
        }
      } else walk(v, depth + 1);
      if (
        SPELL_ID_KEYS.has(k) &&
        (typeof v === "string" || typeof v === "number") &&
        !spellIds.has(String(v))
      ) {
        spellIds.add(String(v));
        const en = getEnglishSpellName(String(v), null);
        if (en && en !== String(v)) names.add(en);
      }
    }
  };
  const spellIds = new Set<string>();
  walk((src as { units?: unknown }).units, 0);
  if (d) {
    let mistakes: unknown;
    try {
      mistakes = d.deriveMistakes(src, null, "zh");
    } catch {
      mistakes = undefined;
    }
    const partNames = (o: unknown, depth: number, inParams: boolean): void => {
      if (depth > 10 || o == null || typeof o !== "object") return;
      for (const [k, v] of Object.entries(o)) {
        const nameKey = inParams && PART_NAME_KEYS.has(k);
        if (typeof v === "string") {
          if (nameKey) names.add(v);
        } else if (Array.isArray(v) && nameKey) {
          for (const x of v)
            if (typeof x === "string") names.add(x);
            else partNames(x, depth + 1, true);
        } else partNames(v, depth + 1, inParams || k === "params");
      }
    };
    partNames(mistakes, 0, false);
  }
  return names;
}

/** What `zhReportStrings` read: `[place, string]` for every string the zh
 * derives return, and each derive that threw — a section that never
 * rendered was never read, so a caller fails on it (M8 review #10: nine
 * derives, eight sections back, and the gate passed). */
export interface IZhReportStrings {
  strings: Array<[string, string]>;
  failed: Array<{ derive: string; error: string }>;
}

/** Every string the zh derives return, the `facts` / `text` payloads and
 * `id` keys left out (the data behind a sentence and row keys, not shown),
 * and the derives that threw (`IZhReportStrings`). */
export function zhReportStrings(
  src: ReportSource,
  d: ReportDerives,
): IZhReportStrings {
  const outs: Array<[string, () => unknown]> = [
    ["mistakes", () => d.deriveMistakes(src, null, "zh")],
    ["deathRecaps", () => d.deriveDeathRecaps(src, "zh")],
    ["eventRows", () => d.deriveEventRows(src, "zh")],
    ["keyMoments", () => d.deriveKeyMoments(src, undefined, "zh")],
    ["statsTable", () => d.deriveStatsTable(src, null, "zh")],
    ["videoMoments", () => d.deriveVideoMoments(src, [], "zh")],
    ["ccBreakDash", () => d.deriveCcBreakDash(src, null, "zh")],
    ["dispelDash", () => d.deriveDispelDash(src, null, "zh")],
    ["pressureLanes", () => d.derivePressureLanes(src, "zh")],
  ];
  const acc: Array<[string, string]> = [];
  const strings = (o: unknown, path: string, depth: number): void => {
    if (depth > 8 || o == null) return;
    if (typeof o === "string") {
      acc.push([path, o]);
      return;
    }
    if (Array.isArray(o)) {
      for (const x of o) strings(x, path, depth + 1);
      return;
    }
    if (typeof o === "object")
      for (const [k, v] of Object.entries(o)) {
        if (k === "facts" || k === "text" || k === "id") continue;
        strings(v, `${path}.${k}`, depth + 1);
      }
  };
  const failed: IZhReportStrings["failed"] = [];
  for (const [where, fn] of outs) {
    let o: unknown;
    try {
      o = fn();
    } catch (e) {
      failed.push({
        derive: where,
        error: e instanceof Error ? e.message : String(e),
      });
      continue;
    }
    strings(o, where, 0);
  }
  return { strings: acc, failed };
}

/** One manifest file's scan: its offending runs (`where | shape` with a
 * sample) and a diagnostic per derive that threw, naming the file and the
 * round's own 1-based index in it — not the manifest-wide count, which
 * stays the caller's for its summary (80-PIPE-267-M8-2). */
export interface IZhScanFile {
  runs: Array<{ key: string; sample: string }>;
  threw: string[];
}
export function zhScanFile(
  file: string,
  rounds: readonly ReportSource[],
  d: ReportDerives,
): IZhScanFile {
  const out: IZhScanFile = { runs: [], threw: [] };
  rounds.forEach((src, i) => {
    const names = zhRunNames(src, d);
    const read = zhReportStrings(src, d);
    for (const x of read.failed)
      out.threw.push(`${file} round ${i + 1} ${x.derive}: ${x.error}`);
    for (const [where, s] of read.strings)
      for (const run of zhLatinRuns(s, names))
        out.runs.push({
          key: `${where} | ${run.replace(/\d+(\.\d+)?/g, "#")}`,
          sample: s.slice(0, 220),
        });
  });
  return out;
}
