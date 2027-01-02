import type { AtomicArenaCombat } from "@gladlog/parser-compat";
import { ICombatUnit } from "@gladlog/parser-compat";

import {
  effectAuraViaName,
  ownEffectAurasOfCast,
  TALENT_EFFECT_AURAS_OF_CAST,
  triggeredEffectAurasOfCast,
} from "../data/castEffectAuras";
import { CHANNELED_SPELL_IDS } from "../data/channeledGenerated";
import { hasteRatingRead } from "../data/hasteRating";
import { isHasteScaledCooldown } from "../data/hasteScaledCooldowns";
import { keepsRange } from "../data/keepRangeCooldowns";
import { spellEffectData } from "../data/spellEffectData";
import { auraMasteryKitTag } from "../utils/auraMasteryBranch";
import {
  buffDurationIsFloorForCaster,
  buffDurationRangeForCaster,
  buffFullDurationForCaster,
} from "../utils/buffDuration";
import { castBarsOfCooldown, castBarStartsInRound } from "../utils/castCancels";
import { IPlayerCCTrinketSummary } from "../utils/ccTrinketAnalysis";
import {
  earlierObservedCooldownPress,
  observedCooldownReturnText,
} from "../utils/cooldownLifecycle";
import {
  canonicalSpellId,
  CD_SECONDS_FLOAT_NOISE,
  cdChargesReadyAt,
  cdIsProcOnly,
  cdLatestRemainingSeconds,
  cdMaybeAvailableAt,
  cdReadiness,
  cdRealisedSecondsUntilReady,
  cdRemainingWholeSeconds,
  cdSecondsUntilReady,
  cdWholeSecond,
  contradictsKitCooldown,
  DIVINE_SHIELD_SPELL_ID,
  forbearanceBlocks,
  GUARDIAN_SPIRIT_SPELL_ID,
  IMajorCooldownInfo,
  kitRowUnused,
  kitSpellIdOf,
  kitSpellNameOf,
  lockCastsOf,
  ownPressLockout,
  ownShortestRecast,
  type PressLockoutDebuff,
  pressSpentBy,
  readyAfterReductions,
  selfForbearanceUntil,
  specToString,
  unreleasedHoldMs,
  warpClock,
} from "../utils/cooldowns";
import { positionalWallReach } from "../utils/deathOutcomeAnalysis";
import { isStunCcInstance } from "../utils/drAnalysis";
import {
  enemyEffectLeftIsUpperBound,
  enemyEffectOwnEndSeconds,
  IEnemyCDTimeline,
} from "../utils/enemyCDs";
import { sumIncomingPressure } from "../utils/incomingPressure";
import { logInstantOf } from "../utils/logEra";
import { NO_PRESS_SUFFIX } from "../utils/offensiveAuraOccurrences";
import { offensiveCooldownIdAt } from "../utils/overrideVariantEra";
import { ownerPetGoneAt, PET_COMMAND_SPELL_IDS } from "../utils/petPresence";
import type { CastFailedEvent } from "../utils/rawStreams";
import {
  REFUSED_PRESSES_LEGEND,
  refusedPressesRosterAttr,
  refusedPressesVisible,
} from "../utils/refusedPressVisibility";
import { fmtTime, toRenderSecond } from "../utils/renderGrid";
import { affordableAt, type ManaFallback } from "../utils/resourceAt";
import type { RosterSides } from "../utils/rosterSide";
import { playableEndMs } from "../utils/roundEnd";
import { dropsUnknown, HIDDEN_PRESS_PRICE, holderOf, PRICED_RETURN, PROVEN, type Readiness, readTogether, SETTLED_LATER, STANDING, untold } from "../utils/stackReadiness";
import { getPvpToolkit } from "../utils/talentBehaviors";
import { unitLogInstant } from "../utils/talents";
import { DEATH_CASCADE_MS, isDeadAt } from "../utils/unitDeath";
import {
  formatKitUnusedNote,
  KIT_REFUSED_PRESS_LEGEND,
  KIT_UNUSED_LEGEND,
  kitRefusedPressesOf,
  kitUnusedNeedsLegend,
} from "./kitUnusedNote";
import { resCcRemainingOf, resCcRemainingText } from "./resLedgerPrune";

// F169: number of friendly units with an active Atonement (194384) at a given time. Disc Priest
// healing scales with Atonement count, so this is a core throughput signal for the spec.
export function countActiveAtonements(
  friends: (ICombatUnit | undefined)[],
  atMs: number,
): number {
  let count = 0;
  for (const f of friends) {
    if (!f) continue;
    let active = false;
    for (const a of f.auraEvents) {
      if (a.timestamp > atMs) break;
      if (a.spellId === "194384") {
        if (
          a.logLine.event === "SPELL_AURA_APPLIED" ||
          a.logLine.event === "SPELL_AURA_REFRESH"
        )
          active = true;
        else if (a.logLine.event === "SPELL_AURA_REMOVED") active = false;
      }
    }
    if (active) count++;
  }
  return count;
}

// ── Timeline prompt builders ───────────────────────────────────────────────

/**
 * Formats the PLAYER LOADOUT section for the raw timeline prompt.
 * Lists all major CDs (≥30s) available to each player; a CD never cast the whole
 * match is tagged [UNUSED] (R2 regression fix — the explicit never-used signal the
 * old pipeline carried as "STATUS: NEVER USED"). Cast timings still live in the timeline.
 *
 * Returns both the formatted text and a playerIdMap (name → numeric ID, 1-based)
 * for use in buildMatchTimeline to compress player names to short IDs.
 */
