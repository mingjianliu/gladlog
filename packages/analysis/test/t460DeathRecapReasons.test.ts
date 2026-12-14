import { CombatUnitReaction, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src";
import {
  externalUnusedEvents,
  givableExternalsAtDeath,
} from "../src/analysis/candidates/death";
import {
  externalGivenBeforeDeath,
  headlineDeath,
} from "../src/analysis/candidates/deathRecapReasons";
import {
  makeAuraEvent,
  makeDamageEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

// pipeline T460 (GH #255 M1–M3): the desktop death recap's "could have
// given" and its headline death are asked of analysis.

const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const PS = "33206";
const combat = { startTime: T0, endTime: at(300) };

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("givableExternalsAtDeath:external-unused 的可行性门", () => {
  const ext = (over = {}) => ({
    spellId: "102342",
    spellName: "Ironbark",
    cooldownSeconds: 90,
    casts: [],
    neverUsed: true,
    ...over,
  });
  const base = {
    deathT: 182,
    victim: { id: "v", name: "Mate-R" },
    owner: { id: "h", name: "Healer-R" },
    ownerAliveAt: () => true,
  };

  it("每个可给的外减都列出;候选行只取第一个", () => {
    const input = {
      ...base,
      ownerExternals: [
        ext(),
        ext({ spellId: PS, spellName: "Pain Suppression" }),
      ],
      ownerCC: [],
    };
    expect(givableExternalsAtDeath(input).map((g) => g.cd.spellId)).toEqual([
      "102342",
      PS,
    ]);
    expect(givableExternalsAtDeath(input, true)).toHaveLength(1);
    const ev = externalUnusedEvents(input);
    expect(ev).toHaveLength(1);
    expect(ev[0]!.spellId).toBe("102342");
  });

  it("M2:冷却在被控期间转好、一直控到死亡 → 不可给", () => {
    // back at 180 s, Cycloned 179–183 s, the teammate dies at 182 s: the two
    // free seconds 177–179 s came before the cooldown returned
    const input = {
      ...base,
      ownerExternals: [
        ext({
          spellId: PS,
          spellName: "Pain Suppression",
          cooldownSeconds: 180,
          casts: [{ timeSeconds: 0 }],
          neverUsed: false,
        }),
      ],
      ownerCC: [{ atSeconds: 179, durationSeconds: 4 }],
    };
    expect(givableExternalsAtDeath(input)).toEqual([]);
    expect(externalUnusedEvents(input)).toEqual([]);
  });

  it("施法者已阵亡 → 空", () => {
    expect(
      givableExternalsAtDeath({
        ...base,
        ownerExternals: [ext()],
        ownerCC: [],
        ownerAliveAt: () => false,
      }),
    ).toEqual([]);
  });
});

describe("externalGivenBeforeDeath:刚给过的外减不算「可给未给」", () => {
  const victim = (auraEvents: ReturnType<typeof makeAuraEvent>[] = []) =>
    makeUnit("v", { reaction: CombatUnitReaction.Friendly, auraEvents });
  const priest = (casts: ReturnType<typeof makeSpellCastEvent>[]) =>
    makeUnit("h", {
      reaction: CombatUnitReaction.Friendly,
      spellCastEvents: casts,
    });

  it("M1:死亡前 2 s 对阵亡者施放过 → 已给", () => {
    expect(
      externalGivenBeforeDeath(
        priest([makeSpellCastEvent(PS, at(180), "v", "V", "h", "H")]),
        victim(),
        PS,
        at(182),
        combat,
      ),
    ).toBe(true);
  });

  it("施放给了别人 → 未给", () => {
    expect(
      externalGivenBeforeDeath(
        priest([makeSpellCastEvent(PS, at(180), "other", "O", "h", "H")]),
        victim(),
        PS,
        at(182),
        combat,
      ),
    ).toBe(false);
  });

  it("7 s 前施放、死亡时光环还在 → 已给", () => {
    expect(
      externalGivenBeforeDeath(
        priest([makeSpellCastEvent(PS, at(175), "v", "V", "h", "H")]),
        victim([
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            PS,
            at(175),
            "h",
            "v",
            "BUFF",
          ),
        ]),
        PS,
        at(182),
        combat,
      ),
    ).toBe(true);
  });

  it("9 s 前施放、光环在死亡前 1 s 已结束 → 未给", () => {
    expect(
      externalGivenBeforeDeath(
        priest([makeSpellCastEvent(PS, at(173), "v", "V", "h", "H")]),
        victim([
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            PS,
            at(173),
            "h",
            "v",
            "BUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            PS,
            at(181),
            "h",
            "v",
            "BUFF",
          ),
        ]),
        PS,
        at(182),
        combat,
      ),
    ).toBe(false);
  });
});

