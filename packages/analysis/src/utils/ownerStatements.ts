/**
 * ownerStatements.ts — which rows of a log say whose a pet or guardian is, and
 * what was said by a given row.
 *
 * The parser fills a unit's `ownerId` once, from any row of the round
 * (`parser/src/l3/roster.ts`); a reader that may not look ahead needs to know
 * WHEN the log said it. Two kinds of row do: a SPELL_SUMMON names the summoner
 * (the first one stands), and an advanced block names its actor's owner (the
 * last one stands). `statedOwner` weighs them as the parser does.
 */
import { CombatUnitType, parseLine } from "@gladlog/parser-compat";

export interface OwnerStatement {
  unitId: string;
  ownerId: string;
  by: "summon" | "advanced";
}

// An advanced block is the one place where two GUIDs stand side by side.
const OWNED_ACTOR =
  /,((?!Player-)[A-Z][A-Za-z]+-[^,]+),((?:Player|Pet|Creature|Vehicle)-[^,]+),/;
const NOBODY = "0000000000000000";

/** Reads a round's lines in order: what a line says about an owner that no
 * line before it said, else undefined. */
export function ownerStatementReader(): (
  line: string,
) => OwnerStatement | undefined {
  const summoned = new Set<string>();
  const last = new Map<string, string>();
  return (line) => {
    if (line.includes("  SPELL_SUMMON,")) {
      const base = parseLine(line)?.base;
      if (
        !base?.srcGuid ||
        !base.destGuid ||
        base.destGuid === NOBODY ||
        base.destName === null ||
        summoned.has(base.destGuid)
      )
        return undefined;
      summoned.add(base.destGuid);
      return { unitId: base.destGuid, ownerId: base.srcGuid, by: "summon" };
    }
    const pair = OWNED_ACTOR.exec(line);
    if (!pair || last.get(pair[1]!) === pair[2]) return undefined;
    // which column the block starts at is the parser's to say
    const block = parseLine(line)?.advanced;
    if (block?.actorGuid !== pair[1] || block?.ownerGuid !== pair[2])
      return undefined;
    last.set(pair[1]!, pair[2]!);
    return { unitId: pair[1]!, ownerId: pair[2]!, by: "advanced" };
  };
}

/** Whose the unit is by `said` (its statements, in log order), or undefined
 * when they do not tell: the parser's own order of precedence. */
export function statedOwner(
  unitId: string,
  type: CombatUnitType | undefined,
  said: readonly OwnerStatement[],
): string | undefined {
  const summon = said.find((s) => s.by === "summon")?.ownerId;
  const block = said.filter((s) => s.by === "advanced").at(-1)?.ownerId;
  if (unitId.startsWith("Pet-")) return block ?? summon;
  return (
    summon ??
    (type === CombatUnitType.Guardian && block?.startsWith("Player-")
      ? block
      : undefined)
  );
}
