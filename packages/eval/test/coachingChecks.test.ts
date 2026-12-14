import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CARD_TYPES } from "@gladlog/analysis";
import { describe, expect, it } from "vitest";

import {
  checkCoachingArchive,
  checkCoachingView,
  type CoachingCandidate,
  type CoachingRow,
} from "../scripts/roundState/coachingChecks";

function candidate(
  type: string,
  facts: CoachingCandidate["facts"],
  t = 30,
  unitNames = ["Healer", "Ally"],
): CoachingCandidate {
  return { id: type + ":" + t, type, t, unitNames, facts };
}

function card(c: CoachingCandidate, changes: Partial<CoachingRow> = {}): CoachingRow {
  return {
    tS: c.t,
    unitName: c.unitNames[0] ?? "",
    type: c.type,
    isOwner: c.unitNames[0] === "Healer",
    timed: c.facts.t !== undefined,
    seekNames: c.unitNames.slice(0, 1),
    text: { kind: "candidate", facts: c.facts, parts: c.factParts },
    ...changes,
  };
}

function hoard(changes: CoachingCandidate["facts"] = {}) {
  return candidate("cd-hoarded", {
    t: "30",
    crisisUnit: "Ally",
    ownerCc: "Pummel lockout (Fire) +0.1…+2.0s",
    ownerFreeS: "3.2",
    windowS: "4.2",
    attempted: "pressed but rejected (silenced×1)",
    attemptedAt: "-0.8…+1.0s",
    freeAfterAttemptS: "2.5",
    ...changes,
  });
}

function codes(c: CoachingCandidate) {
  return checkCoachingView({ candidates: [c], rows: CARD_TYPES.has(c.type) ? [card(c)] : [] })
    .findings.map((f) => f.code);
}

