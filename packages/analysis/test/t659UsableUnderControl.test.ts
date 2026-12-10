import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  USABLE_WHILE_CC_GENERATED,
  USABLE_WHILE_STUN_AURA_GENERATED,
} from "../src/data/usableWhileCcGenerated";
import {
  controlLetsPress,
  hardCcLetsPress,
} from "../src/utils/cannotCastIntervals";
import {
  cdAvailableAt,
  CONTROL_ENDING_BUTTON_IDS,
  FULL_SCHOOL_PURGE_IDS,
} from "../src/utils/cooldowns";
import { wasSpellLockedOutThroughWindow } from "../src/utils/deathOutcomeAnalysis";
import {
  ccMechanicOf,
  controlStateOf,
  explicitlyBreaksMechanic,
} from "../src/utils/spellMechanics";

// T659 (user rulings R218 / R219, 2026-12-09): a control is read by its DB2
// aura type as well as its mechanic, and the buttons that end a control
// without a usable-while attribute count where the logs show them ending it.
const HOJ = "853"; // stun aura, stun mechanic
const SAP = "6770";
const GOUGE = "1776";
const PARALYSIS = "115078";
const FREEZING_TRAP = "3355";
const CYCLONE = "33786";
const IMPRISON = "217832";
const SONG_OF_CHI_JI = "198909";
const POLYMORPH = "118";
const INCAP_ROAR = "99";
const BLIND = "2094";
const PSYCHIC_SCREAM = "8122";
const FEAR = "118699";
const MORTAL_COIL = "6789"; // horror
const SLEEP_WALK = "360806";
const SEDUCTION = "6358";
const HEX = "51514";
const MIND_CONTROL = "605";
const CHASTISE_INCAP = "200196";

const BARKSKIN = "22812"; // 163 + 177
const UNENDING_RESOLVE = "104773"; // 163 + 177
const DARK_PACT = "108416"; // 163 + 177 + 178
const PAIN_SUPPRESSION = "33206"; // 378 only
const GUARDIAN_SPIRIT = "47788"; // 378 only
const DIVINE_PROTECTION = "498"; // 378 only
const DIVINE_SHIELD = "642";
const ICE_BLOCK = "45438";
const TURTLE = "186265";
const ICEBOUND = "48792";
const BERSERKER_SHOUT = "384100";
const BERSERKER_RAGE = "18499";
const LICHBORNE = "49039";
const WILL_OF_THE_FORSAKEN = "7744";

