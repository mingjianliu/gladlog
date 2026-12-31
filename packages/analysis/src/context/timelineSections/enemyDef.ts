/**
 * [ENEMY DEF] (GH #97) — enemy defensive cooldowns on the timeline, priced
 * through the same resolver
 * as the burst-into-mitigation door, with the `| during it:` fact line.
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`. Output is pinned by the 605-file
 * acceptanceCapture context hash.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import {
  CLOAK_AURA_LOGGED_LATE_TAG,
  CLOAK_OF_SHADOWS_ID,
  CLOAK_OF_SHADOWS_LABEL,
  CLOAK_OF_SHADOWS_SHORT_LABEL,
} from "../../data/cloakOfShadowsLabel";
import { MITIGATION_TABLE } from "../../data/mitigationData";
import { getEnglishSpellName } from "../../data/spellEffectData";
import { absorbContributionsInWindow } from "../../utils/absorbShields";
import { allyCopyClause, isAllyCopyWallId } from "../../utils/allyCopyWall";
import { isAuraMasterySwitchWallEvent } from "../../utils/auraMasteryBranch";
import { channelDamageReadBounds } from "../../utils/castCommitSpans";
import {
  baitAndSwitchClause,
  cloakAuraLoggedLate,
  cloakEndedInFirstPart,
} from "../../utils/cloakOfShadows";
import {
  friendlyOffensiveCdActiveAt,
  guardianSpiritSaveClause,
  hpAtPress,
  specToString,
} from "../../utils/cooldowns";
import type { DefensiveState } from "../../utils/defensiveLifecycle";
import {
  ENEMY_DEF_DEFLECTS_WORDS,
  ENEMY_DEF_END_NOT_LOGGED,
  ENEMY_DEF_ENDED_BY_HIT,
  ENEMY_DEF_NO_AURA_LOGGED,
  ENEMY_DEF_NO_PRESS_TAG,
  ENEMY_DEF_UNSEEN_PRESS_TAG,
  enemyDefAlsoOnClause,
  enemyDefDefersLabel,
  enemyDefensiveEvents,
  enemyDefHealLabel,
  enemySaveEffectNote,
  healFactCutRow,
  type IEnemyDefensiveEvent,
  immunityAlsoOn,
  immunityPressesWithoutAura,
  immunitySchoolWords,
  limitedImmunitySchoolMask,
  petRemovalEvents,
  pressMatchesAuraStart,
  renderedObservedSeconds,
  riderShieldFoldNote,
  riderShieldFolds,
  wallTableIdOfAura,
} from "../../utils/enemyDefensives";
import {
  EVASION_SPELL_ID,
  type IRangedIntoEvasion,
  rangedIntoEvasionClause,
} from "../../utils/evasionRangedShots";
import {
  externalDamageForApplication,
  formatDuringExternal,
} from "../../utils/externalDamage";
import {
  isAttackerSideAbsorb,
  isDeferralAbsorb,
  isDeferralWall,
  sumIncomingPressure,
} from "../../utils/incomingPressure";
import {
  karmaFeedClause,
  karmaFeedOf,
  TOUCH_OF_KARMA_ID,
} from "../../utils/karmaFeed";
import { PET_PRESS_NOTE } from "../../utils/petPressedSaves";
import { fmtTime } from "../../utils/renderGrid";
import type { RosterSides } from "../../utils/rosterSide";
import {
  AURA_STILL_UP_AT_ROUND_END,
  isPastRoundEnd,
} from "../../utils/roundEnd";
import {
  ENEMY_DEF_DISPEL_UNCLEAR,
  invisibleLengthWords,
  selfDefensiveLabelWords,
  selfDefensiveMechanism,
} from "../../utils/selfDefensiveMechanism";
import { CARRIER_TAGS } from "../promptCarrierGrammar";
import { isChannelledPress } from "../timelineHelpers";
import type { TimelineCtx } from "./ctx";

const ULTIMATE_PENITENCE_ID = "421453";

/** An immunity's label as the `[ENEMY DEF]` slot prints it: `immune`, or a
 * school-limited one's `immune to magic` (F15 C2) — one reading for the
 * aura's line and an aura-less press's (codex 20-F26-06 #1: Cloak of
 * Shadows with no aura rows printed `immune`). */
