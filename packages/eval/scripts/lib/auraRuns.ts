/**
 * Clean aura lifetimes read the way the product reads an aura (GH #175,
 * codex B25 #3; `buildAuraIntervals`): a BROKEN line its aura's own REMOVED
 * follows is not the end (`supersededAuraBreaks` — codex 85-tk-A-T18-2 #3),
 * rows through `dropAuraRebroadcasts` (a REMOVED → APPLIED re-broadcast is
 * one run), then continuous runs per source in log order —
 * an APPLIED while that source's run is open is a duplicate row of it, a
 * REFRESH makes the run unclean (with `doseUnclean`, an APPLIED_DOSE too: a
 * stacking aura's lifetime is not its duration — codex 85-tk-A-T18-2 #2), a
 * REMOVED / BROKEN ends it (its own source's run, else the oldest open
 * one). Only clean, ended runs come back. `buffDurationScan --per-app` reads these.
 */
import { sourcePressedAuraNear } from "@gladlog/analysis/src/data/castEffectAuras";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import {
  appliedRestatesRun,
  buildAuraIntervalsUncached,
  chargelessRestatementReader,
  dropAuraRebroadcasts,
  hasEmpyrealBlaze,
  HOLY_FIRE_AURA_ID,
  supersededAuraBreaks,
} from "@gladlog/analysis/src/utils/auraIntervals";
import { withReapplicationRefreshes } from "@gladlog/analysis/src/utils/auraRebroadcast";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import {
  castParamAt,
  type CastParamCaster,
} from "@gladlog/analysis/src/utils/castParam";
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

export interface IAuraRunRow {
  spellId?: string | null;
  srcUnitId?: string;
  destUnitId?: string;
  timestamp: number;
  logLine: { event: string; timestamp: number; lineIndex?: number };
}

export interface ICleanAuraRun {
  srcUnitId: string;
  fromMs: number;
  toMs: number;
  /** log lines of the opening and closing rows, where the parser kept them
   * (ties in their milliseconds — codex 85-tk-L9-T338-1d #1) */
  fromLine?: number;
  toLine?: number;
}

const ENDS = new Set<string>([
  LogEvent.SPELL_AURA_REMOVED,
  LogEvent.SPELL_AURA_BROKEN,
  LogEvent.SPELL_AURA_BROKEN_SPELL,
]);

/** The clean, ended runs of one aura's rows on one unit (log order). */
export function cleanAuraRuns(
  rows: readonly IAuraRunRow[],
  opts: {
    doseUnclean?: boolean;
    /** an APPLIED while its source's run is open is a new press (the
     * source logged a cast of it there — `sourcePressedAuraNear` — or it
     * came past the open run's official length: `buildAuraIntervals`'
     * split): the open run lost its REMOVED and is dropped, a run starts
     * (codex 85-tk-A-T18-2b #1, -2d #2). `anchorMs` is the builder's
     * duration anchor: the open run's APPLIED, moved by every REFRESH and
     * APPLIED_DOSE since (codex 85-tk-A-T18-2e #1) */
    isNewApplication?: (applied: IAuraRunRow, anchorMs: number) => boolean;
    /** a source's cast rows: a re-broadcast pair its cast of the aura on
     * the unit led is a REFRESH, as the builder reads it (T331,
     * `withReapplicationRefreshes`) — the run turns unclean there */
    castsOf?: Parameters<typeof withReapplicationRefreshes>[1];
  } = {},
): ICleanAuraRun[] {
  const out: ICleanAuraRun[] = [];
  // insertion order = oldest open run first
  const open = new Map<
    string,
    { t: number; line?: number; anchor: number; clean: boolean }
  >();
  const notTheEnd = supersededAuraBreaks(rows);
  const read = opts.castsOf
    ? withReapplicationRefreshes(rows, opts.castsOf)
    : rows;
  for (const a of dropAuraRebroadcasts(read)) {
    if (notTheEnd.has(a)) continue;
    const src = a.srcUnitId ?? "";
    const ev = a.logLine.event;
    const t = a.logLine.timestamp;
    if (ev === LogEvent.SPELL_AURA_APPLIED) {
      const line = a.logLine.lineIndex;
      if (!open.has(src)) open.set(src, { t, line, anchor: t, clean: true });
      // replaced in place, as the builder's `Map.set` does: the run keeps
      // its place in the oldest-open fallback (codex 85-tk-A-T18-2c #2)
      else if (opts.isNewApplication?.(a, open.get(src)!.anchor))
        open.set(src, { t, line, anchor: t, clean: true });
    } else if (
      ev === LogEvent.SPELL_AURA_REFRESH ||
      ev === LogEvent.SPELL_AURA_APPLIED_DOSE
    ) {
      // the builder moves its duration anchor on both; a REFRESH (and, with
      // `doseUnclean`, a DOSE) leaves the lifetime no clean sample
      const o = open.get(src);
      if (!o) continue;
      o.anchor = t;
      if (ev === LogEvent.SPELL_AURA_REFRESH || opts.doseUnclean)
        o.clean = false;
    } else if (ENDS.has(ev)) {
      // the builder's close: the row's own source first, else the oldest
      // open run of any source (a closing row's source is often not the
      // caster's — codex 85-tk-A-T18-2b #3); the run keeps its source
      const key = open.has(src) ? src : open.keys().next().value;
      if (key === undefined) continue;
      const o = open.get(key)!;
      open.delete(key);
      if (o.clean)
        out.push({
          srcUnitId: key,
          fromMs: o.t,
          toMs: t,
          ...(o.line !== undefined ? { fromLine: o.line } : {}),
          ...(a.logLine.lineIndex !== undefined
            ? { toLine: a.logLine.lineIndex }
            : {}),
        });
    }
  }
  return out;
}

