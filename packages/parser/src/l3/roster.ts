import type { ParsedLine } from "../l1/types";
import { decodeFlags } from "./flags";

export interface RosterUnit {
  id: string;
  name: string | null;
  kind: "Player" | "NPC" | "Pet" | "Guardian" | "Object" | "Unknown";
  reaction: "Friendly" | "Neutral" | "Hostile" | "Unknown";
  ownerId?: string;
  /** Distinct flag values in first-seen order — kind detection only. */
  flagsSeen: number[];
  /** flag value → number of events it appeared on. The reaction vote MUST use
   * these occurrence counts, not `flagsSeen.length`-style distinct values:
   * Mind Control (605) flips a unit's flags for a handful of events, and a
   * distinct-value vote lets 2 rare flipped values outvote thousands of
   * normal ones (issue #9; perf commit 1c9c05d silently regressed this). */
  flagCounts: Map<number, number>;
}

/**
 * One player can be logged under two name forms in a round: the first rows
 * (auras re-listed as the arena opens) carry the bare character name, every
 * later row `Name-Realm-Region` (3 of 7,040 player-rounds of the 605-file
 * sample, 7–18 rows each). The unit keeps the realm form — the one the rest
 * of the round is written in — so a reader that compares a row's name with
 * the unit's does not lose the whole round to its first row.
 */
export function isRealmFormOf(
  guid: string,
  bare: string,
  candidate: string,
): boolean {
  return (
    guid.startsWith("Player-") &&
    !bare.includes("-") &&
    candidate.startsWith(`${bare}-`)
  );
}

const NOBODY = "0000000000000000";

const blankUnit = (
  id: string,
  name: string | null,
  kind: RosterUnit["kind"],
): RosterUnit => ({
  id,
  name,
  kind,
  reaction: "Unknown",
  flagsSeen: [],
  flagCounts: new Map(),
});

/** What the rows read so far make of a unit. */
export type SettledUnit = Pick<
  RosterUnit,
  "name" | "kind" | "reaction" | "ownerId"
>;

/**
 * The roster, row by row: `step` reads one, `settled` says what the rows so
 * far make of a unit. `buildRoster` is this over a whole segment; a reader
 * that must not look ahead (`roundFacts.ts`) asks after every row.
 */
export function rosterReader(): {
  /** units a row said something of, in the order it names them */
  step(record: ParsedLine): string[];
  settled(id: string): SettledUnit | undefined;
  /** the recorder: the first unit flagged Mine, else the first player listed */
  recorder(): string | null;
  readonly units: Map<string, RosterUnit>;
} {
  const units = new Map<string, RosterUnit>();
  const petOwners = new Map<string, string>();
  /** the first SPELL_SUMMON of a unit */
  const summoners = new Map<string, string>();
  let mine: string | null = null;
  let listed: string | null = null;

  const named = (guid: string, name: string, flags: number) => {
    let unit = units.get(guid);
    if (!unit) units.set(guid, (unit = blankUnit(guid, name, "Unknown")));
    else if (unit.name === null || isRealmFormOf(guid, unit.name, name))
      unit.name = name;
    if (!unit.flagCounts.has(flags)) unit.flagsSeen.push(flags);
    unit.flagCounts.set(flags, (unit.flagCounts.get(flags) ?? 0) + 1);
    if (mine !== null) return;
    const { affiliation, kind } = decodeFlags(flags);
    if (
      affiliation === "Mine" &&
      (guid.startsWith("Player-") || kind === "Player")
    )
      mine = guid;
  };

  return {
    units,
    recorder: () => mine ?? listed,
    step(record) {
      const touched: string[] = [];
      if (record.advanced) {
        const { actorGuid, ownerGuid } = record.advanced;
        if (ownerGuid && ownerGuid !== NOBODY && ownerGuid !== "nil") {
          petOwners.set(actorGuid, ownerGuid);
          touched.push(actorGuid);
        }
      }
      if (record.base) {
        const { srcGuid, srcName, srcFlags, destGuid, destName, destFlags } =
          record.base;
        if (srcGuid && srcGuid !== NOBODY && srcName !== null) {
          named(srcGuid, srcName, srcFlags);
          touched.push(srcGuid);
        }
        if (destGuid && destGuid !== NOBODY && destName !== null) {
          named(destGuid, destName, destFlags);
          touched.push(destGuid);
        }
      }
      if (record.combatantInfo) {
        const { playerGuid } = record.combatantInfo;
        listed ??= playerGuid;
        if (playerGuid && playerGuid !== NOBODY) {
          if (!units.has(playerGuid))
            units.set(playerGuid, blankUnit(playerGuid, null, "Player"));
          touched.push(playerGuid);
        }
      }
      if (record.eventName === "SPELL_SUMMON" && record.base) {
        const { srcGuid, destGuid } = record.base;
        // First SUMMON wins; never overwrite an owner that is already set.
        // `ownerOf` then treats the two kinds differently: a Pet's advanced
        // ownerGuid stands above this, a Guardian's only fills an empty one
        // (the SPELL_SUMMON owner stays authoritative there).
        if (srcGuid && units.has(destGuid) && !summoners.has(destGuid))
          summoners.set(destGuid, srcGuid);
      }
      return touched;
    },
    settled(id) {
      const unit = units.get(id);
      if (!unit) return undefined;
      const kind = kindOf(unit);
      const ownerId = ownerOf(id, kind, summoners.get(id), petOwners.get(id));
      return {
        name: unit.name,
        kind,
        reaction: reactionOf(unit),
        ...(ownerId !== undefined && { ownerId }),
      };
    },
  };
}