const iv = (spellId: string) => ({ spellId, lockout: false });

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T659 / R218 — 控制按光环类型和机制一起读", () => {
  it("controlStateOf：真晕、别的机制的昏迷光环、迷惑光环、恐惧光环", () => {
    expect(controlStateOf(HOJ)).toBe("stunned");
    for (const id of [
      SAP,
      GOUGE,
      PARALYSIS,
      FREEZING_TRAP,
      CYCLONE,
      IMPRISON,
      SONG_OF_CHI_JI,
      CHASTISE_INCAP,
    ])
      expect(controlStateOf(id), id).toBe("stunAura");
    for (const id of [POLYMORPH, INCAP_ROAR, BLIND])
      expect(controlStateOf(id), id).toBe("confused");
    for (const id of [PSYCHIC_SCREAM, FEAR, MORTAL_COIL, SLEEP_WALK, SEDUCTION])
      expect(controlStateOf(id), id).toBe("feared");
    for (const id of [HEX, MIND_CONTROL, "0"])
      expect(controlStateOf(id), id).toBeNull();
  });

  it("生成表：163 子集在 stunned 里，只带 378 的不在子集里", () => {
    for (const id of USABLE_WHILE_STUN_AURA_GENERATED)
      expect(USABLE_WHILE_CC_GENERATED.stunned.has(id), id).toBe(true);
    for (const id of [BARKSKIN, UNENDING_RESOLVE, DARK_PACT])
      expect(USABLE_WHILE_STUN_AURA_GENERATED.has(id), id).toBe(true);
    for (const id of [PAIN_SUPPRESSION, GUARDIAN_SPIRIT, DIVINE_PROTECTION]) {
      expect(USABLE_WHILE_CC_GENERATED.stunned.has(id), id).toBe(true);
      expect(USABLE_WHILE_STUN_AURA_GENERATED.has(id), id).toBe(false);
    }
  });

  it("别的机制的昏迷光环：163 的键能按，只带 378 的不能", () => {
    for (const cc of [
      SAP,
      GOUGE,
      PARALYSIS,
      FREEZING_TRAP,
      CYCLONE,
      IMPRISON,
    ]) {
      expect(hardCcLetsPress(iv(cc), BARKSKIN), cc).toBe(true);
      expect(hardCcLetsPress(iv(cc), DARK_PACT), cc).toBe(true);
      for (const m of [PAIN_SUPPRESSION, GUARDIAN_SPIRIT, DIVINE_PROTECTION])
        expect(hardCcLetsPress(iv(cc), m), `${cc} ${m}`).toBe(false);
    }
  });

  it("迷惑光环（变形术、夺魂咆哮、致盲）：178 的键能按，没有 178 的 163 键不能", () => {
    for (const cc of [POLYMORPH, INCAP_ROAR, BLIND]) {
      expect(hardCcLetsPress(iv(cc), DARK_PACT), cc).toBe(true);
      expect(hardCcLetsPress(iv(cc), BARKSKIN), cc).toBe(false);
      expect(hardCcLetsPress(iv(cc), PAIN_SUPPRESSION), cc).toBe(false);
    }
  });

  it("恐惧光环（恐惧、恐怖、梦游、魅惑）：177 的键能按", () => {
    for (const cc of [PSYCHIC_SCREAM, MORTAL_COIL, SLEEP_WALK, SEDUCTION]) {
      expect(hardCcLetsPress(iv(cc), BARKSKIN), cc).toBe(true);
      expect(hardCcLetsPress(iv(cc), PAIN_SUPPRESSION), cc).toBe(false);
    }
  });

  it("妖术、精神控制：什么都不放行", () => {
    for (const cc of [HEX, MIND_CONTROL])
      for (const id of [BARKSKIN, DARK_PACT, PAIN_SUPPRESSION])
        expect(hardCcLetsPress(iv(cc), id), `${cc} ${id}`).toBe(false);
  });

  it("controlLetsPress：真晕走晕的读法，其余走硬控的读法", () => {
    expect(controlLetsPress(iv(HOJ), PAIN_SUPPRESSION)).toBe(true);
    expect(controlLetsPress(iv(HOJ), BARKSKIN)).toBe(true);
    expect(controlLetsPress(iv(SAP), PAIN_SUPPRESSION)).toBe(false);
    expect(controlLetsPress(iv(SAP), BARKSKIN)).toBe(true);
    expect(controlLetsPress(iv(POLYMORPH), DARK_PACT)).toBe(true);
    // a kick lockout or an interval on a pet lets nothing through
    expect(controlLetsPress({ spellId: SAP, lockout: true }, BARKSKIN)).toBe(
      false,
    );
    expect(
      controlLetsPress(
        { spellId: SAP, lockout: false, onPetId: "p" },
        BARKSKIN,
      ),
    ).toBe(false);
  });
});

describe("T659 / R219 — 没有标志位但能结束控制的键", () => {
  it("名单恰好四个，每个的机制都在自己的 DB2 机制免疫光环上", () => {
    expect([...CONTROL_ENDING_BUTTON_IDS].sort()).toEqual(
      [BERSERKER_SHOUT, BERSERKER_RAGE, LICHBORNE, WILL_OF_THE_FORSAKEN].sort(),
    );
    const fear = ccMechanicOf(FEAR)!;
    for (const id of CONTROL_ENDING_BUTTON_IDS)
      expect(explicitlyBreaksMechanic(id, fear), id).toBe(true);
  });

  it("狂暴怒吼 / 狂暴之怒：恐惧、闷棍、凿击、麻痹、夺魂咆哮下可按；变形、恐怖、真晕下不可", () => {
    for (const id of [BERSERKER_SHOUT, BERSERKER_RAGE]) {
      for (const cc of [
        FEAR,
        PSYCHIC_SCREAM,
        SAP,
        GOUGE,
        PARALYSIS,
        INCAP_ROAR,
      ])
        expect(controlLetsPress(iv(cc), id), `${id} ${cc}`).toBe(true);
      for (const cc of [POLYMORPH, MORTAL_COIL, HOJ, CYCLONE, FREEZING_TRAP])
        expect(controlLetsPress(iv(cc), id), `${id} ${cc}`).toBe(false);
    }
  });

  it("巫妖之躯 / 亡灵意志：恐惧、梦游、精神控制下可按；变形、闷棍、真晕下不可", () => {
    for (const id of [LICHBORNE, WILL_OF_THE_FORSAKEN]) {
      for (const cc of [FEAR, PSYCHIC_SCREAM, SLEEP_WALK, MIND_CONTROL])
        expect(controlLetsPress(iv(cc), id), `${id} ${cc}`).toBe(true);
      for (const cc of [POLYMORPH, SAP, HOJ, CYCLONE])
        expect(controlLetsPress(iv(cc), id), `${id} ${cc}`).toBe(false);
    }
  });

  it("圣盾术 / 寒冰屏障：只有传 lifeSavingCounts 的读者算（R214），那时每种控制都算", () => {
    expect([...FULL_SCHOOL_PURGE_IDS].sort()).toEqual(
      [DIVINE_SHIELD, ICE_BLOCK].sort(),
    );
    for (const id of [DIVINE_SHIELD, ICE_BLOCK]) {
      for (const cc of [
        POLYMORPH,
        BLIND,
        FEAR,
        MORTAL_COIL,
        SLEEP_WALK,
        CYCLONE,
        FREEZING_TRAP,
        SAP,
        PARALYSIS,
        HEX,
        HOJ,
      ]) {
        expect(controlLetsPress(iv(cc), id), `${id} ${cc}`).toBe(false);
        expect(
          controlLetsPress(iv(cc), id, { lifeSavingCounts: true }),
          `${id} ${cc}`,
        ).toBe(true);
      }
      // a charm is not among the rows the logs show them ending
      expect(
        controlLetsPress(iv(MIND_CONTROL), id, { lifeSavingCounts: true }),
      ).toBe(false);
    }
  });

  it("灵龟守护永远不算；冰封之韧只在真晕下算", () => {
    for (const cc of [POLYMORPH, FEAR, SAP, HOJ])
      expect(
        controlLetsPress(iv(cc), TURTLE, { lifeSavingCounts: true }),
        cc,
      ).toBe(false);
    expect(controlLetsPress(iv(HOJ), ICEBOUND)).toBe(true);
    for (const cc of [POLYMORPH, FEAR, SAP])
      expect(
        controlLetsPress(iv(cc), ICEBOUND, { lifeSavingCounts: true }),
        cc,
      ).toBe(false);
  });
});

