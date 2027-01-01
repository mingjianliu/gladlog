/**
 * A give-back logged just before the press it lands after.
 *
 * Restless Blades (79096) gives seconds back when its finisher resolves. When
 * another button goes off in the same instant, the finisher's row is written
 * 1-2 ms before that button's row, yet the seconds come off the cooldown the
 * button starts.
 *
 * Measured on the ledger, 0-based rounds. 45 Outlaw logs of 12.1.7: 6 returns
 * move, presses more than 0.5 s before the return 34 -> 30. 14 older Outlaw
 * logs: 18 move, 31 -> 18. None new in either, and none of 18111 refusals
 * ("Not yet recovered") is newly 0.1 s or more past the return. 7fb997c1 r3:
 * Dispatch 45.789 s, Sprint 45.791 s and again 64.496 s, back at 68.19 s
 * without the move and 64.29 s with it. All 36 such pairs are Sprint, by two
 * players.
 *
 * Nothing supports the move from 3 to 148 ms: the presses 94-148 ms after a
 * finisher mostly needed its seconds to be ready at all. So the line is
 * drawn at 2 ms.
 *
 * The seconds move only when the button was already back at the finisher's
 * own instant. They had nothing to act on there, so a reading taken before
 * the press is the same with and without the move.
 */
export const SAME_INSTANT_CREDIT_MS = 2;

/** The marked give-backs of `triggers` that belong to the press at
 * `pressSeconds`: logged before it by at most `SAME_INSTANT_CREDIT_MS`, with
 * the pool already back at that moment (`wasReadyAt`). Times are seconds of
 * one real clock. A give-back in the press's own millisecond is not listed:
 * the readers count it on that press already. */
export function creditsForPress<
  G extends { atSeconds: number; landsOnPressAfter?: true },
>(
  triggers: readonly G[],
  pressSeconds: number,
  wasReadyAt: (atSeconds: number) => boolean,
): G[] {
  return triggers.filter((g) => {
    if (!g.landsOnPressAfter) return false;
    const gapMs = Math.round((pressSeconds - g.atSeconds) * 1000);
    return (
      gapMs > 0 && gapMs <= SAME_INSTANT_CREDIT_MS && wasReadyAt(g.atSeconds)
    );
  });
}

/** The same rule for a pool of charges: a marked give-back that found the
 * pool full is moved onto the press right after it, whose recharge it acts
 * on (`afterSpend`). One that found a charge recharging stays where it is.
 * `isFullAt` reads the pool with the give-backs already placed before it. No
 * log read so far has such a pair on a charge pool (Grappling Hook): unit
 * tests only. */
export function creditsOnChargePool<
  G extends {
    atSeconds: number;
    landsOnPressAfter?: true;
    afterSpend?: true;
  },
>(
  triggers: readonly G[],
  pressSeconds: readonly number[],
  isFullAt: (atSeconds: number, before: readonly G[]) => boolean,
): G[] {
  const placed: G[] = [];
  for (const g of triggers) {
    const press = pressSeconds.find(
      (p) => creditsForPress([g], p, () => true).length > 0,
    );
    placed.push(
      press !== undefined && isFullAt(g.atSeconds, placed)
        ? { ...g, atSeconds: press, afterSpend: true as const }
        : g,
    );
  }
  return placed;
}
