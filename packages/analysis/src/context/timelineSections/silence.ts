/**
 * [SILENCE] (reliability round 2 W1b) — silences on players of both sides: who
 * was silenced, by what and by whom, and whether a trinket broke it or how long it
 * lasted.
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`. `silenceLineCount` is threaded:
 * the caller passes its current value and assigns back the returned one (the
 * [SILENCE] legend reads it). Its only writer is the local `renderSide`, which
 * is declared in the section and only called there (a local-sync closure, so
 * the threaded copy is exact). Output is pinned by the 605-file
 * acceptanceCapture context hash.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { ccBreakAbilityName } from "../../data/ccBreakAbilities";
import { getEnglishSpellName } from "../../data/spellEffectData";
import { auraEndFromLog } from "../../utils/auraEndCause";
import { officialDurationS } from "../../utils/auraIntervals";
import { silenceIntervals } from "../../utils/cannotCastIntervals";
import {
  breakAbilityPresses,
  breakPressEndedSilence,
  pressEndedSilence,
  renderedCcDuration,
  renderedCcSpan,
} from "../../utils/ccTrinketAnalysis";
import type { IOffListPress } from "../../utils/offListPress";
import type { makeControlPressWitness } from "../../utils/controlLifecycle";
import { formatControlPressNote } from "../../utils/controlPressNote";
import { pvpTrinketUses } from "../../utils/pvpTrinketUses";
import { fmtTime } from "../../utils/renderGrid";
import {
  silenceIntervalsInRound,
  unloggedSilencesOnOwner,
} from "../../utils/unloggedSilence";
import {
  formatPressedDuringNote,
  ownerControlPressKit,
  ownerPressesRejectedDuring,
} from "../controlRejectedPresses";
import type { TimelineCtx } from "./ctx";
import { pressCooldownParts } from "./offListPress";

type SilenceInterval = ReturnType<typeof silenceIntervals>[number];

/** Did a logged REMOVED of this aura close the interval — not a BROKEN /
 * BROKEN_SPELL row, which names another unit's break as the end, and not an
 * end the builder inferred (no row at all)? A BROKEN_SPELL the holder itself
 * wrote is its own press and counts. codex 85-tk-L6-T370-1 #3 and
 * 85-tk-L6-T370-2 #1: a break press is read only against such a removal. */
function closedByOwnRemoval(u: ICombatUnit, s: SilenceInterval): boolean {
  if (s.removedMs === undefined) return false;
  const atEnd = (u.auraEvents ?? []).filter(
    (a) => a.spellId === s.spellId && a.logLine.timestamp === s.removedMs,
  );
  // another unit's break in that ms names the end, whatever follows it
  if (
    atEnd.some(
      (a) =>
        ((a.logLine.event as LogEvent) === LogEvent.SPELL_AURA_BROKEN ||
          (a.logLine.event as LogEvent) === LogEvent.SPELL_AURA_BROKEN_SPELL) &&
        a.srcUnitId !== u.id,
    )
  )
    return false;
  return atEnd.some(
    (a) =>
      // any source: the builder pairs a REMOVED with the oldest open
      // application of the spell when its source opened none
      // (`matchPendingCcKey`; codex 85-tk-L6-T370-3)
      (a.logLine.event as LogEvent) === LogEvent.SPELL_AURA_REMOVED ||
      ((a.logLine.event as LogEvent) === LogEvent.SPELL_AURA_BROKEN_SPELL &&
        a.srcUnitId === u.id),
  );
}

/** What ended one silence, as its `[SILENCE]` line reads it — the one
 * decision the line's tail and the `[TRINKET]` / `[ENEMY TRINKET]` racial
 * `out of` clause share (codex 85-tk-L6-T370-1 #1: a Purify the line named
 * and a Stoneform the trinket line still credited). In the line's order: a
 * round end that cut it reads no cause; a dispel the log names wins over a
 * press that merely coincides (codex 60-POSTHOC-05b #1); then the PvP
 * trinket (`pressEndedSilence`); then the holder's own break press other
 * than the trinket (pipeline T370, GH #143 item 2: Stoneform / Fireblood on
 * a Magic or Poison silence, `breakPressEndedSilence`) — never against a
 * removal the log did not write (#3: an Oppressing Roar's 5.2 s silence
 * with no REMOVED, its interval ended at the table's 4 s), nor over the
 * holder's death at the removal (#4). */