// codex 85-tk-L12-T659-1 #1: the death line's list asks for the button's own
// pressable time in the window, not whether every control admits it
describe("wasSpellLockedOutThroughWindow：按键自己在致死窗口里的可按时间", () => {
  const BARKSKIN = "22812";
  const lets = (spellId: string) => (ccId: string) =>
    controlLetsPress({ spellId: ccId, lockout: false }, spellId, {
      onSelf: true,
      lifeSavingCounts: true,
    });
  const summary = (ccs: Array<[string, number, number]>) => ({
    playerName: "P",
    ccInstances: ccs.map(([spellId, atSeconds, durationSeconds]) => ({
      spellId,
      atSeconds,
      durationSeconds,
    })) as never,
  });
  it("变形术 15–18 s 接凿击 18–20 s：树皮术在凿击里有 2 s 可按，不算被锁", () => {
    const s = summary([
      [POLYMORPH, 15, 3],
      [GOUGE, 18, 2],
    ]);
    expect(wasSpellLockedOutThroughWindow(s, 20, lets(BARKSKIN))).toBe(false);
    // the whole window under Polymorph: Barkskin has no time
    expect(
      wasSpellLockedOutThroughWindow(
        summary([[POLYMORPH, 10, 10]]),
        20,
        lets(BARKSKIN),
      ),
    ).toBe(true);
  });
  it("整个窗口都是放行它的控制：不算被锁；一个都不放行：被锁", () => {
    expect(
      wasSpellLockedOutThroughWindow(
        summary([[GOUGE, 10, 10]]),
        20,
        lets(BARKSKIN),
      ),
    ).toBe(false);
    expect(
      wasSpellLockedOutThroughWindow(
        summary([[GOUGE, 10, 10]]),
        20,
        () => false,
      ),
    ).toBe(true);
  });
  it("可按的那段时间里按键还在冷却：不算可按（凿击 75–77 s、变形术 77–80 s，树皮术 78 s 才转好）", () => {
    const s = summary([
      [GOUGE, 75, 2],
      [POLYMORPH, 77, 3],
    ]);
    // a ledger entry cast at 18 s on a 60 s cooldown: back at 78 s
    const cd = {
      spellId: BARKSKIN,
      cooldownSeconds: 60,
      casts: [{ timeSeconds: 18 }],
      availableWindows: [],
    } as never;
    expect(cdAvailableAt(cd, 76)).toBe(false);
    expect(cdAvailableAt(cd, 79)).toBe(true);
    expect(
      wasSpellLockedOutThroughWindow(s, 80, lets(BARKSKIN), undefined, cd),
    ).toBe(true);
    // the same window with the button ready throughout: 2 s under the Gouge
    expect(wasSpellLockedOutThroughWindow(s, 80, lets(BARKSKIN))).toBe(false);
  });
});
