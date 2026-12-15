/**
 * [UNIT DESTROYED] — non-player deaths (totems, pets, guardians): who owned
 * them, what killed them, and how long a summon lived.
 *
 * Cut out of buildMatchTimeline verbatim (GH #116); the body is unchanged, only
 * its closure inputs now arrive through `ctx`. Output is pinned by the 605-file
 * acceptanceCapture context hash.
 */
import { CombatUnitClass, CombatUnitReaction } from "@gladlog/parser-compat";

import { WARLOCK_PET_FUNCTION } from "../../data/warlockPets";
import { dispelReturnedRuns } from "../../utils/dispelReturn";
import { fmtTime } from "../../utils/renderGrid";
import {
  SUMMON_REACH_MIN_S,
  summonReach,
} from "../../utils/summonReachability";
import { reflectedReturnAbsorbOwnIds } from "../spellOutcomeLines";
import {
  CONTESTABLE_ENEMY_SUMMON_NPC_IDS,
  CRITICAL_NON_PLAYER_NPC_NAMES,
  damageEventLabel,
  getNpcIdFromGuid,
  getTopDamageSourcesInWindow,
  isCriticalNonPlayerUnit,
  nonPlayerUnitKill,
  opposingHitsOnUnit,
  resolveSummonOwner,
  summonedAtMs,
  summonLifetimeAtKillS,
} from "../timelineHelpers";
import type { TimelineCtx } from "./ctx";

