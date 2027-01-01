/**
 * What a line may still say beside something the action stack does not know
 * (user ruling 2026-12-31): never a count, a "nearest", a first second or a
 * level that would be another with it.
 */
import { CombatUnitClass, CombatUnitSpec } from "@gladlog/parser-compat";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  exposureTold,
  formatHealerExposureEntries,
  type IHealerBurstExposure,
  type IHealerCCThreat,
} from "../src/utils/healerExposureAnalysis";
import { ownerCcBackSecond } from "../src/utils/healerOffenseAnalysis";
import {
  createKillWindowFactsComputer,
  killWindowFactsSuffix,
  unpunishedVerdict,
} from "../src/utils/killWindowFacts";
import {
  registerStackProvider,
  type StackAnswer,
  stackProvider,
} from "../src/utils/stackReadiness";
import { cast, entryOf, FOE, HERO, round, START } from "./support/stackRounds";

beforeAll(() => ensureAnalysisData());
const real = stackProvider();
let restore = () => {};
afterEach(() => {
  registerStackProvider(real);
  restore();
  restore = () => {};
});
const SMASH = "167105"; // Colossus Smash, 45 s
const answering = (stateAt: (s: number) => StackAnswer["state"]) => {
  restore = setActionStack("A", { unknown: "drop" });
  registerStackProvider({
    ...real,
    cooldown: (_r, _u, _s, ms) => ({
      state: stateAt((ms - START) / 1000),
      code: "x",
    }),
  });
  return round(
    {
      class: CombatUnitClass.Warrior,
      spec: CombatUnitSpec.Warrior_Arms,
      spellCastEvents: [cast(SMASH, 10, HERO, FOE)],
    },
    { endS: 120 },
  );
};

describe("窗口内转好的时刻", () => {
  const back = (stateAt: (s: number) => StackAnswer["state"]) => {
    const combat = answering(stateAt);
    const [hero, foe] = [combat.units[HERO]!, combat.units[FOE]!];
    const f = createKillWindowFactsComputer(combat, [hero], [foe]).facts(
      foe,
      48,
      60,
    );
    const model = entryOf(combat, SMASH);
    return [
      f.backInside!.find((b) => b.name === "Colossus Smash")?.atSeconds,
      ownerCcBackSecond(
        {
          spellId: SMASH,
          spellName: "Colossus Smash",
          cooldownSeconds: 45,
          charges: 1,
          castTimesSeconds: [10],
          model,
        } as never,
        48,
        60,
      ),
    ];
  };
  it("一直在转、到 55 秒在手:印 55", () => {
    expect(back((s) => (s < 55 ? "down" : "ready"))).toEqual([55, 55]);
  });
  it("中间有一秒不知道:可能那时就好了,不印时刻", () => {
    expect(
      back((s) => (s < 54 ? "down" : s < 55 ? "unknown" : "ready")),
    ).toEqual([undefined, undefined]);
  });
});

describe("追不追责", () => {
  const facts = (over: object) => ({
    readyOffCds: [],
    readyAtSecond: 69,
    reachable: true,
    healerLocked: false,
    accountable: false,
    ...over,
  });
  it("不知道的只是从不计入的按钮:两头都不追责,只是不说缘由", () => {
    expect(unpunishedVerdict(facts({}))).toContain("(no offensive CD was ready)");
    expect(unpunishedVerdict(facts({ offUntold: true }))).toBe(
      ", not punished — not accountable",
    );
    expect(
      unpunishedVerdict(facts({ offUntold: true, accountUntold: true })),
    ).toBe("");
  });
  it("哪个在手不知道,窗口里按过什么照说", () => {
    expect(
      killWindowFactsSuffix(
        facts({
          offUntold: true,
          pressedInside: [{ name: "Dark Harvest", atSeconds: 172 }],
        }),
      ),
    ).toBe("(pressed inside: Dark Harvest 2:52)");
  });
});

describe("治疗暴露旁边有一个不知道在不在手的控制", () => {
  const threat = (dr: "Full" | "50%"): IHealerCCThreat => ({
    enemyName: "E",
    enemySpec: "Enhancement Shaman",
    ccCategory: "incapacitate",
    ccSpellName: "Hex",
    healerDRLevel: dr,
    losBlocked: false,
  });
  it("等级两头一样才说", () => {
    const full = threat("Full");
    const half = threat("50%");
    expect(exposureTold("available", [full], [])).toEqual({
      exposureLabel: "Exposed",
    });
    expect(exposureTold("available", [full], [half])).toEqual({
      exposureLabel: "Exposed",
      threatUntold: "beside",
    });
    expect(exposureTold("available", [half], [full])).toEqual({
      exposureLabel: undefined,
      threatUntold: "Full",
    });
    expect(exposureTold("on_cooldown", [half], [half]).exposureLabel).toBe(
      "Exposed",
    );
  });
  it("最高等级不知道时,那一行不写 `exposure:`", () => {
    const line = (over: Partial<IHealerBurstExposure>) =>
      formatHealerExposureEntries([
        {
          atSeconds: 375,
          burstDangerLabel: "High",
          trinketState: "available",
          trinketAvailableAtSeconds: null,
          threats: [threat("50%")],
          ...over,
        },
      ])[0]!.line;
    expect(line({ exposureLabel: "Pressured" })).toContain("exposure: 50% DR");
    const untold = line({ threatUntold: "Full" });
    expect(untold).not.toContain("exposure:");
    expect(untold).toContain("healer trinket ready | IN LoS: Enhancement Shaman: Hex 50% DR");
  });
});