export function buildPlayerLoadout(
  owner: ICombatUnit,
  ownerSpec: string,
  ownerCDs: IMajorCooldownInfo[],
  teammateCDs: Array<{
    player: ICombatUnit;
    spec: string;
    cds: IMajorCooldownInfo[];
  }>,
  enemyCDTimeline: IEnemyCDTimeline,
  enemies?: ICombatUnit[],
  /**
   * Enemy kit (same source as the friendly side: `extractMajorCooldowns`,
   * filtered by talents). When supplied, the enemy `<cooldowns>` use the same
   * format and the same `[UNUSED]` semantics as the friendly ones; when
   * omitted (older call sites / fixtures) it falls back to the old behavior of
   * listing only what was actually cast this match.
   */
  enemyCooldowns?: Array<{ player: ICombatUnit; cds: IMajorCooldownInfo[] }>,
  /** The round, in log ms — what "this round" means for a started cast
   * (`[UNUSED — started N×…]`): the units keep lines from after it. Its
   * bracket and units let `castBarStartsInRound` end a Solo Shuffle round at
   * its ending death, as CC USE's `cast bar started N×` does (F19 605 gate:
   * a Ring of Frost begun after the death read `started 1×` here and
   * `not cast` there). */
  roundMs?: Parameters<typeof castBarStartsInRound>[1],
  /** The log owner's refused presses — `rawStreams.castFailed`, seconds since
   * the round's start — and the second the round was over for the owner (its
   * end or their death): what `[UNUSED — pressed N×, refused: …]` reads
   * (`kitUnusedNote.ts`). Absent (no raw stream) = no such note. */
  ownerRefused?: { castFailed: readonly CastFailedEvent[]; untilS: number },
): {
  text: string;
  playerIdMap: Map<string, number>;
  friendlyIdMap: Map<string, number>;
  enemyIdMap: Map<string, number>;
} {
  const lines: string[] = [];
  // the round's date: a variant's alias is dated (`canonicalSpellId`)
  const logEpochMs = unitLogInstant(owner);
  lines.push("<player_loadout>");
  // Talent-ownership guard note (issue #8 / BACKLOG #23-1). The kits below are
  // already filtered to spells there is evidence the player HAS this round
  // (extractMajorCooldowns: talent selection / PvP talents / cast evidence),
  // and DEATHS WITH MISSED OPTIONS is gated by the same talentOwnershipOf
  // predicate — but a menu-level gate alone can be bypassed by class theory
  // in the model's own head (bare-fact bypass lesson, 8fba412 precedent), so
  // the semantics are stated in-band where the kit is rendered.
  lines.push(
    "  NOTE: each unit's kit below lists only abilities there is evidence this player actually has THIS round (talent selection, PvP talents, casts, or a defensive or a silence every player of that spec owns without a talent). Do not base coaching on class/spec abilities absent from these lists — talents differ per player and, in Solo Shuffle, per round.",
  );

  // Use separate maps to prevent a friendly and enemy sharing a display name from
  // overwriting each other's ID entry.  The combined playerIdMap returned uses a
  // "friendly:name" / "enemy:name" internal key that pid() resolves correctly.
  const friendlyIdMap = new Map<string, number>();
  const enemyIdMap = new Map<string, number>();
  let nextId = 1;

  // R2 (E2E regression fix): tag major cooldowns never used all match with
  // [UNUSED]. The old pipeline had an explicit "STATUS: NEVER USED"
  // (owner-only); the timeline loadout previously listed cooldowns without
  // marking unused ones, leaving the model to infer it implicitly from "the
  // spell never appears in the timeline". This tags owner and teammates
  // uniformly.
  // 没有按键的能力印 `[PASSIVE]` 而不是 `[UNUSED]`(`PROC_ONLY_ACTIVATION_IDS`)。
  // 光把候选门关上不够 —— 2026-08-01 的教训是「门只挡菜单,loadout 里的裸事实照样
  // 诱导模型」:候选层已经不再指控复苏烈焰,但只要这里还写着 [UNUSED],模型完全
  // 可以自己写出「你整局没用复苏烈焰」。实测这一行在归档 120 文件里出现 44 次
  // (治疗/DPS 两侧各 44)。用户 2026-08-23 裁定它是被动技能。
  // GH #103 A5: a Defensive cooldown also states how long its effect lasts
  // (`buffFullDurationForCaster`, the buff-duration single source, talents of
  // the holder included). Without it the responder invented coverage — "Life
  // Cocoon covers exactly the 0:47–0:54 lockout" with no duration anywhere in
  // the prompt. No duration known → nothing rendered.
  // T61 (user ruling R25, 2026-11-11): a button a talent turned into another
  // pressable spell is that spell for its holder (`kitSpellIdOf`) — the kit
  // prints its own name and how long ITS effect lasts (`Ice Block [150s,
  // lasts 10s]` stood for a mage whose press runs 6 s at 70 %, no immunity).
  // The ledger row and its cooldown stay the replaced button's.
  const lastsPart = (cd: IMajorCooldownInfo, caster?: ICombatUnit): string => {
    if (cd.tag !== "Defensive") return "";
    const kitId = kitSpellIdOf(cd, caster);
    if (kitId !== cd.spellId) {
      const d = buffFullDurationForCaster(kitId, caster);
      return d !== undefined && d > 0
        ? `, lasts ${Math.round(d * 10) / 10}s`
        : "";
    }
    // GH #155: a per-event talent makes it a range (Spiritwalker's Grace
    // `lasts 15–19s` for a Spiritwalker's Momentum holder)
    // fact3 D53 (b3aa876f r3): a press that runs as its own same-named
    // effect aura of the same base length is timed by that aura, whose
    // talents are registered there — Rallying Cry 97462 runs as 97463,
    // (10 + 3) × 1.2 = 15.6 s with Battlefield Commander and Resonant Voice,
    // as its [BUFF FADED] reads; the cast id knew none and the kit said 10 s.
    // A different base length is a different effect (Divine Hymn's 15 s
    // healing buff beside its 8 s channel) and keeps the cast's.
    const base = buffFullDurationForCaster(cd.spellId, undefined);
    const runAuraId =
      ownEffectAurasOfCast(cd.spellId).find(
        (a) =>
          effectAuraViaName(cd.spellId, a) &&
          base !== undefined &&
          buffFullDurationForCaster(a, undefined) === base,
      ) ?? cd.spellId;
    const runR = buffDurationRangeForCaster(runAuraId, caster);
    const r = runR ?? buffDurationRangeForCaster(cd.spellId, caster);
    if (r === undefined || !(r.min > 0)) return "";
    const fmt = (x: number) => Math.round(x * 10) / 10;
    // a floor (Timewalker: `lasts 12s+`, user ruling 2026-11-05)
    const floor = buffDurationIsFloorForCaster(
      runR ? runAuraId : cd.spellId,
      caster,
    )
      ? "+"
      : "";
    return r.max > r.min
      ? `, lasts ${fmt(r.min)}–${fmt(r.max)}s${floor}`
      : `, lasts ${fmt(r.min)}s${floor}`;
  };
  // FT-T06: "never spent" is not "never tried". A cast bar that was started
  // and never finished (kicked, cancelled, CC'd) is in the log —
  // SPELL_CAST_START with no SPELL_CAST_SUCCESS — and the bare [UNUSED] read
  // as "did not think of it" (24b6a229, 3306e8ee, 7d1f14af: Hex started once
  // or twice, kicked). FT F09 (2026-10-11): nor is it "never pressed" when
  // the game refused every press (SPELL_CAST_FAILED — written for the log's
  // recorder alone, read from the raw stream like `[REJECTED]`): the owner's
  // entry says `pressed N×, refused: …` (`kitUnusedNote.ts`). The cooldown
  // stays never spent for every reader of the ledger; only this tag's text
  // changes.
  let refusedNotePrinted = false;
  // an [UNUSED] that needs KIT_UNUSED_LEGEND
  let unseenUnusedPrinted = false;
  const refusalsOf = (unitId: string) =>
    refusedPressesVisible(
      ownerRefused && {
        available: true,
        castFailed: ownerRefused.castFailed,
      },
      unitId,
    );
  const triedNote = (cd: IMajorCooldownInfo, caster?: ICombatUnit): string => {
    if (kitUnusedNeedsLegend(caster?.id === owner.id, refusalsOf(owner.id)))
      unseenUnusedPrinted = true;
    if (!caster) return "";
    // inside the round only, as the cooldown ledger's casts are — a Shuffle
    // round's units keep the lines that follow it (codex review: a Hex
    // started and finished after the round read "never finished").
    // Which bars are this cooldown's is the ledger's own relation
    // (`castBarsOfCooldown`), shared with CC USE's `cast bar started N×`
    // (FT-T16 D15): by the id alone, a glyphed Hex — another id, the same
    // cooldown, whose casts the ledger does count — never got the note.
    const starts = castBarsOfCooldown(
      castBarStartsInRound(
        caster,
        roundMs ?? { startTime: 0, endTime: Infinity },
      ),
      caster,
      cd,
    ).length;
    const refused =
      ownerRefused && caster.id === owner.id
        ? kitRefusedPressesOf(
            ownerRefused.castFailed,
            caster,
            cd,
            ownerRefused.untilS,
          )
        : null;
    if (refused) refusedNotePrinted = true;
    return formatKitUnusedNote(starts, refused);
  };
  // FT-T04 follow-up (user ruling 2026-10-09): a cooldown whose length
  // depends on what its press did says so. Guardian Spirit under Guardian
  // Angel recovers 60 s after the buff EXPIRES unused and the official 180 s
  // after a save (`guardianSpiritCastCooldownSeconds`); the kit printed
  // `[60s, lasts 12s]` while the [RES] row of a press read `(71s)` — 2,121
  // `cd:` entries of the 605-file capture sat above the kit's own number.
  let shortenedPrinted = false;
  // T316: the presses the kit's own-recast reading takes end where play
  // does (`playableEndMs`, the gate's `roundEndAt`): a press after the
  // deciding death is no press of the round (codex 85-tk-L8-T316-1 #2)
  const recastUntilS = roundMs
    ? (Math.min(
        roundMs.endTime,
        playableEndMs(
          roundMs,
          Array.isArray(roundMs.units)
            ? (roundMs.units as unknown[])
            : Object.values(roundMs.units ?? {}),
        ) ?? Infinity,
      ) -
        roundMs.startTime) /
      1000
    : Number.POSITIVE_INFINITY;
  const cdSecondsLabel = (cd: IMajorCooldownInfo): string => {
    const official = spellEffectData[cd.spellId]?.cooldownSeconds;
    if (
      cd.spellId === GUARDIAN_SPIRIT_SPELL_ID &&
      official !== undefined &&
      cd.cooldownSeconds < official
    )
      return `${cd.cooldownSeconds}s from when it expires unused, ${official}s after a save`;
    // fact2 (2026-10-20): a cooldown combat shortens (Anger Management,
    // `earliestCooldownSeconds`, the corpus floor) prints its range, as the
    // [RES] rows do — `[90s]` stood beside Bladestorm presses 68.5 s apart
    // (0b72c44e)
    // … and so does one whose presses this round came back early by events
    // (`reductions`, Storm Conduit's bolts — the [RES] rows' realised
    // reading): the most any press was shortened, walked at the reductions'
    // own instants — a full reset is Infinity seconds, and summed it floored
    // `[0–90s]` on a Predator's Wake seen back after 21 s (fact7 D71)
    const eventShortest = Math.max(
      0,
      ...(cd.casts ?? []).map(
        (c) =>
          c.timeSeconds +
          cd.cooldownSeconds -
          readyAfterReductions(
            // a press's own base (Cycle of Hatred's stacks, GH #183)
            c.timeSeconds + (c.baseCooldownSeconds ?? cd.cooldownSeconds),
            c.reductions ?? [],
          ),
      ),
    );
    // … and one whose recovery a buff of the unit's own sped up this round
    // (`rateWindows`, the warped clock every [RES] row reads): the real time
    // its quickest press took to come back (fact2-retest idx 25: Emerald
    // Communion `[180s]` above `+Emerald Communion` rows and two presses
    // 175.0 s apart)
    const warp = cd.rateWindows?.length ? warpClock(cd.rateWindows) : null;
    const rateShortest = warp
      ? Math.min(
          cd.cooldownSeconds,
          ...(cd.casts ?? []).map(
            (c) =>
              warp.inverse(warp.tau(c.timeSeconds) + cd.cooldownSeconds) -
              c.timeSeconds,
          ),
        )
      : cd.cooldownSeconds;
    // … and the two together, with the time the button sat ready before the
    // press (`idleCreditSeconds`): the return the model itself gives each
    // press, the [RES] rows' own low end (`cdRealisedSecondsUntilReady`) at
    // the press. Each term above reads one effect alone — T55, 605: Tree of
    // Life `[95–180s]` pressed 92.9 s apart (17 guardians and Control of
    // the Dream's 15 s: 80.7 s), Adrenaline Rush `[86–180s]` pressed 73.2 s
    // apart (Restless Blades on the cooldown's warped clock: 69.6 s)
    // …asked of the spending presses alone: a free press in the opener's
    // own rendered second is read in its place by the lookup's grid view
    // (`gridConsumedView`) and answers with what was left 0.8 s on (codex
    // 85-tk-G-T55-1b: Sprint at 10.1 s, a free one at 10.9 s, `[114–120s]`
    // for a 115 s return)
    // …and with no free-recast window on them: the view holds no free
    // press, so a window left on its opener would read as open and unused
    // and the lookup would answer "ready" for the opener itself — its
    // return dropped, the range left to the single-effect terms above
    // (codex 85-tk-G-T55-1c: Grappling Hook with a ×3 recovery window and a
    // finisher's reduction, `[44–55s]` for a 40 s return)
    const spending = {
      ...cd,
      casts: (cd.casts ?? [])
        .filter((c) => !c.freeRecast)
        // …nor a bonus charge in hand (T292), which reads the same way
        .map(
          ({ freeRecastUntil: _window, bonusChargeHeld: _bonus, ...c }) => c,
        ),
      ...(cd.sharedCasts
        ? { sharedCasts: cd.sharedCasts.filter((c) => !c.freeRecast) }
        : {}),
    };
    const realisedShortest = Math.min(
      cd.cooldownSeconds,
      ...(cd.casts ?? [])
        // …of a press that started the cooldown: a free press (Time
        // Spiral, Escape from Reality) carries its opener's reductions and
        // reads what is LEFT of the opener's cooldown at its own instant
        // (codex 85-tk-G-T55-1: Sprint pressed at 10 s, back at 125 s, a
        // free press at 63 s read `[62–120s]`)
        .filter(
          (c) =>
            !c.freeRecast &&
            ((c.reductions?.length ?? 0) > 0 ||
              c.idleCreditSeconds !== undefined),
        )
        .map((c) => cdRealisedSecondsUntilReady(spending, c.timeSeconds))
        .filter((left) => left > 0),
    );
    // whole seconds, a float's hair under one read as that second: nine
    // 1 s reductions off 60 s are 51 s and arrive as 50.99999999999999
    // (codex 85-tk-G-T55-1d: four Deep Breath ranges on the 605 printed a
    // second low). A real fraction still floors.
    const modelled = Math.min(
      cd.earliestCooldownSeconds ?? cd.cooldownSeconds,
      cd.cooldownSeconds - eventShortest,
      rateShortest,
      realisedShortest,
    );
    // T316: clamp a range to the shortest witnessed return. Also open a
    // range when a single-charge re-press contradicts the fixed value by
    // more than the kit gate's tolerance. Ignore fractional gaps (the
    // client's queue window) is no shortening, and floored it printed
    // `[29–30s]` on 335 kit entries of the cover set (job T316-5). The kit
    // is the round's line and reads the whole round; a [RES] row is a
    // moment's, read beside `cdMaybeAvailableAt`, and stays on the corpus
    // floor (coordinator ruling 2026-11-28)
    // T369: a haste-scaled entry prints the spell's stated cooldown at the
    // top (`unhastedCooldownSeconds`); the rating-hasted one the ledger
    // reads is a floor-derived bound, not a figure the line states, and an
    // entry nothing else shortens stays its one number
    const stated = cd.unhastedCooldownSeconds ?? cd.cooldownSeconds;
    // (within the cooldown arithmetic's float noise: a rate window's warped
    // clock inverts to a hair under — codex 85-claude-b-T369-1 #5)
    if (
      cd.unhastedCooldownSeconds !== undefined &&
      modelled >= cd.cooldownSeconds - CD_SECONDS_FLOAT_NOISE
    )
      return `${stated}s`;
    // R182 (T628): a free recast the loadout counts (`kitRecast`, Strafing
    // Run's Deep Breath) lowers the low end whether or not anything else
    // shortened the entry
    const countedRecast = (cd.casts ?? []).some(
      (c) => c.kitRecast && c.timeSeconds <= recastUntilS,
    );
    // ownShortestRecast excludes multi-charge entries and ordinary free
    // re-presses, and never uses an out-of-play or uncertain spend as origin.
    const gap = ownShortestRecast(cd, recastUntilS)?.gapSeconds ?? cd.cooldownSeconds;
    const soonest = cdWholeSecond(
      cdWholeSecond(modelled) < cd.cooldownSeconds || countedRecast ||
      contradictsKitCooldown(Math.round(gap * 1000), cd.cooldownSeconds)
        ? Math.min(modelled, gap)
        : modelled,
    );
    if (soonest < cd.cooldownSeconds) {
      shortenedPrinted = true;
      return `${Math.max(0, soonest)}–${stated}s`;
    }
    return `${stated}s`;
  };
  const fmtCDLabel = (cd: IMajorCooldownInfo, caster?: ICombatUnit) =>
    // a proc-only entry's "charges" are inferred from how often it procced
    // (Radiant Glory's Avenging Wrath every Wake of Ashes → "2 Charges"), not
    // something the player holds — not printed (GH #106 step 2)
    // FT-T06: an entry with no button (`isProcOnly`: a talent replaced it by
    // a passive, or a registered proc) has no cooldown the player waits for
    // either — `[60s] [PASSIVE]` on an Avenging Wrath that comes with every
    // Wake of Ashes read as a 60 s cooldown. 605-file capture: 1,468 kit
    // entries printed seconds in front of [PASSIVE]; none does now.
    cd.isProcOnly
      ? `${cd.spellName} [PASSIVE]`
      : // an Aura Mastery that is no wall for this unit says so (R74)
        `${kitSpellNameOf(cd, caster)}${caster && roundMs ? auraMasteryKitTag(cd.spellId, caster, roundMs) : ""} [${cdSecondsLabel(cd)}${(cd.charges ?? 1) > 1 && !cdIsProcOnly(cd) ? `, ${cd.charges} Charges` : ""}${lastsPart(cd, caster)}]${
          cdIsProcOnly(cd)
            ? " [PASSIVE]"
            : // `kitRowUnused`: the reading the kill-opportunity tier's "wall
              // in hand" shares (R08 b) — the two cannot disagree
              kitRowUnused(cd)
              ? ` [UNUSED${triedNote(cd, caster)}]`
              : ""
        }`;

  const ownerId = nextId++;
  friendlyIdMap.set(owner.name, ownerId);
  friendlyIdMap.set(owner.name.split("-")[0], ownerId);
  const ownerCDStr =
    ownerCDs.length > 0
      ? ownerCDs.map((cd) => fmtCDLabel(cd, owner)).join(", ")
      : "none tracked";
  if (refusedNotePrinted) lines.push(KIT_REFUSED_PRESS_LEGEND);

  // where KIT_UNUSED_LEGEND goes once every kit is rendered
  const legendAt = lines.length;
  const refusals = refusalsOf(owner.id);
  if (refusals !== "yes") lines.push(REFUSED_PRESSES_LEGEND);
  lines.push(
    `  <unit id="${ownerId}" name="${owner.name}" spec="${ownerSpec}" role="log owner"${refusedPressesRosterAttr(refusals)}>`,
  );
  lines.push(`    <cooldowns>${ownerCDStr}</cooldowns>`);
  // B139: surface the owner's talent-granted PvP toolkit (CC / immunity / dispel / mobility tools) so the
  // coach can judge usage — a castable tool never used in the match is tagged [UNUSED].
  const ownerCastIds = new Set<string>();
  for (const e of owner.spellCastEvents ?? []) {
    if (!e.spellId) continue;
    // T487 (codex 85-tk-L9-T487-2 #2): a press under a talent's variant id
    // reaches the ability through the alias (`getPvpToolkit`); a hold of it
    // cut short spent nothing (`unreleasedHoldMs`, the ledger's reading) and
    // is no use of the tool. A base-id row keeps its reading.
    if (
      canonicalSpellId(e.spellId, logEpochMs) !== e.spellId &&
      unreleasedHoldMs(owner, e.spellId, [e.logLine.timestamp]).length > 0
    )
      continue;
    ownerCastIds.add(e.spellId);
  }
  const toolkit = getPvpToolkit(
    owner.info?.pvpTalents,
    ownerCastIds,
    logEpochMs,
  );
  if (
    kitUnusedNeedsLegend(true, refusals) &&
    toolkit.some((t) => t.used === false)
  )
    unseenUnusedPrinted = true;
  if (toolkit.length > 0) {
    const toolkitStr = toolkit
      .map((t) => (t.used === false ? `${t.label} [UNUSED]` : t.label))
      .join(", ");
    lines.push(`    <pvp_toolkit>${toolkitStr}</pvp_toolkit>`);
  }
  lines.push("  </unit>");

  for (const { player, spec, cds } of teammateCDs) {
    const cdStr =
      cds.length > 0
        ? cds.map((cd) => fmtCDLabel(cd, player)).join(", ")
        : "none tracked";
    const pid = nextId++;
    friendlyIdMap.set(player.name, pid);
    friendlyIdMap.set(player.name.split("-")[0], pid);
    lines.push(
      `  <unit id="${pid}" name="${player.name}" spec="${spec}" role="teammate">`,
    );
    lines.push(`    <cooldowns>${cdStr}</cooldowns>`);
    lines.push("  </unit>");
  }

  // Prefer extractMajorCooldowns' results for the enemy kit (same source as
  // the friendly side, talent-filtered, carrying [UNUSED]); only fall back to
  // the old "what was cast this match" behavior when nothing is found. See the
  // comment on enemyCooldowns in buildMatchContext.
  const enemyKitByName = new Map<string, IMajorCooldownInfo[]>();
  for (const { player, cds } of enemyCooldowns ?? []) {
    if (cds.length === 0) continue;
    enemyKitByName.set(player.name, cds);
    enemyKitByName.set(player.name.split("-")[0], cds);
  }
  const enemyKitFor = (name: string): IMajorCooldownInfo[] | undefined =>
    enemyKitByName.get(name) ?? enemyKitByName.get(name.split("-")[0]);
  const enemyUnitFor = (name: string): ICombatUnit | undefined =>
    (enemies ?? []).find(
      (e) => e.name === name || e.name.split("-")[0] === name.split("-")[0],
    );

  for (const player of enemyCDTimeline.players) {
    const pid = nextId++;
    enemyIdMap.set(player.playerName, pid);
    enemyIdMap.set(player.playerName.split("-")[0], pid);
    const kit = enemyKitFor(player.playerName);
    // **Union, NOT replacement.** The two paths draw on different catalogs:
    // extractMajorCooldowns goes through classMetadata (talent-filtered,
    // includes never-used), while enemyCDTimeline goes through
    // isOffensiveSpell + spellEffectData (only what was cast this match). What
    // is unique to the former is "cards they never played"; what is unique to
    // the latter is a batch of offensive burst cooldowns (Frozen Orb / Army of
    // the Dead / Shadow Dance / Stormkeeper ...). The first version simply
    // replaced one with the other and measurably lost 1418 entries — precisely
    // the "what burst is coming" half, which matters to a healer's coach just
    // as much as "what has he still got left". On a name collision the kit's
    // value wins (the talent-adjusted cooldown), so the same spell never shows
    // two different cooldown numbers (the lesson of class D, 2026-07-20).
    const kitNames = new Set((kit ?? []).map((c) => c.spellName));
    // F20 D23: an override variant pressed under its own name (Predator's
    // Wake) is the kit row's button (The Hunt) — one cooldown, one entry
    const kitIds = new Set(
      (kit ?? []).map((c) => canonicalSpellId(c.spellId, logEpochMs)),
    );
    const observedOnly: string[] = [];
    const seen = new Set<string>();
    // one ability is one entry: an occurrence the timeline names
    // `X (no press)` (an aura with no press of it) is the X the kit or a
    // pressed occurrence already lists, and one the timeline has a press
    // of later stands for it (GH #225 B1, pipeline T375 — 2c47e3d5:
    // `Malevolence [60s], … Malevolence (no press) [?]`)
    const abilityOf = (name: string) =>
      name.endsWith(NO_PRESS_SUFFIX)
        ? name.slice(0, -NO_PRESS_SUFFIX.length)
        : name;
    const pressedNames = new Set(
      player.offensiveCDs
        .map((cd) => cd.spellName)
        .filter((n) => !n.endsWith(NO_PRESS_SUFFIX)),
    );
    for (const cd of player.offensiveCDs) {
      const ability = abilityOf(cd.spellName);
      if (
        kitNames.has(ability) ||
        (canonicalSpellId(cd.spellId, logEpochMs) !== cd.spellId &&
          kitIds.has(canonicalSpellId(cd.spellId, logEpochMs))) ||
        (ability !== cd.spellName && pressedNames.has(ability)) ||
        seen.has(cd.spellName)
      )
        continue;
      seen.add(cd.spellName);
      // an activation of another cooldown's effect has no cooldown of its
      // own to print (Radiant Glory's Avenging Wrath, GH #115)
      // GH #119: a form with neither a press nor a proc source says nothing
      // about a cooldown — "?" rather than claiming a proc
      observedOnly.push(
        cd.availabilityUnknown
          ? `${cd.spellName} [?]`
          : cd.availableAgainAtSeconds === null
            ? `${cd.spellName} [proc]`
            : // T369: the stated cooldown, not the rating-hasted one
              // (codex 85-claude-b-T369-1 #4)
              `${cd.spellName} [${cd.statedCooldownSeconds ?? cd.cooldownSeconds}s]`,
      );
    }
    const enemyUnit = enemyUnitFor(player.playerName);
    const parts = [
      ...(kit ?? []).map((cd) => fmtCDLabel(cd, enemyUnit)),
      ...observedOnly,
    ];
    const cdStr = parts.length > 0 ? parts.join(", ") : "none tracked";
    lines.push(
      `  <unit id="${pid}" name="${player.playerName}" spec="${player.specName}" role="enemy">`,
    );
    lines.push(`    <cooldowns>${cdStr}</cooldowns>`);
    lines.push("  </unit>");
  }

  // Assign IDs to any enemy units not already covered by enemyCDTimeline.players
  // (enemies who never cast a tracked offensive CD are absent from the timeline).
  for (const enemy of enemies ?? []) {
    const cleanEnemyName = enemy.name.split("-")[0];
    if (enemyIdMap.has(enemy.name) || enemyIdMap.has(cleanEnemyName)) continue;
    const pid = nextId++;
    enemyIdMap.set(enemy.name, pid);
    enemyIdMap.set(cleanEnemyName, pid);
    const kit = enemyKitFor(enemy.name);
    lines.push(
      `  <unit id="${pid}" name="${enemy.name}" spec="${specToString(enemy.spec)}" role="enemy">`,
    );
    lines.push(
      `    <cooldowns>${kit ? kit.map((cd) => fmtCDLabel(cd, enemy)).join(", ") : "none tracked"}</cooldowns>`,
    );
    lines.push("  </unit>");
  }

  if (shortenedPrinted) lines.push(KIT_SHORTENED_CD_LEGEND);
  if (unseenUnusedPrinted) lines.splice(legendAt, 0, KIT_UNUSED_LEGEND);
  lines.push("</player_loadout>");

  // playerIdMap carries only friendly (owner + teammate) name→ID entries; pid() in
  // buildMatchTimeline / buildResourceSnapshot looks up friendlies here. Enemies are
  // resolved separately via the returned enemyIdMap, so there is no collision risk
  // and enemy entries are deliberately NOT mixed into this map.
  const playerIdMap = new Map<string, number>();
  for (const [name, id] of friendlyIdMap) playerIdMap.set(name, id);

  return { text: lines.join("\n"), playerIdMap, friendlyIdMap, enemyIdMap };
}