const immuneLabelOf = (
  auraId: string,
  event?: IEnemyDefensiveEvent,
): string => {
  // FIX-CLOAK (user ruling C): the Cloak's own words, no other immunity's
  if (wallTableIdOfAura(auraId) === CLOAK_OF_SHADOWS_ID)
    return event && cloakEndedInFirstPart(event)
      ? CLOAK_OF_SHADOWS_SHORT_LABEL
      : CLOAK_OF_SHADOWS_LABEL;
  const limited = limitedImmunitySchoolMask(wallTableIdOfAura(auraId));
  return limited !== undefined
    ? `immune to ${immunitySchoolWords(limited)}`
    : "immune";
};

/** The events the defensive emitter formats, including shield chain
 * leaders. Only starts within the playable round contribute to a fold.
 * The caller's timeline cut determines which formatted lines it keeps. */
export function enemyDefensiveEventsWithLines(
  enemy: ICombatUnit,
  events: readonly IEnemyDefensiveEvent[],
  startMs: number,
  logEndMs: number,
  roundEndAtMs: number,
) {
  const logEndSeconds = (logEndMs - startMs) / 1000;
  const roundEndSeconds = (roundEndAtMs - startMs) / 1000;
  const inLog = events.filter(
    (d) => d.atSeconds >= 0 && d.atSeconds <= logEndSeconds,
  );
  const folds = riderShieldFolds(
    enemy,
    inLog.filter((d) => !isPastRoundEnd(d.atSeconds, roundEndSeconds)),
  );
  return inLog
    .filter(
      (d) =>
        !folds.folded.has(d) &&
        !isAuraMasterySwitchWallEvent(
          enemy,
          d,
          startMs + Math.round(d.atSeconds * 1000),
        ),
    )
    .map((event) => ({ event, fold: folds.leaders.get(event) }));
}

