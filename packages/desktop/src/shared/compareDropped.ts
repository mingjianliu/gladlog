/** Why a comparison has no commentary. Fixed words only: the reason crosses to
 * the page and is kept in `compare.json`, and the text of a rejected draft must
 * do neither (user ruling 2026-12-30, "unchecked text never leaves main"). */
export const COMPARE_DROPPED_REASONS = [
  "NO_COHORT",
  "NO_DIMS",
  "NO_API_KEY",
  /** both drafts failed claimChecker */
  "CLAIM_CHECK_FAILED",
] as const;
export type CompareDroppedReason = (typeof COMPARE_DROPPED_REASONS)[number];

/** A stored reason as one of the fixed words. Before the code existed the only
 * free text written there was claimChecker's, with pieces of the draft in it. */
export function compareDroppedReason(
  stored: string | null | undefined,
): CompareDroppedReason | null {
  if (!stored) return null;
  return (
    COMPARE_DROPPED_REASONS.find((r) => r === stored) ?? "CLAIM_CHECK_FAILED"
  );
}