/** `cleanAuraRuns`' `isNewApplication` as the builder splits a re-APPLIED:
 * its source pressed the aura there, or it came past the open copy's
 * official length (codex 85-tk-A-T18-2d #2) — but never a re-listing the
 * builder joins to the run (`chargelessRestatementReader`, T276 / T435). One
 * definition for every scan that reads clean runs (`buffDurationScan
 * --per-app`, scan5/t48, scan5/singles14b). */
export function builderNewApplication(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- legacy parse objects
  units: Record<string, any>,
  spellId: string,
  round?: { startTime: number; endTime: number },
): (applied: IAuraRunRow, anchorMs: number) => boolean {
  /** per holder: the builder's T276 join (`chargelessRestatementReader`) */
  const chargeless = new Map<
    string,
    ReturnType<typeof chargelessRestatementReader>
  >();
  const holyFireRestatements = new Map<string, Set<IAuraRunRow>>();
  return (a, anchorMs) => {
    // a batch row of the holder's own cooldown aura it had no charge to
    // press is the run under way listed again, wherever its cap lies — the
    // builder keeps the run open before it asks for a press (pipeline
    // T435, codex 82-C-bundle-eval-rest #1: 1215 a9c2deb9 r2's Malevolence
    // 36.168 -> 88.183 s, read 29.528 s from the 58.655 s re-listing)
    const holder = units[a.destUnitId ?? ""];
    if (holder && a.srcUnitId === holder.id) {
      let r = chargeless.get(holder.id);
      if (!r)
        chargeless.set(holder.id, (r = chargelessRestatementReader(holder)));
      if (
        r({ spellId, srcUnitId: a.srcUnitId, timestamp: a.logLine.timestamp })
      )
        return false;
    }
    const src = units[a.srcUnitId ?? ""];
    if (spellId === HOLY_FIRE_AURA_ID && holder && hasEmpyrealBlaze(src)) {
      // The extension depends on all earlier anchors of this copy. Ask
      // the shared builder which APPLIED rows were kept on the prior run.
      const holderRows: ICombatUnit["auraEvents"] = holder.auraEvents ?? [];
      let restated = holyFireRestatements.get(holder.id);
      if (!restated) {
        const endTime = round?.endTime ?? Infinity;
        const auraEvents = holderRows.filter(
          (r) => r.spellId === spellId && r.logLine.timestamp <= endTime,
        );
        const recorded = new Set<ICombatUnit["auraEvents"][number]>();
        if (auraEvents.length) {
          buildAuraIntervalsUncached(
            { ...holder, auraEvents },
            { startTime: round?.startTime ?? 0, endTime, units },
            undefined,
            holderRows,
            recorded,
          );
        }
        holyFireRestatements.set(holder.id, (restated = recorded));
      }
      if (holderRows.some((r) => r === a)) return !restated.has(a);
    }
    if (
      sourcePressedAuraNear(
        src?.spellCastEvents ?? [],
        spellId,
        a.logLine.timestamp,
      )
    )
      return true;
    const d = buffFullDurationForCaster(spellId, src, anchorMs, {
      onUnitId: a.destUnitId,
    });
    const atMs = a.logLine.timestamp;
    if (d === undefined) return false;
    // …inside its length, or past it while the run still ticked: the run
    // re-stated (pipeline T193, codex 85-tk-L3-T193-1d #2: 54c07981 r5 read
    // 41.4 s here against the builder's 60.7 s) — the one predicate
    return !appliedRestatesRun(
      src?.spellCastEvents ?? [],
      units[a.destUnitId ?? ""],
      spellId,
      a.srcUnitId,
      atMs,
      anchorMs,
      d,
    );
  };
}

