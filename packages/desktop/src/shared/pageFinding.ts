import {
  FINDING_CATEGORIES,
  normalizeFindingCategory,
} from "@gladlog/analysis/src/analysis/findingCategories";
import type { Finding } from "@gladlog/analysis/src/analysis/types";

import { findingKey } from "./findingKey";

/**
 * What the page gets of a finding. The audit checks title, explanation and the
 * cited ids; it keeps a category or severity it does not know as the model
 * wrote it, so either could carry a sentence nobody checked. Main maps both on
 * the way out; files keep the stored text.
 */

/** Any category outside FINDING_CATEGORIES. Only main's projection makes it:
 * different unknown categories share it, so it does not say two findings are
 * the same kind. */
export const OTHER_CATEGORY = "other";

export function pageCategory(category: unknown): string {
  const slug =
    typeof category === "string" ? normalizeFindingCategory(category) : "";
  return (FINDING_CATEGORIES as readonly string[]).includes(slug)
    ? slug
    : OTHER_CATEGORY;
}

const STORED_MARK = /^~[0-9a-f]{14}$/;

/**
 * The category part of a finding's follow-up flag key. Two stored categories
 * can be shown as one (every unknown one is "other", an old alias is its
 * slug), and each keeps its own flag. So where the page's category is not the
 * stored one, the key carries a mark of the stored text instead: cyrb53, not
 * the text, which nobody checked.
 */
function flagCategory(category: string): string {
  if (pageCategory(category) === category || STORED_MARK.test(category))
    return category;
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < category.length; i++) {
    const c = category.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & b) + (a >>> 0);
  return `~${n.toString(16).padStart(14, "0")}`;
}

/** A finding as the page gets it. */
export type PageFinding = Finding & {
  /** Its flag key, where `category` does not give it (findingKey). */
  flagKey?: string;
};

/** The audit keeps a finding whose severity it does not know and sorts it
 * last, so the page shows it at the lowest level. */
export function pageSeverity(severity: unknown): Finding["severity"] {
  return severity === "high" || severity === "med" ? severity : "low";
}

/** The entries of a stored list that are findings. A file is read as it is:
 * damaged, or written before a reply's fields were checked. */
export function usableFindings(findings: unknown): Finding[] {
  return (Array.isArray(findings) ? findings : []).filter(
    (f) => typeof f?.title === "string",
  );
}

/** Stored findings as the page gets them, one per `usableFindings` entry.
 * Fields are listed one by one; `dives` = the deep dives passed their audit
 * (one in an older file may come from the reply itself, and looks the same). */
export function pageFindings(findings: unknown, dives = false): PageFinding[] {
  return usableFindings(findings).map((f) => {
    const category = pageCategory(f.category);
    const eventIds = (Array.isArray(f.eventIds) ? f.eventIds : []).filter(
      (id) => typeof id === "string",
    );
    const own = flagCategory(String(f.category));
    return {
      eventIds,
      severity: pageSeverity(f.severity),
      category,
      title: f.title,
      explanation: typeof f.explanation === "string" ? f.explanation : "",
      ...(own === category
        ? {}
        : { flagKey: findingKey({ category: own, eventIds }) }),
      ...(dives && f.deepDive ? { deepDive: f.deepDive } : {}),
    };
  });
}

/** A stored flag key (category|event ids; the category as the finding was
 * stored, or already its mark) as the page's own copy of the finding has it. */
export function pageFlagKey(key: string): string {
  const cut = key.lastIndexOf("|"); // event ids hold no "|", a category may
  return `${flagCategory(key.slice(0, Math.max(cut, 0)))}${key.slice(cut)}`;
}

export function pageFlags(
  stored: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(stored).map(([k, flag]) => [pageFlagKey(k), flag]),
  );
}
