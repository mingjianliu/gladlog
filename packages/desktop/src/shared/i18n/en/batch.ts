import type { MessageParams } from "../index";

// English dictionary for the `batch.*` namespace. Must mirror zh/batch.ts
// key-for-key (enforced by `satisfies Messages` in en/index.ts).
const matches = (n: unknown): string =>
  Number(n) === 1 ? "1 match" : `${n} matches`;

export const enBatch = {
  "batch.title": "Batch AI analysis",
  "batch.titleHint":
    "By default takes the N newest matches; check rows in the list below to analyze only those (checking a shuffle selects all 6 rounds). Up to three run in parallel, with the same output as analyzing each match by hand (deep dive and cohort comparison included). Usually 3 AI calls per match (analysis, deep dive, comparison); for a shuffle, 3 per round.",
  "batch.empty.selected": "All checked matches are already analyzed",
  "batch.empty.recent": "No unanalyzed matches",
  "batch.running": "Analyzing {done}/{total}",
  "batch.cancel": "Cancel",
  "batch.cancelledPrefix": "Cancelled: ",
  "batch.finishedPrefix": "Batch done: ",
  "batch.summary": "{ok} succeeded · {skipped} skipped · {failed} failed",
  "batch.summaryCompare": (p: MessageParams) =>
    ` · comparison unfinished in ${matches(p.n)}`,
  "batch.dismissAria": "Dismiss summary",
  "batch.noData": (p: MessageParams) =>
    Number(p.n) === 1
      ? "Spell and talent data didn't load, so the match was not analyzed."
      : `Spell and talent data didn't load, so none of these ${p.n} matches were analyzed.`,
  "batch.selected": (p: MessageParams) => `${matches(p.n)} checked`,
  "batch.clearSelection": "Clear selection",
  "batch.recentBefore": "Latest",
  "batch.recentAfter": "matches",
  "batch.skip": "Skip analyzed",
  "batch.skipHint":
    'Checked (default): matches that already have a cached analysis are not analyzed again; shuffle rounds that were analyzed but miss the deep dive or the comparison get it. A skipped 2v2 or 3v3 that misses one gets it when you open its AI analysis, usually 1 AI call each. Unchecked: re-analyze and overwrite the old result (same as "Re-analyze" on a match\'s panel). The batch waits for a match you are analyzing yourself.',
  "batch.startSelected": (p: MessageParams) =>
    `Analyze ${p.n} checked ${Number(p.n) === 1 ? "match" : "matches"}`,
  "batch.start": "Start",
};
