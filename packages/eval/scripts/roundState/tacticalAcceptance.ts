import type {
  CandidateEvent,
  RawFinding,
} from "@gladlog/analysis/src/analysis/types";

import type {
  checkRetainedPlan,
  PlanEvidence,
} from "../../src/quality/structuredTactics";
import { applyDraft } from "../../src/quality/tacticalWindows";
import {
  type observationCards,
  reviewObservations,
} from "./tacticalObservations";

type Records = ReturnType<typeof observationCards>;

// Send restrictions tied to the named receipt, not every nearby start. Full
// observations stay local for post-generation verification.
export function selectedEvidence(c: Records) {
  return c.kicks.map((k) => ({
    event: k.event,
    ownerSpell: k.interrupted,
    enemyKick: k.enemyInterrupt,
    ...(k.separationAtStartYd != null
      ? { startOnly: k.separationAtStartYd }
      : {}),
    ...(k.landedFromYd != null ? { impact: k.landedFromYd } : {}),
    ...(k.setup
      ? {
          beforeOwnerStart: k.setup.allies.flatMap((a) => {
            const limits = [
              ...(a.blocking.length ? ["controlled"] : []),
              ...(a.schoolLocked ? ["school lock"] : []),
              ...(a.state === "dead" ? ["dead"] : []),
              ...(a.cooldown === "modeled-cooldown" ? ["cooldown"] : []),
            ];
            return limits.length
              ? [{ ally: a.ally, skill: a.skill, limits }]
              : [];
          }),
        }
      : {}),
  }));
}
export function withSelectedEvidence(prompt: string, c: Records) {
  if (!c.casts.length && !c.kicks.length) return prompt;
  const index = prompt.lastIndexOf(
    "Before writing each finding, check whether",
  );
  if (
    index < 0 ||
    !prompt.includes("Timing evidence (private") ||
    prompt.includes("Start evidence (private") ||
    prompt.includes("Evidence limits (private")
  )
    throw Error("Expected decision prompt");
  return (
    prompt.slice(0, index) +
    [
      "Evidence limits (private). Keep concrete advice and citations. Only the menu supplies placeholders. Never infer a visible target from a later hit. Respond to a dangerous cast, without needing its destination or assuming another attempt.",
      ...(c.kicks.length
        ? [
            "For kick-eaten, use {{sourceDistYd}} only with explicit words 'at cast start' in a separate sentence. Do not give a distance for impact unless the event has kickLandedFromYd. A no or unknown outrange assessment does not prove movement impossible. Distinguish your spell's reach from the enemy kick's range. Equal is not farther.",
            "Listed teammate limits are snapshots just before your cast, not for the entire window. Missing limits do not imply readiness. Never count on a teammate being able to interrupt an instant ability. Suggest conditional calls with a fallback.",
            JSON.stringify(selectedEvidence(c)),
          ]
        : []),
      prompt.slice(index),
    ].join("\n")
  );
}

type Plan = ReturnType<typeof checkRetainedPlan>;
type RedirectContext = {
  evidence: PlanEvidence;
  owner: string;
  candidates: readonly Pick<CandidateEvent, "id" | "type" | "t" | "facts">[];
};

