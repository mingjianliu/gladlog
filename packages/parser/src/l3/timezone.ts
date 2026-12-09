/** `GladMatchBase.timezone` when the parse was given no zone: lines with an
 * unsigned offset were read in the host's zone. */
export const LOCAL_TIMEZONE = "local";

/** The `parseLine` options that re-read a match's raw line the way its parse
 * read it: the zone recorded in `GladMatchBase.timezone`, or none (the host's
 * zone) for `LOCAL_TIMEZONE`. Pipeline T567: invariants.ts re-read every line
 * in the host's zone, so a match parsed with an explicit zone on a host in
 * another one failed line-resolves on every unsigned-offset line. */
export function parseOptionsOf(m: {
  timezone?: string;
}): { timezone?: string } | undefined {
  return m.timezone && m.timezone !== LOCAL_TIMEZONE
    ? { timezone: m.timezone }
    : undefined;
}
