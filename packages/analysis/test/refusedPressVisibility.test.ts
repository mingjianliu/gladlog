import { describe, expect, it } from "vitest";

import { kickEatenEvents, postKickFact } from "../src/analysis/candidateFindings";
import {
  refusedPressesOnRosterLine,
  refusedPressesRosterAttr,
  refusedPressesVisible,
} from "../src/utils/refusedPressVisibility";

const rows = (...ids: string[]) => ids.map((unitGuid) => ({ unitGuid }));

describe("refusedPressesVisible", () => {
  it("流里有本人的被拒行 → yes(混着别人的也算)", () => {
    expect(
      refusedPressesVisible({ available: true, castFailed: rows("Q", "P") }, "P"),
    ).toBe("yes");
  });

  it("流里只有别人的被拒行 → no,流可用不等于此人可见", () => {
    expect(
      refusedPressesVisible({ available: true, castFailed: rows("Q", "Q") }, "P"),
    ).toBe("no");
  });

  it("没有流、流不可用、谁都没有被拒行 → unknown", () => {
    expect(refusedPressesVisible(undefined, "P")).toBe("unknown");
    expect(
      refusedPressesVisible({ available: false, castFailed: rows("P") }, "P"),
    ).toBe("unknown");
    expect(refusedPressesVisible({ available: true, castFailed: [] }, "P")).toBe(
      "unknown",
    );
  });
});

describe("名单行属性", () => {
  const line = (attr: string) =>
    `  <unit id="1" name="A-B" spec="Fire Mage" role="log owner"${attr}>`;

  it("可见时不加任何字", () => {
    expect(refusedPressesRosterAttr("yes")).toBe("");
  });

  it("写出去的三种状态读回来是同一种", () => {
    for (const v of ["yes", "no", "unknown"] as const)
      expect(refusedPressesOnRosterLine(line(refusedPressesRosterAttr(v)))).toBe(v);
  });

  it("不认识的值不当成可见", () => {
    expect(refusedPressesOnRosterLine(line(' refused_presses="later"'))).toBe(
      "unknown",
    );
  });
});

describe("kick-eaten 的 postKick 按可见性说话", () => {
  const kick = (over: object) =>
    ({
      atSeconds: 22,
      lockoutDurationSeconds: 2,
      kickSpellName: "Wind Shear",
      interruptedSpellName: "Chaos Bolt",
      sourceName: "Sham",
      postKick: "acted",
      firstActionDelayS: 3.1,
      switchSpellName: null,
      switchDelayS: null,
      switchWasHardCast: null,
      nearestKickerDistYd: 0,
      kickersInRange: 0,
      kickDepthPct: null,
      ccInWindowS: 0,
      ...over,
    }) as unknown as Parameters<typeof kickEatenEvents>[0][number];
  const idle = { postKick: "idle", firstActionDelayS: null };
  // a refused press of `unitGuid` long before the kick: it says who recorded
  const stream = (...ids: string[]) => ({
    available: true,
    manaSamples: [],
    castFailed: ids.map((unitGuid, i) => ({
      tSeconds: 1,
      rawLineNumber: i,
      unitGuid,
      spellId: 116858,
      spellName: "Chaos Bolt",
      reason: "Not yet recovered",
    })),
  });
  const said = (over: object, ...ids: string[]) =>
    kickEatenEvents([kick(over)], { id: "P", name: "Me" }, {
      rawStreams: stream(...ids),
      ownerCasts: [],
    })[0]!.facts["postKick"];

  it("本人录的日志:原话不变", () => {
    expect(said({}, "P")).toBe("waited out the lockout (first cast 3.1s later)");
    expect(said(idle, "P")).toBe("no cast for 5s after the kick");
  });

  it("别人录的、或谁都没有被拒行:只说成功施法", () => {
    for (const ids of [["Q"], []]) {
      expect(said({}, ...ids)).toBe("first successful cast 3.1s later");
      expect(said(idle, ...ids)).toBe("no successful cast for 5s after the kick");
      expect(said({ ...idle, diedAfterKickS: 2.1 }, ...ids)).toBe(
        "no successful cast before dying 2.1s after the kick",
      );
    }
  });

  it("postKickFact 不传可见性:与原来逐字相同", () => {
    expect(postKickFact(kick({}), [])).toBe(
      "waited out the lockout (first cast 3.1s later)",
    );
  });
});
