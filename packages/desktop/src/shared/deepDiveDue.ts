import type { Finding } from "@gladlog/analysis";

/** Whether a stored analysis is still owed its deep dive: what the page starts
 * by itself on opening (StructuredAnalysisPanel), and the batch before that.
 * Main asks the stored one again before it starts (`deepen`). */
export const deepDiveDue = (r: {
  findings: Finding[];
  hadNarration: boolean;
  deepened?: boolean;
}): boolean => r.hadNarration && !r.deepened && r.findings.length > 0;
