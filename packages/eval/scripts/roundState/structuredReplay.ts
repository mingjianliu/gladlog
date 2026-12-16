import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  auditFindings,
  buildFindingsPrompt,
  buildMatchContext,
  englishNameIndex,
  ensureAnalysisData,
  parseModelJsonArray,
  specToString,
} from "@gladlog/analysis";
import { replayFindingRepairs } from "@gladlog/analysis/src/analysis/findingRepair";
import { withTacticalPlans } from "@gladlog/analysis/src/analysis/tacticalPlan";
import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { getEnglishSpellName } from "@gladlog/analysis/src/data/spellEffectData";
import { forbearanceStopsPress } from "@gladlog/analysis/src/utils/cooldowns";
import { roundState } from "@gladlog/analysis/src/utils/roundState";
import { toLegacyMatch } from "@gladlog/parser-compat";

import {
  checkRetainedPlan,
  type PlanEvidence,
} from "../../src/quality/structuredTactics";
import { auditTactics } from "../../src/quality/tacticalAudit";
import {
  reviewWindows,
  type WindowEvidence,
  type WindowItem,
  windowPrompt,
} from "../../src/quality/tacticalWindows";
import { isMainScan } from "../verify/scan";
import { reviewContext, tacticalContext, withContext } from "./tacticalContext";
import {
  citedTiming,
  timingCards,
  timingInput,
  traceTiming,
  withTimingCards,
} from "./tacticalPreflight";
import { loadTacticalRound } from "./tacticalReplay";
import {
  reviewSequences,
  sequenceCards,
  withSequences,
} from "./tacticalSequences";

type Answer = { promptHash: string; raw: string; repair?: string };
interface Pair extends ParametersOfRound {
  control: Answer;
  treatment: Answer;
  preflight?: boolean;
  sequences?: boolean;
  decisionContext?: boolean;
  auditSequences?: boolean;
  windowReview?: true | Pick<Answer, "promptHash" | "raw">;
}
type ParametersOfRound = Parameters<typeof loadTacticalRound>[0];
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function rosterOf(
  prompt: string,
  players: readonly { id: string; name: string }[],
  owner: string,
) {
  const roster = new Map<number, string>();
  for (const [, pid, name, role] of prompt.matchAll(
    /^ {2}<unit id="(\d+)" name="([^"]+)" spec="[^"]*" role="([^"]+)">/gm,
  )) {
    const units = players.filter((u) => u.name === name);
    assert(units.length === 1 && !roster.has(+pid), "Ambiguous roster binding");
    assert.equal(role === "log owner", units[0].id === owner);
    roster.set(+pid, units[0].id);
  }
  assert(
    roster.size === players.length &&
      new Set(roster.values()).size === players.length,
    "Incomplete roster",
  );
  return roster;
}

function prepare(
  pair: ParametersOfRound,
  preflight: boolean,
  sequences = false,
  review = false,
  decisionContext = false,
) {
  const loaded = loadTacticalRound(pair);
  const { r, me, streams, candidates } = loaded;
  const full = toLegacyMatch(r.item);
  const players = Object.values(full.units).filter((u) => u.info);
  const friends = players.filter((u) => u.reaction === me.reaction);
  const others = players.filter((u) => u.reaction !== me.reaction);
  const ctx = buildMatchContext(full, friends, others, {
    owner: full.units[me.id]!,
    rawStreams: streams,
  });
  const prompt = buildFindingsPrompt(
    candidates,
    ctx,
    specToString(me.spec) || String(me.spec),
  );
  const roster = rosterOf(prompt, players, me.id);
  const input =
    preflight || sequences || decisionContext
      ? timingInput(loaded, roster)
      : undefined;
  const cards = input ? timingCards(input) : undefined;
  const limits =
    (sequences || review || decisionContext) && input && cards
      ? sequenceCards(input, cards)
      : undefined;
  const b = withTacticalPlans(prompt);
  const timed = cards ? withTimingCards(b, cards) : b;
  const base =
    (sequences || decisionContext) && limits
      ? withSequences(timed, limits)
      : timed;
  const context = input && decisionContext ? tacticalContext(input) : undefined;
  return {
    loaded,
    roster,
    players,
    friends,
    cards,
    prompt,
    limits,
    context,
    treatment: context ? withContext(base, context) : base,
  };
}