describe("教练冻结快照的时钟和投影核验", () => {
  it("学派锁定与多个技能的可行动时间可以并存，前置拒绝也可增加剩余时长", () => {
    expect(codes(hoard())).toEqual([]);
    expect(codes(hoard({ attemptedAt: "-0.8s", freeAfterAttemptS: "4.7" }))).toEqual([]);
    expect(codes(hoard({ ownerCc: undefined, ownerFreeS: undefined }))).toEqual([]);
  });

  it.each([
    [{ ownerFreeS: undefined }, "hoard-control-pair"],
    [{ ownerFreeS: "0.9" }, "hoard-free-below-gate"],
    [{ ownerFreeS: "4.3" }, "hoard-free-exceeds-window"],
    [{ windowS: "0.9" }, "hoard-duration-outside-gate"],
    [{ attemptedAt: undefined }, "hoard-attempt-pair"],
    [{ attemptedAt: "+1.0…-0.8s" }, "hoard-attempt-reversed"],
    [{ attemptedAt: "+4.3s" }, "hoard-attempt-after-cutoff"],
    [{ freeAfterAttemptS: "0.9" }, "hoard-retry-below-gate"],
    [{ freeAfterAttemptS: "3.5" }, "hoard-retry-exceeds-remaining"],
  ] as const)("检测冷却候选内互斥证据 %j", (changed, expected) => {
    expect(codes(hoard(changed))).toContain(expected);
  });

  it("治疗空档与死前控制只比较同一个时间范围", () => {
    expect(codes(candidate("healing-gap", { t: "30", durationS: "4", freeS: "4" })))
      .toEqual([]);
    expect(codes(candidate("healing-gap", { t: "30", durationS: "4", freeS: "5" })))
      .toContain("healing-gap-impossible-free");

    const deathSetup = (lockedS: string, freeBeforeDeathS: string, chain: string) =>
      candidate("death-setup", { kind: "healer-locked", lockedS, freeBeforeDeathS, chain });
    // A control can end after the death in a traded round.
    expect(codes(deathSetup("10", "2.1", "Hex 25.9-31.2"))).toEqual([]);
    expect(codes(deathSetup("10", "2.3", "Hex 25.9-31.2"))).toContain("death-lock-free-overlap");
    expect(codes(deathSetup("12.2", "0", "Hex 25.9-31.2"))).toContain("death-lock-outside-lookback");
    expect(codes(deathSetup("10", "0", "Hex 31.2-25.9"))).toContain("death-lock-reversed-span");
  });

  it("同毫秒的已死亡施法者无法救援，证据较粗的事后归类仍需复核", () => {
    const death = (name: string, at: number) => candidate("death", { unit: name }, at, [name]);
    const save = candidate("external-unused", {
      t: "30", owner: "Healer", victim: "Ally", freeGapS: "2.0",
    });
    const candidateWithSave = hoard({ crisisUnitSaved: "Divine Shield +2.1s; Rewind +3.0s" });
    const result = checkCoachingView({
      candidates: [death("Healer", 30), death("Ally", 30), save, candidateWithSave,
        death("Ally", 32.08)],
      rows: [card(save), card(candidateWithSave)],
    });
    expect(result.findings.some((f) => f.code === "external-available-after-caster-death")).toBe(true);
    expect(result.findings.filter((f) => f.code === "rescue-claim-after-recorded-death"))
      .toHaveLength(2);

    const rounding = checkCoachingView({
      candidates: [death("Ally", 32.08), candidateWithSave],
      rows: [card(candidateWithSave)],
    });
    expect(rounding.findings.filter((f) => f.code === "rescue-claim-after-recorded-death"))
      .toMatchObject([{ tier: "review", evidence: { claim: "Rewind +3.0s" } }]);
    expect(codes(candidate("external-unused", { owner: "Healer", victim: "Ally", freeGapS: "1.0" })))
      .toContain("external-gap-outside-window");
  });

  it("选手视角差异只允许出现在已知视角字段，不能吞掉同锚点的时长变化", () => {
    const c = candidate("missed-sync-window", {
      t: "30", durationS: "7", readyCds: "Touch of the Magi (yours)",
    }, 30, ["Enemy"]);
    const result = (durationS: string) => checkCoachingView({
      candidates: [c],
      rows: [card(c, {
        text: {
          kind: "candidate",
          facts: { durationS, readyCds: "Touch of the Magi (Mage's)", t: "30" },
        },
      })],
    });
    expect(result("7").findings).toMatchObject([{ code: "sync-perspective-drift", tier: "review" }]);
    expect(result("8").findings).toMatchObject([{ code: "candidate-card-projection", tier: "projection" }]);
  });

  it("卡片实际把同一锁窗的另一位技能持有者显示成你的", () => {
    const c = candidate("missed-sync-window", {
      t: "30", durationS: "7", readyCds: "Touch of the Magi (Mage's)",
    }, 30, ["Enemy"]);
    const row = card(c, {
      detail: "Touch of the Magi(你的) 均 ready 未按",
      text: { kind: "candidate", facts: { ...c.facts, readyCds: "Touch of the Magi (yours)" } },
    });
    expect(checkCoachingView({ candidates: [c], rows: [row] }).findings)
      .toMatchObject([
        { code: "sync-perspective-drift" },
        { code: "sync-detail-labels-other-holder-as-yours", evidence: { holder: "Mage" } },
      ]);
    expect(checkCoachingView({ candidates: [c], rows: [{ ...row, detail: "" }] }).findings)
      .toMatchObject([{ code: "sync-perspective-drift" }]);
  });

  it("本人驱散队友的确切候选落进队友折叠时单报投影问题", () => {
    const c = candidate("backlash-dispel", { t: "30", target: "Ally" }, 30, ["Ally"]);
    expect(checkCoachingView({ candidates: [c], rows: [card(c)] }).findings)
      .toMatchObject([{ code: "recorder-backlash-routed-to-teammates", tier: "projection" }]);
  });

  it("独立踢断或驱散行与队友补充候选不要求出现在本人候选", () => {
    const c = candidate("backlash-dispel", { t: "30", target: "Healer" });
    const result = checkCoachingView({
      candidates: [],
      rows: [
        card(c),
        card(c, { isOwner: false }),
        card(c, { type: "missed-kick", text: { kind: "kick" } }),
        card(c, { type: "missed-purge-kill-window", text: { kind: "purge" } }),
      ],
    });
    expect(result.findings).toMatchObject([
      { code: "owner-card-without-recorder-candidate", tier: "review" },
    ]);
    expect(result.coverage).toMatchObject({ "row:kick": 1, "row:purge": 1 });
  });

  it("档案扫描拒绝空集合和错误分母，并固定报告命中的回合名", () => {
    const root = mkdtempSync(join(tmpdir(), "gladlog-coaching-test-"));
    const output = join(root, "out");
    try {
      expect(() => checkCoachingArchive(root, output)).toThrow("Unexpected number");
      const c = hoard({ ownerFreeS: "0.1" });
      writeFileSync(join(root, "round-1.json"), JSON.stringify({ candidates: [c], rows: [card(c)] }));
      expect(() => checkCoachingArchive(root, output, 2)).toThrow("Unexpected number");
      expect(checkCoachingArchive(root, output, 1)).toMatchObject({
        views: 1, issueCounts: { "hoard-free-below-gate": 1 },
      });
      expect(JSON.parse(readFileSync(join(output, "findings.json"), "utf8")))
        .toMatchObject([{ view: "round-1", candidateId: c.id }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