// ── buildResourceSnapshot ──────────────────────────────────────────────────

/**
 * Returns the names of all friendly major CDs that are ready (available to cast)
 * at the given timeSeconds. Shared between buildResourceSnapshot and the delta
 * state tracker in buildMatchTimeline.
 */
/**
 * Returns attributed ready CD names: owner CDs as "SpellName", teammate CDs as "pid:SpellName".
 * The `playerLabel` field on each teammateCDs entry supplies the display prefix (numeric pid).
 * B34: attributed names disambiguate same-spec teammates who share spell names.
 */
/**
 * B114: how many charges of a (possibly multi-charge) CD are ready at timeSeconds. A charge is
 * consumed on cast and returns cooldownSeconds later; charges recharge one at a time. Used to show
 * per-charge readiness ([k/N]) so the model does not treat a 2-charge CD as fully spent after one use
 * (Guardian Spirit / Pain Suppression / Grounding Totem / Holy Bulwark) or fully available when a
 * charge is still recharging.
 */
export function chargesReadyCount(
  cd: IMajorCooldownInfo,
  timeSeconds: number,
): number {
  // GH #106 step 3: the talent-resolved charge count and the sequential
  // recharge `cdAvailableAt` runs — the old parallel "last N casts" count on
  // the OBSERVED maximum turned a cooldown combat shortens into fake charges
  // (~21k false [k/2] over 605 files).
  return cdChargesReadyAt(cd, timeSeconds);
}

