/** Language-independent key for flagging a finding: category|sorted(eventIds),
 * or the one main sent along where the shown category is not the stored one
 * (pageFinding.ts). Shared by main (aggregation) and renderer (the flag
 * buttons) — a single-source predicate. */
export const findingKey = (f: {
  category: string;
  eventIds?: string[];
  flagKey?: string;
}): string =>
  f.flagKey ?? `${f.category}|${[...(f.eventIds ?? [])].sort().join(",")}`;
