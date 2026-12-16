import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { saveReachEvidence as readReach } from "../src/analysis/candidates/saveReachEvidence";
import { renderPhraseEn } from "../src/analysis/phraseParts";
import { ensureAnalysisData } from "../src/data/ensure";
import { SPATIAL_PARADOX_HEALER_AURA_ID } from "../src/utils/spellRange";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeUnit,
} from "./ported/testHelpers";

const startTime = 100_000;
const combat = {
  startTime,
  endTime: startTime + 10_000,
  startInfo: { zoneId: "unmapped", bracket: "3v3", isRanked: true },
};
const ward = "204018";
const pos = (sec: number, x: number, y = 0) =>
  makeAdvancedAction(startTime + sec * 1000, x, y);

function saveReachEvidence(...args: Parameters<typeof readReach>) {
  const reading = readReach(...args);
  return (
    reading &&
    renderPhraseEn({ kind: "saveReach", params: { items: [{ reading }] } })
  );
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("saveReachEvidence", () => {
  it("counts observed out-of-reach points on the half-second grid", () => {
    const owner = makeUnit("owner", {
      advancedActions: [pos(0, 0), pos(2.5, 0), pos(5, 0)],
    });
    const target = makeUnit("target", {
      advancedActions: [pos(0, 60), pos(1, 60), pos(1.5, 42), pos(4, 42)],
    });
    expect(saveReachEvidence(owner, target, ward, combat, 0, 5)).toBe(
      "3/11 sampled points out of reach",
    );
  });

  it("includes the window's last point and counts missing positions as missing", () => {
    const owner = makeUnit("owner", { advancedActions: [pos(0, 0)] });
    const target = makeUnit("target", { advancedActions: [pos(0.5, 10)] });
    expect(saveReachEvidence(owner, target, ward, combat, 0, 0.8)).toBe(
      "1/3 sampled points without position data",
    );
    expect(
      saveReachEvidence(owner, target, ward, combat, 0.5, 0.8),
    ).toBeUndefined();
  });

  it("uses the arena geometry only when both position readings say blocked", () => {
    const owner = makeUnit("owner", {
      advancedActions: [pos(0, -2053, 6623.5)],
    });
    const target = makeUnit("target", {
      advancedActions: [pos(0, -2036, 6623.5)],
    });
    const nagrand = {
      ...combat,
      startInfo: { ...combat.startInfo, zoneId: "1505" },
    };
    const samples: unknown[] = [];
    for (const arena of [nagrand, combat])
      readReach(owner, target, ward, arena, 0, 0, (...sample) =>
        samples.push(sample),
      );
    expect(samples).toEqual([
      [startTime, true, false],
      [startTime, true, null],
    ]);
    expect(saveReachEvidence(owner, target, ward, nagrand, 0, 1)).toBe(
      "3/3 sampled points blocked by line of sight",
    );
    expect(
      saveReachEvidence(owner, target, ward, combat, 0, 1),
    ).toBeUndefined();
  });

  it("withholds static-range conclusions while Spatial Paradox is active", () => {
    const owner = makeUnit("owner", {
      advancedActions: [pos(0, 0)],
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          SPATIAL_PARADOX_HEALER_AURA_ID,
          startTime,
          "evoker",
          "owner",
          "BUFF",
        ),
      ],
    });
    const target = makeUnit("target", { advancedActions: [pos(0, 60)] });
    expect(
      saveReachEvidence(owner, target, ward, combat, 0, 1),
    ).toBeUndefined();
  });

  it("describes area, redirect, and copy limitations without direct-path counts", () => {
    const owner = makeUnit("owner");
    const target = makeUnit("target");
    for (const id of ["51052", "98008", "97462", "31821"]) {
      expect(saveReachEvidence(owner, target, id, combat, 0, 5)).toMatch(
        /^Area effect/,
      );
    }
    expect(saveReachEvidence(owner, target, "6940", combat, 0, 5)).toMatch(
      /^Redirect effect/,
    );
    expect(saveReachEvidence(owner, target, "363916", combat, 0, 5)).toMatch(
      /^Talent-shared copy/,
    );
    expect(
      saveReachEvidence(owner, target, "45438", combat, 0, 5),
    ).toBeUndefined();
    expect(saveReachEvidence(owner, owner, ward, combat, 0, 5)).toBeUndefined();
  });

  it("distinguishes ally-castable Spellwarden from the personal shell", () => {
    const owner = makeUnit("owner");
    const target = makeUnit("target");
    expect(saveReachEvidence(owner, target, "410358", combat, 0, 1)).toBe(
      "3/3 sampled points without position data",
    );
    expect(
      saveReachEvidence(owner, target, "48707", combat, 0, 1),
    ).toBeUndefined();
  });
});
