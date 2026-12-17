import { auditFindings, buildFindingsPrompt } from "@gladlog/analysis";
import { SELF_REVIEW_PROMPT_VERSION } from "@gladlog/analysis/src/analysis/selfReview";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { type GladMatch, parseLine } from "@gladlog/parser";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { upsertSlot } from "../../desktop/src/shared/analysisSlots";
import { renderAudit } from "../src/ab/renderAudit";
import {
  deathAnchor,
  desktopEvidence,
  traceFindings,
} from "../src/ab/traceFindings";

const event = (id: string): CandidateEvent => ({
  type: "external-unused",
  unitNames: ["Mage"],
  id,
  t: 12.345,
  facts: { t: "12.3", external: "Life Cocoon" },
});
const candidates = [event("shield"), event("another"), event("uncited")];
const prompt = buildFindingsPrompt(candidates, "CTX", "Priest");
const finding = {
  title: "Your {{external}}",
  explanation: "At {{t}}s you had {{external}}.",
  category: "cooldowns",
  severity: "low" as const,
  eventIds: ["shield"],
};
const run = (input: unknown[]) =>
  traceFindings(
    "test",
    prompt,
    "MATCHID: test\n" + JSON.stringify(input),
    candidates,
    [],
  );
describe("findings provenance", () => {
  it("links identical citations after repeat suppression and severity sorting", () => {
    const result = run([
      finding,
      { ...finding, eventIds: ["another"], severity: "high" },
      finding,
    ]);
    expect(result.events.map((e) => e.answerIndices)).toEqual([
      [0, 2],
      [1],
      [],
    ]);
    expect(result.events[0].candidate.t).toBe(12.345);
    expect(result.events[0].menu.t).toBe(12.3);
    expect(result.answers[0].evalAudit).toMatchObject({
      status: "kept",
      rank: 2,
    });
    expect(result.answers[1].block).toContain("1. [high] Your Life Cocoon");
    expect(result.answers[2].evalAudit).toMatchObject({
      status: "dropped",
      reason: expect.stringMatching(/^repeat:/),
    });
    expect(result.answers[2].block).toBeNull();
  });
  it("distinguishes bad JSON, missing references and a fully filtered answer", () => {
    const invalid = traceFindings(
      "test",
      prompt,
      "MATCHID: test\nnot JSON",
      candidates,
      [],
    );
    expect(invalid.parseStatus).toBe("bad-json");
    const r = run([
      { ...finding, eventIds: ["absent"] },
      { ...finding, explanation: "The Hunter died because you held it." },
    ]);
    expect(r.answers[0].evalAudit).toMatchObject({
      reason: expect.stringMatching(/^grounding:/),
    });
    expect(r.answers[1].desktopBeforeReview).toMatchObject({
      reason: expect.stringMatching(/^causal:/),
    });
    expect(r.rendered).toContain("no findings survived");
  });
  it("rejects wrong match, menu drift and duplicate evidence", () => {
    const raw = "MATCHID: test\n[]";
    expect(() => traceFindings("other", prompt, raw, candidates, [])).toThrow(
      /response/,
    );
    expect(() =>
      traceFindings(
        "test",
        prompt.replace("Life Cocoon", "Other"),
        raw,
        candidates,
        [],
      ),
    ).toThrow(/menu/);
    const doubled = [event("a"), event("a")];
    expect(() =>
      traceFindings(
        "test",
        buildFindingsPrompt(doubled, "", ""),
        raw,
        doubled,
        [],
      ),
    ).toThrow(/duplicate/);
  });
});
it("resolves the death anchor only at the original millisecond, recipient and raw line", () => {
  const line =
    '6/30/2026 12:00:01.500  UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-1-A,"Alice-X",0x512,0x80000000,0';
  const timestamp = parseLine(line)!.timestamp;
  const match = { rawLines: [line] } as GladMatch;
  const victim = "Player-1-A";
  const combat = {
    startTime: timestamp - 12345,
    units: {
      [victim]: { id: victim, deathRecords: [{ timestamp, lineIndex: 0 }] },
    },
  } as unknown as AtomicArenaCombat;
  const e = event("external-unused:owner:Player-1-A:12");
  expect(deathAnchor(match, combat, "owner", e)).toMatchObject({
    timestamp,
    victim,
    lineIndex: 0,
  });
  expect(deathAnchor(match, combat, "other", e)).toBeNull();
  expect(deathAnchor(match, combat, "owner", { ...e, t: 12.344 })).toBeNull();
  expect(() =>
    deathAnchor(
      { ...match, rawLines: [line.replace(victim, "Player-2-B")] },
      combat,
      "owner",
      e,
    ),
  ).toThrow(/mismatch/);
});

