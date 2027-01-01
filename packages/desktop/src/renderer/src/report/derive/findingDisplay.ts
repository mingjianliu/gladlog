import type {
  CandidateEvent,
  Finding,
  FindingCategory,
} from "@gladlog/analysis";

import {
  type Language,
  type MessageKey,
  translate,
} from "../../../../shared/i18n";
import {
  OTHER_CATEGORY,
  pageCategory,
  pageSeverity,
} from "../../../../shared/pageFinding";

/**
 * Render labels for findings/candidates (P0-2):
 * - severity is a closed enum, mapped to the UI language through the
 *   dictionary (`report.severity.*`), and so is category (`report.category.*`);
 *   main hands the page known words only (shared/pageFinding.ts).
 * - the evidence chip's short label is derived the same way as the deep-dive
 *   pack chips: spell name first, otherwise the event type.
 */

const SEVERITY_KEY: Record<Finding["severity"], MessageKey> = {
  high: "report.severity.high",
  med: "report.severity.med",
  low: "report.severity.low",
};

export const severityLabel = (
  sev: Finding["severity"],
  lang: Language,
): string => {
  return translate(lang, SEVERITY_KEY[pageSeverity(sev)]);
};

/** category slug (single-sourced from the analysis enum) → display label.
 * Aliases are normalized first; a word that is still unknown is never shown
 * (nobody checked it), it reads "other". */
const CATEGORY_KEY: Record<
  FindingCategory | typeof OTHER_CATEGORY,
  MessageKey
> = {
  survival: "report.category.survival",
  cooldowns: "report.category.cooldowns",
  positioning: "report.category.positioning",
  "target-selection": "report.category.target-selection",
  cc: "report.category.cc",
  interrupts: "report.category.interrupts",
  dispels: "report.category.dispels",
  offense: "report.category.offense",
  [OTHER_CATEGORY]: "report.category.other",
};

export function categoryLabel(cat: string, lang: Language): string {
  const slug = pageCategory(cat) as keyof typeof CATEGORY_KEY;
  return translate(lang, CATEGORY_KEY[slug]);
}

/** The full set of candidateFindings.ts types (UI fallback text; a new type
 * without a mapping falls back to the raw value). */
const TYPE_LABEL_KEY: Record<string, MessageKey> = {
  death: "report.findingType.death",
  "death-setup": "report.findingType.death-setup",
  "cd-waste": "report.findingType.cd-waste",
  "missed-cleanse": "report.findingType.missed-cleanse",
  "missed-purge": "report.findingType.missed-purge",
  "kick-eaten": "report.findingType.kick-eaten",
  "burst-into-mitigation": "report.findingType.burst-into-mitigation",
  "external-unused": "report.findingType.external-unused",
  // Signal-expansion batch 1 (2026-08-06, BACKLOG #18 second batch).
  "healing-gap": "report.findingType.healing-gap",
  "position-mistake": "report.findingType.position-mistake",
  "cc-held": "report.findingType.cc-held",
  // DEFENSIVE-001 (2026-08-07, BACKLOG #18 second batch).
  "cc-avoidable": "report.findingType.cc-avoidable",
  // DEFENSIVE-003 (2026-08-11).
  "slow-defensive-response": "report.findingType.slow-defensive-response",
  // Task 5 (spec 2026-08-29, healer-only crisis threshold).
  "crisis-no-response": "report.findingType.crisis-no-response",
  // GH #95 (2026-09-17).
  "teammate-crisis-idle": "report.findingType.teammate-crisis-idle",
  "teammate-crisis-triage": "report.findingType.teammate-crisis-triage",
  // GH #80 (2026-09-12).
  "backlash-dispel": "report.findingType.backlash-dispel",
  "backlash-dispel-window": "report.findingType.backlash-dispel-window",
  // GH #78 (2026-09-12).
  "kick-priority-missed": "report.findingType.kick-priority-missed",
  "kick-priority-team": "report.findingType.kick-priority-team",
};

const MAX_LABEL = 12;

/** Evidence chip short label: spell name first (in the log's language),
 * falling back to the type label when there is no spell; truncated when too
 * long (the chip's title carries the full text). */
export function candidateShortLabel(
  c: CandidateEvent,
  lang: Language = "zh",
): string {
  // Candidates from test stubs / legacy data may lack a type — fall back to an
  // empty string rather than letting the whole card throw on mount
  const typeKey = TYPE_LABEL_KEY[c.type] as MessageKey | undefined;
  const base =
    c.spell || (typeKey ? translate(lang, typeKey) : "") || c.type || "";
  return base.length > MAX_LABEL ? `${base.slice(0, MAX_LABEL)}…` : base;
}
