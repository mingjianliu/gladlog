/**
 * [MINOR DISPELS] (T5 dispel coverage) — low / medium-priority dispels that do
 * not get a line each, folded by (source, dispel spell) into counted lines
 * per source (its deliberate parts on one line; since T119 each passive /
 * side-effect part on its own line at its first removal), so the dispel workload stays visible at O(distinct spells) tokens.
 * Since 2026-09-30 (A18) each deliberate part lists its casts and what they
 * removed — see `formatMinorDispelPart`.
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`. Output is pinned by the 605-file
 * acceptanceCapture context hash.
 */
import { LogEvent } from "@gladlog/parser-compat";

import { BACKLASH_CC_SPELL_IDS } from "../../data/backlashCc";
import { getEnglishSpellName } from "../../data/spellEffectData";
import type { IDispelEvent } from "../../utils/dispelAnalysis";
import {
  channelPressOfTickDispel,
  DISPEL_CAST_MATCH_WINDOW_MS,
} from "../../utils/dispelKind";
import { fmtTime } from "../../utils/renderGrid";
import { isPastRoundEnd } from "../../utils/roundEnd";
import { dispelActorLabel, summonKindOf } from "../timelineHelpers";
import type { TimelineCtx } from "./ctx";

export function emitMinorDispelEntries(
  ctx: Pick<
    TimelineCtx,
    | "dispelSummary"
    | "pid"
    | "enemyPid"
    | "enemyDispelSummary"
    | "addEntry"
    | "_allUnits"
  > &
    Partial<Pick<TimelineCtx, "matchStartMs" | "roundEndAtMs">>,
): void {
  const {
    dispelSummary,
    pid,
    enemyPid,
    enemyDispelSummary,
    addEntry,
    _allUnits,
    matchStartMs = 0,
    roundEndAtMs,
  } = ctx;
  const roundEndS =
    roundEndAtMs === undefined
      ? Infinity
      : (roundEndAtMs - matchStartMs) / 1000;
  // the dispeller's own press each removal came from: its last
  // SPELL_CAST_SUCCESS of the dispel spell at or before the removal (fact4
  // D67, ecfb3a7f 2:45: one Tranquilizing Shot took two buffs 74 ms apart
  // and the 50 ms merge counted two casts)
  const castMsOf = (e: IDispelEvent): number | undefined => {
    const unit = e.summonUnitId
      ? _allUnits?.find((u) => u.id === e.summonUnitId)
      : _allUnits?.find((u) => u.name === e.sourceName);
    if (!unit) return undefined;
    const atMs = matchStartMs + e.timeSeconds * 1000;
    // within the cast match window (`classifyDispel`'s own,
    // DISPEL_CAST_MATCH_WINDOW_MS): the last cast at or before the removal
    // (50 ms slack), else the first one after it — a cast row logged after
    // its removals keeps them one press (codex T130-2). An older cast is not
    // the press of a removal whose cast row the recorder did not write
    // (T130, `dispelOfUnseenPress`; d7fbdf1a r4: a 1:45 Purify read as part
    // of the 1:16 one).
    let before: number | undefined;
    let after: number | undefined;
    for (const c of unit.spellCastEvents ?? []) {
      if (
        c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
        (c.spellId !== e.dispelSpellId &&
          c.spellId !== DISPEL_EFFECT_PRESS_IDS[e.dispelSpellId])
      )
        continue;
      const t = c.logLine.timestamp;
      if (Math.abs(t - atMs) > DISPEL_CAST_MATCH_WINDOW_MS) continue;
      if (t <= atMs + MINOR_DISPEL_CAST_MERGE_S * 1000) {
        if (before === undefined || t > before) before = t;
      } else if (after === undefined || t < after) after = t;
    }
    if (before !== undefined || after !== undefined) return before ?? after;
    // a tick of a channel the dispeller pressed is that channel's press
    // (T215: Kleptomania's Spellsteal rows carry no cast row of their own)
    return channelPressOfTickDispel(
      (id) =>
        (unit.spellCastEvents ?? [])
          .filter(
            (c) =>
              c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
              c.spellId === id,
          )
          .map((c) => c.logLine.timestamp),
      e.dispelSpellId,
      atMs,
    );
  };

  const minor = new Map<
    string,
    {
      sourceLabel: string;
      spellName: string;
      passive: boolean;
      events: Array<IDispelEvent & { castMs?: number }>;
      firstSeconds: number;
    }
  >();
  const foldMinor = (
    events: IDispelEvent[],
    labelOf: (name: string) => string,
    /** T489: the label of the summon a removal came off, when it did */
    summonOf?: (e: IDispelEvent) => string | undefined,
  ) => {
    for (const ev of events) {
      // A folded line's first row can be in the round even when a later
      // removal is past it. Check each constituent before picking the stamp.
      if (isPastRoundEnd(ev.timeSeconds, roundEndS)) continue;
      let e: IDispelEvent & { castMs?: number; removedOff?: string } = ev;
      const off = summonOf?.(e);
      if (off !== undefined) e = { ...e, removedOff: off };
      // High/Critical riders are NOT on a [CLEANSE] line (D1), so they fold
      // here under their tag instead of vanishing. A removal off a summon
      // has no line of its own at any priority (T489).
      if (
        off === undefined &&
        (e.priority === "Critical" || e.priority === "High") &&
        e.dispelKind !== "rider"
      )
        continue;
      const spellName = e.dispelSpellName || "unknown";
      // UI review 2026-08-21 #3: passive procs / riders fold into their own
      // line with a "(passive)" tag so 92 Cleanse the Weak procs never read
      // as 92 cleanse decisions. Same predicate as the desktop counts.
      const passive = e.dispelKind !== "deliberate";
      // F11: a rider that came with its own cast (a Demonic Circle: Teleport,
      // a Deep Breath, an Incarnation: Tree of Life press shedding a snare)
      // is not passive — the unit pressed that button. Its own part.
      const tag = minorDispelPartTag(e);
      const sourceLabel = dispelActorLabel(e, labelOf, _allUnits);
      const key = `${sourceLabel}|${spellName}|${tag ?? "d"}`;
      const cur = minor.get(key);
      const castMs = castMsOf(e);
      if (castMs !== undefined) e = { ...e, castMs };
      if (cur) {
        cur.events.push(e);
        cur.firstSeconds = Math.min(cur.firstSeconds, e.timeSeconds);
      } else {
        minor.set(key, {
          sourceLabel,
          spellName: tag ? `${spellName} ${tag}` : spellName,
          passive,
          events: [e],
          firstSeconds: e.timeSeconds,
        });
      }
    }
  };
  foldMinor(dispelSummary.allyCleanse, pid);
  foldMinor(dispelSummary.ourPurges, pid);
  foldMinor(dispelSummary.hostilePurges, enemyPid);
  if (enemyDispelSummary) foldMinor(enemyDispelSummary.allyCleanse, enemyPid);
  // T489 (ruling R124): removals off a rostered player's summon, by either
  // side — the deliberate presses are printed here naming the summon, in no
  // count (`summonRemovalIsPrinted`)
  const summonLabel = (e: IDispelEvent): string | undefined => {
    if (!e.targetSummonUnitId || !e.targetOwnerName) return undefined;
    const summon = _allUnits?.find((u) => u.id === e.targetSummonUnitId);
    const ownerLabel = (e.targetOwnerFriendly ? pid : enemyPid)(
      e.targetOwnerName,
    );
    return `${ownerLabel}'s ${summonKindOf(e.targetSummonUnitId, summon)}`;
  };
  const offSummon = (dispelSummary.summonTargetDispels ?? []).filter(
    summonRemovalIsPrinted,
  );
  foldMinor(
    offSummon.filter((e) => e.sourceFriendly === true),
    pid,
    summonLabel,
  );
  foldMinor(
    offSummon.filter((e) => e.sourceFriendly !== true),
    enemyPid,
    summonLabel,
  );

  type MinorPart = typeof minor extends Map<string, infer V> ? V : never;
  const bySource = new Map<string, MinorPart[]>();
  for (const m of minor.values()) {
    const list = bySource.get(m.sourceLabel) ?? [];
    list.push(m);
    bySource.set(m.sourceLabel, list);
  }
  for (const [sourceLabel, list] of bySource) {
    list.sort((a, b) => a.firstSeconds - b.firstSeconds);
    // T119 (ruling R49 = A, fact12 retest cf63da4a r0 0:22): a deliberate
    // part lists its casts with their times, so the deliberate parts share
    // one line at the first of them; a passive / side-effect part states no
    // time of its own, so it gets its own line at its own first removal
    // (one Fortifying Brew removal at 1:43 read `0:22 … Fortifying Brew
    // (side effect of the cast)` on the line of a 0:22 Swift Art). Parts
    // whose stamp renders the same second share a line, as before.
    const lines: Array<{ atSeconds: number; parts: MinorPart[] }> = [];
    const lineAt = (atSeconds: number): { parts: MinorPart[] } => {
      const at = fmtTime(atSeconds);
      let line = lines.find((x) => fmtTime(x.atSeconds) === at);
      if (!line) lines.push((line = { atSeconds, parts: [] }));
      return line;
    };
    const deliberate = list.filter((m) => !m.passive);
    if (deliberate.length > 0)
      lineAt(deliberate[0]!.firstSeconds).parts.push(...deliberate);
    for (const m of list) if (m.passive) lineAt(m.firstSeconds).parts.push(m);
    for (const line of lines)
      line.atSeconds = Math.min(...line.parts.map((m) => m.firstSeconds));
    lines.sort((a, b) => a.atSeconds - b.atSeconds);
    for (const line of lines) {
      line.parts.sort((a, b) => a.firstSeconds - b.firstSeconds);
      const parts = line.parts.map(formatMinorDispelPart).join(", ");
      addEntry(
        line.atSeconds,
        `${fmtTime(line.atSeconds)}  [MINOR DISPELS]   ${sourceLabel}: ${parts}${minorDispelLineTail(line.parts.flatMap((m) => m.events))}`,
      );
    }
  }
}