it("renders the product's interpolated facts literally even when one looks like a placeholder", () => {
  const e = event("shield");
  e.facts.external = "{{t}}";
  const audit = auditFindings([finding], [e]);
  const [block] = renderAudit(audit, new Map([[e.id, e]]));
  expect(block).toContain("Your {{t}}");
  expect(block).toContain("At 12.3s you had {{t}}.");
});

describe("optional desktop evidence", () => {
  const identity = {
    matchId: "test",
    owner: "actor",
    promptHash: "p",
    roundHash: "round",
    responseHash: "response",
  };
  const trace = run([finding, { ...finding, eventIds: ["another"] }]);
  const original = trace.answers.map((a) => {
    if (a.desktopBeforeReview.status !== "kept")
      throw Error("expected two findings");
    return a.desktopBeforeReview.finding;
  });
  const version = SELF_REVIEW_PROMPT_VERSION;
  const snapshot = {
    schemaVersion: 1 as const,
    identity,
    slotKey: "cli:model",
    language: "en",
    selfReviewOn: true,
    cache: upsertSlot(null, "en", "cli:model", {
      findings: [{ ...original[1], title: "Revised title" }],
      dropped: 0,
      hadNarration: true,
      selfReview: { version, status: "reviewed" as const, original },
    }),
  };
  const check = (s: Parameters<typeof desktopEvidence>[0]) =>
    desktopEvidence(s, identity, trace, candidates, []);
  it("replays a single edit before review and rejects inconsistent receipts", () => {
    const failed = run([{ ...finding, explanation: "You died because you lost the trade." }]);
    const replay = (repairSentence?: string) => desktopEvidence({
      ...snapshot,
      selfReviewOn: false,
      cache: upsertSlot(null, "en", "cli:model", {
        findings: [{ ...original[0]!, explanation: "Review the trade." }],
        dropped: 0,
        hadNarration: true,
        repairSentence,
      }),
    }, identity, failed, candidates, []);
    expect(replay("Review the trade.")).toMatchObject({ status: "captured", repaired: 1 });
    expect(() => replay("Wait 3s.")).toThrow(/repair mismatch/);
    expect(() => replay("A different edit.")).toThrow();
    expect(() => replay()).toThrow();
  });
  it("marks absent evidence and links reviewed edits to original ranks", () => {
    expect(check(undefined)).toEqual({ status: "not-captured" });
    expect(check(snapshot)).toMatchObject({
      status: "captured",
      review: "reviewed",
      differences: [
        { change: "removed", afterRank: null },
        { change: "edited", afterRank: 1 },
      ],
    });
  });
  it("rejects swapped captures, stale versions and forged original reviews", () => {
    for (const key of Object.keys(identity))
      expect(() =>
        check({ ...snapshot, identity: { ...identity, [key]: "other" } }),
      ).toThrow(/input/);
    for (const mutate of [
      (s: typeof snapshot) => s.cache.slots[s.slotKey].promptVersion--,
      (s: typeof snapshot) =>
        s.cache.slots[s.slotKey].result.selfReview.version--,
      (s: typeof snapshot) =>
        s.cache.slots[s.slotKey].result.selfReview.original.pop(),
      (s: typeof snapshot) =>
        (s.cache.slots[s.slotKey].result.findings[0].eventIds = ["unknown"]),
    ]) {
      const changed = structuredClone(snapshot);
      mutate(changed);
      expect(() => check(changed)).toThrow();
    }
  });
  it("preserves unreviewed findings on failure, and checks no-call and parse fallbacks", () => {
    const cache = upsertSlot(null, "en", "cli:model", {
      findings: original,
      dropped: 0,
      hadNarration: true,
      selfReview: { status: "failed" as const, version },
    });
    expect(check({ ...snapshot, cache })).toMatchObject({ review: "failed" });
    for (const [raw, fallbackReason] of [
      [null, "no-client"],
      ["MATCHID: test\ninvalid", "bad-json"],
      ["MATCHID: test\n[]", "empty-reply"],
    ] as const) {
      const tr = traceFindings("test", prompt, raw, candidates, []);
      const id = { ...identity, responseHash: raw === null ? null : "hash" };
      const s = {
        ...snapshot,
        identity: id,
        cache: upsertSlot(null, "en", "cli:model", {
          findings: [],
          hadNarration: false,
          dropped: 0,
          fallbackReason,
          selfReview: { status: "skipped" as const, version },
        }),
      };
      expect(desktopEvidence(s, id, tr, candidates, [])).toMatchObject({
        fallback: fallbackReason,
        review: "skipped",
      });
    }
  });
});
