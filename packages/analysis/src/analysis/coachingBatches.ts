import type { BurstSource, CandidateEvent } from "./types";

export const EVENT_LEGEND = "Event legend:";

export const normalizeBurst = (text: string) => text.replace(/,\u00a0/g, ", ");

/** Check source identity and list completeness before either consumer
 * assigns ownership. Each caller decides how to handle missing evidence. */
export function matchesBurst(
  label: string,
  sources: readonly BurstSource[] | undefined,
): sources is readonly BurstSource[] {
  return !!sources?.length &&
    sources.every((s) => /^\d+$/.test(s.spellId) && !/[\r\n]/.test(s.spell)) &&
    normalizeBurst([...new Set(sources.map((s) => s.spell))].join(" + ")) ===
      normalizeBurst(label);
}

export function friendlyBurstLabels(e: CandidateEvent) {
  const src = e.ourBurstSources;
  if (
    !e.facts.ourBurst ||
    !matchesBurst(e.facts.ourBurst, src) ||
    src.some((s) => !["self", "teammate", "unknown"].includes(s.source))
  )
    return undefined;
  const labels = new Set(src.map((s) => s.spell + " [" + s.source + "]"));
  return [...labels].join(" + ");
}