// A wall appearing and the owner committing burst are different decisions.
// Keep both probes. Neither proves the alternate target was reachable.
function redirectProbe(result: Plan | undefined, context?: RedirectContext) {
  if (!context || result?.status !== "bound" || result.cue.state !== "located")
    return;
  const { plan: p, cue } = result;
  if (
    p.kind !== "cast" ||
    p.mode === "credit" ||
    p.target === null ||
    p.timing !== "after" ||
    !p.cue
  )
    return;
  const { evidence: c, owner, candidates } = context;
  const target = c.roster.get(p.target);
  const original = c.roster.get(p.cue.source);
  if (
    c.roster.get(p.actor) !== owner ||
    !target ||
    !original ||
    target === original ||
    c.actors.has(target) ||
    c.actors.has(original)
  )
    return;
  const matches = candidates.filter((e) => e.id === p.eventId);
  const e = matches[0];
  if (
    matches.length !== 1 ||
    e.type !== "burst-into-mitigation" ||
    e.facts.mitSpell !== p.cue.spell ||
    e.facts.spell !== p.action
  )
    return;
  const at = Math.round(e.t * 1000);
  if (at <= cue.at + 1 || at > c.durationMs) return;
  const receipts = c.actions.filter(
    (a) =>
      a.at === at &&
      a.src === owner &&
      a.kind === "SPELL_CAST_SUCCESS" &&
      a.name === p.action,
  );
  if (receipts.length !== 1 || receipts[0].dst !== original || !receipts[0].id)
    return;
  const ms = at - 1;
  const reading = c.inspect(owner, target, p.action, ms);
  if (
    !reading ||
    typeof reading !== "object" ||
    !("id" in reading) ||
    reading.id !== receipts[0].id
  )
    return;
  return {
    ms,
    successLine: receipts[0].line,
    cueToSuccessMs: at - cue.at,
    reading,
  };
}

function planLimits(result: Plan | undefined) {
  if (
    !result ||
    result.status !== "bound" ||
    result.plan.mode === "credit" ||
    result.plan.kind !== "cast"
  )
    return [];
  if (result.cue.state !== "located") return ["cue-" + result.cue.state];
  if (
    !("boundary" in result) ||
    !result.boundary ||
    typeof result.boundary !== "object" ||
    !("reading" in result.boundary)
  )
    return ["no-action-sample"];
  const r = result.boundary.reading;
  if (!r || typeof r !== "object" || !("state" in r)) return ["unknown-action"];
  if (r.state === "observed") return [];
  const reasons: string[] = [];
  if (r.state === "restricted" || r.state === "dead")
    reasons.push("actor-" + r.state);
  if ("locked" in r && r.locked) reasons.push("school-lock");
  if ("forbidden" in r && r.forbidden) reasons.push("target-restriction");
  if ("cooldown" in r && r.cooldown !== "ready")
    reasons.push("cooldown-" + String(r.cooldown));
  if (!reasons.length) reasons.push("action-unverified");
  return reasons;
}

const key = (r: RawFinding) =>
  JSON.stringify([r.eventIds, r.title, r.category, r.severity]);

// Never derive a timestamp from a literal yard number. Only an original,
// single-event sourceDistYd token establishes which measurement was used.
function repairDistance(row: RawFinding, k: Records["kicks"][number]) {
  const text = row.explanation;
  if (
    !k.separationAtStartYd ||
    !/^\d+(?:\.\d+)?$/.test(k.separationAtStartYd) ||
    text.split("{{sourceDistYd}}").length !== 2
  )
    return;
  const sentence = text.split(/[.!?]\s+/)[0];
  if (
    !/^At \{\{t\}\}s,? /i.test(sentence) ||
    !(/\{\{kick\}\}/.test(sentence) || sentence.includes(k.enemyInterrupt)) ||
    !(
      /\{\{interrupted\}\}/.test(sentence) || sentence.includes(k.interrupted)
    ) ||
    !/\b(kicked|interrupted|used)\b/i.test(sentence) ||
    /\b(not|never|if|would|could|might have|started|start|began|beginning|opened|earlier|initially|when|before|after|instead|without|another|second|later)\b|n't/i.test(
      sentence,
    )
  )
    return;
  const at = sentence.match(
    / from ((?:about |roughly )?\{\{sourceDistYd\}\} (?:yards?|yds?))(?: away)?(?=[,.! ]|$)/i,
  );
  if (!at || at.index === undefined) return;
  const prefix = sentence.slice(0, at.index);
  if (
    !/\b(kicked|interrupted|used)\b/.test(prefix) ||
    ![k.enemyInterrupt, "{{kick}}", k.interrupted, "{{interrupted}}"].some(
      (name) => prefix.endsWith(name),
    )
  )
    return;
  return (
    text.slice(0, at.index) +
    " (separation at cast start was " +
    at[1] +
    ")" +
    text.slice(at.index + at[0].length)
  );
}

