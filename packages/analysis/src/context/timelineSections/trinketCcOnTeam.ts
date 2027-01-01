/**
 * [TRINKET] and [CC ON TEAM] — PvP trinket presses (what they broke, or the
 * disarm they broke as a [DISARM] tail) and enemy CC landing on our team.
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`. `disarmLineCount` is threaded:
 * the caller passes its current value and assigns back the returned one (the
 * [DISARM] legend reads it). `trinketBrokenDisarm` stays in buildMatchTimeline
 * and is passed in. Output is pinned by the 605-file acceptanceCapture context
 * hash.
 */
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { damageImmuneControlUpAt } from "../../analysis/candidates/massDispel";
import { BACKLASH_AURA_CC_TYPE, backlashCcTag } from "../../data/backlashCc";
import { getEnglishSpellName } from "../../data/spellEffectData";
import { ccFullDurationForCaster } from "../../utils/ccDuration";
import {
  CC_FROM_OWN_TEAM_TAG,
  ccAvoidedAvoidanceState,
  ccAvoidedCastTag,
  ccAvoidedOutcomeText,
  ccAvoidedRecastTag,
  ccEndedByCasterInterrupt,
  ccEndedByImmunityAura,
  ccEndedByOwnPress,
  ccEndedBySanctuary,
  ccLoggedEnd,
  ccUnloggedEarlyEnd,
  DISARM_TRINKET_BROKE_HEAD,
  disarmsRemovedByPress,
  formatCcLoggedEnd,
  formatCcRefreshed,
  formatCcUnloggedEnd,
  type ICCInstance,
  immunityBreak,
  type IPlayerCCTrinketSummary,
  lastTrinketPressBefore,
  missRowOf,
  renderedCcDuration,
  renderedCcSpan,
  rendersCcOnTeamLine,
  tremorTotemBreak,
} from "../../utils/ccTrinketAnalysis";
import type { makeControlPressWitness } from "../../utils/controlLifecycle";
import { formatControlPressNote } from "../../utils/controlPressNote";
import { demonFormBegunBefore } from "../../utils/demonFormStart";
import { wasRemovedByAllyDispel } from "../../utils/dispelAnalysis";
import {
  type DRLevel,
  getDRCategory,
  getDRLevel,
} from "../../utils/drAnalysis";
import { fmtTime } from "../../utils/renderGrid";
import { ccMechanicOf } from "../../utils/spellMechanics";
import { silenceIntervalsInRound } from "../../utils/unloggedSilence";
import {
  formatPressedDuringNote,
  ownerControlPressKit,
  ownerPressesRejectedDuring,
} from "../controlRejectedPresses";
import { CARRIER_TAGS } from "../promptCarrierGrammar";
import { reflectLineRowKeys, reflectRowKey } from "../spellOutcomeLines";
import type { TimelineCtx } from "./ctx";
import { ccAvoidedCauses } from "./demonFormStartNote";
import { silenceEndedByBreakPress, silenceEndReading } from "./silence";

/** The DR level of `category` on a player at `atMs`, over the controls that
 * landed on them: the reading a `DR: … Immune` cause states. */
export function drLevelOnPlayerAt(
  summary: Pick<IPlayerCCTrinketSummary, "ccInstances" | "drHistoryOnly">,
  category: string,
  atMs: number,
  matchStartMs: number,
): DRLevel {
  // the whole DR history (fact6 F20: `drHistoryOnly` too)
  const history = [...summary.ccInstances, ...(summary.drHistoryOnly ?? [])]
    .filter((c) => getDRCategory(c.spellId) === category)
    .map((c) => ({
      applyMs: matchStartMs + c.atSeconds * 1000,
      removeMs: matchStartMs + (c.atSeconds + c.durationSeconds) * 1000,
      spellId: c.spellId,
      // the walk's own length evidence, read inside the reset tick
      // band (codex 20-F25b-05 #2)
      ...(c.drFullSeconds !== undefined
        ? { fullMs: c.drFullSeconds * 1000 }
        : {}),
    }))
    .sort((a, b) => a.applyMs - b.applyMs);
  return getDRLevel(history, atMs).level;
}

