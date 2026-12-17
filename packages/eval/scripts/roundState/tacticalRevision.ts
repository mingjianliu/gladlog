import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { REACTION_WINDOW_S } from "@gladlog/analysis/src/utils/cooldowns";

import type {
  checkRetainedPlan,
  PlanEvidence,
} from "../../src/quality/structuredTactics";
import { applyDraft } from "../../src/quality/tacticalWindows";
import { reviewClaims } from "./tacticalClaims";
import type { Recipients } from "./tacticalRecipients";

type Plan = ReturnType<typeof checkRetainedPlan>;
type Cards = Parameters<typeof reviewClaims>[1];

// Only sample the stated side of the cue. No sample establishes continuous
// availability, resources, GCD, LoS or whether a reaction was reasonable.
export function feasibility(result: Plan, c: PlanEvidence) {
  if (result.status !== "bound") return { state: result.status };
  const p = result.plan;
  if (p.kind !== "cast" || p.mode === "credit")
    return { state: "not-proposed-cast" };
  if (p.target === null) return { state: "unknown-target" };
  if (result.cue.state !== "located")
    return { state: "cue-" + result.cue.state };
  const actor = c.roster.get(p.actor)!,
    target = c.roster.get(p.target)!;
  const t = result.cue.at;
  if (t < 0 || t > c.durationMs) return { state: "outside-round" };
  const from =
    p.timing === "before"
      ? Math.max(0, t - REACTION_WINDOW_S * 1000)
      : p.timing === "after"
        ? t + 1
        : t;
  const to =
    p.timing === "before"
      ? t - 1
      : p.timing === "after"
        ? Math.min(c.durationMs, t + REACTION_WINDOW_S * 1000)
        : t;
  if (from > to || from < 0 || to > c.durationMs)
    return { state: "outside-round" };
  const times = new Set([from, to]);
  for (const a of c.actions) {
    if (
      a.at < from - 1 ||
      a.at > to ||
      ![actor, target].some((id) => a.src === id || a.dst === id)
    )
      continue;
    for (const ms of [a.at, a.at + 1])
      if (ms >= from && ms <= to) times.add(ms);
  }
  const samples = [...times]
    .sort((a, b) => a - b)
    .map((ms) => {
      const reading = c.inspect(actor, target, p.action, ms);
      const r = reading as
        | {
            state?: string;
            locked?: boolean;
            forbidden?: boolean;
            control?: string[];
            cooldown?: string;
            distanceYd?: number;
            limitYd?: number;
          }
        | undefined;
      const limits: string[] = [];
      if (r?.state === "observed")
        return { ms, reading, limits, observed: true };
      if (!r?.state || ["unknown-spell", "ambiguous-spell"].includes(r.state))
        limits.push(r?.state ?? "unknown-action");
      if (r?.state === "dead" || r?.state === "restricted")
        limits.push(r.state);
      if (r?.control?.length) limits.push("control");
      if (r?.locked) limits.push("school-lock");
      if (r?.forbidden) limits.push("target-restriction");
      if (!["ready", "ready-modeled"].includes(r?.cooldown ?? ""))
        limits.push("cooldown-" + (r?.cooldown ?? "unknown"));
      if (actor !== target) {
        if (typeof r?.distanceYd !== "number" || typeof r.limitYd !== "number")
          limits.push("range-unknown");
        else if (r.distanceYd > r.limitYd) limits.push("outside-modeled-range");
      }
      return { ms, reading, limits, observed: false };
    });
  return {
    state: samples.some((s) => s.observed)
      ? "observed-in-sample"
      : "unverified",
    actionNamedInQuote: p.quote.toLowerCase().includes(p.action.toLowerCase()),
    from,
    to,
    samples,
  };
}

const key = (f: RawFinding) =>
  JSON.stringify([f.title, f.eventIds, f.category, f.severity]);
function reasons(f: RawFinding, cards: Cards, starts: Recipients) {
  const flags = reviewClaims([f], cards).held[0]?.reasons ?? [];
  for (const s of starts) {
    if (!s.spell || !f.eventIds.includes(s.event)) continue;
    const spell = String(s.spell).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // A role is not a roster ID. Even a known opening ID needs separate
    // verification before treating a prose role as the recorded recipient.
    const pattern = new RegExp(
      "\\byou (?:started|began|were casting|started casting|began casting) " +
        spell +
        " (?:on|at) (?:their|the enemy|the|your) (?:healer|dps|teammate)\\b",
      "i",
    );
    if (pattern.test(f.title + "\n" + f.explanation))
      flags.push(
        s.target === null ? "unknown-start-target" : "check-target-role",
      );
  }
  return [...new Set(flags)];
}

export function reviewRevision(
  raw: RawFinding[],
  audit: (rows: RawFinding[]) => RawFinding[],
  plans: readonly Plan[],
  c: PlanEvidence,
  cards: Cards,
  starts: Recipients,
) {
  const output = raw.slice();
  const initial = audit(output);
  const reports = initial.map((row, i) => {
    const flags = reasons(row, cards, starts);
    const plan = plans[i];
    const detail = {
      findingIndex: i,
      flags,
      feasibility: feasibility(plan, c),
    };
    const hold = { ...detail, edit: "review" };
    if (!flags.length) return { ...detail, edit: "none" };
    if (
      plan.status !== "bound" ||
      flags.length !== 1 ||
      flags[0] !== "movement-verdict"
    )
      return hold;
    const matches = output.filter((f) => key(f) === key(row));
    if (matches.length !== 1) return hold;
    const f = matches[0],
      index = output.indexOf(f);
    const split = (text: string) => text.split(/(?<=[.!?])\s+/);
    const parts = split(f.explanation);
    const bad = parts.filter(
      (explanation) =>
        reasons({ ...f, title: "", explanation }, cards, starts).length,
    );
    if (bad.length !== 1 || !bad[0].endsWith(".") || bad[0].includes(";"))
      return hold;
    // Never excise a prerequisite, an additional instruction or a
    // sentence that the remaining recommendation explicitly depends on.
    if (
      /\b(if|unless|when|while|before|after|until|provided|only|instead of|then|but|and|or)\b/i.test(
        bad[0],
      ) ||
      /^(?:so|therefore|otherwise|instead|because of that|that means|for that reason)\b/i.test(
        parts[parts.indexOf(bad[0]) + 1] ?? "",
      )
    )
      return hold;
    const remove = (s: string) =>
      split(s)
        .filter((x) => x !== bad[0])
        .join(" ");
    const rewrite = remove(f.explanation);
    if (
      !rewrite.includes(plan.plan.quote) ||
      split(row.explanation).filter((x) => x === bad[0]).length !== 1
    )
      return hold;
    const next = output.slice();
    if (applyDraft(next, index, f.explanation, rewrite, audit) !== "draft")
      return hold;
    const revised = audit(next)[i];
    if (
      revised.explanation !== remove(row.explanation) ||
      reasons(revised, cards, starts).length
    )
      return hold;
    output[index] = next[index];
    return { ...detail, edit: "removed-sentence" };
  });
  const findings = audit(output);
  const held = reports.filter((r) => r.edit === "review");
  return {
    reports,
    findings,
    held,
    retained: findings.filter((_, i) => reports[i].edit !== "review"),
  };
}