export function silenceEndReading(
  u: ICombatUnit,
  s: SilenceInterval,
  opts: {
    matchStartMs: number;
    roundEndAtMs: number;
    /** both rosters: the silence's caster, for its official length */
    roster: readonly ICombatUnit[];
    /** the holder's PvP trinket presses, match seconds (its summary's
     * `trinketUseTimes`) */
    trinketTimes: readonly number[];
  },
): {
  stillOnAtRoundEnd: boolean;
  dispelledEnd: ReturnType<typeof auraEndFromLog> | undefined;
  /** the trinket press that ended it, match seconds */
  trinketAt?: number;
  breakPress?: { ts: number; spellId: string };
} {
  const { matchStartMs, roundEndAtMs, roster, trinketTimes } = opts;
  const stillOnAtRoundEnd = s.to > roundEndAtMs;
  const fullS = officialDurationS(
    s.spellId,
    roster.find((p) => p.id === s.srcUnitId),
    s.from,
  );
  const dispelledEnd = stillOnAtRoundEnd
    ? undefined
    : auraEndFromLog(
        u,
        s.spellId,
        {
          fromMs: s.from,
          // the logged REMOVED, not the death a teardown strip runs the
          // interval to (T101)
          removedMs: s.removedMs ?? s.to,
          // a silence that ran its length ended on its own, whatever died
          // in that millisecond (`removedByDeath`'s natural end, as the
          // control and wall lines give it — GH #173 item 17: a 3 s Garrote
          // silence removed at 3.012 s, in its holder's death, read "ended
          // at their death")
          ...(fullS === null ? {} : { naturalEndMs: s.from + fullS * 1000 }),
        },
        s.srcUnitId,
      );
  // enemy-def F-E17: the Medallion cast is logged up to a few ms after the
  // removal it caused (dfcccbf2: silence removed 21.020, trinket 21.021) —
  // the CC binder's `TRINKET_BREAK_AFTER_REMOVAL_MS` read against the
  // silence's own removal, never the round-end cut (codex 60-POSTHOC-05b #3)
  const trinketAt =
    stillOnAtRoundEnd || dispelledEnd?.takenBy
      ? undefined
      : trinketTimes.find((t) =>
          pressEndedSilence(
            s.from,
            s.removedMs ?? s.to,
            matchStartMs + t * 1000,
            s.spellId,
            u,
          ),
        );
  const breakPress =
    trinketAt !== undefined ||
    stillOnAtRoundEnd ||
    dispelledEnd?.takenBy ||
    dispelledEnd?.holderDied ||
    !closedByOwnRemoval(u, s)
      ? undefined
      : breakAbilityPresses(u).find((p) =>
          breakPressEndedSilence(
            s.from,
            s.removedMs!,
            p,
            s.spellId,
            u,
            s.srcUnitId,
          ),
        );
  return {
    stillOnAtRoundEnd,
    dispelledEnd,
    ...(trinketAt !== undefined ? { trinketAt } : {}),
    ...(breakPress ? { breakPress } : {}),
  };
}

/** Pipeline T370 (GH #143 item 2): the silence on `unit` (cast by one of
 * `attackerIds`) that this break press of its own ended — the `out of`
 * clause of the `[TRINKET]` / `[ENEMY TRINKET]` line for a racial, read with
 * the `[SILENCE]` line's own reading (`silenceEndReading`). */
export function silenceEndedByBreakPress(
  unit: ICombatUnit,
  attackerIds: Set<string>,
  press: { ts: number; spellId: string },
  opts: Parameters<typeof silenceEndReading>[2],
): SilenceInterval | undefined {
  return silenceIntervalsInRound(unit, attackerIds, opts.roundEndAtMs).find(
    (s) => {
      const bp = silenceEndReading(unit, s, opts).breakPress;
      // the very press: its ms round-trips exactly through the summary's
      // match seconds (codex 85-tk-L6-T370-2 #2 — a 1 ms slack matched the
      // neighbouring self-aura row of one press)
      return (
        bp !== undefined && bp.spellId === press.spellId && bp.ts === press.ts
      );
    },
  );
}