/** The break credited on the control line. A nearby immunity cast alone
 * does not suffice when the line credits a trinket, racial, cleanse or Tremor. */
export function ccBreakAttribution(
  cc: ICCInstance,
  playerName: string,
  { dispelSummary, matchStartMs, friends }: Pick<
    TimelineCtx,
    "dispelSummary" | "matchStartMs" | "friends"
  >,
) {
  const isCleansed = wasRemovedByAllyDispel(
    dispelSummary.allyCleanse,
    cc.spellId,
    playerName,
    cc.atSeconds + cc.durationSeconds,
  );
  const trinketBroke =
    cc.trinketState === "used" || cc.trinketState === "racial_break";
  const tremor =
    !trinketBroke && !isCleansed
      ? tremorTotemBreak(cc, matchStartMs, friends)
      : null;
  const ccdUnit = friends.find((f) => f.name === playerName);
  const immunity =
    !trinketBroke && !isCleansed && !tremor && ccdUnit
      ? immunityBreak(cc, matchStartMs, ccdUnit)
      : null;
  return { isCleansed, trinketBroke, tremor, ccdUnit, immunity };
}

export function emitTrinketCcOnTeamEntries(
  ctx: Pick<
    TimelineCtx,
    | "ccTrinketSummaries"
    | "trinketBrokenDisarm"
    | "actorLabel"
    | "addEntry"
    | "pid"
    | "disarmLineCount"
    | "dispelSummary"
    | "matchStartMs"
    | "roundEndAtMs"
    | "matchEndSeconds"
    | "_allUnits"
    | "friends"
    | "enemies"
    | "rosterSides"
    | "avoidanceSourceTag"
    | "trinketLastUsedCount"
    | "owner"
    | "ownerCDs"
    | "rawStreams"
    | "allUnits"
    | "silenceLineCount"
  >,
  witness?: ReturnType<typeof makeControlPressWitness>,
): Pick<
  TimelineCtx,
  "disarmLineCount" | "trinketLastUsedCount" | "silenceLineCount"
