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
 * The seconds go to the press only when the button was already back at the
 * finisher's own instant. They had nothing to act on there, so a reading
 * taken before the press is the same with and without the move. A button
 * that needed them to be pressed keeps them on the cooldown before. Either
 * way they count once.
 *
 * The rule is for another button's finisher logged before the press. One
 * logged at or after the press's own row - mostly the button itself being the
 * finisher, 2052 presses in those 59 logs - keeps the ledger's older reading:
 * the press takes the seconds, and the cooldown before, read over the whole
 * round, is back at the press at the latest. That return is hindsight, not
 * evidence that the model was right (16 of the 2052 were pressed earlier than
 * modelled).
 *
 * Grappling Hook is left alone, with one charge or two. Its free second press
 * (Death's Arrival) is marked only after the give-backs are placed, so "was
 * it back" cannot tell it from a paid one, and no log read so far has a
 * finisher 0-2 ms before a Grappling Hook.
 */
export const SAME_INSTANT_CREDIT_MS = 2;

/** The marked give-backs of `triggers` that belong to the press at
 * `pressSeconds`: logged before it by at most `SAME_INSTANT_CREDIT_MS` with
 * the cooldown already back at that moment (`wasReadyAt`). Times are seconds
 * of one real clock. */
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
      gapMs >= 0 && gapMs <= SAME_INSTANT_CREDIT_MS && wasReadyAt(g.atSeconds)
    );
  });
}

type Row = { spellId?: string | null; lineIndex?: number };

/** Whether the cast that earned a give-back was logged at or after the first
 * of `pressRows`, a button's own rows of that millisecond. Without line
 * numbers only the button itself is known not to come before its press. */
export function spentFromPressOn(
  spent: Row,
  pressRows: readonly Row[],
): boolean {
  if (!pressRows.length) return false;
  const lines = pressRows.map((r) => r.lineIndex);
  if (spent.lineIndex === undefined || lines.some((l) => l === undefined))
    return pressRows.some((r) => r.spellId === spent.spellId);
  return spent.lineIndex >= Math.min(...(lines as number[]));
}
