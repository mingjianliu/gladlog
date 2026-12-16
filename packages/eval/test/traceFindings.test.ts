import { auditFindings, buildFindingsPrompt } from "@gladlog/analysis";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { type GladMatch, parseLine } from "@gladlog/parser";
import type { AtomicArenaCombat } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { renderAudit } from "../src/ab/renderAudit";
import { deathAnchor, traceFindings } from "../src/ab/traceFindings";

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
  severity: "low",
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
