import { expect, it, vi } from "vitest";

import { auditWithRepairs } from "./findingRepair";
import type { CandidateEvent, RawFinding } from "./types";

const crisis: CandidateEvent = {
  id: "c",
  type: "cd-hoarded",
  unitNames: ["Ally"],
  t: 74,
  facts: { crisisUnit: "Ally", crisisHpPct: "39", t: "74" },
};
const kick: CandidateEvent = {
  id: "k",
  type: "kick-eaten",
  unitNames: ["Player"],
  t: 15,
  facts: { lockedSchool: "Nature", lockout: "3.0", t: "15" },
};
const raw = (explanation: string, id = "c"): RawFinding => ({
  severity: "med",
  title: "Review",
  eventIds: [id],
  category: "survival",
  explanation,
});
const failed = raw(
  "At {{t}}s you were low. You died because you lost the trade. Check your next press.",
);
const edit = async () => JSON.stringify({ sentence: "Review the trade." });
const local = raw("{{unit}} fell to {{crisisHpPct}}%.");

it("fixes only the broken fields in an unambiguous slot without a call", async () => {
  const generate = vi.fn(edit);
  const result = await auditWithRepairs(
    [
      local,
      raw("Your {{lockedSchool}} spells were locked for {{lockedS}}s.", "k"),
    ],
    [crisis, kick],
    {},
    generate,
  );
  expect(result.repaired).toBe(2);
  expect(result.audit.findings.map((f) => f.explanation)).toEqual([
    "Ally fell to 39%.",
    "Your Nature spells were locked for 3.0s.",
  ]);
  expect(generate).not.toHaveBeenCalled();
  expect(local.explanation).toContain("{{unit}}");
});
it("does not guess a source, a different duration or a multi-event key", async () => {
  const generate = vi.fn(edit);
  const result = await auditWithRepairs(
    [
      raw("{{unit}} healed them to {{crisisHpPct}}%."),
      raw("{{lockedSchool}}. The stun lasted {{lockedS}}s.", "k"),
      { ...local, eventIds: ["c", "k"] },
      raw("{{invalid}}"),
      raw("No source", "bad"),
    ],
    [crisis, kick],
    {},
    generate,
  );
  expect(result.repaired).toBe(0);
  expect(generate).not.toHaveBeenCalled();
});
it("restores only the bad sentence and keeps the survivor and the citation", async () => {
  const generate = vi.fn(edit);
  const { audit, repaired } = await auditWithRepairs(
    [failed, raw("Elsewhere.", "k")],
    [crisis, kick],
    {},
    generate,
  );
  expect(repaired).toBe(1);
  expect(audit.findings[0]).toEqual({
    ...failed,
    explanation:
      "At 74s you were low. Review the trade. Check your next press.",
  });
  expect(audit.findings[1]).toEqual(raw("Elsewhere.", "k"));
  expect(generate).toHaveBeenCalledOnce();
  expect(generate.mock.calls.flat().join("")).not.toContain("Elsewhere.");
});
it.each([
  "not JSON",
  "{}",
  '{"sentence":"A. B."}',
  '{"sentence":"Use it.","eventIds":["k"]}',
  '{"sentence":"Wait 99 seconds."}',
  '{"sentence":"Use {{t}}."}',
  '{"sentence":"You caused the death."}',
])("rejects invalid or still failing edits: %s", async (text) => {
  const { audit, repaired } = await auditWithRepairs(
    [failed],
    [crisis],
    {},
    async () => text,
  );
  expect(repaired).toBe(0);
  expect(audit.dropped[0]?.reason).toContain("causal:");
});
it("does not take a repeat's place or displace a diversity cap winner", async () => {
  const generate = vi.fn(edit);
  const repeat = await auditWithRepairs(
    [failed, raw("Good.")],
    [crisis],
    {},
    generate,
  );
  expect(repeat.audit.findings[0]!.explanation).toBe("Good.");
  expect(generate).not.toHaveBeenCalled();
  const events = ["c", "d", "e", "f"].map((id) => ({
    ...crisis,
    id,
    type: "missed-cleanse",
  }));
  const capped = await auditWithRepairs(
    [
      { ...failed, severity: "high" },
      ...["d", "e", "f"].map((id) => raw("Good.", id)),
    ],
    events,
    {},
    edit,
  );
  expect(capped.repaired).toBe(0);
  expect(capped.audit.findings.map((f) => f.eventIds[0])).toEqual([
    "d",
    "e",
    "f",
  ]);
});
it("retains a local repair after a failed generation and makes at most one call", async () => {
  const generate = vi.fn(async () => {
    throw Error("quota");
  });
  const { repaired, audit } = await auditWithRepairs(
    [local, { ...failed, eventIds: ["k"] }, { ...failed, eventIds: ["z"] }],
    [crisis, kick, { ...kick, id: "z" }],
    {},
    generate,
  );
  expect(generate).toHaveBeenCalledOnce();
  expect(repaired).toBe(1);
  expect(audit.dropped).toHaveLength(2);
});

it("keeps the locally recoverable Chinese finding ahead of a competing edit", async () => {
  const generate = vi.fn(edit);
  const result = await auditWithRepairs(
    [failed, raw("{{unit}}的血量降至{{crisisHpPct}}%。")],
    [crisis],
    {},
    generate,
  );
  expect(result.audit.findings[0]?.explanation).toBe("Ally的血量降至39%。");
  expect(generate).not.toHaveBeenCalled();
});
