import { isDeepStrictEqual } from "node:util";

import { auditFindings, parseModelJsonArray } from "@gladlog/analysis";
import { decisionSignals } from "@gladlog/analysis/src/analysis/decisionEvidence";
import {
  DECISION_PREFIX,
  decisionReview,
} from "@gladlog/analysis/src/analysis/decisionNotes";
import { citableEvents } from "@gladlog/analysis/src/analysis/findingsCount";
import type {
  CandidateEvent,
  RawFinding,
} from "@gladlog/analysis/src/analysis/types";

import { checkCoachFacts } from "../quality/coachFactConsistency";
import {
  checkFactsBlockIntegrity,
  checkFindingsCountFollowsMenu,
} from "../quality/promptQualityCheck";
import { digest } from "./coachingBatch";
import type { DecisionArchive } from "./decisionArchive";
import { readMenu } from "./menuOf";
import { renderAudit } from "./renderAudit";

const facts = ["supported", "contradicted", "insufficient"] as const;
const tactics = [
  "feasible",
  "conditional",
  "infeasible",
  "insufficient",
  "none",
] as const;
const uses = [
  "correct",
  "misused",
  "omitted",
  "not-applicable",
  "insufficient",
] as const;

interface Verdict {
  index: number;
  fact: (typeof facts)[number];
  tactic: (typeof tactics)[number];
  use: (typeof uses)[number];
  witness: string;
}

interface Capture {
  key: string;
  prompt: string;
  promptHash: string;
  decisionArchive?: DecisionArchive;
  matchId?: string;
  reply?: {
    promptHash: string;
    raw: string;
    rendered: string;
    review?: { outputHash: string; items: Verdict[] };
  };
  usage?: { inputTokens: number; outputTokens: number; costUsd?: number };
}

// Probe one citation at a time so the production diversity cap cannot hide
// a broken binding. Never count these templates as model answers.
function exercise(rows: CandidateEvent[], failures: string[]) {
  const events = citableEvents(rows);
  let exercised = 0,
    rejected = 0,
    fields = 0;
  const probe = (id: string, explanation: string): RawFinding => ({
    eventIds: [id],
    category: "cooldowns",
    severity: "low",
    title: "Review",
    explanation,
  });
  function refuse(f: RawFinding, layer: string) {
    const a = auditFindings([f], rows);
    if (
      !a.findings.length &&
      a.dropped.length === 1 &&
      a.dropped[0].reason.startsWith(layer + ":")
    )
      rejected++;
    else failures.push("unexpected decision: " + layer + " " + f.eventIds[0]);
  }
  let absent = "__absent";
  while (events.has(absent)) absent += "_";
  refuse(probe(absent, "Review"), "grounding");
  for (const [id, event] of events) {
    const keys = Object.keys(event.facts);
    fields += keys.length;
    const template = keys.map((k) => "{{" + k + "}}").join(" | ") || "Review";
    const expected = keys.length
      ? Object.values(event.facts).join(" | ")
      : "Review";
    const a = auditFindings([probe(id, template)], rows);
    const f = a.findings[0];
    if (
      a.findings.length === 1 &&
      f.eventIds[0] === id &&
      f.explanation === expected &&
      renderAudit(a, events)[0].includes(expected)
    )
      exercised++;
    else
      failures.push(
        "binding: " + id + " " + (a.dropped[0]?.reason ?? "value mismatch"),
      );
    refuse(probe(id, "HP 123%"), "numeric");
    let unknown = "__missing";
    while (Object.hasOwn(event.facts, unknown)) unknown += "_";
    refuse(probe(id, "{{" + unknown + "}}"), "numeric");
  }
  return { exercised, fields, rejected };
}