> {
  const {
    ccTrinketSummaries,
    trinketBrokenDisarm,
    actorLabel,
    addEntry,
    pid,
    matchStartMs,
    roundEndAtMs,
    matchEndSeconds,
    _allUnits,
    friends,
    enemies,
    rosterSides,
    avoidanceSourceTag,
    owner,
    ownerCDs,
    rawStreams,
    allUnits,
  } = ctx;
  // a control's caster, a pet included (a Succubus's Seduction is
  // channelled: a kick on the pet ends it — fact1215 R9)
  const casterOf = (id: string | undefined) =>
    id === undefined
      ? undefined
      : ((allUnits ?? []).find((u) => u.id === id) ??
        (enemies ?? []).find((e) => e.id === id));
  // the REFLECT rows a printed [REFLECTED] line states — read lazily, only
  // a REFLECT row asks (pipeline T120)
  let reflectKeys: Set<string> | undefined;
  const reflectLineKeys = () =>
    (reflectKeys ??= reflectLineRowKeys(
      _allUnits,
      matchStartMs,
      matchEndSeconds,
    ));
  // the enemies and their summons — a silence's casters (the `[SILENCE]`
  // line's attacker set), built once when a break reading asks
  let enemyIdsMemo: Set<string> | undefined;
  const enemyAndSummonIds = () => {
    if (enemyIdsMemo) return enemyIdsMemo;
    const ids = new Set((enemies ?? []).map((e) => e.id));
    for (const x of allUnits ?? [])
      if (x.ownerId && ids.has(x.ownerId)) ids.add(x.id);
    return (enemyIdsMemo = ids);
  };
  // the units `[CC REMOVED]`'s Sanctuary pairing reads
  const sanctuaryUnits = allUnits ?? [...friends, ...(enemies ?? [])];
  // threaded: read from ctx, returned to the caller (GH #116)
  let { disarmLineCount, trinketLastUsedCount, silenceLineCount } = ctx;
  let witnessedOwnerCast = false;

  for (const summary of ccTrinketSummaries) {
    const holder = friends.find((p) => p.name === summary.playerName);
    // the demon form a control's own IMMUNE row on this player came right
    // after; an entry with no row of its own has none
    const formBehind = (entry: object) => {
      const row = missRowOf(entry);
      return holder && row?.missType === "IMMUNE"
        ? demonFormBegunBefore(holder, row)
        : undefined;
    };
    const silenceOptions = {
      matchStartMs,
      roundEndAtMs,
      roster: [...friends, ...(enemies ?? [])],
      trinketTimes: summary.trinketUseTimes,
    };
    let silences: ReturnType<typeof silenceIntervalsInRound> | undefined;
    const silenceBrokenAt = (atSeconds: number): string | undefined => {
      if (!holder) return undefined;
      silences ??= silenceIntervalsInRound(
        holder,
        enemyAndSummonIds(),
        roundEndAtMs,
      );
      const broke = silences.find(
        (s) =>
          silenceEndReading(holder, s, silenceOptions).trinketAt === atSeconds,
      );
      return broke && getEnglishSpellName(broke.spellId, broke.spellName);
    };
    // FT-T16 (D13): the owner's major cooldowns pressed into a control and
    // refused because of it, on that control's line. Only the log's recorder
    // has SPELL_CAST_FAILED rows; the windows are the lines that print.
    const pressedDuring =
      rawStreams?.available && summary.playerName === owner.name
        ? ownerPressesRejectedDuring(
            rawStreams.castFailed,
            owner,
            ownerControlPressKit(ownerCDs),
            "control",
            // a dispel-backlash SILENCE renders as [CC ON TEAM] too, but it
            // is no loss of control: a "can't do that while stunned" press
            // inside it is the stun's (fact1215 R10, 06356dd9 2:15)
            summary.ccInstances.filter(
              (cc) =>
                rendersCcOnTeamLine(cc) &&
                BACKLASH_AURA_CC_TYPE.get(cc.spellId) !== "silence",
            ),
            (cc) => ({
              fromSeconds: cc.atSeconds,
              toSeconds: cc.atSeconds + cc.durationSeconds,
            }),
            (cc) => ccMechanicOf(cc.spellId),
          )
        : undefined;
    // fact3 D5: the presses a dispel-backlash SILENCE refused, read as a
    // silence's (its [SILENCE] line, below)
    const pressedDuringSilence =
      rawStreams?.available && summary.playerName === owner.name
        ? ownerPressesRejectedDuring(
            rawStreams.castFailed,
            owner,
            ownerControlPressKit(ownerCDs),
            "silence",
            summary.ccInstances.filter(
              (cc) =>
                rendersCcOnTeamLine(cc) &&
                BACKLASH_AURA_CC_TYPE.get(cc.spellId) === "silence",
            ),
            (cc) => ({
              fromSeconds: cc.atSeconds,
              toSeconds: cc.atSeconds + cc.durationSeconds,
            }),
          )
        : undefined;

    for (const t of summary.trinketUseTimes) {
      // F-E18: name the disarm, as [ENEMY TRINKET] names its CC
      const brokenDisarm = trinketBrokenDisarm(summary, t);
      const disarmPart = brokenDisarm
        ? ` out of ${brokenDisarm.spellName} (by ${actorLabel(brokenDisarm.sourceName, "enemy", brokenDisarm.sourceId)})`
        : "";
      addEntry(
        t,
        `${fmtTime(t)}  [TRINKET]   ${pid(summary.playerName)} used PvP trinket${disarmPart}`,
      );
    }
    // fact8 D49 (d8157120 0:36): a racial that shares the trinket's lock is
    // the same press in another button, and `[ENEMY TRINKET]` already prints
    // it — on our side a Will of the Forsaken had no line, only the `trinket:
    // ON CD` it caused. A control it broke is named as the trinket's is.
    for (const u of summary.breakAbilityUses ?? []) {
      if (!u.sharesTrinketLock) continue;
      // pipeline T370 (GH #143 item 2): else the silence it ended
      // (Stoneform / Fireblood on a Magic or Poison silence), as the
      // `[SILENCE]` line's tail reads it
      const silence = holder && !u.brokenCc
        ? silenceEndedByBreakPress(
            holder,
            enemyAndSummonIds(),
            {
              ts: matchStartMs + Math.round(u.atSeconds * 1000),
              spellId: u.spellId,
            },
            silenceOptions,
          )
        : undefined;
      const broke =
        u.brokenCc ??
        (silence
          ? {
              spellName: getEnglishSpellName(
                silence.spellId,
                silence.spellName,
              ),
              sourceName: silence.srcUnitName,
              sourceId: silence.srcUnitId,
            }
          : undefined);
      const outOf = broke
        ? ` out of ${broke.spellName} (by ${actorLabel(broke.sourceName, "enemy", broke.sourceId)})`
        : "";
      addEntry(
        u.atSeconds,
        `${fmtTime(u.atSeconds)}  [TRINKET]   ${pid(summary.playerName)} used ${u.name}${outOf}`,
      );
    }

    // cc-dr F-DA1 (ruling A54 = A): a disarm on any player of our team gets
    // a line in the [SILENCE] format (it was only a [RES] `cc:` token); a
    // trinket press that broke it takes the tail — asked per disarm
    // (`disarmsRemovedByPress`), not through the [TRINKET] line's CC-first
    // reading: one press can end a stun and a disarm (F20 D9)
    for (const d of summary.disarmInstances) {
      const brokeAt = summary.trinketUseTimes.find((t) =>
        disarmsRemovedByPress(
          summary.disarmInstances,
          matchStartMs,
          matchStartMs + Math.round(t * 1000),
          summary.ccInstances,
        ).includes(d),
      );
      const tail =
        brokeAt !== undefined
          ? ` | ${DISARM_TRINKET_BROKE_HEAD} after ${(brokeAt - d.atSeconds).toFixed(0)}s (cut short — it had not expired)`
          : ` | ${renderedCcSpan(d)}`;
      const cast =
        witness && summary.playerName === owner?.name && !witnessedOwnerCast
          ? witness?.({
              spellId: d.spellId,
              sourceId: d.sourceId,
              fromMs: matchStartMs + Math.round(d.atSeconds * 1000),
              toMs: Math.min(
                roundEndAtMs,
                brokeAt === undefined
                  ? Infinity
                  : matchStartMs + Math.round(brokeAt * 1000),
                matchStartMs +
                  Math.round((d.atSeconds + d.durationSeconds) * 1000),
              ),
            })
          : undefined;
      if (cast) witnessedOwnerCast = true;
      const successNote = cast
        ? formatControlPressNote(cast, matchStartMs, "disarm")
        : "";
      // the legend counts only lines that print (codex 35-CD-15: a disarm
      // past the match end is skipped)
      if (
        addEntry(
          d.atSeconds,
          `${fmtTime(d.atSeconds)}  [DISARM]   ${pid(summary.playerName)} ← ${d.spellName} (by ${actorLabel(d.sourceName, "enemy", d.sourceId)})${tail}${successNote}`,
        )
      )
        disarmLineCount++;
    }

    for (const cc of summary.ccInstances) {
      if (!rendersCcOnTeamLine(cc)) continue;
      // a dispel backlash that is a silence prints as a [SILENCE] line
      // (below): its break note names a silence, as that family's does
      const brokeWhat =
        BACKLASH_AURA_CC_TYPE.get(cc.spellId) === "silence" ? "silence" : "CC";
      let trinketNote = "";
      if (cc.trinketState === "used") {
        // B111: with the active-at-cast attribution fix, 'used' means the trinket was pressed while this
        // CC was still active — it BROKE the CC. The logged length is the truncated endured time (aura
        // was cut short at the break), NOT the CC's natural duration, so the standalone "| Ns" is
        // suppressed below and this note states how long the player endured and that the CC had NOT
        // expired on its own — otherwise the coach misreads a trinket-shortened "1s" as a trivial CC
        // that was not worth trinketing (see 294 Finding "trinketed a 1-second Hammer").
        trinketNote = ` | trinket broke this ${brokeWhat} after ${renderedCcDuration(cc)} (cut short — it had not expired)`;
      } else if (cc.trinketState === "racial_break") {
        // Same truncated-duration semantics as the trinket break, but state
        // what actually happened: the racial was pressed, not the trinket.
        trinketNote = ` | ${cc.breakRacialName ?? "racial"} broke this ${brokeWhat} after ${renderedCcDuration(cc)} (cut short — it had not expired); PvP trinket NOT used`;
      } else if (cc.trinketState === "on_cooldown") {
        const cdLeft =
          cc.trinketCDSecondsLeft !== undefined
            ? // `≤N`: an unseen press leaves the second open (the [RES]
              // family's `(≤Ns left)`; 80-PIPE-267-M8 #6)
              `${cc.trinketCDLeftIsUpperBound ? "≤" : ""}${cc.trinketCDSecondsLeft}s left`
            : "on CD";
        // B4a: where that cooldown went — the press, and what it broke
        const last = lastTrinketPressBefore(
          summary,
          cc.atSeconds,
          matchStartMs,
          silenceBrokenAt,
        );
        const lastStr = last
          ? `; last used ${fmtTime(last.atSeconds)}${last.brokeSpellName ? ` on ${last.brokeSpellName}` : ""}`
          : "";
        if (last) trinketLastUsedCount++;
        trinketNote = ` | trinket: ON CD (${cdLeft}${lastStr})`;
      }
      // F-E21: the player's trinket-equivalent racial not back when this CC
      // landed — on its own cooldown from an earlier press (9c6ab747 1:37:
      // Will of the Forsaken broke the 0:18 Song, and the later Song said
      // only "trinket: ON CD"), or held by a trinket press's shared lock.
      // Not on a CC that was itself broken — that note says who did.
      if (
        cc.breakRacialOnCd &&
        cc.trinketState !== "used" &&
        cc.trinketState !== "racial_break"
      )
        trinketNote += `${trinketNote ? ";" : " |"} ${cc.breakRacialOnCd.name}: ON CD (${cc.breakRacialOnCd.secondsLeft}s left)`;

      // F148: Cleanse Success Verification — check if this CC was removed by a friendly dispel
      const { isCleansed, trinketBroke, tremor, ccdUnit, immunity } =
        ccBreakAttribution(cc, summary.playerName, ctx);
      const cleansedNote = isCleansed ? " [CLEANSED]" : "";

      // GH #100 (user 2026-09-20): a friendly Tremor Totem dropped mid-fear
      // ends it the same instant — the one tremor fact the log supports.
      // Same "cut short" wording and duration handling as the trinket break
      // (B111): the logged length is the endured time, not the CC's length.
      const tremorNote = tremor
        ? ` | Tremor Totem from ${pid(tremor.shamanName)} ended this CC after ${renderedCcDuration(cc)} (cut short — it had not expired)`
        : "";
      // Triage enemy-def F-E20: the player's own immunity ended it (Divine
      // Shield out of a stun). The trinket / racial / Tremor notes above name
      // their own break first; the `| Ns` duration stays, this note says why
      // the CC ended there.
      const immunityNote = immunity
        ? ` | ${immunity.spellName} broke this CC after ${renderedCcDuration(cc)}`
        : "";

      // FT-T08 step 3c: how it ended, when the log says and no note above
      // already does — the damage that broke it, the player's death. A
      // friendly dispel is the [CLEANSED] tag. FT-T09: or the player's own
      // press, for a CC the press's own note is not on (one trinket press is
      // bound to one CC; a second CC it removed said nothing).
      const loggedEnd =
        !trinketBroke && !isCleansed && !tremor && !immunity && ccdUnit
          ? (ccLoggedEnd(ccdUnit, cc, matchStartMs) ??
            // …the caster's channel kicked at its removal (fact1215 R9)
            ccEndedByCasterInterrupt(
              ccdUnit,
              cc,
              matchStartMs,
              casterOf(cc.sourceId),
            ) ??
            ccEndedByOwnPress(
              ccdUnit,
              cc,
              matchStartMs,
              casterOf(cc.sourceId),
            ) ??
            // …or a control immunity that went up on them in the removal's
            // millisecond (a Slayer's Bladestorm: no press to read)
            ccEndedByImmunityAura(ccdUnit, cc, matchStartMs) ??
            // …or an ally's Blessing of Sanctuary (the `[CC REMOVED]` pairing)
            ccEndedBySanctuary(ccdUnit, cc, matchStartMs, sanctuaryUnits))
          : undefined;
      // F06b / F08: gone within half a second with nothing in the log to
      // say why — said, not left as a bare `<1s` (`ccUnloggedEarlyEnd`)
      const unloggedNote =
        !trinketBroke &&
        !isCleansed &&
        !tremor &&
        !immunity &&
        !loggedEnd &&
        ccdUnit
          ? formatCcUnloggedEnd(ccUnloggedEarlyEnd(ccdUnit, cc, matchStartMs))
          : "";
      const endNote = formatCcLoggedEnd(
        loggedEnd?.kind === "dispelled" ? undefined : loggedEnd,
        (name, id) => {
          // a player is labelled by the roster's name for that id — the log
          // can spell one player two ways (138e632d)
          const mate = friends.find((f) => f.id === id);
          const foe = (enemies ?? []).find((e) => e.id === id);
          // a pet / totem: the roster says whose side its owner is on
          const friendly =
            mate !== undefined ||
            (foe === undefined &&
              id !== undefined &&
              rosterSides?.get(id) === CombatUnitReaction.Friendly);
          return actorLabel(
            mate?.name ?? foe?.name ?? name,
            friendly ? "friendly" : "enemy",
            id,
          );
        },
      );

      // `spell:<id>` is getDRCategory's self-DR fallback for a CC no DR
      // family claims (Infernal Awakening 22703 — drShareScan 2026-09-25: full
      // 79 % after a stun, 88 % after disorient / incapacitate, i.e. it shares
      // none) — a key, not a category the reader can use, so no tag.
      const drStr =
        cc.drInfo &&
        cc.drInfo.category !== "Unknown" &&
        !cc.drInfo.category.startsWith("spell:")
          ? ` [DR: ${cc.drInfo.category} ${cc.drInfo.level}]`
          : "";
      // GH #103: the tag names the CC (the coach guessed "stun" for a silence)
      // and reads the one backlash table (data/backlashCc.ts).
      const backlashType = BACKLASH_AURA_CC_TYPE.get(cc.spellId);
      const backlashStr = backlashType ? backlashCcTag(backlashType) : "";

      // B111: for a trinket-broken CC the logged duration is the truncated endured time, not the CC's
      // natural length; suppress the standalone "| Ns" (the trinket note carries the endured time) so it
      // is not misread as the CC's trivial full duration.
      const durStr =
        cc.trinketState === "used" ||
        cc.trinketState === "racial_break" ||
        tremor
          ? ""
          : ` | ${renderedCcSpan(cc)}`;

      // B124: surface the caster→target range (and LoS) already computed at CC application, so claims
      // like "walked into the CC" / "should have LoS'd it" become checkable instead of inferred. Only
      // shown when advanced logging supplied positions.
      // cc-dr F-SR1 (ruling A52 = A): the holder's own CC sent back to it —
      // no caster to name and no caster distance to measure
      const reflectedBack =
        cc.sourceId !== undefined &&
        cc.sourceId === friends.find((u) => u.name === summary.playerName)?.id;
      let posStr = "";
      if (cc.distanceYards !== null && !reflectedBack) {
        const losTag = cc.losBlocked === true ? ", LoS blocked" : "";
        posStr = ` | ${cc.distanceYards}yd from caster${losTag}`;
      }
      const byStr = reflectedBack
        ? "(reflected back)"
        : `(by ${actorLabel(cc.sourceName, cc.fromOwnTeamWhileCharmed ? "friendly" : "enemy", cc.sourceId)})`;

      // fact3 D30 / D37 (the friendly mirror of FT F22): a dispel backlash
      // that is a SILENCE (Unstable Affliction's 196364) is a silence on our
      // player, not hard CC — the [SILENCE] line, with the backlash tag, and
      // the presses it refused (D5: Divine Toll "can't do that while
      // silenced" at 2:27, stated nowhere)
      // (fact8 D33, 980d8143 0:46: a Medallion 0.76 s into the 4 s silence
      // read as a plain `| 1s` — the same break note as any other control)
      if (backlashType === "silence" && !tremor) {
        addEntry(
          cc.atSeconds,
          `${fmtTime(cc.atSeconds)}  [SILENCE]   ${pid(summary.playerName)} ← ${cc.spellName} ${byStr}${trinketBroke ? trinketNote : ` | ${renderedCcSpan(cc)}`}${backlashStr}${endNote}${cleansedNote}${formatPressedDuringNote(pressedDuringSilence?.get(cc))}`,
        );
        silenceLineCount++;
        continue;
      }
      // passive_trinket → player has no active trinket, no annotation
      addEntry(
        cc.atSeconds,
        // B112: "(by N)" not "(N)" — the bare "(6)" caster-id was misread as a "6s" duration.
        `${fmtTime(cc.atSeconds)}  [CC ON TEAM]   ${pid(summary.playerName)} ← ${cc.spellName} ${byStr}${cc.fromOwnTeamWhileCharmed ? ` ${CC_FROM_OWN_TEAM_TAG}` : ""}${durStr}${drStr}${backlashStr}${posStr}${formatCcRefreshed(cc, fmtTime, drStr !== "")}${trinketNote}${tremorNote}${immunityNote}${endNote}${unloggedNote}${cleansedNote}${formatPressedDuringNote(pressedDuring?.get(cc))}`,
      );
    }

    if (summary.ccAvoidedInstances) {
      const reflector = friends.find((f) => f.name === summary.playerName);
      for (const avoided of summary.ccAvoidedInstances) {
        // T178 (GH #221 g1): a reflected control a printed [REFLECTED] line
        // states gets no second line here, credited or not — the legend's
        // "on a [REFLECTED] line is not repeated here", which only the
        // uncredited list below kept (605: 100 credited `logged REFLECT;
        // Spell Reflection (own) active` lines beside their [REFLECTED]
        // line). The instance stays: the avoided count and the cast line's
        // miss cause read it.
        if (
          avoided.loggedMissType === "REFLECT" &&
          avoided.missMs !== undefined &&
          reflector &&
          reflectLineKeys().has(
            reflectRowKey(
              avoided.missSrcId ?? avoided.sourceId,
              reflector.id,
              avoided.missMs,
              avoided.spellName,
            ),
          )
        )
          continue;
        addEntry(
          avoided.atSeconds,
          // M-g: state the observed facts (CC cast did not land; avoidance ability present),
          // not a causal verdict. Let the model infer whether the ability caused the avoidance.
          // FT-T16 D15 "3c": with a SPELL_MISSED row of the cast on this
          // player, the first half is the log's own miss type; the second
          // half stays a fact standing next to it, not the row's reason.
          `${fmtTime(avoided.atSeconds)}  ${CARRIER_TAGS.avoided}   ${pid(summary.playerName)}: ${avoided.spellName} (by ${actorLabel(avoided.sourceName, "enemy", avoided.sourceId)}${ccAvoidedCastTag(avoided)}) ${ccAvoidedOutcomeText(avoided)}; ${avoided.avoidanceSpellName}${avoidanceSourceTag(avoided.avoidanceSourceName, summary.playerName, avoided.avoidanceSourceId)} ${ccAvoidedAvoidanceState(avoided)}${ccAvoidedCauses([], formBehind(avoided))}${ccAvoidedRecastTag(avoided)}`,
        );
      }
    }
    // corpusFactScan2 immunityTableForward noLine (2026-10-22): an enemy
    // control the log wrote IMMUNE on our player with nothing the sweep can
    // credit still gets its line — with the cause the log shows, the
    // [CC NOT LANDED] reading mirrored (B17a, "三种都写；找不到原因不加注"): a
    // Cyclone on them at the miss, else diminishing returns at Immune over
    // the controls that landed on them; nothing when neither
    for (const imm of summary.ccImmuneUncredited ?? []) {
      // T120 605 run: a reflected spell a printed [REFLECTED] line states
      // (`reflectLineRowKeys`, the rows of that line's chain) gets no
      // second line here — 33 such rows repeated it; one no [REFLECTED]
      // line states (a reflected Silence with nothing back) keeps this one
      // (codex 85-tk-L-T120-2 #1, 2b #1: a Wailing Arrow with damage back
      // printed both)
      if (
        imm.missType === "REFLECT" &&
        holder &&
        reflectLineKeys().has(
          reflectRowKey(imm.sourceId, holder.id, imm.missMs, imm.spellName),
        )
      )
        continue;
      // the [CC NOT LANDED] note's reading, its lost-REMOVED cap included
      // (weekly review 2026-10-24: this copy had none, so a 0:10 Cyclone
      // whose REMOVED was lost stood behind a 0:44 IMMUNE)
      // the causes read are IMMUNE's (T120: a MISS / DODGE … row is
      // stated bare)
      const missType = imm.missType ?? "IMMUNE";
      const cyclone =
        missType === "IMMUNE" &&
        holder &&
        damageImmuneControlUpAt(holder, imm.missMs, (id, src) =>
          ccFullDurationForCaster(
            id,
            [...friends, ...(enemies ?? [])].find((u) => u.id === src),
          ),
        );
      let causes: string[] = [];
      if (cyclone) causes = ["a Cyclone was on them"];
      else if (missType === "IMMUNE" && imm.missDrCategory) {
        // the failed effect's family, not the cast's (`missDrCategory`)
        const category = imm.missDrCategory;
        if (!category.startsWith("spell:") && category !== "Unknown") {
          // user ruling C (2026-12-27): an immunity aura that stops this
          // control was up too — both are listed, neither as the cause; what
          // the DR reading is stands in the legend (`CC_AVOIDED_DR_LEGEND`)
          if (
            drLevelOnPlayerAt(summary, category, imm.missMs, matchStartMs) ===
            "Immune"
          ) {
            const dr = `DR: ${category} Immune`;
            causes = imm.auraAtMiss
              ? [
                  `${imm.auraAtMiss.name}${avoidanceSourceTag(imm.auraAtMiss.srcName || undefined, summary.playerName, imm.auraAtMiss.srcId || undefined)}`,
                  dr,
                ]
              : [dr];
          }
        }
      }
      addEntry(
        imm.atSeconds,
        `${fmtTime(imm.atSeconds)}  ${CARRIER_TAGS.avoided}   ${pid(summary.playerName)}: ${imm.spellName} (by ${actorLabel(imm.sourceName, "enemy", imm.sourceId)}${ccAvoidedCastTag(imm)}) logged ${missType}${ccAvoidedCauses(causes, formBehind(imm))}${ccAvoidedRecastTag(imm)}`,
      );
    }
  }

  return { disarmLineCount, trinketLastUsedCount, silenceLineCount };
}
