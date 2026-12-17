/** Retain a logged millisecond. Only omit an insignificant final zero. */
export function roundClock(seconds: number): string {
  return seconds.toFixed(3).replace(/0$/, "");
}