function archived(
  { matchId, promptHash }: Capture,
  reply: NonNullable<Capture["reply"]>,
  rows: CandidateEvent[],
  failures: string[],
) {
  const { raw, rendered } = reply;
  if (
    reply.promptHash !== promptHash ||
    typeof raw !== "string" ||
    typeof matchId !== "string" ||
    !/^\S+$/.test(matchId) ||
    typeof rendered !== "string" ||
    !raw.startsWith("MATCHID: " + matchId + "\n")
  )
    throw new Error("Invalid answer identity");
  const parsed = parseModelJsonArray(raw.slice(raw.indexOf("\n") + 1)) as
    RawFinding[] | null;
  if (
    !Array.isArray(parsed) ||
    parsed.some((x) => !x || typeof x !== "object" || Array.isArray(x))
  )
    throw new Error("Invalid answer JSON");
  const a = auditFindings(parsed, rows);
  const blocks = renderAudit(a, citableEvents(rows));
  const actual =
    "MATCHID: " +
    matchId +
    "\n\n" +
    (blocks.join("\n\n") || "(no findings survived the audit)") +
    "\n";
  if (actual !== rendered) failures.push("render-drift");
  if (a.dropped.length + blocks.length !== parsed.length)
    failures.push("unaccounted finding");
  // Optional human/independent adjudication is separate from automatic checks.
  // Indexes are zero-based positions in the exact final rendered answer.
  const outputHash = digest(actual);
  const review = reply.review;
  if (
    review !== undefined &&
    (!review ||
      actual !== rendered ||
      review.outputHash !== outputHash ||
      !Array.isArray(review.items) ||
      review.items.some(
        (v) =>
          !v ||
          !Number.isSafeInteger(v.index) ||
          v.index < 0 ||
          v.index >= blocks.length ||
          !facts.includes(v.fact) ||
          !tactics.includes(v.tactic) ||
          !uses.includes(v.use) ||
          typeof v.witness !== "string" ||
          !v.witness.trim(),
      ) ||
      new Set(review.items.map((v) => v.index)).size !== review.items.length)
  )
    throw Error("Unbound or repeated adjudication");
  return {
    reviewed: review?.items ?? [],
    citations: a.findings.map((f) => f.eventIds),
    rejectedCitations: a.dropped.map(({ finding }) => finding.eventIds),
    raw: parsed.length,
    kept: blocks.length,
    dropped: a.dropped.map((x) => x.reason),
    rawHash: digest(raw),
    outputHash,
  };
}

// One supported example of each shape per perspective. An absent anchor
// contributes no trial. The template and its mutation are never model output.
function challenge(prompt: string, rows: CandidateEvent[], failures: string[]) {
  const cases: { rule: string; control: string; mutant: string }[] = [];
  const hp = /^(\d+:\d+)\s+\[STATE\]\s+.*?(\d+)\([^()]+\):(\d+)\b/m.exec(
    prompt,
  );
  if (hp) {
    const say = (v: number) =>
      `在${hp[1]}，${hp[2]}号在该秒开始时的血量是${v}%`;
    cases.push({
      rule: "answerGridHp",
      control: say(+hp[3]),
      mutant: say((+hp[3] + 37) % 101),
    });
  }
  const kick = rows.find(
    (e) =>
      e.type === "kick-eaten" &&
      e.facts.interrupted &&
      rows.filter((x) => x.type === e.type && x.t === e.t).length === 1,
  );
  if (kick) {
    const say = (name: string) => `在${kick.t}秒，你的${name}被打断`;
    const spell = kick.facts.interrupted;
    cases.push({
      rule: "answerInterruptedSkill",
      control: say(spell),
      mutant: say(spell === "Hex" ? "Polymorph" : "Hex"),
    });
  }
  const cc =
    /^(\d+:\d+)\s+\[CC ON ENEMY\]\s+(\d+)\([^()]+\) ← (.+?) \(by .+?\) \((?:<1|[1-9]\d*)s\)/m.exec(
      prompt,
    );
  if (cc) {
    const say = (word: string) => `在${cc[1]}，${cc[2]}号${word}免疫${cc[3]}`;
    cases.push({
      rule: "answerLandedControlImmune",
      control: say("没有"),
      mutant: say("因递减"),
    });
  }
  if (!cases.length) return [];
  const check = (kind: "control" | "mutant") =>
    checkCoachFacts(prompt, cases.map((x) => x[kind]).join("\n"));
  const control = check("control"),
    mutant = check("mutant");
  for (const { rule } of cases) {
    if (control.checked[rule] !== 1)
      failures.push("unverified control: " + rule);
    if (control.issues.some((x) => x.rule === rule))
      failures.push("false alarm: " + rule);
    if (mutant.issues.filter((x) => x.rule === rule).length !== 1)
      failures.push("missed mutation: " + rule);
  }
  return cases.map((x) => x.rule);
}