/**
 * GH #106 step 3: the "(Ns)" of a `cd:` entry. A cooldown combat events
 * shorten (`earliestCooldownSeconds`) is never exactly N s away: it is
 * `(a–Ns)` while even its fastest recast has not come round (certainly on
 * cooldown, a to N s left) and `(≤Ns)` once it has (possibly already back).
 * Everything else keeps the exact `(Ns)`.
 */
function remainingText(
  cd: IMajorCooldownInfo,
  timeSeconds: number,
  holder: ICombatUnit | undefined,
  combat?: AtomicArenaCombat,
): string {
  const r = resReadinessOf(cd, timeSeconds);
  // (down by the stack alone: its date)
  const start = holderOf(cd)?.combat.startTime;
  if (r?.said === "down" && r.today && r.readyMs && start !== undefined)
    return `${Math.max(1, Math.ceil((r.readyMs - start) / 1000 - timeSeconds))}s`;
  const latest = cdLatestRemainingSeconds(cd, timeSeconds);
  const stated = statesOneReturn(r, cd, holder);
  if (!stated && cdMaybeAvailableAt(cd, timeSeconds)) return `≤${latest}s`;
  // T111 / R47: a cooldown the holder's spec scales by haste (DB2 aura 416)
  // is back sooner than the unhasted model by an amount the log does not
  // state — only the upper bound is a fact
  if (!stated && isHasteScaledCooldown(cd.spellId, holder?.spec))
    return `≤${latest}s`;
  // An event-reduced press (Storm Conduit) is a cooldown combat shortens too:
  // `latest` counts the bolts cast so far, the realised return every bolt
  // before it came back — `(a–Ns)` with that as a, by the legend's own
  // definition (acceptance 7e2a3c95 #1: 1b930c17 0:24 `Healing Tide
  // Totem(119s)`, pressed again at 1:57).
  const realised = cdRemainingWholeSeconds(
    cdRealisedSecondsUntilReady(cd, timeSeconds),
  );
  const soonest =
    stated || cd.earliestCooldownSeconds === undefined
      ? realised
      : Math.min(
          realised,
          cdRemainingWholeSeconds(
            cdSecondsUntilReady(cd, timeSeconds, cd.earliestCooldownSeconds),
          ),
        );
  const observed = earlierObservedCooldownPress(
    combat,
    holder,
    cd,
    timeSeconds,
    timeSeconds + Math.min(soonest, latest),
  );
  return observed !== undefined
    ? observedCooldownReturnText(observed)
    : soonest < latest
      ? stated
        ? `${soonest}s`
        : `${soonest}–${latest}s`
      : `${latest}s`;
}

/** The stack states one return, the round's own (ruling 39): not where the
 * button's price is known to be off, nor where haste scales it and the log
 * gives its holder no haste rating to price it with (`hasteRatingRead`). The
 * seconds and the charge count beside them stand on this one answer. */
const statesOneReturn = (
  r: Readiness | undefined,
  cd: IMajorCooldownInfo,
  holder: ICombatUnit | undefined,
): boolean =>
  r?.said === "down" &&
  r.code !== "ledger" &&
  !keepsRange(cd.spellId, holder?.spec, cd.casts) &&
  (!isHasteScaledCooldown(cd.spellId, holder?.spec) ||
    (!!holder && hasteRatingRead(holder)));

/**
 * B35 delta key of an on-cooldown entry: the name AND the press it is cooling
 * from. With a bare name, a cooldown recast while it sat in the uncertain
 * `(≤Ns)` state stayed "already listed" and the new, longer interval was never
 * printed (codex astra review, GH #106 step 3: Avatar recast at 150 s left the
 * reader on the old "back by 170 s").
 */
function onCdKey(
  displayName: string,
  cd: IMajorCooldownInfo,
  timeSeconds: number,
): string {
  const last = lockCastsOf(cd)
    .filter((c) => pressSpentBy(c.timeSeconds, timeSeconds))
    .reduce((m, c) => Math.max(m, c.timeSeconds), Number.NEGATIVE_INFINITY);
  return `${displayName}@${Math.round(last * 10) / 10}`;
}

/** B35 delta key of a debuff-locked entry (Forbearance, Hypothermia): the
 * name and the lockout it is waiting out, so a second one prints again. */
function lockoutKey(displayName: string, lock: ResPressLockout): string {
  return `${displayName}@${lock.debuff.toLowerCase()}${Math.round(lock.untilS * 10) / 10}`;
}

/** A never-pressed cooldown makes no [RES] row on its own in the round's
 * first seconds up to this one (`resStateOf`'s `skip`). */
export const RES_OPENER_SKIP_S = 5;

/** The kit's `[a–Ns]` (fact2, 2026-10-20): written when a kit carries one. */
export const KIT_SHORTENED_CD_LEGEND =
  "  NOTE: `[a–Ns]` on a kit = a cooldown that combat shortens (a talent like Anger Management, or presses this round brought back early by events): it is back N s after a press at the latest, and has been seen back after a s at the soonest.";

/**
 * One cooldown's state on a [RES] line, through the shared predicate
 * (`cdReadiness`, GH #106 step 3 — the ledger used to run its own parallel
 * "last N casts" arithmetic on the observed charge maximum). Never pressed →
 * ready, except in the first 5 s (nothing to report yet).
 */
function resStateOf(
  cd: IMajorCooldownInfo,
  timeSeconds: number,
): "ready" | "onCd" | "skip" {
  const r = resReadinessOf(cd, timeSeconds);
  if (r === undefined)
    return timeSeconds > RES_OPENER_SKIP_S ? "ready" : "skip";
  // a lockout on the holder is its own state (`ownPressLockout`)
  return STANDING.ready(r) ? "ready" : "onCd";
}

/** The reading behind it; none for a button never pressed. */
function resReadinessOf(
  cd: IMajorCooldownInfo,
  timeSeconds: number,
): Readiness | undefined {
  // A shared-pool press (Spellwarding for Blessing of Protection) counts:
  // the cooldown is running even though X itself was never pressed.
  const pressed = lockCastsOf(cd).some((c) =>
    pressSpentBy(c.timeSeconds, timeSeconds),
  );
  if (!pressed) return undefined;
  const r = cdReadiness(cd, timeSeconds, { button: true, printedSecond: true });
  // (the row prints the round's own return: a refund a later row shows counts)
  return r.code === SETTLED_LATER && !r.today ? { ...r, said: "down" } : r;
}

/**
 * Whose deaths the ledger reads (triage res-readiness F-C4): with it, a
 * holder dead before the row's rendered second holds nothing — 539b6ed0's
 * `rdy:` kept a Druid's Incarnation and Stampeding Roar 16 s after he died.
 * Absent (hand-built fixtures) = nobody is dead.
 */
export interface ResHolderDeaths {
  matchStartMs: number;
  ownerUnit?: ICombatUnit;
  /** the round's units, pets included — a pet-carried press
   * (`PET_COMMAND_SPELL_IDS`) leaves with its holder's pet (`ownerPetGoneAt`,
   * D7 / GH #128). Absent = every pet is there, as before. */
  allUnits?: ReadonlyArray<ICombatUnit>;
}

type ResTeammateCds = {
  cds: IMajorCooldownInfo[];
  playerLabel?: string;
  /** the holder, for `ResHolderDeaths` */
  player?: ICombatUnit;
};

/**
 * Every friendly cooldown the [RES] ledger tracks, attributed, with whether
 * its holder is dead at the row — the ONE list `rdy:`, `cd:` and both delta
 * trackers are built from. A button whose state at that second is not known
 * is on none of them (`untold`): it is taken out here and nowhere else.
 *
 * No button → not on the ledger line at all (GH #106 step 2): "rdy:X" would
 * tell the model the player could press X.
 *
 * `holderDead` is `isDeadAt` (the one dead-at predicate) at the row's rendered
 * second: a death at 67.03 leaves the 1:07 row untouched — that row is how
 * the death block shows what the dying unit held — and empties the holder's
 * entries from 1:08 on.
 */
const friendlyResCds = (...of: Parameters<typeof everyResCd>) =>
  everyResCd(...of).filter((e) => !isUntold(e, of[0]));

const isUntold = (
  e: ReturnType<typeof everyResCd>[number],
  timeSeconds: number,
) =>
  !e.holderDead &&
  !keptRange(e, timeSeconds) &&
  (untold(resReadinessOf(e.cd, timeSeconds)) ||
    downUndated(resReadinessOf(e.cd, timeSeconds)) ||
    untoldUnpressed(e.cd, timeSeconds));

/** A button whose price is known to be off keeps the ledger's range where the
 * stack has nothing but that price: `(a–Ns)` and `(≤Ns)` both say it may be
 * back sooner. One the ledger gives a single second stays untold. */
