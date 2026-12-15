/**
 * Pipeline T634 (GH #226.2, user ruling R188 2026-12-08: `channel cut by X
 * at m:ss`, fact only; scope wsl1 foreman 12-09: both sides, DB2 channels
 * and multi-hit flurries). A press that reached a unit and then, mid-press,
 * met an immunity that went up on it: its later hits come back IMMUNE. The
 * case: a Feral Frenzy pressed at 239.77 — two swipes hit, Divine Shield up
 * 240.30, the last three swipes IMMUNE (T216: the press landed, so it has no
 * `[IMMUNE — … was up]` tag, and nothing said the rest was cut).
 *
 * The press is cut on a unit when
 *  - a refused row of it (`missType IMMUNE`, an id of the press —
 *    `castAndEffectIds`) lies on the unit after the press, inside the
 *    press's window (`missBelongsToCast`): a DB2 channel
 *    (`CHANNELED_SPELL_IDS`) over `CHANNEL_CUT_WINDOW_MS`, its periodic
 *    ticks too; any other press over `CAST_MISS_WINDOW_MS` and its direct
 *    hits only (a DoT's later tick into an immunity is no flurry cut — The
 *    Hunt's 370969 at 152.76 after Cloak of Shadows, T216);
 *  - the press landed on the unit before the first such row
 *    (`PRESS_LANDED_SAME_INSTANT_MS` earlier at least): a hit of a press id
 *    for a channel, of the refused row's own id for a flurry (the same
 *    swipe, hit then refused);
 *  - and an immunity that stops the refused hit (`immunityStopsDamageSpell`)
 *    was APPLIED on the unit after the press and no later than that row.
 * X is that immunity; m:ss is its application.
 */
import { LogEvent } from "@gladlog/parser-compat";

import { damageSpellIdsForCast } from "../data/castDamageSpells";
import { castAndEffectIds } from "../data/castEffectAuras";
import { CHANNELED_SPELL_IDS } from "../data/channeledGenerated";
import {
  CAST_MISS_WINDOW_MS,
  missBelongsToCast,
  PRESS_LANDED_SAME_INSTANT_MS,
} from "./castMissRows";
import { immunityStopsDamageSpell } from "./enemyDefensives";
import { fmtTime } from "./renderGrid";

/** A channel's refused ticks are read this long after its press — past the
 * longest arena channel (Drain Life / Mind Flay, 5 s base). */
export const CHANNEL_CUT_WINDOW_MS = 6000;

/**
 * Presses that hit each unit once — a later refused row of their id on a
 * unit the press already hit is another source's, never the press cut
 * mid-way. Living Flame 361469: its bolt 361500 is also what Twin Flame
 * fires off a Disintegrate (codex 85-tk-L2-T634-1 #3, 67059a3e 2:48: the
 * landed 2:48.981 bolt was tagged for a Twin Flame refused at 2:50.020
 * after Cloak of Shadows; 605 0 | 1215 1 tagged lines, that one).
 */
export const ONE_HIT_PER_UNIT_PRESS_IDS: ReadonlySet<string> = new Set([
  "361469", // Living Flame
]);

export interface IPressCutByImmunity {
  destUnitId: string;
  /** the immunity that went up mid-press */
  auraId: string;
  /** its APPLIED row's ms */
  atMs: number;
  kind: "channel" | "flurry";
}

interface IRow {
  spellId?: string;
  destUnitId?: string;
  timestamp: number;
  logLine?: { event?: unknown; timestamp?: number };
}

const periodic = (r: IRow) =>
  r.logLine?.event === LogEvent.SPELL_PERIODIC_MISSED ||
  r.logLine?.event === LogEvent.SPELL_PERIODIC_DAMAGE;

export function pressCutByImmunity(
  spellId: string,
  castMs: number,
  /** every SPELL_CAST_SUCCESS time of that spell by that caster */
  sameSpellCastMs: readonly number[],
  /** the caster's (and its summons') miss rows */
  misses: ReadonlyArray<IRow & { missType?: string }>,
  /** the caster's damage rows */
  hits: readonly IRow[],
  auraEventsOf: (unitId: string) =>
    | ReadonlyArray<{
        spellId?: string;
        logLine: { timestamp: number; event?: unknown };
      }>
    | undefined,
): IPressCutByImmunity | undefined {
  const ids = new Set([...castAndEffectIds(spellId), ...damageSpellIdsForCast(spellId)]);
  const channel = CHANNELED_SPELL_IDS.has(spellId);
  if (!channel && ONE_HIT_PER_UNIT_PRESS_IDS.has(spellId)) return undefined;
  const windowMs = channel ? CHANNEL_CUT_WINDOW_MS : CAST_MISS_WINDOW_MS;
  const refused = misses
    .filter(
      (m) =>
        m.missType === "IMMUNE" &&
        !!m.spellId &&
        ids.has(m.spellId) &&
        !!m.destUnitId &&
        m.timestamp > castMs &&
        (channel || !periodic(m)) &&
        missBelongsToCast(sameSpellCastMs, castMs, m.timestamp, windowMs),
    )
    .sort((a, b) => a.timestamp - b.timestamp);
  const seen = new Set<string>();
  for (const r0 of refused) {
    const dest = r0.destUnitId!;
    if (seen.has(dest)) continue;
    seen.add(dest);
    const landed = hits.some(
      (d) =>
        d.destUnitId === dest &&
        !!d.spellId &&
        (channel ? ids.has(d.spellId) : d.spellId === r0.spellId) &&
        (channel || !periodic(d)) &&
        d.timestamp >= castMs &&
        d.timestamp < r0.timestamp - PRESS_LANDED_SAME_INSTANT_MS,
    );
    if (!landed) continue;
    const up = (auraEventsOf(dest) ?? []).find(
      (a) =>
        a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
        !!a.spellId &&
        a.logLine.timestamp > castMs &&
        a.logLine.timestamp <= r0.timestamp &&
        immunityStopsDamageSpell(a.spellId, r0.spellId!),
    );
    if (up)
      return {
        destUnitId: dest,
        auraId: up.spellId!,
        atMs: up.logLine.timestamp,
        kind: channel ? "channel" : "flurry",
      };
  }
  return undefined;
}

/** The tag a cut press's line carries (R188, fact only): ` [channel cut by
 * Divine Shield at 4:00]`, the immunity's application on the render grid.
 * Beside the cast lines' `[channel cut by CC after Ns]`. */
/** The tag's shape at the END of a line, for readers that parse a line
 * around it (scan5 offListPress strips it before reading `name (fields)` —
 * T667 bundle review B295-2 #1). Anchored to the line's end and limited to
 * what `channelCutByImmunityTag` can print (`fmtTime`: seconds 00–59), so a
 * tag elsewhere in the line, or a time the producer cannot print, is left in
 * place for the gate to reject (codex review 85-coord-T667-4). */
export const CHANNEL_CUT_BY_IMMUNITY_TAG_RE =
  / \[channel cut by [^\]]+ at \d+:[0-5]\d\]$/;

/** `line` without a trailing `[channel cut by X at m:ss]` tag (the shared
 * shape); any other line is returned unchanged. */
export function withoutChannelCutByImmunityTag(line: string): string {
  return line.replace(CHANNEL_CUT_BY_IMMUNITY_TAG_RE, "");
}

export function channelCutByImmunityTag(
  immunityName: string,
  atSeconds: number,
): string {
  return ` [channel cut by ${immunityName} at ${fmtTime(atSeconds)}]`;
}
