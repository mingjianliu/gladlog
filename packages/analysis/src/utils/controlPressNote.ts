import { fmtTime } from "./renderGrid";

/** A witness attached to a control line describes a different press from
 * the one that applied the control. It carries no cooldown or effect data. */
export function formatControlPressNote(
  cast: { spellName: string; ms: number },
  startMs: number,
  kind: "silence" | "disarm",
): string {
  return ` | ${cast.spellName} successfully cast at ${fmtTime((cast.ms - startMs) / 1000)} during this ${kind}`;
}

export function withoutControlPressNote(line: string): string {
  if (!/^(?:\d+:\d\d\s+)?(?:\[YOU\] )?\[(?:SILENCE|DISARM)\]/.test(line))
    return line;
  return line.replace(
    / \| [^|]+ successfully cast at \d+:\d\d during this (?:silence|disarm)$/,
    "",
  );
}