/** A fold part of removals nobody pressed for: a proc (Cleanse the Weak), or
 * a rider the log shows no cast of (the snare an Incarnation: Tree of Life
 * sheds when the druid leaves the form). */
export const MINOR_DISPEL_PASSIVE_TAG = "(passive)";
/** A fold part of removals that came with a press of their source — a cast
 * of the spell itself pressed for something else, or (fact2 C5) a talent's
 * removal riding a differently named button, Phantasm on Fade
 * (`IDispelEvent.riderOfOwnCast`). */
export const MINOR_DISPEL_RIDER_TAG = "(side effect of the cast)";

/** The tag a non-deliberate fold part carries; undefined for a deliberate
 * dispel, which lists its casts instead. */
export function minorDispelPartTag(
  e: Pick<IDispelEvent, "dispelKind" | "riderOfOwnCast">,
): string | undefined {
  if (e.dispelKind === "deliberate") return undefined;
  return e.riderOfOwnCast ? MINOR_DISPEL_RIDER_TAG : MINOR_DISPEL_PASSIVE_TAG;
}

/** T489 (ruling R124): how a removal off a summon says so — after the
 * removed effect's name on its deliberate part. scan5/t489 reads the printed
 * form through this. */
export const minorDispelOffSummon = (summonLabel: string): string =>
  `(off ${summonLabel})`;

