import { describe, expect, it } from "vitest";

import { kickEatenEvents, postKickFact } from "../src/analysis/candidateFindings";
import {
  provenNotPressed,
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

describe("provenNotPressed", () => {
  const row = (unitGuid: string, spellId: number, tSeconds: number) => ({
    unitGuid,
    spellId,
    spellName: `spell-${spellId}`,
    tSeconds,
    reason: "Not yet recovered",
  });
  const said = (castFailed: ReturnType<typeof row>[], available = true) =>
    provenNotPressed(
      { available, castFailed },
      "P",
      [{ spellId: "642", spellName: "Divine Shield" }],
      10,
      20,
    );

  it("本人录的、这段时间没有这个技能的被拒行 → 证实没按", () => {
    expect(said([row("P", 853, 15)])).toBe(true);
    // the same ability refused outside the span, on either side
    expect(said([row("P", 642, 9.99), row("P", 642, 20.01)])).toBe(true);
    // someone else's rows of the ability are not this unit's
    expect(said([row("P", 853, 15), row("Q", 642, 15)])).toBe(true);
  });

  it("这段时间(含两端)按过被拒 → 不能说没按", () => {
    for (const t of [10, 15, 20])
      expect(said([row("P", 642, t)])).toBe(false);
  });

  it("同名的另一个 id 也算同一个技能", () => {
    expect(
      provenNotPressed(
        { available: true, castFailed: [row("P", 642, 15)] },
        "P",
        [{ spellId: "1", spellName: "Divine Shield" }],
        10,
        20,
      ),
    ).toBe(false);
  });

  it("看不到此人的被拒按键 → 不能说没按", () => {
    expect(said([row("Q", 853, 15)])).toBe(false);
    expect(said([])).toBe(false);
    expect(said([row("P", 853, 15)], false)).toBe(false);
    expect(provenNotPressed(undefined, "P", [], 0, 1)).toBe(false);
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

  // codex pw2 #2: "yes" is the absence of the attribute on a whole tag, so a
  // tag that cannot be read whole says nothing
  it.each([
    ["不认识的值", ' refused_presses="later"'],
    ["写成 yes", ' refused_presses="yes"'],
    ["没有引号", " refused_presses=unknown"],
    ["等号两边有空格", ' refused_presses = "unknown"'],
    ["单引号", " refused_presses='unknown'"],
    ["空值", ' refused_presses=""'],
    ["只有名字", " refused_presses"],
    ["写了两遍", ' refused_presses="not in this log" refused_presses="unknown"'],
    ["名字拼错", ' refused_press="not in this log"'],
    ["多一个别的属性", ' mana="low"'],
  ])("%s → unknown", (_, attr) => {
    expect(refusedPressesOnRosterLine(line(attr))).toBe("unknown");
  });

  it("开始标签不完整 → unknown", () => {
    const whole = line("");
    expect(refusedPressesOnRosterLine(whole)).toBe("yes");
    for (let n = 1; n < whole.length; n++)
      expect(refusedPressesOnRosterLine(whole.slice(0, n)), String(n)).toBe(
        "unknown",
      );
    expect(refusedPressesOnRosterLine(whole.replace(' name="A-B"', ""))).toBe(
      "unknown",
    );
    expect(refusedPressesOnRosterLine(whole.replace('id="1"', "id=1"))).toBe(
      "unknown",
    );
    // somebody else's line never speaks for the recorder
    expect(refusedPressesOnRosterLine(whole.replace("log owner", "enemy"))).toBe(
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