function kindOf({ id, flagsSeen }: RosterUnit): RosterUnit["kind"] {
  if (id.startsWith("Player-")) return "Player";
  if (id.startsWith("Pet-")) return "Pet";
  const kinds = flagsSeen.map((f) => decodeFlags(f).kind);
  // GH #57 (2026-08-29): player-summoned Creature- units carry the PET
  // bit (0x1000) in their flags — Primal Fire Elemental 0x1112, Army of
  // the Dead ghouls — and the old parser classified them by flags. Before
  // this they fell to NPC here, so mergePetEvents (Pet/Guardian only) never
  // folded their damage into the owner: 54.0M un-credited damage in
  // 240/1,127 rounds (300-match measurement on the issue).
  if (id.startsWith("Creature-"))
    return kinds.includes("Guardian")
      ? "Guardian"
      : kinds.includes("Pet")
        ? "Pet"
        : "NPC";
  return kinds.find((k) => k !== "Unknown") ?? "Unknown";
}

/** Majority vote by EVENT OCCURRENCE, not by distinct flag values (the
 * pre-1c9c05d semantics, restored for issue #9): decodeFlags runs once
 * per distinct value, the count carries the per-event weight. Ties keep
 * the earlier entry of Friendly > Neutral > Hostile (pinned by test). */
function reactionOf({ flagCounts }: RosterUnit): RosterUnit["reaction"] {
  const votes = { Friendly: 0, Neutral: 0, Hostile: 0, Unknown: 0 };
  for (const [f, count] of flagCounts) votes[decodeFlags(f).reaction] += count;
  let best: RosterUnit["reaction"] = "Unknown";
  let most = 0;
  for (const r of ["Friendly", "Neutral", "Hostile"] as const)
    if (votes[r] > most) {
      most = votes[r];
      best = r;
    }
  return best;
}

function ownerOf(
  id: string,
  kind: RosterUnit["kind"],
  summoner: string | undefined,
  /** the last owner an advanced block of the unit named */
  stated: string | undefined,
): string | undefined {
  if (kind === "Pet") return stated ?? summoner;
  // A totem / guardian summoned before the round's first logged line has
  // no SPELL_SUMMON to take an owner from, yet every advanced block it
  // emits names one. Fill only an EMPTY owner, and only with
  // a player: GH #99 attributes a summon through this field.
  if (kind === "Guardian" && !summoner && stated?.startsWith("Player-"))
    return stated;
  return summoner;
}

export function buildRoster(records: ParsedLine[]): {
  ownerId: string | null;
  units: Map<string, RosterUnit>;
} {
  const reader = rosterReader();
  for (const record of records) reader.step(record);
  for (const unit of reader.units.values())
    Object.assign(unit, reader.settled(unit.id));
  return { ownerId: reader.recorder(), units: reader.units };
}
