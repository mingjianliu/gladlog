/**
 * Whether the action stack may state the return the cooldown ledger works out
 * (user ruling 39, 2027-01-01): a button that is printed states its priced
 * return, unless the price is known to be off. One that is printed nowhere
 * states nothing: of the presses that tested one, 52 % came before the ledger
 * had the button back. One whose price is measured and holds may be let
 * through by name; none has been.
 *
 * Measured on 683 logs of November and December 2026: how often a player
 * pressed the button again more than 0.5 s before the ledger had it back
 * ("late"), and how often a press was refused while the ledger had it back
 * ("early"). A button is listed from 5 misses and 1 % of the presses that test
 * it on, or from 5 % in at least 3 logs.
 */
import { CombatUnitSpec } from "@gladlog/parser-compat";

export interface KeptRange {
  spellId: string;
  spec: CombatUnitSpec;
  /** which way the priced return was off */
  off: "late" | "early" | "both";
  evidence: string;
  /** what has to happen before the entry goes */
  until: string;
  /** only in a round where a press of it is dated by what it left behind, not
   * by its own row (`ICooldownCast.timedAtLatest`) */
  where?: "hidden-press";
}

const kept = (
  spellId: string,
  spec: CombatUnitSpec,
  off: KeptRange["off"],
  evidence: string,
  until: string,
  where?: KeptRange["where"],
): KeptRange => ({ spellId, spec, off, evidence, until, where });

const OUTLAW = "what the combo point refunds leave is explained";

/** Printed buttons whose priced return is known to be off: the stack keeps
 * withholding it, and [RES] keeps the ledger's range where it has one. */
export const KEEP_RANGE_COOLDOWNS: readonly KeptRange[] = [
  // Ray of Frost
  kept("205021", CombatUnitSpec.Mage_Frost, "late", "37 of 103, up to 12.5 s; 25 of 96 at the widest pairing tried", "a mechanism is found: none is known"),
  // Ice Barrier: all 8 misses are in rounds whose first press is read off a
  // shield the log showed again; none of 154 elsewhere
  kept("11426", CombatUnitSpec.Mage_Frost, "late", "8 of 26, up to 11.1 s", "such a press is dated", "hidden-press"),
  // Frenzied Regeneration
  kept("22842", CombatUnitSpec.Druid_Balance, "late", "28 of 66, up to 6.0 s", "its recharge is modelled"),
  kept("22842", CombatUnitSpec.Druid_Feral, "late", "10 of 25, up to 2.7 s", "its recharge is modelled"),
  kept("22842", CombatUnitSpec.Druid_Restoration, "late", "7 of 9, up to 17.6 s", "its recharge is modelled"),
  // Holy Bulwark, Sacred Weapon: one pool
  kept("432459", CombatUnitSpec.Paladin_Holy, "both", "late 8 of 164, up to 33.0 s; early 8 in 4 logs", "its recharge is modelled"),
  kept("432472", CombatUnitSpec.Paladin_Holy, "both", "the pool of 432459", "with 432459"),
  // Lay on Hands
  kept("471195", CombatUnitSpec.Paladin_Retribution, "late", "1 of 1, 106.4 s (a round of ten minutes)", "the cause is found"),
  // Bladestorm
  kept("446035", CombatUnitSpec.Warrior_Arms, "late", "5 of 325, up to 15.2 s", "the cause is found"),
  // Tremor Totem: a fixed 55 s here, Swift Recall's 5 s is not credited
  kept("8143", CombatUnitSpec.Shaman_Enhancement, "late", "4 of 10, up to 5.0 s", "Swift Recall is credited"),
  // Sprint, Adrenaline Rush, Blade Rush, Grappling Hook
  kept("2983", CombatUnitSpec.Rogue_Outlaw, "late", "10 of 286, up to 3.7 s", OUTLAW),
  kept("13750", CombatUnitSpec.Rogue_Outlaw, "late", "5 of 187, up to 49.1 s", OUTLAW),
  kept("271877", CombatUnitSpec.Rogue_Outlaw, "late", "4 of 42, up to 4.6 s", OUTLAW),
  kept("195457", CombatUnitSpec.Rogue_Outlaw, "late", "3 of 10 in 3 logs, up to 4.0 s", OUTLAW),
  // Shimmer
  kept("212653", CombatUnitSpec.Mage_Arcane, "early", "10 stretches in 6 logs, both specs", "the mage fix is in"),
  kept("212653", CombatUnitSpec.Mage_Fire, "early", "10 stretches in 6 logs, both specs", "the mage fix is in"),
];

const keptRanges = new Map(
  KEEP_RANGE_COOLDOWNS.map((k) => [`${k.spellId}|${k.spec}`, k]),
);

/** `casts` are the button's presses as the reader has them; without them a
 * condition on the presses is not met. */
export const keepsRange = (
  spellId: string,
  spec: CombatUnitSpec | undefined,
  casts?: ReadonlyArray<{ timedAtLatest?: true }>,
): boolean => {
  const k = keptRanges.get(`${spellId}|${spec}`);
  return !!k && (!k.where || !!casts?.some((c) => c.timedAtLatest));
};