/** The player behind an aura's source: the source itself, or its owner when
 * the source is a summon — a totem's or a demon's aura is its owner's cast
 * (T76, GH #123: Healing Stream 5672, the Dominion of Argus demons and
 * Lunar Beam read "0 cells" on every season rescan because their source has
 * no loadout). `talentDurationVerify.ts`'s `casterOf` reads the same owner. */
export function casterUnitOf<U extends { info?: unknown; ownerId?: string }>(
  units: Record<string, U>,
  srcUnitId: string | undefined,
): U | undefined {
  const src = units[srcUnitId ?? ""];
  if (src?.info) return src;
  return src?.ownerId ? units[src.ownerId] : src;
}

/** How long before a source-less aura's APPLIED its press is logged
 * (`casterUnitOfAuraRow`). */
export const NIL_SOURCE_PRESS_LEAD_MS = 1000;
const NIL_GUID = "0000000000000000";

/**
 * The player behind one APPLIED row of an aura: `casterUnitOf` (the source,
 * or a summon's owner), and for a row the log writes with no source at all
 * (Anti-Magic Zone's 145629 is `0000000000000000,nil` on every APPLIED) the
 * one player whose SPELL_CAST_SUCCESS of a spell of the aura's English name
 * came within `NIL_SOURCE_PRESS_LEAD_MS` before it — none or two, and it is
 * nobody's. One reading for `talentDurationVerify`, `durationTalentScan` and
 * `buffDurationScan` (pipeline T594, GH #123.1a: the two scans keyed the
 * zone's cells on an empty source, so Assimilation's +2 s had 0 holder and
 * 0 non-holder cells there while the verifier measured it).
 */
export function casterUnitOfAuraRow<
  U extends {
    info?: unknown;
    ownerId?: string;
    spellCastEvents?: ReadonlyArray<{
      spellId?: string | null;
      logLine: { event: string; timestamp: number };
    }>;
  },
>(
  units: Record<string, U>,
  srcUnitId: string | undefined,
  auraId: string,
  appliedAtMs: number,
): U | undefined {
  const src = units[srcUnitId ?? ""];
  if (src?.info) return src;
  if (src?.ownerId) return units[src.ownerId];
  if (srcUnitId && srcUnitId !== NIL_GUID) return undefined;
  const name = getEnglishSpellName(auraId, "");
  if (!name) return undefined;
  const pressers = Object.values(units).filter(
    (u) =>
      u.info &&
      (u.spellCastEvents ?? []).some(
        (c) =>
          c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
          appliedAtMs - c.logLine.timestamp >= 0 &&
          appliedAtMs - c.logLine.timestamp <= NIL_SOURCE_PRESS_LEAD_MS &&
          getEnglishSpellName(c.spellId ?? "", "") === name,
      ),
  );
  return pressers.length === 1 ? pressers[0] : undefined;
}

/**
 * Was the application pressed there — the builder's own reading
 * (`sourcePressedAuraNear`), or a cast the parameter table reads the length
 * from (`castParamAt`: Primal Wrath's Rip, an empowered breath's end; codex
 * 85-tk-L8-T290-1 #6)? The one reading for the bump path's proc split and
 * the per-app row's `pressed` (T435, codex 82-C-bundle-eval-rest #5: a
 * five-point Primal Wrath 1 ms before Rip exported `pressed: false`).
 */
export function pressedAtApplication(
  pressUnit: CastParamCaster & {
    spellCastEvents?: Parameters<typeof sourcePressedAuraNear>[0];
  },
  spellId: string,
  ms: number,
): boolean {
  return (
    sourcePressedAuraNear(pressUnit.spellCastEvents ?? [], spellId, ms) ||
    castParamAt(pressUnit, spellId, ms) !== null
  );
}