export function emitSilenceEntries(
  ctx: Pick<
    TimelineCtx,
    | "allUnits"
    | "friends"
    | "enemies"
    | "ccTrinketSummaries"
    | "enemyCCSummaries"
    | "matchStartMs"
    | "roundEndAtMs"
    | "pid"
    | "enemyPid"
    | "actorLabel"
    | "addEntry"
    | "silenceLineCount"
    | "owner"
    | "ownerCDs"
    | "rawStreams"
  > & {
    /** the round's `[PRESS]` presses (utils/offListPress.ts): the
     * cooldown and return a no-aura silence line states for its press
     * (pipeline T676) */
    offListPresses?: readonly IOffListPress[];
  },
  witness?: ReturnType<typeof makeControlPressWitness>,
): Pick<TimelineCtx, "silenceLineCount"> {
  const {
    owner,
    ownerCDs,
    rawStreams,
    allUnits,
    friends,
    enemies,
    ccTrinketSummaries,
    enemyCCSummaries,
    matchStartMs,
    roundEndAtMs,
    pid,
    enemyPid,
    actorLabel,
    addEntry,
  } = ctx;
  // threaded: read from ctx, returned to the caller (GH #116)
  let { silenceLineCount } = ctx;
  let witnessedOwnerCast = false;

  const idsOf = (players: ReadonlyArray<ICombatUnit>) => {
    const ids = new Set(players.map((u) => u.id));
    for (const u of allUnits ?? [])
      if (u.ownerId && ids.has(u.ownerId)) ids.add(u.id);
    return ids;
  };
  const friendIds = idsOf(friends);
  const enemyIds = idsOf(enemies ?? []);
  const renderSide = (
    victims: ReadonlyArray<ICombatUnit>,
    attackerIds: Set<string>,
    side: "friendly" | "enemy",
  ) => {
    for (const u of victims) {
      // F15 / fact1215 R3: both sides read their own PvP trinket presses
      // (the enemy side had none — 364e3201's Medallion ended Spider Venom
      // and Silence and the lines read a plain `| 1s`)
      const trinketTimes =
        (side === "friendly"
          ? ccTrinketSummaries
          : (enemyCCSummaries ?? [])
        ).find((s) => s.playerName === u.name)?.trinketUseTimes ?? [];
      // F02b: the round's end is the one the control lines use
      // (`roundEndMs`, cc-dr F-CI1): a silence that landed at or after it is
      // not in the round (`silenceIntervalsInRound`), and one still on the
      // unit then is cut there and says so (`renderedCcSpan`). The cut was at
      // the LOG's end, ~2 s after a Solo Shuffle round's ending death:
      // `2:12 [SILENCE] … | 3s` in a round that ended at 2:13 (54 lines on
      // the 605 capture).
      const intervals = silenceIntervalsInRound(u, attackerIds, roundEndAtMs);
      // FT-T16 (D13): the owner's major cooldowns pressed into a silence and
      // refused as "silenced", on that silence's line — the `[CC ON TEAM]`
      // clause, for the control that family does not hold. Only the log's
      // recorder has SPELL_CAST_FAILED rows.
      const pressedDuring =
        rawStreams?.available && side === "friendly" && u.id === owner.id
          ? ownerPressesRejectedDuring(
              rawStreams.castFailed,
              owner,
              ownerControlPressKit(ownerCDs),
              "silence",
              intervals,
              (s) => ({
                fromSeconds: (s.from - matchStartMs) / 1000,
                toSeconds: (Math.min(s.to, roundEndAtMs) - matchStartMs) / 1000,
              }),
            )
          : undefined;
      for (const s of intervals) {
        const at = (s.from - matchStartMs) / 1000;
        const endMs = Math.min(s.to, roundEndAtMs);
        const durS = Math.max(0, (endMs - s.from) / 1000);
        // what ended it: the round end, a dispel, the trinket, a break
        // press — the reading the racial's `out of` clause shares
        const { stillOnAtRoundEnd, dispelledEnd, trinketAt, breakPress } =
          silenceEndReading(u, s, {
            matchStartMs,
            roundEndAtMs,
            roster: [...friends, ...(enemies ?? [])],
            trinketTimes,
          });
        // FT-T08 step 3c: a dispel of the silence, or the unit's death at
        // its removal, is in the log (`auraEndFromLog`) — stated when no
        // trinket press already accounts for the end. Clamped to the round's
        // end, the removal is not the silence's own: no cause is read.
        // an enemy's trinket has its own [ENEMY TRINKET] line: the same
        // window keeps the DEATH reading (a cascade inferred from timing) off
        // a silence it broke (codex review of step 3c). A dispel line names
        // this aura outright and is still read.
        const enemyTrinketed =
          side === "enemy" &&
          !stillOnAtRoundEnd &&
          !dispelledEnd?.takenBy &&
          pvpTrinketUses(u).some((t) =>
            pressEndedSilence(
              s.from,
              s.removedMs ?? s.to,
              t.atMs,
              s.spellId,
              u,
            ),
          );
        const end =
          trinketAt === undefined && breakPress === undefined
            ? dispelledEnd
            : undefined;
        const taker = end?.takenBy;
        const endNote = taker
          ? ` | dispelled by ${actorLabel(
              // the roster's name for that id — the log can spell one player
              // two ways (138e632d)
              [...friends, ...(enemies ?? [])].find(
                (p) => p.id === taker.unitId,
              )?.name ?? taker.unitName,
              side === "friendly" ? "friendly" : "enemy",
              taker.unitId,
            )}'s ${taker.spellName}`
          : end?.holderDied && !enemyTrinketed
            ? " | ended at their death"
            : "";
        const tail =
          trinketAt !== undefined
            ? ` | trinket broke this silence after ${renderedCcDuration({ durationSeconds: trinketAt - at })} (cut short — it had not expired)`
            : breakPress
              ? ` | ${ccBreakAbilityName(breakPress.spellId) ?? breakPress.spellId} broke this silence after ${renderedCcDuration({ durationSeconds: (breakPress.ts - s.from) / 1000 })} (cut short — it had not expired)`
              : ` | ${renderedCcSpan({
                  durationSeconds: durS,
                  ...(stillOnAtRoundEnd
                    ? { stillOnAtRoundEnd: true as const }
                    : {}),
                })}${endNote}`;
        const who = side === "friendly" ? pid(u.name) : enemyPid(u.name);
        // cc-dr F-SR1: a silence the unit's own reflect sent back to it
        const by =
          s.srcUnitId === u.id
            ? "(reflected back)"
            : `(by ${actorLabel(
                s.srcUnitName,
                side === "friendly" ? "enemy" : "friendly",
                s.srcUnitId,
              )})`;
        const cast =
          witness && u.id === owner?.id && !witnessedOwnerCast
            ? witness?.({
                spellId: s.spellId,
                sourceId: s.srcUnitId,
                fromMs: s.from,
                // The tail already names a breaker. Keep only activity
                // before that break so the same press cannot use the note.
                toMs: Math.min(
                  endMs,
                  breakPress?.ts ?? Infinity,
                  trinketAt === undefined
                    ? Infinity
                    : matchStartMs + Math.round(trinketAt * 1000),
                ),
              })
            : undefined;
        if (cast) witnessedOwnerCast = true;
        const successNote = cast
          ? formatControlPressNote(cast, matchStartMs, "silence")
          : "";
        addEntry(
          at,
          `${fmtTime(at)}  [SILENCE]   ${who} ← ${getEnglishSpellName(s.spellId, s.spellName)} ${by}${tail}${formatPressedDuringNote(pressedDuring?.get(s))}${successNote}`,
        );
        silenceLineCount++;
      }
    }
  };
  renderSide(friends, enemyIds, "friendly");
  renderSide(enemies ?? [], friendIds, "enemy");

  // fact1215 R11: a silence the log writes no aura for, proven by the
  // owner's own press refused as silenced — the shared reading
  // (`unloggedSilencesOnOwner`), which the cast-bar stop evidence reads too
  // (fact11 D6). One line at the cast, no length — the log has none.
  if (owner)
    for (const s of unloggedSilencesOnOwner({
      owner,
      allUnits: allUnits ?? [],
      enemies: enemies ?? [],
      matchStartMs,
      roundEndAtMs,
      rawStreams,
    })) {
      const at = (s.castMs - matchStartMs) / 1000;
      // T676 (codex research candres-1 C5): the line stands for the enemy's
      // press, whose `[PRESS]` line it replaces (`lineStatesPress`) — it
      // states that press's cooldown and return, the `[PRESS]` line's own
      // reading and formatter (2c832cac r2 0:22: Solar Beam `(60s cd, back
      // 1:22)` on the press line, nothing on the silence line). The press is
      // the caster's row of the spell at the cast's own instant.
      // (the press at the cast's own ms first; a float's 1 ms otherwise —
      // codex 85-tk-L22-T676-1 #1: two rows 1 ms apart are two presses)
      const ofCaster = (ctx.offListPresses ?? []).filter(
        (p) => p.unit.id === s.srcId && p.spellId === s.spellId,
      );
      const offMs = (p: IOffListPress) =>
        Math.abs(matchStartMs + p.timeSeconds * 1000 - s.castMs);
      const press =
        ofCaster.find((p) => offMs(p) < 0.5) ??
        ofCaster.find((p) => offMs(p) <= 1);
      const cd = press ? pressCooldownParts(press, Math.floor(at)) : {};
      const cdText = [cd.cd, press?.free ? "free press" : undefined, cd.back]
        .filter(Boolean)
        .join(", ");
      addEntry(
        at,
        `${fmtTime(at)}  [SILENCE]   ${pid(owner.name)} ← ${s.spellName} (by ${actorLabel(s.srcName, "enemy", s.srcId)})${cdText ? ` (${cdText})` : ""} | no aura logged — silenced at ${fmtTime((s.refusalMs - matchStartMs) / 1000)} (${s.refusalSpellName} refused); length not logged`,
      );
      silenceLineCount++;
    }

  return { silenceLineCount };
}