const keptRange = (
  { cd, holder }: ReturnType<typeof everyResCd>[number],
  timeSeconds: number,
): boolean => {
  const r = resReadinessOf(cd, timeSeconds);
  return (
    (r?.code === PRICED_RETURN || r?.code === HIDDEN_PRESS_PRICE) &&
    !r.today &&
    cd.earliestCooldownSeconds !== undefined &&
    keepsRange(cd.spellId, holder?.spec, cd.casts)
  );
};

/** Shown to be down where the ledger had it back, and by nothing that says
 * when it returns: `cd:` has no seconds to print for it. */
const downUndated = (r: Readiness | undefined) =>
  dropsUnknown() &&
  r?.said === "down" &&
  r.today &&
  r.readyMs === undefined;

/** A button never pressed that is not shown to be in hand: "ready" was said of
 * it for want of a press. One the stack shows to be gone has no return to
 * print here either. */
function untoldUnpressed(cd: IMajorCooldownInfo, timeSeconds: number): boolean {
  return (
    dropsUnknown() &&
    resReadinessOf(cd, timeSeconds) === undefined &&
    !PROVEN.ready(
      cdReadiness(cd, timeSeconds, { button: true, printedSecond: true }),
    )
  );
}

function everyResCd(
  timeSeconds: number,
  ownerCDs: IMajorCooldownInfo[],
  teammateCDs: ResTeammateCds[],
  deaths: ResHolderDeaths | undefined,
): Array<{
  displayName: string;
  cd: IMajorCooldownInfo;
  holderDead: boolean;
  /** gone with the holder's pet (GH #128) — `holderDead` is set too */
  petGone: boolean;
  /** off cooldown, but its holder is under a debuff that refuses the press
   * (`ownPressLockout`: Forbearance, Hypothermia) until this second */
  lockout?: ResPressLockout;
  /** whose cooldown it is (the owner only when `deaths` names it) */
  holder: ICombatUnit | undefined;
}> {
  // (a row asks every one of them at its second)
  readTogether([...ownerCDs, ...teammateCDs.flatMap((t) => t.cds)]);
  // "dead before the row's second": `isDeadAt` 1 ms before it, so a death at
  // exactly 67.000 keeps the 1:07 row like one at 67.030 (codex review — the
  // shared predicate's own `<=` is unchanged)
  const rowMs =
    deaths === undefined
      ? undefined
      : deaths.matchStartMs + toRenderSecond(timeSeconds) * 1000 - 1;
  const dead = (unit: ICombatUnit | undefined) =>
    rowMs !== undefined && unit !== undefined && isDeadAt(unit, rowMs);
  // GH #128 item 1 (D7, user 2026-10-24: a pet's abilities go with the pet):
  // Master's Call / Roar of Sacrifice / Intimidation while the holder's pet is
  // dead or dismissed and not yet back leave the line like a dead holder's
  // (c5b55e06 r2: `rdy:…Master's Call` 1:15–1:16, the pet dead since 1:15)
  const petGone = (cd: IMajorCooldownInfo, unit: ICombatUnit | undefined) =>
    rowMs !== undefined &&
    unit !== undefined &&
    deaths?.allUnits !== undefined &&
    PET_COMMAND_SPELL_IDS.has(canonicalSpellId(cd.spellId)) &&
    ownerPetGoneAt(unit, deaths.allUnits, rowMs);
  const ownerDead = dead(deaths?.ownerUnit);
  // FT-T04 / FT F22: the debuff that takes a cooldown from its own holder
  // while it is off cooldown (`ownPressLockout`: Divine Shield under
  // Forbearance, Ice Block under Hypothermia).
  const team = [deaths?.ownerUnit, ...teammateCDs.map((t) => t.player)].filter(
    (u): u is ICombatUnit => u !== undefined,
  );
  const lockoutOf = (
    cd: IMajorCooldownInfo,
    holder: ICombatUnit | undefined,
  ): ResPressLockout | undefined =>
    deaths !== undefined && holder !== undefined
      ? ownPressLockout(
          holder,
          cd.spellId,
          team,
          timeSeconds,
          deaths.matchStartMs,
        )
      : undefined;
  return [
    ...ownerCDs
      .filter((cd) => !cdIsProcOnly(cd))
      .map((cd) => {
        const gone = !ownerDead && petGone(cd, deaths?.ownerUnit);
        return {
          // the holder's own name for the button, as its kit line prints
          // it (`kitSpellNameOf`, codex 85-tk-G-T61-2 #2)
          displayName: kitSpellNameOf(cd, deaths?.ownerUnit),
          cd,
          holderDead: ownerDead || gone,
          petGone: gone,
          lockout: lockoutOf(cd, deaths?.ownerUnit),
          holder: deaths?.ownerUnit,
        };
      }),
    ...teammateCDs.flatMap(({ cds, playerLabel, player }) => {
      const holderDead = dead(player);
      return cds
        .filter((cd) => !cdIsProcOnly(cd))
        .map((cd) => {
          const gone = !holderDead && petGone(cd, player);
          return {
            displayName: playerLabel
              ? `${playerLabel}:${kitSpellNameOf(cd, player)}`
              : kitSpellNameOf(cd, player),
            cd,
            holderDead: holderDead || gone,
            petGone: gone,
            lockout: lockoutOf(cd, player),
            holder: player,
          };
        });
    }),
  ];
}

type ResPressLockout = { debuff: PressLockoutDebuff; untilS: number };

/** What a `cd:` entry reads for a cooldown that is off cooldown while its
 * holder is under the debuff that refuses the press — `Divine
 * Shield(Forbearance 12s)` (FT-T04), `Ice Block(Hypothermia 12s)` (FT F22). */
export const RES_FORBEARANCE_RE_SRC = String.raw`\(Forbearance \d+s\)`;
export const RES_HYPOTHERMIA_RE_SRC = String.raw`\(Hypothermia \d+s\)`;
/** fact4 D18: a cooldown that MAY be back (`≤Ns`) while its holder is under
 * the lockout debuff — `Ice Block(≤83s; Hypothermia 30s)` */
export const RES_MAYBE_LOCKED_RE_SRC = String.raw`\(≤\d+s; (?:Forbearance|Hypothermia) \d+s\)`;
function lockoutText(lock: ResPressLockout, timeSeconds: number): string {
  return `${lock.debuff} ${Math.max(1, Math.floor(lock.untilS - timeSeconds))}s`;
}

/** `resStateOf` with the holder's lockout debuff: a ready Divine Shield under
 * Forbearance, a ready Ice Block under Hypothermia, is "locked" — out of
 * `rdy:`, in `cd:` with the lockout's own remaining. */
function resEntryState(
  e: { cd: IMajorCooldownInfo; lockout?: ResPressLockout },
  timeSeconds: number,
): "ready" | "onCd" | "skip" | "locked" | "maybeLocked" {
  const state = resStateOf(e.cd, timeSeconds);
  // a lockout (Forbearance, Hypothermia) locks an unpressed opener entry too:
  // the opener rows promote "skip" to ready (codex 20-F16-03 #1: Lay on Hands
  // at 1 s, `rdy:Divine Shield` at 2 s)
  if ((state === "ready" || state === "skip") && e.lockout !== undefined)
    return "locked";
  // fact4 D18 (353ad51a r3 2:50 / 3:16): a cooldown that may already be back
  // (`≤Ns`) is still refused while the lockout runs — `≤Ns` alone read "may
  // be pressable" under 30 s of Hypothermia
  if (
    state === "onCd" &&
    e.lockout !== undefined &&
    cdMaybeAvailableAt(e.cd, timeSeconds)
  )
    return "maybeLocked";
  return state;
}

/**
 * B14a: the [RES] display names of positional cooldowns whose holder stood
 * out of their reach of `outOfReachOf.victim` at that instant
 * (`positionalWallReach` === "out-of-reach": the reach predicate of
 * `positionalWallReaches`, with "no position sample" kept apart; a
 * non-positional cooldown always reaches, the victim's own cooldowns are
 * never listed). `buildResourceSnapshot` drops
 * these from a death row's `rdy:`; the snapshot resolver counts the rows
 * that lost one, for the legend.
 */
export function positionalOutOfReachNames(
  ownerUnit: ICombatUnit | undefined,
  ownerCDs: IMajorCooldownInfo[],
  teammateCDs: ResTeammateCds[],
  outOfReachOf: { victim: ICombatUnit; atMs: number },
): Set<string> {
  const out = new Set<string>();
  const holders: Array<{
    unit: ICombatUnit | undefined;
    cds: IMajorCooldownInfo[];
    label?: string;
  }> = [
    { unit: ownerUnit, cds: ownerCDs },
    ...teammateCDs.map(({ player, cds, playerLabel }) => ({
      unit: player,
      cds,
      label: playerLabel,
    })),
  ];
  for (const { unit, cds, label } of holders) {
    if (!unit || unit.id === outOfReachOf.victim.id) continue;
    // only a KNOWN out-of-reach leaves the row: a missing position sample
    // drops nothing (the row is a fact, and its legend says "stood out of
    // reach" — agy review of the batch: the first cut used the
    // accusation-side predicate, which fails closed)
    for (const cd of cds)
      if (
        positionalWallReach(
          cd.spellId,
          unit,
          outOfReachOf.victim,
          outOfReachOf.atMs,
        ) === "out-of-reach"
      )
        out.add(
          label
            ? `${label}:${kitSpellNameOf(cd, unit)}`
            : kitSpellNameOf(cd, unit),
        );
  }
  return out;
}

/**
 * GH #128 (codex review): the entries that left the ledger with their holder's
 * pet at this second. A dead holder's entries leave without a `-X` because the
 * death has its own row and ends the [RES] chain's reading; a pet has neither,
 * so the row where a pet-carried entry first goes is printed in full (the
 * reader's ready set and every pending return start over) — the snapshot
 * resolver compares this set with the last printed row's.
 */
export function computePetGoneNames(
  timeSeconds: number,
  ownerCDs: IMajorCooldownInfo[],
  teammateCDs: ResTeammateCds[],
  deaths?: ResHolderDeaths,
): string[] {
  return friendlyResCds(timeSeconds, ownerCDs, teammateCDs, deaths)
    .filter((e) => e.petGone)
    .map((e) => e.displayName);
}

/**
 * The buttons left off the row because nothing shows their state (`untold`).
 * A delta cannot say that one left for it, or is back (`-X` is a press, `+X` a
 * return): the row where this set changes is printed in full.
 */
export function computeUntoldNames(
  timeSeconds: number,
  ownerCDs: IMajorCooldownInfo[],
  teammateCDs: ResTeammateCds[],
  deaths?: ResHolderDeaths,
): string[] {
  return everyResCd(timeSeconds, ownerCDs, teammateCDs, deaths)
    .filter((e) => isUntold(e, timeSeconds))
    .map((e) => e.displayName);
}

export function computeReadyNames(
  timeSeconds: number,
  ownerCDs: IMajorCooldownInfo[],
  teammateCDs: ResTeammateCds[],
  deaths?: ResHolderDeaths,
  /** the row prints although it is in the first 5 s: a never-pressed
   * cooldown is ready on it (fact2, `ResourceSnapshotParams.openerPrints`) */
  openerPrints = false,
): string[] {
  const readyNames: string[] = [];
  for (const e of friendlyResCds(timeSeconds, ownerCDs, teammateCDs, deaths)) {
    if (e.holderDead) continue;
    const state = resEntryState(e, timeSeconds);
    if (state === "ready" || (openerPrints && state === "skip"))
      readyNames.push(e.displayName);
  }
  return readyNames;
}