export function emitEnemyDefEntries(
  ctx: Pick<
    TimelineCtx,
    | "matchStartMs"
    | "matchEndSeconds"
    | "enemies"
    | "enemyPid"
    | "friends"
    | "roundBounds"
    | "pid"
    | "actorLabel"
    | "addEntry"
    | "_allUnits"
  > &
    // optional for the hand-built contexts of the unit tests: absent, the
    // log's end stands in
    Partial<Pick<TimelineCtx, "roundEndAtMs" | "rosterSides">> & {
      /** Puts `text` right after `head` on the `[ENEMY CD]` line starting with
       * it; false when there is none. Absent in the hand-built contexts of the
       * unit tests. */
      extendEnemyCdLine?: (head: string, text: string) => boolean;
      defensiveState?: DefensiveState;
      /** our ranged attacks into an Evasion (`buildOffensiveWasteSummary`) */
      rangedIntoEvasion?: readonly IRangedIntoEvasion[];
    },
): void {
  const {
    matchStartMs,
    matchEndSeconds,
    enemies,
    enemyPid,
    friends,
    roundBounds,
    pid,
    actorLabel,
    addEntry,
    _allUnits,
    rosterSides,
  } = ctx;

  const combatSpan = {
    startTime: matchStartMs,
    endTime: matchStartMs + matchEndSeconds * 1000,
    // the round's units: a summon's press of its owner's save pairs with
    // the owner's aura (codex 20-G2 #2: a pet's Master's Call 53271 left
    // the hunter's 54216 / 62305 `[no press logged]`)
    units: Object.fromEntries((_allUnits ?? []).map((u) => [u.id, u])),
  };
  // The round's end (`roundEndMs`: a Solo Shuffle round's ending death,
  // ~2 s before the log's end) — the instant `— still up when the round
  // ended` and the `during it` window are read against, as on every other
  // line that says the round ended.
  const roundEndAtMs = Math.min(
    ctx.roundEndAtMs ?? combatSpan.endTime,
    combatSpan.endTime,
  );
  const roundSpan = { startTime: matchStartMs, endTime: roundEndAtMs };
  const friendlyIds = new Set(friends.map((f) => f.id));
  // `[friendly offensive CD active]` is a fact of the PRESS instant (round-3
  // audit D8: at m:ss.0 it missed a Dark Transformation started 0.13 s
  // before an Obsidian Scales in the same second). Every `[ENEMY DEF]` line
  // form reads it here (fact12 D14: the aura-less immunity line skipped it).
  const burstTagAt = (pressSeconds: number): string =>
    friendlyOffensiveCdActiveAt(
      friends,
      enemies ?? [],
      friendlyIds,
      matchStartMs + Math.round(pressSeconds * 1000),
      roundBounds,
    )
      ? " [friendly offensive CD active]"
      : "";
  for (const enemy of enemies ?? []) {
    const recorded = enemyDefensiveEvents(
      enemy,
      enemies ?? [],
      combatSpan,
      roundEndAtMs,
      ctx.defensiveState,
    );
    const fromPet = petRemovalEvents(enemy, combatSpan, roundEndAtMs, recorded);
    const events = fromPet.length ? [...recorded, ...fromPet].sort((a, b) => a.atSeconds - b.atSeconds) : recorded;
    for (const { event: d, fold } of enemyDefensiveEventsWithLines(
      enemy,
      events,
      matchStartMs,
      combatSpan.endTime,
      roundEndAtMs,
    )) {
      const foldCount = fold ? ` ×${fold.count}` : "";
      const who = `${enemyPid(enemy.name)} (${specToString(enemy.spec)})`;
      // FT-T08 step 3: an early end says the cause the log gives for it
      // (`auraEndFromLog`); `removed early` is what is left when it gives
      // none. A dispel line names this aura outright, so it is read before
      // the holder's death (a cascade inferred from timing).
      const end = d.earlyEnd;
      const taker =
        end?.takenBy &&
        `${actorLabel(
          end.takenBy.unitName,
          (enemies ?? []).some((e) => e.id === end.takenBy!.unitId)
            ? "enemy"
            : "friendly",
          end.takenBy.unitId,
        )}'s ${end.takenBy.spellName}`;
      // a dispel line the log cannot tie to this copy is stated next to
      // the death / the empty shield, never dropped behind them
      const unclear = end?.takeUnclear ? `; ${ENEMY_DEF_DISPEL_UNCLEAR}` : "";
      const earlyNote = d.upAtRoundEnd
        ? ` — ${AURA_STILL_UP_AT_ROUND_END}`
        : d.endedByHit
          ? ` — ${ENEMY_DEF_ENDED_BY_HIT}`
          : !d.removedEarly
            ? ""
            : end?.takenBy
              ? ` — ${end.takenBy.kind} by ${taker}`
              : end?.holderDied
                ? d.kind === "external"
                  ? ` — its target died${unclear}`
                  : ` — ended at death${unclear}`
                : end?.absorb?.left === 0
                  ? // an `(absorb Nk, …)` line already leads with the amount
                    d.effect === "absorb"
                    ? ` — used up${unclear}`
                    : ` — used up, absorbed ${Math.round(end.absorb.absorbed / 1000)}k${unclear}`
                  : end?.takeUnclear
                    ? ` — ${ENEMY_DEF_DISPEL_UNCLEAR}`
                    : " — removed early";
      // Ruling D6 (2026-10-10): an aura the log never shows end prints
      // that, not the official length the interval was closed at — the
      // number was read as OBSERVED (`Mass Invisibility (immune, 12.0s)` on
      // a mage hit 3.3 s later).
      const dur = d.endNotLogged
        ? ENEMY_DEF_END_NOT_LOGGED
        : d.observedSeconds !== undefined
          ? d.durationIsLowerBound
            ? `at least ${(Math.floor(d.observedSeconds * 10) / 10).toFixed(1)}s`
            : `${renderedObservedSeconds(d.observedSeconds).toFixed(1)}s${earlyNote}`
          : "";
      // T480 (GH #258 A7): the early-end clause on every kind — a label
      // that prints no length (spell reflect, a proc note, a control
      // removal) carries it after its words; e98d91d6 2:07, Nether Ward
      // purged 1.8 s into 3 s printed `(spell reflect)` alone
      const withEarly = (text: string) =>
        earlyNote && !text.includes(earlyNote) ? `${text}${earlyNote}` : text;
      const burstStr = burstTagAt(d.pressSeconds ?? d.atSeconds);
      const targetUnit =
        d.kind === "external"
          ? (enemies?.find((e) => e.id === d.recipientId) ??
            enemies?.find((e) => e.name === d.recipientName))
          : enemy;
      const pressMs =
        matchStartMs + Math.round((d.pressSeconds ?? d.atSeconds) * 1000);
      // HP at the press (A21, enemy-def F-E11) — the same sampler as the
      // owner's press lines; c2058ed4's Turtle read 26 % on the grid
      const hpPct = targetUnit && !d.durationIsLowerBound
        ? hpAtPress(
            targetUnit,
            // the cast that put an aura up, when logged — not the aura
            pressMs,
            // …named by its own cast and presser when they are not the
            // aura's and the carrier's (T189: a team proc's trigger heals
            // under the trigger's id, from the monk)
            {
              spellId: d.spellId,
              srcUnitId: d.pressSrcUnitId ?? enemy.id,
              ...(d.pressSpellId !== undefined
                ? { pressSpellId: d.pressSpellId }
                : {}),
              ...(d.pressLineIndex !== undefined
                ? { pressLineIndex: d.pressLineIndex }
                : {}),
              // an external's cast row is the caster's (GH #225 B4)
              presser: enemy,
              // a heal fact press: its paired heal row is the cut (codex
              // 85-tk-L2-T437-1 #2)
              ...(d.healedAmount !== undefined
                ? { ownHeal: healFactCutRow(enemy, d.spellId, pressMs) }
                : {}),
            },
          )
        : null;
      // the unit's pet pressed it: the friendly lines' own note, in their
      // place (user ruling 2026-12-31: one wording on both sides)
      const petNote = d.petApplied ? PET_PRESS_NOTE : "";
      let line: string;
      if (d.kind === "external") {
        const hpStr =
          hpPct !== null ? ` (target at ${hpPct.toFixed(0)}% HP)` : "";
        // GH #91: the application line owns the "what did our attackers do
        // during it" fact (GH #99 item 3 ownership rule); one shared
        // predicate with the burst-into-mitigation fact and the eval gate.
        let duringStr = "";
        if (
          targetUnit &&
          d.auraFromS !== undefined &&
          d.auraToS !== undefined
        ) {
          const obs = externalDamageForApplication(
            {
              spellId: d.spellId,
              spellName: d.spellName,
              srcUnitName: d.auraSrcName ?? d.casterName,
              fromS: d.auraFromS,
              toS: d.auraToS,
              inferredStart: !!d.auraInferredStart,
              inferredEnd: !!d.auraInferredEnd,
              ...(d.auraToRow ? { toRow: d.auraToRow } : {}),
            },
            targetUnit,
            friends,
            enemies ?? [],
            // the window stops where the printed length does
            roundSpan,
            _allUnits ?? [],
          );
          if (obs.length > 0)
            duringStr = ` | during it: ${obs.map((o) => formatDuringExternal(o, pid)).join("; ")}`;
        }
        // B18: a Guardian Spirit whose save triggered says so — ahead of
        // `| during it:`, which the gate reads to the end of the line
        const saveStr = guardianSpiritSaveClause(
          d.spellId,
          enemy,
          d.pressSeconds ?? d.atSeconds,
          matchStartMs,
          targetUnit?.name,
        );
        // fact7 D33: a control removal on an ally is no grip / redirect;
        // the label its own press carries (user ruling 2026-10-27)
        const mechanism = selfDefensiveMechanism(d.spellId);
        // T622 (ruling R174): a rider absorb shield on an ally prints what
        // it absorbed, as the caster's own does — `(absorb Nk, Ts)`
        const what =
          mechanism?.kind === "control removal"
            ? withEarly(selfDefensiveLabelWords(mechanism))
            : fold
              ? riderShieldFoldNote(fold, d.atSeconds)
              : d.effect === "absorb"
                ? withEarly(
                    enemySaveEffectNote("absorb", d.absorbedAmount, dur),
                  )
                : dur;
        const noPress = d.noPressLogged ? ` ${ENEMY_DEF_NO_PRESS_TAG}` : "";
        // fact9 D1: a talent-shared wall's ally copy says it is one —
        // the legend's `X + N% copy → unit` (F23 D23's friendly form); its
        // caster's own line above carries the wall at full strength
        const onWhom = isAllyCopyWallId(d.spellId)
          ? allyCopyClause(d.spellId, enemyPid(d.recipientName ?? ""))
          : ` → ${enemyPid(d.recipientName ?? "")}`;
        // a folded line carries no `during it`: that fact is one shield's
        line = `${d.spellName}${petNote}${foldCount}${onWhom}${what ? ` (${what})` : ""}${noPress}${burstStr}${hpStr}${saveStr}${fold ? "" : duringStr}`;
      } else if (d.kind === "area") {
        // Ruling A15 (2026-09-30): who pressed it and when — no %, no
        // recipients, no duration, no HP (nobody is "the target"). fact2
        // (2026-10-20): the second's `[friendly offensive CD active]` tag
        // is a fact of the second, not of the save — its absence read as
        // "nothing of ours was running" (0deb726b 0:47 Spirit Link Totem)
        line = `${d.spellName} (${withEarly("area")})${burstStr}`;
      } else if (d.kind === "passive") {
        // fact10 D25 (user 2026-11-04): a passive absorb proc — what it
        // absorbed, how long it was up, that nobody pressed it
        line = `${d.spellName} (${withEarly(enemySaveEffectNote("absorb", d.absorbedAmount, dur))}) ${ENEMY_DEF_NO_PRESS_TAG}${burstStr}`;
      } else if (d.kind === "self-save") {
        // The unit's own defensive outside the wall table, labelled by what
        // it DOES — never by why it was pressed (user ruling 2026-10-11;
        // the label read `(self-save)`):
        //  - an effect note (ruling D8): Feign Death's shield and a pressed
        //    absorb with what it absorbed and how long it was up, a proc
        //    by its type;
        //  - else the press's mechanism (`selfDefensiveMechanism`), a
        //    percentage reduction with how long its aura was up;
        //  - a press no source classifies prints no label at all.
        const label = fold
          ? riderShieldFoldNote(fold, d.atSeconds)
          : d.effect !== undefined
            ? enemySaveEffectNote(d.effect, d.absorbedAmount, dur)
            : // GH #225 A7: a heal fact press says what it healed
              d.healedAmount !== undefined
              ? enemyDefHealLabel(d.healedAmount)
              : d.mechanism
                ? `${selfDefensiveLabelWords(d.mechanism)}${d.mechanism.kind === "invisible" && dur ? `, ${invisibleLengthWords(dur)}` : (d.mechanism.kind === "reduction" || (d.mechanism.kind === "mechanic immunity" && d.mechanism.timed)) && dur ? `, ${dur}` : ""}`
                : "";
        const hpStr = hpPct !== null ? ` (at ${hpPct.toFixed(0)}% HP)` : "";
        // B18: a Guardian Spirit the priest put on THEMSELVES is a
        // self-save here, not an external (agy review of the batch)
        const selfSaveStr = guardianSpiritSaveClause(
          d.spellId,
          enemy,
          d.pressSeconds ?? d.atSeconds,
          matchStartMs,
          enemy.name,
        );
        // B20a: Touch of Karma says what our side fed it and where it
        // sent the damage — a fact, by PRESS time (karmaFeed.ts)
        let karmaStr = "";
        if (d.spellId === TOUCH_OF_KARMA_ID) {
          const pressS = d.pressSeconds ?? d.atSeconds;
          const nextS = events
            .filter(
              (o) =>
                o.spellId === TOUCH_OF_KARMA_ID &&
                (o.pressSeconds ?? o.atSeconds) > pressS,
            )
            .map((o) => o.pressSeconds ?? o.atSeconds)
            .sort((a, b) => a - b)[0];
          karmaStr = karmaFeedClause(
            karmaFeedOf(enemy, pressS, nextS, friends, _allUnits, matchStartMs),
            pid,
            fmtTime,
          );
        }
        const channelStr = channelTargetClause(
          enemy,
          d,
          friends,
          matchStartMs,
          roundEndAtMs,
          pid,
          enemies ?? [],
          enemyPid,
          rosterSides,
        );
        // F16 retest: a rider shield no press of its own put up
        // (Shield of Vengeance with Divine Protection) says so, as a wall
        // copy does (F15 C5)
        const noPress = d.noPressLogged
          ? ` ${ENEMY_DEF_NO_PRESS_TAG}`
          : d.unseenPress
            ? ` ${ENEMY_DEF_UNSEEN_PRESS_TAG}`
            : "";
        line = `${d.spellName}${petNote}${foldCount}${label ? ` (${fold ? label : withEarly(label)})` : ""}${noPress}${burstStr}${hpStr}${selfSaveStr}${karmaStr}${channelStr}`;
      } else {
        // F15 C2: a school-limited immunity says which schools it stops
        // (`immuneLabelOf`)
        // Aspect of the Turtle (user ruling 2026-10-21): no immunity, no
        // percentage — what the log shows it doing
        const deflects =
          MITIGATION_TABLE[wallTableIdOfAura(d.spellId)]
            ?.deflectsDirectAttacks === true;
        // Time Dilation (user 2026-10-30): what it held back while up, not
        // the table's 50 % — the damage lands later as the unit's own
        const deferral = isDeferralWall(wallTableIdOfAura(d.spellId));
        const strength = deflects
          ? ENEMY_DEF_DEFLECTS_WORDS
          : deferral
            ? enemyDefDefersLabel(
                absorbContributionsInWindow(
                  enemy,
                  matchStartMs + d.atSeconds * 1000,
                  matchStartMs +
                    (d.atSeconds + (d.observedSeconds ?? 0)) * 1000,
                ).find((c) => c.spellId === wallTableIdOfAura(d.spellId))
                  ?.absorbedAmount ?? 0,
              )
            : d.kind === "immune"
              ? immuneLabelOf(d.spellId, d)
              : `${d.pct?.toFixed(0)}%`;
        const hpStr = hpPct !== null ? ` (at ${hpPct.toFixed(0)}% HP)` : "";
        // F15 C5: a copy no press put up says so; fact3 D35: a press made
        // while the unit was unseen, too
        const noPress = d.noPressLogged
          ? ` ${ENEMY_DEF_NO_PRESS_TAG}`
          : d.unseenPress
            ? ` ${ENEMY_DEF_UNSEEN_PRESS_TAG}`
            : "";
        const lateAura =
          d.spellId === CLOAK_OF_SHADOWS_ID && cloakAuraLoggedLate(d)
            ? ` ${CLOAK_AURA_LOGGED_LATE_TAG}`
            : "";
        // fact7 D44: a teammate's proc says whose press it came from
        const fromStr = d.procSource
          ? ` from ${enemyPid(d.procSource.unitName)}${d.procSource.spellName ? `'s ${d.procSource.spellName}` : ""}`
          : "";
        // fact11 D45: the allies the same press put the immunity on
        const alsoOn =
          d.kind === "immune"
            ? immunityAlsoOn(
                enemy,
                d.spellId,
                d.atSeconds,
                enemies ?? [],
                combatSpan,
              )
            : [];
        const alsoStr = enemyDefAlsoOnClause(
          alsoOn.map((u) => enemyPid(u.name)),
        );
        line = `${d.spellName} (${dur ? `${strength}, ${dur}` : withEarly(strength)}${alsoStr})${fromStr}${noPress}${lateAura}${burstStr}${hpStr}${wallTableIdOfAura(d.spellId) === CLOAK_OF_SHADOWS_ID ? baitAndSwitchClause(enemy) : ""}`;
      }
      // what became of our ranged attacks fired into this Evasion (user
      // ruling C, 2026-12-26) — a fact, no verdict
      if (d.spellId === EVASION_SPELL_ID)
        line += rangedIntoEvasionClause(
          (ctx.rangedIntoEvasion ?? []).filter(
            (r) =>
              r.targetId === enemy.id &&
              // the line stands at the press, the shots at the aura: two rows,
              // milliseconds apart in either order (fresh184 round 6, 1:21)
              pressMatchesAuraStart(d.atSeconds, r.fromSeconds),
          ),
          pid,
        );
      // Ultimate Penitence is an offensive cooldown (user 2026-10-28) that
      // also shields its caster: one press, one line, the `[ENEMY CD]` one
      // (user 2026-11-02, GH #173: 137 same-second pairs on 605 files)
      const cdHead = `${fmtTime(d.atSeconds)}  [ENEMY CD]   ${who}: ${d.spellName}`;
      if (
        d.spellId === ULTIMATE_PENITENCE_ID &&
        ctx.extendEnemyCdLine?.(cdHead, line.slice(d.spellName.length))
      )
        continue;
      addEntry(
        d.atSeconds,
        `${fmtTime(d.atSeconds)}  ${CARRIER_TAGS.defense}   ${who}: ${line}`,
      );
    }
    // fact11 D34: an immunity pressed with no aura the log shows
    for (const p of immunityPressesWithoutAura(
      enemy,
      events,
      combatSpan,
      roundEndAtMs,
    )) {
      if (p.atSeconds > matchEndSeconds) continue;
      const who = `${enemyPid(enemy.name)} (${specToString(enemy.spec)})`;
      addEntry(
        p.atSeconds,
        `${fmtTime(p.atSeconds)}  ${CARRIER_TAGS.defense}   ${who}: ${p.spellName} (${immuneLabelOf(p.auraId)}, ${ENEMY_DEF_NO_AURA_LOGGED})${burstTagAt(p.atSeconds)}`,
      );
    }
  }
}

