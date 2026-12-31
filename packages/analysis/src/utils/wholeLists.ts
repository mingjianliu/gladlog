/**
 * wholeLists.ts — reading a round without the room a menu or a section has
 * (the ruler of the action stack's unknowns, 2026-12-31).
 *
 * The product keeps the two worst of a kind, folds a cooldown held through
 * several locks into one card, and prints a ledger row as a change against the
 * one before. What a reader sees then depends on what else there was: with one
 * more button in hand another card takes the place. The ruler asks what each
 * statement stands on, so it reads all of them, before any of that. For the
 * three-world ruler alone (`desktop/scripts/threeWorlds.ts`): the product must
 * never switch it on.
 */
let whole = false;

export const listsAreWhole = (): boolean => whole;

/** The room there is for `n`: any, where lists are whole. */
export const roomFor = (n: number): number => (whole ? Infinity : n);

/** Returns how to put it back. */
export function readWholeLists(): () => void {
  const was = whole;
  whole = true;
  return () => {
    whole = was;
  };
}