/**
 * T489 (ruling R124): a dispel row's spell id → the press that made it, when
 * the row carries the effect's own id — Mass Dispel's removal of a beneficial
 * effect logs 39897 under the 32375 press (51cdd502 0:37), so its removals
 * fold into that press.
 */
export const DISPEL_EFFECT_PRESS_IDS: Readonly<Record<string, string>> = {
  "39897": "32375",
  // the harmful-side effect of the same press (codex 85-tk-L8-T489-1 #5:
  // one press removing through both ids more than the merge window apart
  // read `Mass Dispel ×2`)
  "32592": "32375",
};

/**
 * T489 (user ruling 2026-12-03, (1) = b): of the removals off a summon only
 * a deliberate press is printed. A passive proc or a rider nobody pressed
 * for (Disentanglement Effect, Spreading The Word: Freedom, Wilderness
 * Medicine, Master's Call …) has no line — wsl2 scan T489-4: 1,446 of 2,888
 * | 3,426 of 4,581 such rows on 605 | 1215. One predicate for the fold and
 * scan5/t489.
 */
export const summonRemovalIsPrinted = (
  e: Pick<IDispelEvent, "dispelKind">,
): boolean => e.dispelKind === "deliberate";

/** What a `[MINOR DISPELS]` line ends with. */
export const MINOR_DISPEL_FOLD_TAIL = " (low-priority, folded)";

/**
 * The tail of one `[MINOR DISPELS]` line, from the removals it holds. T489
 * (user ruling 2026-12-03, (3) = b): a line that holds a High or Critical
 * removal off a summon does not call itself low-priority (Mass Dispel
 * taking Psychic Scream off a pet). One predicate for the fold and
 * scan5/t489.
 */
export function minorDispelLineTail(
  events: ReadonlyArray<Pick<IDispelEvent, "priority" | "targetSummonUnitId">>,
): string {
  return events.some(
    (e) =>
      e.targetSummonUnitId !== undefined &&
      (e.priority === "Critical" || e.priority === "High"),
  )
    ? ""
    : MINOR_DISPEL_FOLD_TAIL;
}

/** Removals of one source + dispel spell this close together are one cast. */
export const MINOR_DISPEL_CAST_MERGE_S = 0.05;
/** Casts listed per part before `+N`. */
export const MINOR_DISPEL_CASTS_SHOWN = 4;

/**
 * T627 (ruling R179): a non-deliberate part's instants, as their rendered
 * seconds — at most MINOR_DISPEL_CASTS_SHOWN, then `+N`, as a deliberate
 * part's casts. scan5/t119 reads the printed list against this.
 */