export function prepareTimingPrompt(
  pair: ParametersOfRound,
  sequences = false,
  decisionContext = false,
) {
  const { prompt, treatment, cards } = prepare(
    pair,
    true,
    sequences,
    false,
    decisionContext,
  );
  return {
    key: pair.key,
    controlHash: hash(prompt),
    promptHash: hash(treatment),
    text: treatment,
    cards,
  };
}

export function comparePlans(pair: Pair) {
  assert(
    !pair.auditSequences ||
      pair.preflight === true ||
      pair.sequences === true ||
      pair.decisionContext === true,
    "Sequence audit requires timing evidence",
  );
  const {
    loaded,
    roster,
    players,
    friends,
    cards,
    limits,
    context,
    prompt,
    treatment,
  } = prepare(
    pair,
    pair.preflight === true,
    pair.sequences,
    pair.auditSequences,
    pair.decisionContext,
  );
  const { r, me, streams, candidates, evidence } = loaded;
  assert.equal(pair.control.promptHash, hash(prompt), "Control prompt drift");
  assert.equal(
    pair.treatment.promptHash,
    hash(treatment),
    "Treatment prompt drift",
  );
  const replay = roundState(
    { ...r.legacy, rawLines: r.rawLines },
    r.players.filter((u) => u.reaction === me.reaction),
    r.players.filter((u) => u.reaction !== me.reaction),
    undefined,
    streams,
  );
  const c: PlanEvidence = {
    roster,
    actors: new Set(friends.map((u) => u.id)),
    actions: evidence.actions,
    durationMs: Math.min(
      r.roundEndAt - r.start,
      Math.round(replay.duration * 1000),
    ),
    inspect: (actor, target, spell, ms) => {
      const frame = replay.at(ms / 1000, "live");
      const named = frame
        .facts(actor)
        .cooldowns.filter((cd) => getEnglishSpellName(cd.id) === spell)
        .map((cd) => cd.id);
      const ids = new Set(
        named.length ? named : (englishNameIndex()?.get(spell) ?? []),
      );
      if (ids.size !== 1)
        return { state: ids.size ? "ambiguous-spell" : "unknown-spell" };
      const [id] = ids;
      const read = frame.canPress(actor, id, target);
      const forbidden = forbearanceStopsPress(
        r.legacy.units[actor],
        id,
        r.legacy.units[target],
        r.units,
        ms / 1000,
        r.start,
      );
      return {
        id,
        state: read.state,
        forbidden,
        control: read.blockers.map((v) => v.id),
        locked: read.locked,
        cooldown: read.cd?.state ?? "unknown",
        lineOfSight: read.lineOfSight,
      };
    },
  };
  const options = { rosterSpecs: players.map((u) => specToString(u.spec)) };
  function run(answer: Answer, request?: Pair["windowReview"]) {
    const parsed = parseModelJsonArray(answer.raw);
    assert(
      parsed &&
        parsed.every((f) => f && typeof f === "object" && !Array.isArray(f)),
      "Malformed responder output",
    );
    const raw = parsed as (RawFinding & { plan?: unknown })[];
    // Metadata never participates in the normal audit or reaches display.
    const prose = raw.map(
      ({ eventIds, title, explanation, severity, category }) => ({
        eventIds,
        title,
        explanation,
        severity,
        category,
      }),
    );
    const before = auditFindings(prose, candidates, options);
    const result = replayFindingRepairs(
      prose,
      candidates,
      options,
      answer.repair,
    );
    const findings = result.audit.findings;
    const review = auditTactics(evidence, candidates, findings);
    const dropped = new Set(before.dropped.map((d) => d.finding));
    const sources = prose.flatMap((p, i) =>
      dropped.has(p)
        ? []
        : auditFindings([p], candidates, options).findings.map((rendered) => ({
            raw: raw[i],
            rendered,
          })),
    );
    const plans = findings.map((f) =>
      checkRetainedPlan(f, before.findings, sources, c),
    );
    function windows(request: NonNullable<Pair["windowReview"]>) {
      const items: WindowItem[] = [];
      const ids: Record<string, string[]> = Object.create(null);
      for (const result of plans) {
        if (result.status !== "bound") continue;
        const plan = result.plan;
        const index = raw.findIndex((f) => f.plan === plan);
        assert(index >= 0);
        items.push({ index, plan, finding: prose[index] });
        const probe =
          "boundary" in result &&
          result.boundary &&
          typeof result.boundary === "object" &&
          "reading" in result.boundary
            ? result.boundary.reading
            : undefined;
        const id =
          probe && typeof probe === "object" && "id" in probe
            ? probe.id
            : undefined;
        ids[index] =
          typeof id === "string"
            ? [id]
            : [...(englishNameIndex()?.get(plan.action) ?? [])];
      }
      const e: WindowEvidence = {
        owner: me.id,
        roster: Object.fromEntries(roster),
        actions: evidence.actions,
        end: r.roundEndAt - r.start,
        ids,
        controls: evidence.controls.map((c) => ({
          from: c.from,
          to: c.to,
          id: c.id,
          blocked: Object.values(ids)
            .flat()
            .filter((id) => c.blocks(id, c.from + 1)),
        })),
      };
      const text = windowPrompt(items, e);
      const promptHash = hash(text);
      if (request === true) return { promptHash, text };
      assert.equal(request.promptHash, promptHash, "Window prompt drift");
      const reply = parseModelJsonArray(request.raw);
      assert(reply, "Malformed window review");
      const audit = (rows: RawFinding[]) =>
        replayFindingRepairs(rows, candidates, options, answer.repair).audit
          .findings;
      return {
        promptHash,
        responseHash: hash(request.raw),
        ...reviewWindows(items, e, reply, prose, audit),
      };
    }
    return {
      ...(cards && answer === pair.treatment
        ? {
            ...(context
              ? {
                  decisionReview: {
                    windows: context,
                    flags: reviewContext(findings, context),
                  },
                }
              : {}),
            ...(limits
              ? {
                  sequenceReview: {
                    limits,
                    ...reviewSequences(
                      limits,
                      [...roster].find(([, id]) => id === me.id)![0],
                      plans.flatMap((result) => {
                        if (result.status !== "bound") return [];
                        const index = raw.findIndex(
                          (f) => f.plan === result.plan,
                        );
                        assert(index >= 0, "Lost raw plan binding");
                        return [{ index, plan: result.plan }];
                      }),
                      prose,
                      (rows) =>
                        replayFindingRepairs(
                          rows,
                          candidates,
                          options,
                          answer.repair,
                        ).audit.findings,
                    ),
                  },
                }
              : {}),
            citedTiming: findings.map((f) =>
              citedTiming(f.eventIds, cards, me.id, evidence.actions),
            ),
            timing: plans.map((result) =>
              result.status === "bound"
                ? traceTiming(
                    result.plan,
                    cards,
                    [...roster].find(([, id]) => id === me.id)![0],
                  )
                : { state: "unbound" },
            ),
          }
        : {}),
      ...(request ? { windows: windows(request) } : {}),
      promptHash: answer.promptHash,
      responseHash: hash(answer.raw),
      generated: raw.length,
      first: before.findings.length,
      findings,
      review,
      plans,
      dropped: result.audit.dropped.map((d) => d.reason),
      repaired: result.repaired,
      repairRequested: !!result.prompt,
    };
  }
  return {
    key: pair.key,
    ownerGuid: pair.ownerGuid,
    rawHash: pair.rawHash,
    control: run(pair.control),
    treatment: run(pair.treatment, pair.windowReview),
  };
}

if (isMainScan(import.meta.url)) {
  await ensureAnalysisData();
  const pairs: Pair[] = JSON.parse(readFileSync(process.argv[2], "utf8"));
  assert(
    Array.isArray(pairs) &&
      pairs.length &&
      new Set(pairs.map((p) => p.key)).size === pairs.length,
  );
  for (const p of pairs)
    console.log(
      JSON.stringify(
        process.argv.includes("--prepare-timing")
          ? prepareTimingPrompt(p, p.sequences, p.decisionContext)
          : comparePlans(p),
      ),
    );
}