// Run against real serialized records. Editing only presentation must not
// change what the product can infer from the structured observations.
function challengeNotes(
  row: Capture,
  rows: CandidateEvent[],
  lines: string[],
  legend: number,
) {
  if (!row.decisionArchive)
    throw Error("Missing structured archive for " + row.key);
  const body = lines.slice(legend + 1);
  const notes = body.filter((line) => line.startsWith(DECISION_PREFIX));
  const other = body.filter((line) => !line.startsWith(DECISION_PREFIX));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const translated = notes
    .map((line) => {
      const data: unknown = JSON.parse(line.slice(DECISION_PREFIX.length));
      if (
        !Array.isArray(data) ||
        typeof data[0] !== "string" ||
        seen.has(data[0]) ||
        !byId.get(data[0])?.decisionEvidence?.length
      )
        throw Error("Unbound display observation for " + row.key);
      seen.add(data[0]);
      return (
        DECISION_PREFIX + JSON.stringify([data[0], "翻译测试，先后顺序未知！"])
      );
    })
    .reverse();
  const signals = (events: CandidateEvent[]) => [
    events.map(decisionSignals),
    decisionReview(events),
  ];
  const expected = signals(rows);
  for (const replacement of [[], translated]) {
    const prompt = [
      ...lines.slice(0, legend + 1),
      ...replacement,
      ...other,
    ].join("\n");
    const changed = readMenu(prompt, row.decisionArchive).rows;
    if (
      !isDeepStrictEqual(expected, signals(changed)) ||
      !isDeepStrictEqual(rows, changed)
    )
      throw Error("Presentation changed observations for " + row.key);
  }
  return notes.length;
}

// Object field order is presentation. Preserve ordering of time series,
// repeated events, and the identity of each element inside those arrays.
function semanticDigest(value: unknown) {
  return digest(
    JSON.stringify(value, (_, v: unknown) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((key) => [key, (v as Record<string, unknown>)[key]]),
          )
        : v,
    ),
  );
}

function eventRecord(event: CandidateEvent, trace: boolean) {
  const { id, type, t, unitNames, facts, decisionEvidence, repeatedControls } =
    event;
  const evidence = decisionEvidence ?? [];
  const unknown = evidence.flatMap((e) => {
    switch (e.kind) {
      case "control":
        return e.end === "unknown" ? [e.kind] : [];
      case "release":
        return e.cause === "unknown" ? [e.kind] : [];
      case "restriction":
        return e.state === "unknown" ? [e.kind] : [];
      case "trinketState":
        return e.state === "uncertain" ? [e.kind] : [];
      case "refusal":
        return e.reason === null ? [e.kind] : [];
      default:
        return [];
    }
  });
  return {
    id,
    type,
    t,
    unknown,
    factsHash: semanticDigest([type, t, unitNames, facts]),
    evidenceHash: semanticDigest([
      evidence,
      repeatedControls,
      event.archivedDecisionSignals,
    ]),
    kinds: evidence.map((e) => e.kind),
    ...(trace ? { unitNames, facts, evidence, repeatedControls } : {}),
  };
}

export interface ReplayOptions {
  structured?: boolean;
  legacy?: boolean;
  traceKey?: string;
}

export function replayCoach(row: Capture, options: ReplayOptions = {}) {
  if (
    typeof row.key !== "string" ||
    !row.key.trim() ||
    typeof row.prompt !== "string" ||
    digest(row.prompt) !== row.promptHash
  )
    throw new Error("Invalid capture identity");
  // Historical text is inventory only. Never score an answer on missing facts.
  if (options.legacy && (options.structured || row.decisionArchive !== undefined || row.reply !== undefined))
    throw Error("Legacy inventory requires prompt-only records without archives");
  if (!options.legacy && !row.decisionArchive)
    throw Error("Missing structured archive for " + row.key);
  const { rows, lines, block, legend } = readMenu(
    row.prompt,
    row.decisionArchive,
    options.legacy ? "menu-only" : "structured",
  );
  const failures = [
    ...checkFactsBlockIntegrity(block.split("\n")),
    ...checkFindingsCountFollowsMenu(lines),
  ];
  if (
    row.usage !== undefined &&
    (!row.reply ||
      !row.usage ||
      (row.usage.costUsd !== undefined &&
        (!Number.isFinite(row.usage.costUsd) || row.usage.costUsd < 0)) ||
      ![row.usage.inputTokens, row.usage.outputTokens].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ))
  )
    throw Error("Invalid token usage for " + row.key);
  const ids = rows.map((r) => r.id);
  const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
  return {
    key: row.key,
    protocol: row.decisionArchive ? "structured" : "legacy",
    noteChecks: !options.legacy
      ? challengeNotes(row, rows, lines, legend)
      : null,
    events: rows.map((event) =>
      eventRecord(event, options.traceKey === row.key),
    ),
    bytes: Buffer.byteLength(row.prompt),
    usage: row.usage ?? null,
    promptHash: row.promptHash,
    rows: rows.length,
    citable: citableEvents(rows).size,
    duplicates,
    challenges: challenge(row.prompt, rows, failures),
    ...exercise(rows, failures),
    reply:
      row.reply === undefined ? null : archived(row, row.reply, rows, failures),
    failures,
  };
}

