/** Replay tracks longer non-defensive cooldowns. A missing menu entry
 * never establishes availability, even with zero base cooldown. */
export const REPLAY_OTHER_MIN_SECONDS = 30;
export const CLOCK_ROLLBACK_BASIS = "log clock moved backwards during recharge";

export function replayCooldownGap(
  read: { state: string; basis: string; pressMs: number | null } | undefined,
  seconds: number | undefined,
):
  | "clock"
  | "noSpend"
  | "variable"
  | "noTable"
  | "zeroBase"
  | "short"
  | "notTracked"
  | null {
  if (read) {
    if (read.state !== "unknown") return null;
    if (read.basis === CLOCK_ROLLBACK_BASIS) return "clock";
    return read.pressMs === null ? "noSpend" : "variable";
  }
  if (seconds === undefined) return "noTable";
  if (seconds === 0) return "zeroBase";
  return seconds < REPLAY_OTHER_MIN_SECONDS ? "short" : "notTracked";
}
