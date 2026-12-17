import { auditFindings, parseModelJsonArray } from "@gladlog/analysis";
import { EVENT_LEGEND } from "@gladlog/analysis/src/analysis/coachingBatches";
import {
  citableEvents,
  EVENT_MENU_HEADER,
  menuEventIdsOfPrompt,
} from "@gladlog/analysis/src/analysis/findingsCount";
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
import { menuOf } from "./menuOf";
import { renderAudit } from "./renderAudit";

interface Capture {
  key: string;
  prompt: string;
  promptHash: string;
  matchId?: string;
  reply?: { promptHash: string; raw: string; rendered: string };
}

function readMenu(prompt: string) {
  const lines = prompt.split("\n");
  const ids = menuEventIdsOfPrompt(lines);
  const header = lines.indexOf(EVENT_MENU_HEADER);
  const legend = lines.indexOf(EVENT_LEGEND);
  const block = lines
    .slice(header + 1, legend)
    .join("\n")
    .trimEnd();
  const rows = menuOf(prompt);
  if (
    !ids ||
    header < 1 ||
    header !== lines.lastIndexOf(EVENT_MENU_HEADER) ||
    legend <= header ||
    legend !== lines.lastIndexOf(EVENT_LEGEND) ||
    ids.length !== rows.length ||
    rows.some((row, i) => row.id !== ids[i]) ||
    (ids.length
      ? ids.length !== block.split("\n").length
      : block.trim() !== "(none)")
  )
    throw new Error("Incomplete event menu");
  return {
    rows,
    failures: [
      ...checkFactsBlockIntegrity(block.split("\n")),
      ...checkFindingsCountFollowsMenu(lines),
    ],
  };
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
  return {
    raw: parsed.length,
    kept: blocks.length,
    dropped: a.dropped.map((x) => x.reason),
    rawHash: digest(raw),
    outputHash: digest(actual),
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
    if (control.checked[rule] !== 1) failures.push("unverified control: " + rule);
    if (control.issues.some((x) => x.rule === rule))
      failures.push("false alarm: " + rule);
    if (mutant.issues.filter((x) => x.rule === rule).length !== 1)
      failures.push("missed mutation: " + rule);
  }
  return cases.map((x) => x.rule);
}

export function replayCoach(row: Capture) {
  if (
    typeof row.key !== "string" ||
    !row.key.trim() ||
    typeof row.prompt !== "string" ||
    digest(row.prompt) !== row.promptHash
  )
    throw new Error("Invalid capture identity");
  const { rows, failures } = readMenu(row.prompt);
  const ids = rows.map((r) => r.id);
  const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
  return {
    key: row.key,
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
) {
  if (!Number.isSafeInteger(expect) || expect <= 0)
    throw new Error("Invalid expected count");
  const keys = new Set<string>();
  for await (const line of lines) {
    const capture: Capture = JSON.parse(line);
    if (keys.has(capture.key)) throw new Error("Duplicate key " + capture.key);
    const result = replayCoach(capture);
    keys.add(result.key);
    visit(result, capture);
  }
  if (keys.size !== expect)
    throw new Error("Capture count mismatch: " + keys.size + " vs " + expect);
}