export function minorDispelInstantTimes(instants: readonly number[]): string {
  const shown = instants.slice(0, MINOR_DISPEL_CASTS_SHOWN).map(fmtTime);
  const more = instants.length - shown.length;
  return shown.join(", ") + (more > 0 ? `, +${more}` : "");
}

/**
 * One fold part (user ruling A18 = A, 2026-09-30; triage missed-cleanse F-P2 /
 * F-P3). A deliberate part lists its CASTS — `Spell ×N (m:ss removed、names;
 * …)`, at most MINOR_DISPEL_CASTS_SHOWN then `+N` — so a purge inside a kill
 * window no longer reads as happening at the line's first second, and `×N`
 * counts casts, not removed effects (f4647408: two Greater Purges removed
 * three buffs and read `x3`). A passive part counts its instants and, with
 * more than one, lists their times (T627, ruling R179).
 */
export function formatMinorDispelPart(m: {
  spellName: string;
  passive: boolean;
  events: ReadonlyArray<
    Pick<IDispelEvent, "timeSeconds" | "removedSpellId" | "removedSpellName"> &
      Partial<Pick<IDispelEvent, "hasDispelPenalty" | "backlashCcSpellId">> & {
        /** the dispeller's press it came from (epoch ms), when found */
        castMs?: number;
        /** T489: the summon it came off (`X's pet`), when it did */
        removedOff?: string;
      }
  >;
}): string {
  if (m.passive) {
    // one instant is one proc / one press it rode (fact3 D61, fe64d179 r1
    // 0:17: one Fade's Phantasm removed two effects in one ms and read `x2`)
    const instants: number[] = [];
    for (const e of [...m.events].sort((a, b) => a.timeSeconds - b.timeSeconds))
      if (
        !instants.some(
          (t) => Math.abs(t - e.timeSeconds) <= MINOR_DISPEL_CAST_MERGE_S,
        )
      )
        instants.push(e.timeSeconds);
    if (instants.length < 2) return m.spellName;
    // T627 (GH #268 G2, ruling R179): several instants list their times, as
    // a deliberate part lists its casts — `Disengage (side effect of the
    // cast) x2 (0:07, 0:33)`; the line's own stamp is only the first
    // (30570a19-r3 D5 read the 0:33 one at 0:07)
    return `${m.spellName} x${instants.length} (${minorDispelInstantTimes(instants)})`;
  }
  const casts: Array<{
    t: number;
    castMs?: number;
    names: string[];
    backlash?: string;
    /** one of its removals came off a summon */
    off?: true;
  }> = [];
  for (const e of [...m.events].sort((a, b) => a.timeSeconds - b.timeSeconds)) {
    const name =
      getEnglishSpellName(e.removedSpellId, e.removedSpellName) +
      (e.removedOff ? ` ${minorDispelOffSummon(e.removedOff)}` : "");
    // one press, one cast: its removals by the press they came from, else
    // (no press found) by the merge window
    let c = casts.find((k) =>
      e.castMs !== undefined && k.castMs !== undefined
        ? k.castMs === e.castMs
        : Math.abs(k.t - e.timeSeconds) <= MINOR_DISPEL_CAST_MERGE_S,
    );
    if (c) c.names.push(name);
    else
      casts.push(
        (c = {
          t: e.timeSeconds,
          ...(e.castMs !== undefined ? { castMs: e.castMs } : {}),
          names: [name],
        }),
      );
    if (e.removedOff) c.off = true;
    // WO3 #18 (r1008-150, eb8041ce 2:20): removing a debuff whose dispel
    // puts a CC on the dispeller (`BACKLASH_CC_SPELL_IDS`) says whether that
    // CC landed — a fully absorbed Unstable Affliction silences nobody
    const bl = e.hasDispelPenalty
      ? BACKLASH_CC_SPELL_IDS.get(e.removedSpellId)
      : undefined;
    if (bl)
      c.backlash = e.backlashCcSpellId
        ? `backlash ${bl.ccType} landed`
        : `no backlash ${bl.ccType} landed`;
  }
  // a backlash cast is always listed, never folded into `+N`; nor is a cast
  // that took something off a summon — the fold is that removal's only line
  // (T489, codex 85-tk-L8-T489-1 #2)
  const shown = casts.filter(
    (c, i) => i < MINOR_DISPEL_CASTS_SHOWN || c.backlash !== undefined || c.off,
  );
  const more =
    casts.length > shown.length ? `, +${casts.length - shown.length}` : "";
  return `${m.spellName} ×${casts.length} (${shown
    .map(
      (c) =>
        `${fmtTime(c.t)} ${c.names.join("、")}${c.backlash ? ` — ${c.backlash}` : ""}`,
    )
    .join("; ")}${more})`;
}