export async function replayCorpus(
  lines: AsyncIterable<string> | Iterable<string>,
  expect: number,
  visit: (result: ReturnType<typeof replayCoach>, capture: Capture) => void,
  options: ReplayOptions = {},
) {
  if (!Number.isSafeInteger(expect) || expect <= 0)
    throw new Error("Invalid expected count");
  const keys = new Set<string>();
  for await (const line of lines) {
    const capture: Capture = JSON.parse(line);
    if (keys.has(capture.key)) throw new Error("Duplicate key " + capture.key);
    const result = replayCoach(capture, options);
    keys.add(result.key);
    visit(result, capture);
  }
  if (options.traceKey !== undefined && !keys.has(options.traceKey))
    throw Error("Missing trace key");
  if (keys.size !== expect)
    throw new Error("Capture count mismatch: " + keys.size + " vs " + expect);
}

type Result = ReturnType<typeof replayCoach>;

// A changed stage identifies where to inspect first. It does not prove
// causality, especially when the two arms generated different answers.
export function replayDelta(before: Result, after: Result) {
  if (
    before.key !== after.key ||
    Boolean(before.reply) !== Boolean(after.reply)
  )
    throw Error("Unpaired perspective " + after.key);
  if (before.duplicates.length || after.duplicates.length)
    throw Error("Ambiguous event identity " + after.key);
  const left = new Map(before.events.map((e) => [e.id, e]));
  const right = new Map(after.events.map((e) => [e.id, e]));
  const lost = [...left.keys()].filter((id) => !right.has(id));
  const added = [...right.keys()].filter((id) => !left.has(id));
  const facts: string[] = [],
    evidence: string[] = [],
    unknownAdded: string[] = [];
  for (const [id, event] of right) {
    const prev = left.get(id);
    if (prev && prev.factsHash !== event.factsHash) facts.push(id);
    if (prev && prev.evidenceHash !== event.evidenceHash) evidence.push(id);
    const remaining = prev?.unknown.slice() ?? [];
    for (const k of event.unknown) {
      const i = remaining.indexOf(k);
      if (i < 0) unknownAdded.push(id + "/" + k);
      else remaining.splice(i, 1);
    }
  }
  const protocol = before.protocol !== after.protocol;
  const prompt = before.promptHash !== after.promptHash;
  const raw = before.reply?.rawHash !== after.reply?.rawHash;
  const output =
    before.reply?.outputHash !== after.reply?.outputHash ||
    !isDeepStrictEqual(before.reply?.citations, after.reply?.citations);
  const dropped = !isDeepStrictEqual(
    before.reply?.dropped,
    after.reply?.dropped,
  );
  const prior = before.reply?.citations.flat() ?? [];
  for (const id of after.reply?.citations.flat() ?? []) {
    const i = prior.indexOf(id);
    if (i >= 0) prior.splice(i, 1);
  }
  const first =
    added.length || lost.length || facts.length
      ? "menu"
      : protocol || evidence.length
        ? "evidence"
        : prompt
          ? "prompt"
          : raw
            ? "response"
            : output || dropped
              ? "audit"
              : null;
  return {
    first,
    added,
    lost,
    facts,
    evidence,
    unknownAdded,
    protocol,
    prompt,
    raw,
    output,
    dropped,
    lostCitations: prior,
    bytesDelta: after.bytes - before.bytes,
  };
}
