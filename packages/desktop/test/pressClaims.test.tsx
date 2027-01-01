// @vitest-environment jsdom
/**
 * "Not pressed" on the page (user ruling 2026-12-31): the game writes refused
 * presses for the player who recorded the log alone, so only that player's
 * cards may say it, and not when the game refused the press. The rows are a
 * real round's; only the refused presses are put in.
 */
import type { CandidateEvent, RawStreams } from "@gladlog/analysis";
import { ensureAnalysisData } from "@gladlog/analysis";
import { render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { DeathRecapCard } from "../src/renderer/src/report/components/DeathRecapCard";
import { VerdictLine } from "../src/renderer/src/report/components/VerdictLine";
import { laneNotesFromRecaps } from "../src/renderer/src/report/derive/deathReasons";
import type { DeathRecap } from "../src/renderer/src/report/derive/deathRecap";
import { deriveMistakesUncached } from "../src/renderer/src/report/derive/mistakes";
import * as reportCandidates from "../src/renderer/src/report/derive/reportCandidates";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const source = loadRealMatchFixture();
const unitId = (name: string) =>
  Object.values(source.units).find((u) => u.name === name)!.id;
const streams = (
  ...rows: [unit: string, spellId: number, tSeconds: number][]
): RawStreams => ({
  available: true,
  manaSamples: [],
  castFailed: rows.map(([unit, spellId, tSeconds]) => ({
    unitGuid: unitId(unit),
    spellId,
    spellName: `spell-${spellId}`,
    tSeconds,
    reason: "Not yet recovered",
  })),
});
const wasteCards = (raw: RawStreams | null, lang: "zh" | "en" = "zh") =>
  deriveMistakesUncached(source, null, lang, raw)
    .filter((m) => m.type === "cd-waste")
    .map((m) => m.detail);

beforeAll(() => ensureAnalysisData());
afterEach(() => vi.restoreAllMocks());

describe("失误卡「整场未按」", () => {
  const UNSEEN = [
    "Blessing of Spellwarding 整场未见成功施放",
    "Blessing of Sacrifice 整场未见成功施放",
    "Lay on Hands 整场未见成功施放",
  ];

  it("日志是这名玩家录的,也没有被拒的按键 → 保留「未按」", () => {
    expect(wasteCards(streams(["Player1-Test", 1, 5]))).toEqual(
      UNSEEN.map((s) => s.replace("未见成功施放", "未按")),
    );
  });

  it("别人录的、整轮没有任何人的被拒行、没有流 → 只说未见成功施放", () => {
    for (const raw of [streams(["Player3-Test", 1, 5]), streams(), null]) {
      expect(wasteCards(raw)).toEqual(UNSEEN);
      expect(wasteCards(raw, "en").join()).not.toContain("never pressed");
    }
  });

  it("本人按过圣疗术但被拒 → 只有这一张改口,写出被拒", () => {
    const cards = (spellId: number) =>
      wasteCards(streams(["Player1-Test", spellId, 60]));
    const others = [
      "Blessing of Spellwarding 整场未按",
      "Blessing of Sacrifice 整场未按",
    ];
    expect(cards(471195)).toEqual([
      ...others,
      "Lay on Hands 整场未见成功施放，按过但被拒",
    ]);
    // the same ability under its other id is not in the candidate's count of
    // attempts; the card still may not say "not pressed"
    expect(cards(633)).toEqual([...others, "Lay on Hands 整场未见成功施放"]);
  });
});

describe("同一条「锁死未起爆」从每名队友各推一遍", () => {
  it("留下的是本页主角的那一份:「你的」指主角,被拒的按键也在", () => {
    const owner = unitId("Player3-Test"); // the page's owner, not the first friendly
    vi.spyOn(reportCandidates, "reportCandidates").mockImplementation(
      (_s, ownerId) =>
        [
          {
            id: "missed-sync-window:Foe:8122:90",
            type: "missed-sync-window",
            t: 90,
            unitNames: ["Foe"],
            facts: {
              t: "90",
              healer: "Foe",
              cc: "Fear",
              durationS: "5",
              readyCds:
                ownerId === owner ? "Volley (yours)" : "Volley (Player3-Test's)",
              ...(ownerId === owner
                ? { refusedInLock: "90: Volley +2.4s (not ready yet)" }
                : {}),
            },
          },
        ] as CandidateEvent[],
    );
    expect(
      deriveMistakesUncached(source, null, "zh", null)
        .filter((m) => m.type === "missed-sync-window")
        .map((m) => m.detail),
    ).toEqual([
      "Foe 被 Fear 控 5s,Volley(你的) 均 ready，未见成功施放。按过但被拒：Volley +2.4s",
    ]);
  });

  it("同一秒的其他卡次序不动:仍按队友遍历的先后", () => {
    const friends = Object.values(source.units)
      .filter((u) => u.info && u.reaction === "Friendly")
      .map((u) => u.id);
    expect(friends[0]).not.toBe(unitId("Player3-Test"));
    vi.spyOn(reportCandidates, "reportCandidates").mockImplementation(
      (_s, ownerId) =>
        [
          {
            id: `cd-waste:${ownerId}`,
            type: "cd-waste",
            t: 90,
            unitNames: [ownerId],
            facts: { spell: "Volley" },
          },
        ] as unknown as CandidateEvent[],
    );
    expect(
      deriveMistakesUncached(source, null, "zh", null)
        .filter((m) => m.type === "cd-waste")
        .map((m) => m.unitName),
    ).toEqual(friends);
  });
});

describe("死亡卡、战报头条、回放标注", () => {
  const recap = (provenNotPressed?: true) =>
    ({
      unitId: "u1",
      unitName: "Me",
      deathS: 150,
      events: [],
      rows: [],
      availableImmunities: [
        {
          spellId: "642",
          spellName: "Divine Shield",
          wasInCC: false,
          cheaperAlternatives: [],
          ...(provenNotPressed ? { provenNotPressed } : {}),
        },
      ],
      missedExternals: [],
      mitigationAudit: [],
      counterfactuals: [],
    }) as unknown as DeathRecap;

  it("证实没按过才说「未按」,否则说未见成功施放", () => {
    for (const [r, card, verdict] of [
      [recap(true), "死亡时可用而未按:", "可用未按"],
      [recap(), "死亡时可用，未见成功施放:", "可用未见施放"],
    ] as const) {
      const c = render(<DeathRecapCard recap={r} onClose={() => {}} />);
      expect(c.container.textContent).toContain(card);
      const v = render(<VerdictLine recap={r} onOpen={() => {}} />);
      expect(v.container.textContent).toContain(verdict);
      expect(
        laneNotesFromRecaps([r], 0, new Map())["u1"]![0]!.provenNotPressed,
      ).toBe(r.availableImmunities[0]!.provenNotPressed);
    }
  });

  it("一张卡列几个技能,有一个证实不了就整行说未见成功施放", () => {
    const r = recap(true);
    r.availableImmunities.push({
      ...r.availableImmunities[0]!,
      provenNotPressed: undefined,
    });
    const c = render(<DeathRecapCard recap={r} onClose={() => {}} />);
    expect(c.container.textContent).toContain("死亡时可用，未见成功施放:");
  });
});