describe("externalGivenBeforeDeath:致命一击时光环还在(死亡拆除)", () => {
  // codex 85-tk-L5-T460-1 #1: Time Dilation cast 5.7 s before the death, its
  // aura stripped with the lethal hit 19 ms before the UNIT_DIED
  const TD = "357170";
  const round = (removedS: number, lethalS: number | undefined) => {
    const evoker = makeUnit("h", {
      reaction: CombatUnitReaction.Friendly,
      spellCastEvents: [makeSpellCastEvent(TD, at(176.3), "v", "V", "h", "H")],
    });
    const victim = makeUnit("v", {
      reaction: CombatUnitReaction.Friendly,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          TD,
          at(176.3),
          "h",
          "v",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          TD,
          at(removedS),
          "h",
          "v",
          "BUFF",
        ),
      ],
      damageIn:
        lethalS === undefined
          ? []
          : [{ ...makeDamageEvent(at(lethalS), 500, "v"), overkill: 100 }],
      deathRecords: [{ timestamp: at(182) }],
    });
    return externalGivenBeforeDeath(evoker, victim, TD, at(182), combat);
  };

  it("光环随致命一击被剥、UNIT_DIED 晚 19 ms → 已给", () => {
    expect(round(181.981, 181.981)).toBe(true);
  });

  it("does not treat an inferred expiry within the teardown interval as a death removal", () => {
    const caster = makeUnit("h");
    const applied = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      PS,
      at(173.981),
      "h",
      "v",
      "BUFF",
    );
    const victim = makeUnit("v", {
      auraEvents: [applied],
      damageIn: [{ ...makeDamageEvent(at(181.981), 500, "v"), overkill: 100 }],
      deathRecords: [{ timestamp: at(182) }],
    });
    expect(externalGivenBeforeDeath(caster, victim, PS, at(182), combat)).toBe(
      false,
    );
  });

  it("光环在致命一击前 2 s 就结束 → 未给", () => {
    expect(round(179.9, 181.981)).toBe(false);
  });
});

describe("headlineDeath:头条讲的是哪一次阵亡", () => {
  type D = { who: string; ms: number; ours: boolean };
  const pick = (
    deaths: D[],
    playableEnd: number | undefined,
    withFallback: boolean,
  ) =>
    headlineDeath(
      deaths,
      (d) => d.ms,
      (d) => d.ours,
      playableEnd,
      withFallback,
    )?.who ?? null;

  it("M3:3v3 我方 1:40 与 1:52 两次阵亡,定局在 1:40 → 取 1:40", () => {
    const deaths = [
      { who: "first", ms: at(100), ours: true },
      { who: "cleanup", ms: at(112), ours: true },
    ];
    expect(pick(deaths, at(100), false)).toBe("first");
    expect(pick(deaths, at(100), true)).toBe("first");
  });

  it("没有可玩终点(2v2)→ 我方最后一次阵亡", () => {
    expect(
      pick(
        [
          { who: "a", ms: at(100), ours: true },
          { who: "b", ms: at(112), ours: true },
        ],
        undefined,
        false,
      ),
    ).toBe("b");
  });

  it("我方无人阵亡:头条为空,自动展开回退到对方最后一次阵亡", () => {
    const deaths = [
      { who: "e1", ms: at(90), ours: false },
      { who: "e2", ms: at(95), ours: false },
    ];
    expect(pick(deaths, undefined, false)).toBeNull();
    expect(pick(deaths, undefined, true)).toBe("e2");
  });

  it("单排:回合以对方阵亡结束,其后的我方阵亡不是头条", () => {
    const deaths = [
      { who: "enemy", ms: at(90), ours: false },
      { who: "late", ms: at(91), ours: true },
    ];
    expect(pick(deaths, at(90), false)).toBeNull();
    expect(pick(deaths, at(90), true)).toBe("enemy");
  });
});
