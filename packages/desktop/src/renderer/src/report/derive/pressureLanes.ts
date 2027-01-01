import {
  computeHealerExposureEvents,
  computePressureWindows,
  DMG_SPIKE_THRESHOLD,
} from "@gladlog/analysis";
import { CombatUnitReaction } from "@gladlog/parser-compat";

import { type Language, translate } from "../../../../shared/i18n";
import { analysedEndSeconds } from "./analysedSpan";
import { exposureLevelLabel } from "./enumLabels";
import { toLegacySafe } from "./legacySource";
import { langMemoKey, sourceMemo } from "./sourceMemo";
import type { ReportSource } from "./types";

export interface PressureBand {
  fromS: number;
  toS: number;
  targetName: string;
  totalDamage: number;
  /** k DPS computed from the rounded whole-second window length (≥1), on the
   *  same basis as the [DMG SPIKE] lines. */
  dpsK: number;
  /** begins after the analysed end of the round (T507 / R137: drawn, and
   * marked) */
  afterAnalysedEnd?: true;
}
export interface ExposureMark {
  tS: number;
  /** Safe does not enter the lane; none where the level turns on a trinket
   * nobody knows the state of */
  label?: "Critical" | "Exposed" | "Pressured";
  /** Hover text (in the UI language, assembled in derive): threat count /
   *  trinket state / LoS cover distance. */
  title: string;
  /** after the analysed end of the round (T507 / R137) */
  afterAnalysedEnd?: true;
}

/** Pressure-lane derive (#4): the spike threshold and window use the same
 * predicates as the [DMG SPIKE] prompt lines (DMG_SPIKE_THRESHOLD +
 * computePressureWindows' default arguments), so every segment the prompt has
 * must also appear in the lane. Exposure goes through the single entry point
 * computeHealerExposureEvents, which degrades gracefully without coordinates. */
function derivePressureLanesUncached(
  source: ReportSource,
  lang: Language,
): {
  spikes: PressureBand[];
  exposures: ExposureMark[];
} {
  try {
    const legacy = toLegacySafe(source);
    const players = Object.values(legacy.units).filter((u) => u.info);
    const friends = players.filter(
      (u) => u.reaction === CombatUnitReaction.Friendly,
    );
    if (friends.length === 0) return { spikes: [], exposures: [] };

    const spikes: PressureBand[] = computePressureWindows(friends, legacy)
      .filter((pw) => pw.totalDamage >= DMG_SPIKE_THRESHOLD)
      .map((pw) => {
        const windowSec = Math.round(pw.toSeconds - pw.fromSeconds);
        return {
          fromS: pw.fromSeconds,
          toS: pw.toSeconds,
          targetName: pw.targetName,
          totalDamage: pw.totalDamage,
          // Same basis: emitDmgSpikeEntries' dpsK formula (B20 guards Infinity)
          dpsK: Math.round(pw.totalDamage / Math.max(1, windowSec) / 1000),
        };
      });

    // Invariant: lane exposures = the non-Safe [HEALER EXPOSURE] prompt lines
    // (the prompt renders Safe too; the lane filters it out) — see the parity
    // test in pressureLanes.test.ts.
    const exposures: ExposureMark[] = computeHealerExposureEvents(legacy)
      .filter((e) => e.exposureLabel !== "Safe")
      .map((e) => {
        const exposed = e.threats.filter((t) => !t.losBlocked).length;
        const los =
          e.losBreak && e.losBreak.repositionYards <= 30
            ? translate(lang, "report.pressure.losCover", {
                yd: e.losBreak.repositionYards,
              })
            : "";
        const trinket = translate(
          lang,
          e.trinketState === "available"
            ? "report.pressure.trinketAvailable"
            : e.trinketState === "passive"
              ? "report.pressure.trinketPassive"
              : "report.pressure.trinketOnCd",
        );
        // (how many is not told beside a control nobody knows the state of)
        if (e.threatUntold)
          return {
            tS: e.atSeconds,
            ...(e.exposureLabel && {
              label: e.exposureLabel as ExposureMark["label"],
            }),
            title: translate(lang, "report.pressure.exposureTitleUncounted", {
              label: e.exposureLabel
                ? exposureLevelLabel(
                    lang,
                    e.exposureLabel as NonNullable<ExposureMark["label"]>,
                  )
                : "",
              trinket: e.trinketState === "untold" ? "" : trinket,
              los,
            }),
          };
        if (e.exposureLabel === undefined)
          return {
            tS: e.atSeconds,
            title: translate(lang, "report.pressure.exposureTitleBare", {
              n: exposed,
              los,
            }),
          };
        return {
          tS: e.atSeconds,
          label: e.exposureLabel as ExposureMark["label"],
          title: translate(lang, "report.pressure.exposureTitle", {
            label: exposureLevelLabel(
              lang,
              e.exposureLabel as NonNullable<ExposureMark["label"]>,
            ),
            n: exposed,
            trinket,
            los,
          }),
        };
      });

    // T507 / R137: every band and mark stays; one after the analysed end
    // (`analysedSpan`) carries the mark
    const endS = analysedEndSeconds(source);
    if (endS === undefined) return { spikes, exposures };
    return {
      spikes: spikes.map((b) =>
        b.fromS > endS ? { ...b, afterAnalysedEnd: true as const } : b,
      ),
      exposures: exposures.map((e) =>
        e.tS > endS ? { ...e, afterAnalysedEnd: true as const } : e,
      ),
    };
  } catch {
    return { spikes: [], exposures: [] };
  }
}

/** derivePressureLanesUncached, kept per source object across mounts (see sourceMemo.ts). */
export function derivePressureLanes(
  source: ReportSource,
  lang: Language = "zh",
): ReturnType<typeof derivePressureLanesUncached> {
  return sourceMemo(source, langMemoKey("derivePressureLanes", lang), () =>
    derivePressureLanesUncached(source, lang),
  );
}