function claimsLonger(
  sentence: string,
  kick: string,
  own: string,
  allowShort: boolean,
) {
  const words = own.split(" ");
  const names = [own];
  if (allowShort && words.length > 1)
    names.push("the " + words[words.length - 1]);
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]/g, " ");
  const text = " " + normalize(sentence) + " ";
  return names.some((name) =>
    text.includes(
      " " + normalize(kick) + " outranges " + normalize(name) + " ",
    ),
  );
}

export function acceptTactics(
  records: Records,
  raw: RawFinding[],
  audit: (rows: RawFinding[]) => RawFinding[],
  plans: readonly Plan[] = [],
  originalRows?: ReadonlySet<RawFinding>,
  context?: RedirectContext,
  onDrafts?: (rows: RawFinding[]) => void,
) {
  const output = raw.map(
    ({ eventIds, title, explanation, severity, category }) => ({
      eventIds,
      title,
      explanation,
      severity,
      category,
    }),
  );
  const initial = audit(output);
  const assess = (rows: RawFinding[]) => {
    const flags = reviewObservations(rows, records);
    return rows.map((f, i) => {
      const reasons = [
        ...(flags.find((v) => v.findingIndex === i)?.reasons ?? []),
      ];
      const linked = records.kicks.filter((k) => f.eventIds.includes(k.event));
      for (const k of linked) {
        const sentences = f.explanation.split(/[.!?]\s+/);
        if (
          k.enemyNominalYd &&
          sentences.some((s) =>
            s
              .toLowerCase()
              .includes(k.enemyInterrupt.toLowerCase() + " has no range"),
          )
        )
          reasons.push("interrupt-has-range");
        if (
          k.enemyNominalYd &&
          k.ownReachYd &&
          Number(k.enemyNominalYd) <= Number(k.ownReachYd) &&
          sentences.some((s) =>
            claimsLonger(
              s,
              k.enemyInterrupt,
              k.interrupted,
              linked.length === 1 && f.explanation.includes(k.interrupted),
            ),
          )
        )
          reasons.push("check-range-comparison");
      }
      return [...new Set(reasons)];
    });
  };
  const before = assess(initial);
  const reports = initial.map((row, i) => {
    const checks = before[i];
    const redirect = redirectProbe(plans[i], context);
    const detail = {
      ...(redirect ? { beforeRedirect: redirect } : {}),
      findingIndex: i,
      checks,
      planLimits: planLimits(plans[i]),
    };
    if (!checks.includes("distance-time")) return { ...detail, edit: "none" };
    const hold = { ...detail, edit: "review" };
    if (
      row.eventIds.length !== 1 ||
      initial.filter((r) => key(r) === key(row)).length !== 1
    )
      return hold;
    const candidates = output.filter((f) => key(f) === key(row));
    const matches = records.kicks.filter((k) => k.event === row.eventIds[0]);
    if (candidates.length !== 1 || matches.length !== 1) return hold;
    const f = candidates[0],
      index = output.indexOf(f);
    if (originalRows && !originalRows.has(raw[index])) return hold;
    const rewrite = repairDistance(f, matches[0]);
    if (!rewrite) return hold;
    const next = output.slice();
    const edit = applyDraft(next, index, f.explanation, rewrite, audit);
    if (edit !== "draft") return { ...detail, edit };
    const residual = assess(audit(next))[i];
    if (
      residual.includes("distance-time") ||
      residual.some((reason) => !checks.includes(reason))
    )
      return { ...detail, edit: "recheck-rejected" };
    output[index] = next[index];
    return { ...detail, edit: "corrected" };
  });
  const findings = audit(output);
  onDrafts?.(output);
  return { reports, findings, remaining: assess(findings) };
}
