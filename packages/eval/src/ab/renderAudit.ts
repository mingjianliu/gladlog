import type {
  AuditResult,
  CandidateEvent,
} from "@gladlog/analysis/src/analysis/types";

// The product already interpolated titles and explanations in auditFindings.
// A fact's literal text must never become a second round of instructions.
export function renderAudit(
  audit: AuditResult,
  byId: Map<string, CandidateEvent>,
) {
  return audit.findings.map((f, i) => {
    const when = f.eventIds
      .map((id) => byId.get(id)?.facts.t)
      .filter(Boolean)
      .map((t) => `${t}s`)
      .join(", ");
    // A cited event can sit inside a chain. Its timestamp does not date
    // the action in the title (e.g. control began before a follow-up CC).
    const reference = when ? `\n   [Cited event times — ${when}]` : "";
    return `${i + 1}. [${f.severity}] ${f.title}\n   ${f.explanation}${reference}`;
  });
}