/**
 * WO3 #16 (r1008-57): a self-save pressed AT one of our players — Ultimate
 * Penitence channels at the target its SUCCESS names — says who that was and
 * what the channel dealt them: the caster's damage rows to that player under
 * the cast's own (log-locale) name, through the shared channel end, beside everything
 * that player took in the same span — the damage-taken predicate
 * `sumIncomingPressure` (fact12 D19, 66bd381b 1:40: the rogue's own
 * deferred Time Dilation landing, 149k, and a warlock's own reflected
 * Wither were left out, 556k printed for 705k). Nothing when the save is
 * no channel (`isChannelledPress`), or the SUCCESS names no friendly or no
 * such damage landed.
 * @internal exported for tests
 */
export function channelTargetClause(
  enemy: ICombatUnit,
  d: {
    spellId: string;
    atSeconds: number;
    pressSeconds?: number;
    observedSeconds?: number;
  },
  friends: readonly ICombatUnit[],
  matchStartMs: number,
  roundEndAtMs: number,
  pid: (name: string) => string,
  /** the caster's own team: a cast row can name one of them (fact5 retest
   * r4 7798a79a 0:50: Ultimate Penitence aimed at the priest's own Feral,
   * its bolts on 2(HDHunter)) */
  castersTeam: readonly ICombatUnit[] = [],
  castersPid: (name: string) => string = pid,
  /** the round's roster sides (`sumIncomingPressure`'s redistribution test) */
  sides?: RosterSides,
): string {
  if (d.observedSeconds === undefined) return "";
  // a channel's clause (the legend's "a save that is a channel"): a
  // reactive or pulsing self-save is none — Blazing Barrier's 235314 hits on
  // a melee attacker read as its bolts (pipeline T02, fact12 D15, 60bfdea9),
  // and its talent's Overpowered Barrier pulse 1220755 under another name
  // was left out of them (D24 / D25, bd7f386f: 2k printed for ~46k)
  if (!isChannelledPress(d.spellId)) return "";
  const pressMs =
    matchStartMs + Math.round((d.pressSeconds ?? d.atSeconds) * 1000);
  const cast = (enemy.spellCastEvents ?? []).find(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      c.spellId === d.spellId &&
      Math.abs(c.logLine.timestamp - pressMs) <= 1,
  );
  if (!cast) return "";
  const fromMs = matchStartMs + Math.round(d.atSeconds * 1000);
  const { throughMs, laterThroughMs, nextSameMs } = channelDamageReadBounds(
    enemy,
    d.spellId,
    cast.logLine.timestamp,
    fromMs + Math.round(d.observedSeconds * 1000),
    matchStartMs,
    roundEndAtMs,
    cast.spellName,
  );
  const inRead = (ms: number) =>
    ms >= fromMs &&
    (ms <= throughMs || ms <= laterThroughMs) &&
    ms < nextSameMs;
  // Work order 2026-10-14d #2: name the units the bolts LANDED on, not the
  // cast row's target — f94a7604 1:05: the SUCCESS names the hunter, one bolt
  // hit him (9k) and ~30 hit the priest (673k). The log does not say whether
  // the game re-aims the channel; it says where the damage went.
  // Per friendly: landed (`effectiveAmount`) plus what shields absorbed
  // (`absorbsIn`, the victim-keyed stream) — the two parts `Top damage`
  // counts — beside everything they took over the channel.
  const per = friends.map((f) => {
    let dealt = 0;
    let later = 0;
    const took = sumIncomingPressure(f, fromMs, throughMs, sides);
    const add = (ms: number, amount: number) => {
      if (ms <= throughMs) dealt += amount;
      else later += amount;
    };
    const hitIds = new Set<string>();
    for (const r of f.damageIn ?? []) {
      const ts = r.logLine.timestamp;
      if (!inRead(ts)) continue;
      if (r.srcUnitId === enemy.id && r.spellName === cast.spellName) {
        add(ts, Math.abs(r.effectiveAmount));
        if (r.spellId) hitIds.add(r.spellId);
      }
    }
    for (const a of f.absorbsIn ?? []) {
      if (!inRead(a.timestamp)) continue;
      if (isDeferralAbsorb(a)) continue; // delayed, counted when it lands
      if (isAttackerSideAbsorb(a)) continue; // eaten on the attacker (R84)
      const amount = Math.abs(a.absorbedAmount);
      if (
        a.attackerId === enemy.id &&
        ((a.attackSpellId !== undefined && hitIds.has(a.attackSpellId)) ||
          a.attackSpellName === cast.spellName)
      )
        add(a.timestamp, amount);
    }
    return {
      f,
      laterK: Math.round(later / 1000),
      dealtK: Math.round(dealt / 1000),
      tookK: Math.round(took / 1000),
    };
  });
  const hit = per
    .filter((x) => x.dealtK > 0)
    .sort((a, b) => b.dealtK - a.dealtK);
  const later = per
    .filter((x) => x.laterK > 0)
    .sort((a, b) => b.laterK - a.laterK);
  const laterNote = later.length > 0
    ? ` — later damage logged as ${getEnglishSpellName(d.spellId, cast.spellName)}: ${later
        .map((x) => `${pid(x.f.name)}: ${x.laterK}k`)
        .join("; ")}`
    : "";
  const first = hit[0] ?? later[0];
  if (!first) return "";
  const namedFriend = friends.find((f) => f.id === cast.destUnitId);
  const namedMate = namedFriend
    ? undefined
    : castersTeam.find((e) => e.id === cast.destUnitId && e.id !== enemy.id);
  const castRow =
    namedFriend && namedFriend.id !== first.f.id
      ? ` (its cast row names ${pid(namedFriend.name)})`
      : namedMate
        ? ` (its cast row names ${castersPid(namedMate.name)})`
        : "";
  if (hit.length === 0) return laterNote + castRow;
  return ` — its bolts hit ${hit
    .map(
      (x) =>
        `${pid(x.f.name)}: ${x.dealtK}k of the ${x.tookK}k damage they took over it`,
    )
    .join("; ")}${castRow}${laterNote}`;
}
