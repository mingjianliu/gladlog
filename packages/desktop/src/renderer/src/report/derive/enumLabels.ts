/**
 * Analysis enums the report splices into a line, through dictionary keys
 * (pipeline T382 — T355 section C, user ruling 2026-11-29): the DR level
 * (analysis `DR_LEVEL_LABEL`), the healer-exposure label (`exposureLabel`)
 * and a dispel's priority; and (T390, user ruling 2026-11-30) an enemy
 * burst's danger level (analysis `dangerLabel`). zh says 递减 50% / 危急 / 关键 in place of the
 * English enum; en keeps analysis's own wording byte for byte (pinned by
 * enumLabels.test.ts against `DR_LEVEL_LABEL`). The enum values themselves
 * stay as they are wherever code keys on them (the exposure CSS class, the
 * prompt).
 */
import type { IDRInfo } from "@gladlog/analysis";

import {
  type Language,
  type MessageKey,
  translate,
} from "../../../../shared/i18n";

export type DrLevel = IDRInfo["level"];
export type ExposureLevel = "Critical" | "Exposed" | "Pressured";
export type DispelPriorityShown = "Critical" | "High";
export type BurstDangerLevel = "Low" | "Moderate" | "High" | "Critical";

export const DR_LEVEL_KEY: Record<DrLevel, MessageKey> = {
  Full: "report.dr.level.full",
  "50%": "report.dr.level.half",
  "25%": "report.dr.level.quarter",
  Immune: "report.dr.level.immune",
};

const EXPOSURE_KEY: Record<ExposureLevel, MessageKey> = {
  Critical: "report.pressure.exposure.critical",
  Exposed: "report.pressure.exposure.exposed",
  Pressured: "report.pressure.exposure.pressured",
};

const DISPEL_PRIORITY_KEY: Record<DispelPriorityShown, MessageKey> = {
  Critical: "report.dispel.priority.critical",
  High: "report.dispel.priority.high",
};

const BURST_DANGER_KEY: Record<BurstDangerLevel, MessageKey> = {
  Critical: "report.keyMoment.dangerLevel.critical",
  High: "report.keyMoment.dangerLevel.high",
  Moderate: "report.keyMoment.dangerLevel.moderate",
  Low: "report.keyMoment.dangerLevel.low",
};

/** The DR level as a word (the CC chain panel's DR column). */
export const drLevelLabel = (lang: Language, level: DrLevel): string =>
  translate(lang, DR_LEVEL_KEY[level]);

/** The DR chip on a CC moment: en `DR:50% DR`, zh `递减 50%`. */
export const drChip = (lang: Language, level: DrLevel): string =>
  translate(lang, "report.dr.chip", { level: drLevelLabel(lang, level) });

export const exposureLevelLabel = (
  lang: Language,
  level: ExposureLevel,
): string => translate(lang, EXPOSURE_KEY[level]);

export const dispelPriorityLabel = (
  lang: Language,
  priority: DispelPriorityShown,
): string => translate(lang, DISPEL_PRIORITY_KEY[priority]);

/** An enemy burst's danger level (a STAYED_IN moment's `· {label}爆发`): zh
 * 危急 / 高危 / 中等 / 低危, en the enum itself. A label the table does not
 * know prints as it is. */
export const burstDangerLabel = (lang: Language, level: string): string => {
  // own keys only: `constructor` is no level (codex T390-1 #3)
  return Object.hasOwn(BURST_DANGER_KEY, level)
    ? translate(lang, BURST_DANGER_KEY[level as BurstDangerLevel])
    : level;
};
