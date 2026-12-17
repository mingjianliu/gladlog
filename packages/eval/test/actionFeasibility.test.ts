import { ensureAnalysisData } from "@gladlog/analysis";
import { actionFeasibility } from "@gladlog/analysis/src/analysis/actionFeasibility";
import { actionPointStatus } from "@gladlog/analysis/src/analysis/actionWindow";
import { saveReachEvidence } from "@gladlog/analysis/src/analysis/candidates/saveReachEvidence";
import type { ActionPoint } from "@gladlog/analysis/src/analysis/types";
import { beforeAll, expect, it } from "vitest";

import { makeUnit } from "../../analysis/test/ported/testHelpers";
import { alternativeConstraintStatus } from "../scripts/roundState/alternatives";
import { externalCooldownAt } from "../scripts/roundState/externalWindow";

beforeAll(async () => {
  await ensureAnalysisData();
}, 60000);

it("requires positive evidence, distinguishes inapplicable inputs from missing ones and retains valid vetoes", () => {
  const ok = { state: "supported" } as const;
  expect(actionFeasibility([])).toBe("unknown");
  expect(alternativeConstraintStatus([])).toBe("unknown");
  expect(
    alternativeConstraintStatus([
      {
        key: "optional",
        state: "unknown",
        required: false,
        reason: "missing",
        refs: [],
      },
    ]),
  ).toBe("unknown");
  expect(actionFeasibility([{ state: "not-applicable" }])).toBe("unknown");
  expect(actionFeasibility([ok, { state: "not-applicable" }])).toBe(
    "conditional",
  );
  expect(actionFeasibility([ok, { state: "unknown" }])).toBe("unknown");
  expect(actionFeasibility([ok, { state: "unknown", required: false }])).toBe(
    "conditional",
  );
  expect(
    actionFeasibility([ok, { state: "restricted", required: false }]),
  ).toBe("blocked");
});

it("keeps the same verdict on all 729 intersections of the six common checks", () => {
  const axes = [
    "control",
    "cooldown",
    "gcd",
    "mana",
    "range",
    "sight",
  ] as const;
  for (let i = 0; i < 3 ** axes.length; i++) {
    const checks = Object.fromEntries(
      axes.map((axis, n) => [
        axis,
        [true, false, null][Math.floor(i / 3 ** n) % 3],
      ]),
    ) as ActionPoint["checks"];
    const old = Object.values(checks).includes(false)
      ? "blocked"
      : Object.values(checks).includes(null)
        ? "unknown"
        : "conditional";
    expect(actionPointStatus(checks)).toBe(old);
    expect(
      alternativeConstraintStatus(
        axes.map((key) => ({
          key,
          state:
            checks[key] === null
              ? "unknown"
              : checks[key]
                ? "supported"
                : "restricted",
          refs: [],
          reason: key,
        })),
      ),
    ).toBe(old);
  }
});

it("does not infer a direct opening from an unsupported delivery model", () => {
  const owner = makeUnit("caster"),
    target = makeUnit("victim");
  const combat = {
    startTime: 100000,
    endTime: 110000,
    startInfo: { zoneId: "unmapped", bracket: "3v3", isRanked: true },
  };
  for (const spell of ["6940", "199448"]) {
    const reading = saveReachEvidence(
      owner,
      target,
      spell,
      combat,
      0,
      5,
      () => {
        throw Error("sampled a redirect");
      },
    );
    expect(reading).toEqual({ kind: "redirect" });
  }
});

it("separates an actual modeled return from reaction time, later presses and missing models", () => {
  const cd = {
    casts: [{ timeSeconds: 10 }],
    neverUsed: false,
    cooldownSeconds: 90,
  };
  expect(externalCooldownAt(cd, 99.999)).toMatchObject({
    reason: "cooling",
    readyAtInstant: false,
    readyInTime: false,
  });
  for (const t of [100, 100.999])
    expect(externalCooldownAt(cd, t)).toMatchObject({
      reason: "recent-return",
      readyAtInstant: true,
      readySinceS: 100,
      readyInTime: false,
    });
  expect(externalCooldownAt(cd, 101)).toMatchObject({
    reason: "ready",
    readyAtInstant: true,
    readyInTime: true,
  });
  expect(externalCooldownAt(cd, 9.999)).toMatchObject({
    reason: "timing-disagreement",
    readyAtInstant: true,
    readyInTime: false,
  });
  expect(externalCooldownAt({ ...cd, isProcOnly: true }, 101)).toMatchObject({
    reason: "unknown",
    readyAtInstant: null,
  });
});
