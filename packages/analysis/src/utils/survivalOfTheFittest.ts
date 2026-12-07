import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import type { IAuraInterval } from "./auraIntervals";
import { AURA_BEFORE_CAST_ROW_MAX_MS, CAST_ROW_LAG_MAX_MS } from "./castRowLag";
import { getPlayerTalentRanks, talentsOf } from "./talents";

export const SURVIVAL_OF_THE_FITTEST_ID = "264735";
const EXHILARATION_ID = "109304";
const SMOKE_SCREEN_TALENT_ID = "430709";
const SAME_APPLICATION_MS = 1;
const AURA_BATCH_ROW_GAP = 2;

type ApplicationUnit = Pick<ICombatUnit, "spellCastEvents"> &
  Partial<Pick<ICombatUnit, "id" | "auraEvents" | "healOut" | "info" | "spec">>;

/** GH #247: both buttons produce the same self aura. A successful direct
 * press wins inside the same batch; a short aura or a missing press on its
 * own carries no evidence of Smoke Screen. Logs can write either row first. */
export function survivalOfTheFittestOrigin(
  hunter: ApplicationUnit,
  atMs: number,
): "direct" | "smoke-screen" | undefined {
  const instant = Math.round(atMs);
  if (!hunter.id) return undefined;
  const auras = hunter.auraEvents?.filter(
    (a) =>
      a.spellId === SURVIVAL_OF_THE_FITTEST_ID &&
      a.auraType === "BUFF" &&
      a.srcUnitId === hunter.id &&
      a.destUnitId === hunter.id &&
      a.logLine.timestamp === instant &&
      (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
        a.logLine.event === LogEvent.SPELL_AURA_REFRESH),
  );
  if (!auras?.length) return undefined;

  let exhilaration = false;
  let competingDirectPress = false;
  for (const cast of hunter.spellCastEvents ?? []) {
    if (
      cast.srcUnitId !== hunter.id ||
      cast.logLine.event !== LogEvent.SPELL_CAST_SUCCESS
    ) {
      continue;
    }
    const lag = cast.logLine.timestamp - instant;
    const sameApplication = Math.abs(lag) <= SAME_APPLICATION_MS;
    if (cast.spellId === SURVIVAL_OF_THE_FITTEST_ID) {
      if (sameApplication) return "direct";
      if (lag < -CAST_ROW_LAG_MAX_MS || lag > AURA_BEFORE_CAST_ROW_MAX_MS) continue;
      competingDirectPress = true;
      // A paired direct refresh can end a weaker copy even when its success
      // is logged outside ±1 ms. One intervening row may be the pet's aura.
      const castRow = cast.logLine.lineIndex;
      if (castRow !== undefined && auras.some(({ logLine }) =>
        logLine.lineIndex !== undefined &&
        Math.abs(logLine.lineIndex - castRow) <= AURA_BATCH_ROW_GAP,
      )) return "direct";
    }
    if (cast.spellId === EXHILARATION_ID && sameApplication) exhilaration = true;
  }
  if (exhilaration) return "smoke-screen";
  if (competingDirectPress) return undefined;
  return auras.some((aura) =>
    hasDelayedSmokeScreenSuccess(hunter, aura.logLine.lineIndex, instant),
  ) ? "smoke-screen" : undefined;
}

/** #247: a delayed success can follow the self aura and its self-heal by
 * several milliseconds. The raw rows still form one sequence. Allow one
 * intervening row before the heal (e.g. a pet copy), then require the
 * success on the next row within the shared aura-before-cast lag. */
function hasDelayedSmokeScreenSuccess(
  hunter: ApplicationUnit,
  auraRow: number | undefined,
  instant: number,
): boolean {
  if (auraRow === undefined || !hunter.spec) return false;
  const paired = hunter.healOut?.some((heal) => {
    const row = heal.logLine.lineIndex;
    if (
      row === undefined ||
      row <= auraRow || row > auraRow + AURA_BATCH_ROW_GAP ||
      heal.spellId !== EXHILARATION_ID ||
      heal.srcUnitId !== hunter.id || heal.destUnitId !== hunter.id ||
      heal.logLine.event !== LogEvent.SPELL_HEAL ||
      heal.logLine.timestamp < instant
    ) return false;
    return hunter.spellCastEvents?.some((cast) =>
      cast.spellId === EXHILARATION_ID &&
      cast.srcUnitId === hunter.id &&
      cast.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      cast.logLine.lineIndex === row + 1 &&
      cast.logLine.timestamp >= heal.logLine.timestamp &&
      cast.logLine.timestamp - instant <= AURA_BEFORE_CAST_ROW_MAX_MS,
    ) ?? false;
  });
  if (!paired) return false;
  const talents = talentsOf(hunter);
  return Boolean(
    talents &&
    getPlayerTalentRanks(Number(hunter.spec), talents)?.get(SMOKE_SCREEN_TALENT_ID),
  );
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