export function emitUnitDestroyedEntries(
  ctx: Pick<
    TimelineCtx,
    | "allUnits"
    | "_allUnits"
    | "matchEndMs"
    | "matchStartMs"
    | "enemyPid"
    | "friends"
    | "pid"
    | "enemies"
    | "params"
    | "addEntry"
    | "playerIdMap"
    | "enemyIdMap"
    | "summonOwners"
    | "unitNames"
    | "rosterSides"
    | "bracket"
  >,
): void {
  const {
    bracket,
    allUnits,
    _allUnits,
    matchEndMs,
    matchStartMs,
    enemyPid,
    friends,
    pid,
    enemies,
    params,
    addEntry,
    playerIdMap,
    enemyIdMap,
    summonOwners,
    unitNames,
    rosterSides,
  } = ctx;
  // a split kill's attacker is the hit on its link holder (`attackerBlowFor`)
  const unitOfId = (id: string) => allUnits?.find((u) => u.id === id);
  // a summon's side: its summoner's roster side (`buildRosterSides`), its
  // own flags only as the fallback — flags are relative to the recorder, and
  // a recorder under Mind Control logs its own team as hostile (wide
  // 1c294041 r2 1:42: our shaman's Grounding Totem, summoned during the
  // recorder's Mind Control, read "(Enemy)", killed by the enemy mage); a
  // totem whose own flags are neutral takes its summoner's
  const summonSide = (unit: NonNullable<typeof allUnits>[number]) => {
    const roster = rosterSides?.get(unit.id);
    if (
      roster === CombatUnitReaction.Friendly ||
      roster === CombatUnitReaction.Hostile
    )
      return roster;
    return unit.reaction === CombatUnitReaction.Friendly ||
      unit.reaction === CombatUnitReaction.Hostile
      ? unit.reaction
      : allUnits?.find((u) => u.id === unit.ownerId)?.reaction;
  };

  if (allUnits) {
    const durationS = (matchEndMs - matchStartMs) / 1000;
    for (const unit of allUnits) {
      if (!isCriticalNonPlayerUnit(unit)) continue;
      const kill = nonPlayerUnitKill(unit, unitOfId);
      if (!kill) {
        // GH #100 / BACKLOG #51 (user ruling 2026-09-20): an ENEMY summon a
        // team is expected to kill, that was NOT killed — say how much the
        // owner's team hit it. A fact; no lifetime is claimed (the log has no
        // despawn event) and nothing here says anyone should have done more.
        const npcId = getNpcIdFromGuid(unit.id) ?? "";
        if (!CONTESTABLE_ENEMY_SUMMON_NPC_IDS.has(npcId)) continue;
        const unitSide = summonSide(unit);
        if (unitSide !== CombatUnitReaction.Hostile) continue;
        const summonMs = summonedAtMs(unit);
        if (summonMs === null) continue;
        const summonS = (summonMs - matchStartMs) / 1000;
        if (summonS < 0 || summonS > durationS) continue;
        const summoner = allUnits.find((u) => u.id === unit.ownerId);
        const by = summoner ? ` (by ${enemyPid(summoner.name)})` : "";
        const { hits, hitters } = opposingHitsOnUnit(
          unit,
          unitSide,
          rosterSides,
        );
        const resolveHitterLabel = (id: string): string => {
          const u = allUnits?.find((x) => x.id === id);
          if (!u) return "[pet]";
          if (friends.some((f) => f.id === u.id)) return pid(u.name);
          const ownerUnit = resolveSummonOwner({
            allUnits,
            friends,
            enemies,
            name: u.name,
            sourceId: u.id,
            side: "friendly",
          });
          if (ownerUnit && friends.some((f) => f.id === ownerUnit.id)) {
            return pid(ownerUnit.name);
          }
          return "[pet]";
        };
        const who = hitters.map(resolveHitterLabel);
        // Feasibility travels with the fact (user-approved 2026-09-20, in
        // place of a separate accusation candidate): who could have hit it,
        // and for how much of its official duration. Absent when nobody had
        // SUMMON_REACH_MIN_S in reach and free — the bare fact then accuses
        // no one.
        // the round's units and bracket: `roundEndMs` ends a Solo Shuffle
        // round at its deciding death (codex 60-POSTHOC-09i #2 / 62-POSTHOC-
        // 13c, a0fb7722 r2: a Psyfiend read "free to act for 3s of its 5s",
        // 1 s of 3 s in the round — below the naming threshold)
        const reach = summonReach(
          unit,
          {
            endTime: matchEndMs,
            startInfo: { zoneId: params.zoneId, bracket },
            units: allUnits ?? [],
          },
          friends,
          enemies ?? [],
        );
        const reachStr =
          reach?.best && reach.best.seconds >= SUMMON_REACH_MIN_S
            ? `; ${pid(reach.best.unit.name)} was in range and free to act for ${reach.best.seconds}s of its ${reach.windowSeconds}s`
            : "";
        addEntry(
          summonS,
          `${fmtTime(summonS)}  [ENEMY SUMMON]   ${CRITICAL_NON_PLAYER_NPC_NAMES[npcId]}${by} — not killed: ` +
            (hits === 0
              ? "0 hits from your team"
              : `hit ${hits}× by ${[...new Set(who)].join(", ")}`) +
            reachStr,
        );
        continue;
      }
      const atSeconds = (kill.timestamp - matchStartMs) / 1000;
      if (atSeconds < 0 || atSeconds > durationS) continue; // Match End cleanup suppression
      // A totem's own flags are sometimes neutral (20 of 3,076 lines rendered
      // "Unknown" on the 605-match acceptance set); its summoner's side is not.
      const side = summonSide(unit);
      const reactionStr =
        side === CombatUnitReaction.Friendly
          ? "Friendly"
          : side === CombatUnitReaction.Hostile
            ? "Enemy"
            : "Unknown";
      let line = `${fmtTime(atSeconds)}  [UNIT DESTROYED]   ${CRITICAL_NON_PLAYER_NPC_NAMES[getNpcIdFromGuid(unit.id) ?? ""] ?? unit.name} (${reactionStr})`;
      // The final blow names the killer exactly. The 10 s top-sources window
      // stays as the fallback for a bare UNIT_DIED; it cannot serve totems,
      // whose damageIn effectiveAmount is zeroed (pet/guardian target).
      if (kill.finalBlow) {
        line += ` killed by: ${damageEventLabel(kill.finalBlow, playerIdMap, enemyIdMap, summonOwners)}`;
      } else {
        const topSources = getTopDamageSourcesInWindow(
          unit,
          kill.timestamp,
          10_000,
          2,
          playerIdMap,
          enemyIdMap,
          summonOwners,
          unitNames,
          rosterSides,
          unitOfId,
          reflectedReturnAbsorbOwnIds(_allUnits, matchStartMs),
          dispelReturnedRuns(_allUnits),
        );
        if (topSources.length > 0)
          line += ` killed by: ${topSources.join(", ")}`;
      }
      // GH #86 (user 2026-09-22): how long it stood — summon to kill. Stated
      // only when the summon is in the log; no "expected" lifetime, ever.
      const stood = summonLifetimeAtKillS(unit, kill);
      if (stood !== null) line += `, ${stood} s after it was summoned`;
      addEntry(atSeconds, line);
    }

    // A hunter's or a warlock's permanent pet being killed (user, 2026-09-20:
    // it "should matter a lot" — a Death Knight's does not; ruled into the
    // prompt 2026-10-09). The fact only: when, whose, what killed it — the
    // pet carries the kick / purge / stun (WARLOCK_PET_FUNCTION), so its
    // death is a capability gone, and no line said so (1,500-file scan: a
    // pet is killed in 5.3 % of hunter rounds and 4.4 % of warlock rounds;
    // 46 % of the warlock pets never come back). A permanent pet has a
    // `Pet-` GUID; the kill is `nonPlayerUnitKill`, the predicate above
    // (overkill is the only evidence for 6 in 10). First death per GUID.
    const roster = [...friends, ...(enemies ?? [])];
    for (const unit of allUnits) {
      if (!unit.id.startsWith("Pet-")) continue;
      const ownerUnit = roster.find((p) => p.id === unit.ownerId);
      if (!ownerUnit || !PET_DEATH_OWNER_CLASSES.has(Number(ownerUnit.class)))
        continue;
      const kill = nonPlayerUnitKill(unit, unitOfId);
      if (!kill) continue;
      const atSeconds = (kill.timestamp - matchStartMs) / 1000;
      if (atSeconds < 0 || atSeconds > durationS) continue;
      const friendly = friends.some((f) => f.id === ownerUnit.id);
      const ownerLabel = friendly
        ? pid(ownerUnit.name)
        : enemyPid(ownerUnit.name);
      // a warlock's pet by its canonical name (never the player-given one)
      const petName =
        WARLOCK_PET_FUNCTION[getNpcIdFromGuid(unit.id) ?? ""]?.pet ?? "pet";
      let line = `${fmtTime(atSeconds)}  [UNIT DESTROYED]   ${ownerLabel}'s ${petName} (${friendly ? "Friendly" : "Enemy"})`;
      if (kill.finalBlow) {
        line += ` killed by: ${damageEventLabel(kill.finalBlow, playerIdMap, enemyIdMap, summonOwners)}`;
      } else {
        const topSources = getTopDamageSourcesInWindow(
          unit,
          kill.timestamp,
          10_000,
          2,
          playerIdMap,
          enemyIdMap,
          summonOwners,
          unitNames,
          rosterSides,
          unitOfId,
          reflectedReturnAbsorbOwnIds(_allUnits, matchStartMs),
          dispelReturnedRuns(_allUnits),
        );
        if (topSources.length > 0)
          line += ` killed by: ${topSources.join(", ")}`;
      }
      addEntry(atSeconds, line);
    }
  }
}

/** Classes whose permanent pet's death is printed (user ruling): Hunter 3,
 * Warlock 9 (`CombatUnitClass`). */
export const PET_DEATH_OWNER_CLASSES: ReadonlySet<number> = new Set([
  CombatUnitClass.Hunter,
  CombatUnitClass.Warlock,
]);