/**
 * Returns the B35 delta keys (`onCdKey`: attributed display name @ the press
 * it is cooling from) of all CDs currently on cooldown. Mirrors
 * computeReadyNames but returns on-CD entries. Used by the resourceSnapshot
 * closure in buildMatchTimeline to track prevOnCDNamesState for B35 delta
 * suppression — its only consumer, which compares keys, never displays them.
 */
export function computeOnCDDisplayNames(
  timeSeconds: number,
  ownerCDs: IMajorCooldownInfo[],
  teammateCDs: ResTeammateCds[],
  deaths?: ResHolderDeaths,
): string[] {
  const onCDNames: string[] = [];
  for (const e of friendlyResCds(timeSeconds, ownerCDs, teammateCDs, deaths)) {
    if (e.holderDead) continue;
    const state = resEntryState(e, timeSeconds);
    if (state === "onCd")
      onCDNames.push(onCdKey(e.displayName, e.cd, timeSeconds));
    else if (state === "locked")
      onCDNames.push(lockoutKey(e.displayName, e.lockout!));
    else if (state === "maybeLocked")
      onCDNames.push(
        `${onCdKey(e.displayName, e.cd, timeSeconds)}${lockoutKey("", e.lockout!)}`,
      );
  }
  return onCDNames;
}
/** B114: "[k/N]" per multi-charge cooldown at a second. */
function chargeSuffixes(
  rows: ReadonlyArray<{
    displayName: string;
    cd: IMajorCooldownInfo;
    holder: ICombatUnit | undefined;
  }>,
  timeSeconds: number,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const { displayName, cd, holder } of rows) {
    if ((cd.charges ?? 1) <= 1) continue;
    const certain = chargesReadyCount(cd, timeSeconds);
    // a combat-shortened cooldown may already hold more (codex astra
    // review, GH #106 step 3: "(≤4s)[0/2]" contradicted itself)
    const r = resReadinessOf(cd, timeSeconds);
    const most =
      cd.earliestCooldownSeconds === undefined || statesOneReturn(r, cd, holder)
        ? certain
        : cdChargesReadyAt(cd, timeSeconds, cd.earliestCooldownSeconds);
    // the ledger's count beside a state the stack does not share says nothing
    if (r && r.said !== "unknown" && (r.said === "ready") !== r.today)
      continue;
    out.set(
      displayName,
      most > certain
        ? `[${certain}–${most}/${cd.charges}]`
        : `[${certain}/${cd.charges}]`,
    );
  }
  return out;
}

/** The charge reading a `[RES]` row printed — the delta state of the `~X[k/N]`
 * token, kept beside `computeReadyNames` (`resolveSnapshots`). */
export function computeChargeSuffixes(
  timeSeconds: number,
  ownerCDs: IMajorCooldownInfo[],
  teammateCDs: ResTeammateCds[],
  deaths?: ResHolderDeaths,
): Map<string, string> {
  return chargeSuffixes(
    friendlyResCds(timeSeconds, ownerCDs, teammateCDs, deaths),
    timeSeconds,
  );
}

interface ResourceSnapshotParams {
  combat?: AtomicArenaCombat;
  timeSeconds: number;
  ownerCDs: IMajorCooldownInfo[];
  ownerName: string;
  ownerSpec: string;
  teammateCDs: Array<{
    player: ICombatUnit;
    spec: string;
    cds: IMajorCooldownInfo[];
  }>;
  ccTrinketSummaries: IPlayerCCTrinketSummary[];
  enemyCDTimeline: IEnemyCDTimeline;
  playerIdMap?: Map<string, number>;
  /**
   * Ready CD names from the previous snapshot (attributed: "SpellName" for owner, "pid:SpellName" for
   * teammates). When provided, the [RES] line emits a delta form (rdy:Δ+Added,-Removed).
   */
  prevReadyNames?: string[];
  /** `computeChargeSuffixes` of the previous printed row: a cooldown that
   * stays ready with fewer or more charges prints `~X[k/N]` (fact8 D34,
   * a07baece 1:48: Vanish went 2/2 → 1/2 on a row that read as unchanged). */
  prevChargeSuffixes?: ReadonlyMap<string, string>;
  /**
   * On-CD spell display names from the previous snapshot. When provided, [RES] only shows cd: entries
   * for CDs that are NEWLY on cooldown (not present in prevOnCDNames). B35: reduces token bloat.
   */
  prevOnCDNames?: string[];
  matchStartMs?: number;
  ownerUnit?: ICombatUnit;
  /** the round's units, pets included (`ResHolderDeaths.allUnits`) */
  allUnits?: ReadonlyArray<ICombatUnit>;
  /** unit GUID → roster side (`buildRosterSides`), for the focus pick's
   * incoming-pressure read */
  rosterSides?: RosterSides;
  /** the timeline's mana fallback (raw.txt pass) and the round's bounds, for
   * the `(no mana …)` tag on the owner's ready cooldowns (`affordableAt`) */
  manaFallback?: ManaFallback;
  roundBounds?: { startTime: number; endTime: number };
  /**
   * B-tier B14a (user ruling 2026-10-06, "够不着就不列"): the snapshot under
   * a friendly [DEATH]. A POSITIONAL cooldown (`MITIGATION_TABLE`
   * `positional`: Darkness' zone) whose holder stood out of its reach of the
   * dying player at `atMs` is left out of `rdy:` — `positionalWallReach`,
   * the reach predicate cd-hoarded and [DEFENSIVE AVAILABLE] read (A58 /
   * F-MC1) with its third answer kept apart: a missing position sample is
   * "unknown" and drops nothing here (it fails closed on the accusation side).
   * The dying player's own cooldowns are untouched. Only on a full line
   * (no `prevReadyNames`): a delta would print the drop as a spent `-X`.
   */
  outOfReachOf?: { victim: ICombatUnit; atMs: number };
  /** fact2 (2026-10-20): a row in the first 5 s that prints at all lists
   * the never-pressed cooldowns as ready (`resStateOf`'s `skip` is for
   * whether such a row prints, not for what it says). Set by the builder on
   * its own second pass; the resolver reads the same through
   * `computeReadyNames(…, openerPrints)`. */
  openerPrints?: boolean;
}

/** How long `[RES] enemy:` shows a press with no effect span of its own (an
 * instant cooldown: nothing in the log to count down). */
export const RES_ENEMY_INSTANT_WINDOW_S = 8;

/**
 * The window `[RES] enemy:` shows an enemy offensive press for: to its
 * effect's own end (`enemyEffectOwnEndSeconds`), or — a press with no effect
 * span — `RES_ENEMY_INSTANT_WINDOW_S` (`instant`). Undefined = no window: a
 * press that logged no span and is known not to have run. One selection for
 * the row and for scan5 `t260`.
 */
export function resEnemyEffectWindow(
  cd: Parameters<typeof enemyEffectOwnEndSeconds>[0] & {
    spellId: string;
    castTimeSeconds: number;
    refusedAtPress?: boolean;
  },
): { endSeconds: number; instant: boolean } | undefined {
  const buffDuration = enemyEffectOwnEndSeconds(cd) - cd.castTimeSeconds;
  // a press whose effect lives only on a talent's aura (Divine Toll →
  // Divine Resonance, GH #184 part B, user ruling 2026-11-05 option A)
  // and logged none has no span: the 8 s would state a window the log
  // never showed
  if (buffDuration <= 0 && TALENT_EFFECT_AURAS_OF_CAST[cd.spellId])
    return undefined;
  // nor has a press whose effect lives on an aura DB2 chains to it
  // (`triggeredEffectAurasOfCast`: Champion's Spear 376079 → 376080) and
  // that logged none — landing is read from the aura line (pipeline T260;
  // 27f20fb3: the spear's chain MISSED a Demonic Gateway, no 376080 on any
  // player, and `Champion's Spear(4s left)` printed after its warrior died)
  if (!(buffDuration > 0) && triggeredEffectAurasOfCast(cd.spellId).length > 0)
    return undefined;
  // a channel with no length never ran (`channelRefusedAtCast`, fact11
  // D39: Ray of Frost into a Grounding Totem, IMMUNE at the press) — no
  // instant cooldown, nothing running
  if (!(buffDuration > 0) && CHANNELED_SPELL_IDS.has(cd.spellId))
    return undefined;
  // nor did a press the game refused (`refusedAtPress`, T29: Deathmark
  // into two IMMUNE, b74d7bf6 r1 2:45)
  if (cd.refusedAtPress) return undefined;
  return buffDuration > 0
    ? { endSeconds: cd.castTimeSeconds + buffDuration, instant: false }
    : {
        endSeconds: cd.castTimeSeconds + RES_ENEMY_INSTANT_WINDOW_S,
        instant: true,
      };
}

/**
 * The `enemy:` part of a `[RES]` row at the render second `timeSeconds`:
 * the enemy offensive effects running then, each with its time left. Cut out
 * of `buildResourceSnapshot` verbatim (pipeline T507, user ruling R157) so
 * that scan5/t507 `resEnemyPartVsFullLog` renders it from a cut round's
 * timeline and from the logged round's and compares the text — one renderer.
 */
