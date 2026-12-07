import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import type { IAuraInterval } from "./auraIntervals";

export const SURVIVAL_OF_THE_FITTEST_ID = "264735";
const EXHILARATION_ID = "109304";
const SAME_APPLICATION_MS = 1;

type ApplicationUnit = Pick<ICombatUnit, "spellCastEvents"> &
  Partial<Pick<ICombatUnit, "id" | "auraEvents">>;

/** GH #247: both buttons produce the same self aura. A successful direct
 * press wins inside the same batch; a short aura or a missing press on its
 * own carries no evidence of Smoke Screen. Logs can write either row first. */
export function survivalOfTheFittestOrigin(
  hunter: ApplicationUnit,
  atMs: number,
): "direct" | "smoke-screen" | undefined {
  const instant = Math.round(atMs);
  if (
    !hunter.id ||
    !hunter.auraEvents?.some(
      (a) =>
        a.spellId === SURVIVAL_OF_THE_FITTEST_ID &&
        a.auraType === "BUFF" &&
        a.srcUnitId === hunter.id &&
        a.destUnitId === hunter.id &&
        a.logLine.timestamp === instant &&
        (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
          a.logLine.event === LogEvent.SPELL_AURA_REFRESH),
    )
  ) {
    return undefined;
  }

  let exhilaration = false;
  for (const cast of hunter.spellCastEvents ?? []) {
    if (
      cast.srcUnitId !== hunter.id ||
      cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      Math.abs(cast.logLine.timestamp - instant) > SAME_APPLICATION_MS
    ) {
      continue;
    }
    if (cast.spellId === SURVIVAL_OF_THE_FITTEST_ID) return "direct";
    if (cast.spellId === EXHILARATION_ID) exhilaration = true;
  }
  return exhilaration ? "smoke-screen" : undefined;
}

/** A direct re-press can refresh a Smoke Screen copy without removing it.
 * Coverage stays continuous. Numerical readers price each side of that
 * refresh at its own strength. Other aura coverage still uses the original
 * interval. */
export function splitSmokeScreenMitigation<T extends IAuraInterval>(
  intervals: readonly T[],
  hunter: ApplicationUnit,
  startMs: number,
): T[] {
  return intervals.flatMap((iv) => {
    if (
      iv.spellId !== SURVIVAL_OF_THE_FITTEST_ID ||
      iv.srcUnitId !== hunter.id ||
      survivalOfTheFittestOrigin(hunter, startMs + iv.fromS * 1000) !==
        "smoke-screen"
    ) {
      return [iv];
    }
    const refresh = hunter.auraEvents?.find((a) => {
      const fromS = (a.logLine.timestamp - startMs) / 1000;
      return (
        a.spellId === SURVIVAL_OF_THE_FITTEST_ID &&
        a.srcUnitId === hunter.id &&
        a.destUnitId === hunter.id &&
        a.logLine.event === LogEvent.SPELL_AURA_REFRESH &&
        fromS > iv.fromS &&
        fromS < iv.toS &&
        survivalOfTheFittestOrigin(hunter, a.logLine.timestamp) === "direct"
      );
    });
    if (!refresh) return [iv];
    const ms = refresh.logLine.timestamp;
    const lineIndex = refresh.logLine.lineIndex;
    const at = (ms - startMs) / 1000;
    return [
      {
        ...iv,
        toS: at,
        toRow: lineIndex === undefined ? undefined : { ms, lineIndex },
        inferredEnd: false,
      },
      { ...iv, fromS: at, inferredStart: false },
    ];
  });
}