export function resEnemyActiveParts(
  enemyCDTimeline: IEnemyCDTimeline,
  timeSeconds: number,
  matchStartMs: number | undefined,
  ownerUnit: ICombatUnit | undefined,
): string[] {
  // B116: render each active enemy offensive CD with its REMAINING active duration,
  // counting DOWN as "Ns left". The prior code emitted elapsed-since-cast, which counted
  // UP and was misread near expiry as a freshly-cast / long-active CD (e.g. Avatar shown
  // as (4s)->(15s) growing instead of shrinking). "left" also disambiguates from the
  // friendly cd: field, where (Ns) means "N seconds until the CD is READY again".
  const enemyActiveParts: string[] = [];
  for (const player of enemyCDTimeline.players) {
    // F20 D24: one window per (enemy, cooldown). A re-press that REFRESHes
    // the running aura (1263fff6 1:41 + 1:45 Soul Immolation, one aura
    // instance APPLIED…REMOVED) is not a second window — the entry keeps the
    // latest end of the presses that are running (on a tie the first one's
    // name: a press before a cast-less `(no press)` occurrence of the same
    // chain — 4caab013 0:55 Volley), in first-press order.
    const windows = new Map<
      string,
      {
        spellName: string;
        end: number;
        leftEnd: number;
        /** `leftEnd` is an upper bound (T140: a proc's effect still up as
         * the slice ended) — true only while no exact end reaches as far */
        leftIsUpperBound: boolean;
      }
    >();
    // fact7 class 3: a fact row runs too, the [ENEMY CD] line beside this row
    // says so — but only one with an effect span: the 8 s below is the burst
    // member's fallback and would state a window Divine Toll never had
    const running = [
      ...player.offensiveCDs,
      ...(player.offensiveFacts ?? []).filter(
        // …asked of the effect's own end, the one this row counts to (R154:
        // in a cut round a fact pressed in the last second has no span of
        // its own and the full log's end — Tip the Scales, 3 rows)
        (f) => enemyEffectOwnEndSeconds(f) > f.castTimeSeconds,
      ),
    ].sort((a, b) => a.castTimeSeconds - b.castTimeSeconds);
    for (const cd of running) {
      // Shown until its effect ends — `buffEndSeconds`, the burst span's own
      // end (the observed aura chain, else the official duration; triage
      // G16). The old 30 s cap made a chain the log shows running 52 s read
      // "5s left" at 35 s (codex review): no cap. If duration is 0 (instant
      // cast), show it for 8 seconds to ensure AI has context.
      // …its own end when it was still up as the slice ended (T41)
      const window = resEnemyEffectWindow(cd);
      if (!window) continue;
      const end = window.endSeconds;
      // F20 D25: spent by the row's second on the friendly half's predicate
      // (`pressSpentBy` — the rendered second, A45), not `ago >= 0` against
      // the floored row time, which dropped every press at s + 0.xxx.
      if (!pressSpentBy(cd.castTimeSeconds, timeSeconds)) continue;
      if (timeSeconds > end) continue;
      // an effect a death ended is over from that death's rendered second
      // on: the row prints the `[DEATH]` above it, so the GH #167
      // no-hindsight reason for the official time left below is gone (T03,
      // fact12 D18: 65d7e61a r0 2:20 `Bladestorm/Arms Warrior(5s left)`
      // under the warrior's own death — REMOVED 2:20.004, UNIT_DIED
      // 2:20.030). The death is the holder's, or the Solo Shuffle round's
      // ending one (`deathCutAtSeconds`); an effect that outlives its holder
      // (a DoT on its target, a Power Infusion on an ally) runs on, and so
      // does one whose copy on the caster's pet outlives the death's cascade
      // (`casterAuraOutlives`: a death cut decides it alone). An effect that
      // ended in its holder's death cascade with no cut (its official end
      // there too) is over from the death's second.
      if (
        cd.deathCutAtSeconds !== undefined &&
        toRenderSecond(cd.deathCutAtSeconds) <= timeSeconds
      )
        continue;
      if (
        cd.deathCutOfficialEndSeconds === undefined &&
        player.deathSeconds !== undefined &&
        toRenderSecond(player.deathSeconds) <= timeSeconds &&
        end <= player.deathSeconds + DEATH_CASCADE_MS / 1000
      )
        continue;
      // an activation of a cooldown's effect (fact10, Chosen of Frostbrood's
      // free Frostwyrm's Fury 1265384 6 s into the first one's slow — one
      // aura, refreshed) is that cooldown's window, as an override variant
      // is (`offensiveEffectCdId`, the window builder's own mapping)
      const startAt =
        matchStartMs === undefined
          ? undefined
          : logInstantOf(ownerUnit, matchStartMs);
      const key = canonicalSpellId(
        offensiveCooldownIdAt(cd.spellId, startAt) ?? cd.spellId,
        startAt,
      );
      const prev = windows.get(key);
      // an effect its holder's death cut short: shown until the death, its
      // time left the official one — the death is not known before it
      // (GH #167); merged on its own — a refresh that ends before a cut
      // press's official end does not shorten it (codex 20-G167-02)
      const leftEnd = Math.max(
        end,
        cd.deathCutOfficialEndSeconds ?? end,
        prev?.leftEnd ?? end,
      );
      // the bound belongs to the occurrence that reaches furthest; an exact
      // end at least as late makes the entry exact
      const ownLeftEnd = Math.max(end, cd.deathCutOfficialEndSeconds ?? end);
      const ownUpper = enemyEffectLeftIsUpperBound(cd);
      const leftIsUpperBound =
        prev === undefined || ownLeftEnd > prev.leftEnd
          ? ownUpper
          : ownLeftEnd === prev.leftEnd
            ? prev.leftIsUpperBound && ownUpper
            : prev.leftIsUpperBound;
      if (prev === undefined || end > prev.end)
        windows.set(key, {
          spellName: cd.spellName,
          end,
          leftEnd,
          leftIsUpperBound,
        });
      else {
        prev.leftEnd = leftEnd;
        prev.leftIsUpperBound = leftIsUpperBound;
      }
    }
    for (const w of windows.values()) {
      const remainingSeconds = Math.max(1, Math.round(w.leftEnd - timeSeconds));
      enemyActiveParts.push(
        `${w.spellName}/${player.specName}(${w.leftIsUpperBound ? "≤" : ""}${remainingSeconds}s left)`,
      );
    }
  }

  return enemyActiveParts;
}

export function buildResourceSnapshot(params: ResourceSnapshotParams): string {
  const line = buildResourceSnapshotOnce(params);
  // fact2 (2026-10-20): a first-5-s row that prints says what was ready on
  // it — every untouched cooldown — instead of `rdy:—` (0c8b1932 0:02:
  // `rdy:—  cd:3:Stampeding Roar(60s)`, then `+Pain Suppression +…` at 0:13
  // as if they had just come back)
  if (
    line !== "" &&
    !params.openerPrints &&
    toRenderSecond(params.timeSeconds) <= RES_OPENER_SKIP_S
  )
    return buildResourceSnapshotOnce({ ...params, openerPrints: true });
  return line;
}

/** The instances holding the unit at the render second `t`
 * (`atSeconds <= t < atSeconds + length`), in their landing order. */
function activeAt<T extends { atSeconds: number }>(
  instances: readonly T[],
  t: number,
  lengthS: (i: T) => number,
): T[] {
  return instances.filter(
    (i) => i.atSeconds <= t && t < i.atSeconds + lengthS(i),
  );
}

/** Of the instances holding the unit at `t`, the one that holds it longest
 * (fact1215 R11, 1120cb61 0:18: Blinding Sleet −<1s was printed over a
 * Capacitor Totem stun that ran 2.3 s longer); the earliest landed wins a
 * tie. */
function longestHeldAt<T extends { atSeconds: number }>(
  instances: readonly T[],
  t: number,
  lengthS: (i: T) => number,
): T | undefined {
  return activeAt(instances, t, lengthS).reduce<T | undefined>(
    (best, i) =>
      !best || i.atSeconds + lengthS(i) > best.atSeconds + lengthS(best)
        ? i
        : best,
    undefined,
  );
}

function buildResourceSnapshotOnce({
  combat,
  timeSeconds: rawTimeSeconds,
  ownerCDs,
  ownerName,
  ownerSpec: _ownerSpec,
  teammateCDs,
  ccTrinketSummaries,
  enemyCDTimeline,
  playerIdMap,
  prevReadyNames,
  prevChargeSuffixes,
  prevOnCDNames,
  matchStartMs,
  ownerUnit,
  allUnits,
  rosterSides,
  manaFallback,
  roundBounds,
  outOfReachOf,
  openerPrints,
}: ResourceSnapshotParams): string {
  // Render-grid anchor (CLAUDE.md shared-predicate rule; GH #63, 2026-09-04):
  // callers hand in the cast's fractional instant, but the line is printed
  // next to `fmtTime`'s floored second, so every "(Ns)" / rdy / cd fact here
  // is computed at that floored second — a snapshot at 10.2 s and at 10.0 s
  // are byte-identical (test/context.resourceSnapshot.test.ts pins it). The
  // seam surfaced when Fade (30 s) entered the Discipline ledger through the
  // healer save-CD roster: cast at 3.6 s, remaining read 24 s at 10.0 and
  // 23 s at 10.2.
  const timeSeconds = toRenderSecond(rawTimeSeconds);
  function pid(name: string): string {
    if (!playerIdMap) return name;
    const id = playerIdMap.get(name);
    return id !== undefined ? String(id) : name;
  }

  // ── rdy / cd — B34: attribute teammate CDs with player pid prefix ──────────
  // Owner CDs: plain "SpellName"; teammate CDs: "pid:SpellName"
  const labelledTeammates = teammateCDs.map(({ player, cds }) => ({
    cds,
    player,
    playerLabel: pid(player.name),
  }));
  const deaths: ResHolderDeaths | undefined =
    matchStartMs !== undefined
      ? { matchStartMs, ownerUnit, allUnits }
      : undefined;
  // B14a: positional cooldowns out of reach of the dying friendly
  const outOfReach =
    outOfReachOf && prevReadyNames === undefined
      ? positionalOutOfReachNames(
          ownerUnit,
          ownerCDs,
          labelledTeammates,
          outOfReachOf,
        )
      : new Set<string>();
  const readyNames = computeReadyNames(
    timeSeconds,
    ownerCDs,
    labelledTeammates,
    deaths,
    openerPrints,
  ).filter((n) => !outOfReach.has(n));

  // Build on-CD display list with player attribution (B34) and delta filtering (B35).
  const onCDParts: string[] = [];
  const prevOnCDSet =
    prevOnCDNames !== undefined ? new Set(prevOnCDNames) : null;

  const everyFriendlyCd = friendlyResCds(
    timeSeconds,
    ownerCDs,
    labelledTeammates,
    deaths,
  );
  // F-C4: a dead holder's entries leave the line without a `-X` — the delta
  // reports cooldowns that were SPENT, and a death is on its own line.
  const deadHolderNames = new Set(
    everyFriendlyCd.filter((x) => x.holderDead).map((x) => x.displayName),
  );
  const allFriendlyCDs = everyFriendlyCd.filter((x) => !x.holderDead);

  // B114: per-charge readiness suffix "[k/N]" for multi-charge CDs, so the model can tell a partly
  // available CD (1/2) from a fully spent one (0/2) or a fully available one (2/2). Only applied to
  // full-form lines below (delta comparison keeps the bare displayName to stay stable).
  const chargeSuffix = chargeSuffixes(allFriendlyCDs, timeSeconds);

  const currentOnCDNames: string[] = [];
  for (const e of allFriendlyCDs) {
    const { displayName, cd } = e;
    const state = resEntryState(e, timeSeconds);
    if (state === "locked") {
      const key = lockoutKey(displayName, e.lockout!);
      currentOnCDNames.push(key);
      if (prevOnCDSet === null || !prevOnCDSet.has(key))
        onCDParts.push(
          `${displayName}(${lockoutText(e.lockout!, timeSeconds)})`,
        );
      continue;
    }
    if (state === "maybeLocked") {
      const key = `${onCdKey(displayName, cd, timeSeconds)}${lockoutKey("", e.lockout!)}`;
      currentOnCDNames.push(key);
      if (prevOnCDSet === null || !prevOnCDSet.has(key))
        onCDParts.push(
          `${displayName}(${remainingText(cd, timeSeconds, e.holder)}; ${lockoutText(e.lockout!, timeSeconds)})${chargeSuffix.get(displayName) ?? ""}`,
        );
      continue;
    }
    if (state !== "onCd") continue;
    const key = onCdKey(displayName, cd, timeSeconds);
    currentOnCDNames.push(key);
    // B35: in delta mode only show CDs that newly went on cooldown (not in previous snapshot).
    if (prevOnCDSet === null || !prevOnCDSet.has(key)) {
      // B114: a multi-charge CD in cd: has 0 charges ready; the "(Ns)" is time to the next charge.
      onCDParts.push(
        `${displayName}(${remainingText(cd, timeSeconds, e.holder, combat)})${chargeSuffix.get(displayName) ?? ""}`,
      );
    }
  }

  // Triage res-readiness F-C3 (user ruling 2026-09-30, res R2 = A): an owner
  // cooldown that is off cooldown but costs more mana than the owner has at
  // this rendered second stays `rdy` and says so — `X(no mana 6.1k/11.5k)`.
  // Display only: the ready set, the delta keys and `computeReadyNames` are
  // unchanged. `affordableAt` is the one affordability predicate (cd-hoarded
  // F-H6 reads its window form); unknown cost or no reading → no tag.
  const noManaTag = new Map<string, string>();
  if (ownerUnit && matchStartMs !== undefined) {
    const k = (n: number) => `${(n / 1000).toFixed(1)}k`;
    for (const cd of ownerCDs) {
      if (cdIsProcOnly(cd)) continue;
      const a = affordableAt(
        ownerUnit,
        cd.spellId,
        matchStartMs + timeSeconds * 1000,
        manaFallback,
        roundBounds,
      );
      if (a && !a.affordable)
        noManaTag.set(
          kitSpellNameOf(cd, ownerUnit),
          a.mana === null ? "(no mana)" : `(no mana ${k(a.mana)}/${k(a.cost)})`,
        );
    }
  }
  const rdyDisplay = (n: string) => `${n}${noManaTag.get(n) ?? ""}`;

  // ── rdy: — full form first time, delta form on subsequent calls ─────────────
  let rdyPart: string;
  if (prevReadyNames !== undefined) {
    const prevSet = new Set(prevReadyNames);
    const currentSet = new Set(readyNames);
    const added = readyNames.filter((n) => !prevSet.has(n));
    const removed = prevReadyNames.filter(
      (n) => !currentSet.has(n) && !deadHolderNames.has(n),
    );
    // H1: prefix each item with its own +/- sign and space-separate them. The previous
    // `+a,b-c,d` form used a bare '-' as the added/removed boundary, which collided with
    // the hyphens inside spell names (e.g. "Anti-Magic Zone"), making the delta unparseable.
    const recharged = prevChargeSuffixes
      ? readyNames.filter(
          (n) =>
            prevSet.has(n) &&
            chargeSuffix.has(n) &&
            prevChargeSuffixes.has(n) &&
            prevChargeSuffixes.get(n) !== chargeSuffix.get(n),
        )
      : [];
    const parts = [
      ...added.map((n) => `+${rdyDisplay(n)}`),
      ...removed.map((n) => `-${n}`),
      ...recharged.map((n) => `~${rdyDisplay(n)}${chargeSuffix.get(n)}`),
    ];
    rdyPart = parts.length > 0 ? `rdy:Δ ${parts.join(" ")}` : "rdy:Δ";
  } else {
    // B114: annotate multi-charge CDs with their ready-charge count in the full ready list.
    const readyDisplay = readyNames.map(
      (n) => `${rdyDisplay(n)}${chargeSuffix.get(n) ?? ""}`,
    );
    rdyPart = `rdy:${readyDisplay.length > 0 ? readyDisplay.join(",") : "—"}`;
  }

  let line = `      [RES] ${rdyPart}  cd:${onCDParts.length > 0 ? onCDParts.join(",") : "—"}`;

  // ── F169: Active Atonement count for Disc Priests ────────────────────────────
  if (
    _ownerSpec === "Discipline Priest" &&
    matchStartMs !== undefined &&
    ownerUnit
  ) {
    const allFriends = [ownerUnit, ...teammateCDs.map((t) => t.player)];
    line += ` | Atonements: ${countActiveAtonements(allFriends, matchStartMs + timeSeconds * 1000)}`;
  }

  // ── enemy: active offensive CDs (omit when empty) ──────────────────────────
  const enemyActiveParts = resEnemyActiveParts(
    enemyCDTimeline,
    timeSeconds,
    matchStartMs,
    ownerUnit,
  );
  if (enemyActiveParts.length > 0) {
    line += `  enemy:${enemyActiveParts.join(",")}`;
  }

  // ── F164: Enemy Focus Target ─────────────────────────────────────────────
  // H10: focus is the FRIENDLY unit the enemy team is concentrating damage on.
  // It is a distinct top-level field — NOT glued onto the enemy: field (which lists
  // enemy offensive CDs). Render it with the same `  ` separator as rdy/cd/enemy/cc.
  let focusPart = "";
  if (matchStartMs !== undefined && ownerUnit) {
    let maxDmg = 0;
    let focusFriendName = "";
    const focusLookbackMs = 3000;
    const allFriends = [ownerUnit, ...teammateCDs.map((t) => t.player)].filter(
      Boolean,
    );
    const atMs = matchStartMs + timeSeconds * 1000;
    for (const f of allFriends) {
      const dmg = sumIncomingPressure(
        f,
        atMs - focusLookbackMs,
        atMs,
        rosterSides,
      );
      if (dmg > maxDmg) {
        maxDmg = dmg;
        focusFriendName = f.name;
      }
    }
    // Only flag a focus target if damage was meaningful (> 50k in 3 seconds)
    if (maxDmg > 50000) {
      focusPart = `focus:${pid(focusFriendName)}`;
      line += `  ${focusPart}`;
    }
  }

  // ── cc: (omit when empty) ──────────────────────────────────────────────────
  const summaryByName = new Map(
    ccTrinketSummaries.map((s) => [s.playerName, s]),
  );

  const allFriendlyPlayers: Array<{ name: string }> = [
    { name: ownerName },
    ...teammateCDs.map(({ player }) => ({ name: player.name })),
  ];

  const ccParts: string[] = [];
  for (const { name } of allFriendlyPlayers) {
    const summary = summaryByName.get(name);

    // Hard CC (existing)
    // of the controls on the unit then, the one that holds it longest
    // (fact1215 R11, 1120cb61 0:18: Blinding Sleet −<1s was printed over a
    // Capacitor Totem stun that ran 2.3 s longer)
    const activeCC = longestHeldAt(
      summary?.ccInstances ?? [],
      timeSeconds,
      (cc) => cc.durationSeconds,
    );
    if (activeCC) {
      // a control the round ended on prints the round's end, not the
      // seconds to its clipped end (T555)
      const remaining = resCcRemainingOf(activeCC, timeSeconds);
      const isStun = isStunCcInstance(activeCC);
      const stunTag = isStun ? "[stun]" : "";
      const trinketUsedNow =
        summary?.trinketUseTimes.some((t) => Math.abs(t - timeSeconds) <= 1) ??
        false;
      const trinketTag = isStun && trinketUsedNow ? "[trinketed]" : "";
      ccParts.push(
        `${pid(name)}/${activeCC.spellName}-${remaining}${stunTag}${trinketTag}`,
      );
    }

    // Root — the one that holds longest, as the hard-CC slot (T102,
    // fact13 D4/D6: `.find` named the first one found)
    const activeRoot = longestHeldAt(
      summary?.rootInstances ?? [],
      timeSeconds,
      (r) => r.durationSeconds,
    );
    if (activeRoot) {
      const remaining = resCcRemainingOf(activeRoot, timeSeconds);
      ccParts.push(`${pid(name)}/${activeRoot.spellName}-${remaining}[root]`);
    }

    // Disarm
    const activeDisarm = longestHeldAt(
      summary?.disarmInstances ?? [],
      timeSeconds,
      (d) => d.durationSeconds,
    );
    if (activeDisarm) {
      const remaining = resCcRemainingOf(activeDisarm, timeSeconds);
      ccParts.push(
        `${pid(name)}/${activeDisarm.spellName}-${remaining}[disarm]`,
      );
    }

    // Kick lockouts — every one active, not the first found: each locks
    // its own school (T102, fact13 D4: 16a56b26 1:40 printed Counter Shot
    // on Spellfrost with <1 s left and dropped a Rebuke on Nature with 2.2 s;
    // D6: 26c4ac25 2:24 dropped a Spell Lock on Shadow with 3.8 s left)
    // …once per interrupt: a log that wrote the same SPELL_INTERRUPT twice
    // (same source, spell and time) is one lockout (codex 85-tk-L-T102-1 #1)
    const seenKicks = new Set<string>();
    for (const kick of activeAt(
      summary?.interruptInstances ?? [],
      timeSeconds,
      (k) => k.lockoutDurationSeconds,
    )) {
      const kickKey = `${kick.sourceId}|${kick.kickSpellId}|${kick.atSeconds}`;
      if (seenKicks.has(kickKey)) continue;
      seenKicks.add(kickKey);
      const remaining = resCcRemainingText(
        kick.atSeconds + kick.lockoutDurationSeconds - timeSeconds,
      );
      ccParts.push(`${pid(name)}/${kick.kickSpellName}-${remaining}[kick]`);
    }
  }

  if (ccParts.length > 0) {
    line += `  cc:${ccParts.join(",")}`;
  }

  // F3: a ready targeted save can be locked on the owner, but the
  // recipient of a teammate cast has their own Forbearance. Leave both
  // ledger sets intact. Divine Shield already uses the holder-only cd: gate.
  // Use the snapshot second, including on deltas where no ready name changed.
  let selfLock = "";
  if (ownerUnit && matchStartMs !== undefined) {
    const targeted = allFriendlyCDs
      .filter(
        ({ holder, cd, displayName }) =>
          holder === ownerUnit &&
          cd.spellId !== DIVINE_SHIELD_SPELL_ID &&
          forbearanceBlocks(ownerUnit, cd.spellId) &&
          readyNames.includes(displayName),
      )
      .map(({ displayName }) => displayName);
    if (targeted.length) {
      const team = [ownerUnit, ...teammateCDs.map((t) => t.player)];
      const until = selfForbearanceUntil(ownerUnit, team, timeSeconds, matchStartMs);
      if (until !== undefined) {
        selfLock = `  self-lock:Forbearance blocks self-cast of ${targeted.join(", ")} (estimated end ${fmtTime(until)})`;
        line += selfLock;
      }
    }
  }

  // Suppress empty lines that contribute no information. focusPart is now a separate
  // field (H10), so it must be considered here too — a line carrying only a focus
  // target still conveys information and must not be suppressed.
  const isRdyEmpty = rdyPart === "rdy:Δ" || readyNames.length === 0;
  if (
    isRdyEmpty &&
    onCDParts.length === 0 &&
    enemyActiveParts.length === 0 &&
    focusPart === "" &&
    ccParts.length === 0 &&
    selfLock === "" &&
    // a row a button is left off (`untold`) has something to say all the same
    // — in the opener one that was pressed: no other makes a row there
    !everyResCd(timeSeconds, ownerCDs, labelledTeammates, deaths).some(
      (e) =>
        isUntold(e, timeSeconds) &&
        (timeSeconds > RES_OPENER_SKIP_S ||
          resReadinessOf(e.cd, timeSeconds) !== undefined),
    )
  ) {
    return "";
  }

  return line;
}
