/**
 * The action stack dates a Havoc Metamorphosis where the prompt's ledger does
 * (`castRowActivationMs`): at the form it opened, not at the landing row the
 * press is logged by 0.3–1 s later. Between the two the stack does not know
 * yet, and does not call the button ready.
 */
import {
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import { stackCooldownAt } from "../src/actionWindows/stackProvider";
import { buildResourceSnapshot } from "../src/context/resourceSnapshot";
import { ensureAnalysisData } from "../src/data/ensure";
import { makeReplayCooldown } from "../src/utils/replayCooldown";
import { stackRoundOfUnit } from "../src/utils/stackReadiness";
import { makeAuraEvent } from "./ported/testHelpers";
import { cast, entryOf, HERO, round, START } from "./support/stackRounds";

const META = "191427";
const LANDING = "200166";
const EYE_BEAM = "198013";
const DEMONIC = [{ id1: 90922, id2: 112831, count: 1 }];
const NO_DEMONIC = [{ id1: 93015, id2: 115246, count: 1 }];
let restore = () => {};
beforeAll(() => ensureAnalysisData());
beforeEach(() => {
  restore = setActionStack("D");
});
afterEach(() => restore());

const form = (s: number, event = LogEvent.SPELL_AURA_APPLIED) =>
  makeAuraEvent(event, "162264", START + s * 1000, HERO, HERO, "BUFF");
function hunter(
  auras: ReturnType<typeof form>[],
  casts: Array<[id: string, s: number]>,
  talents = DEMONIC,
  endS = 240,
) {
  const combat = round(
    {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: { teamId: "0", talents, pvpTalents: [] } as never,
      auraEvents: auras,
      spellCastEvents: casts.map(([id, s]) => cast(id, s)),
    },
    { endS },
  );
  const unit = combat.units[HERO]!;
  // as the stack asks; the product's own readers keep the landing row's date
  const replay = makeReplayCooldown(combat, unit, undefined, undefined, undefined, { landings: true });
  return {
    combat,
    stack: (s: number) =>
      stackCooldownAt(stackRoundOfUnit(unit)!, HERO, META, START + s * 1000, HERO, "after"),
    replay: (s: number, mode: "live" | "review") =>
      replay(START + s * 1000, mode).find((r) => r.id === META),
  };
}

describe("行动栈:浩劫恶魔变形按形态升起的时刻记冷却", () => {
  it("和旧台账同一个按下时刻,冷却从那里起算", () => {
    const h = hunter([form(20)], [[LANDING, 20.96]]);
    expect(entryOf(h.combat, META).casts.map((c) => c.timeSeconds)).toEqual([20]);
    const said = h.replay(40, "live");
    expect(said?.pressMs).toBe(START + 20_000);
    expect(h.stack(40)).toMatchObject({ state: "down", readyMs: said!.readyMs });
    expect((said!.readyMs! - START) / 1000).toBe(20 + entryOf(h.combat, META).cooldownSeconds);
  });

  it("落地行出现之前,实时读法不知道这一次,行动栈也不说好了", () => {
    const h = hunter([form(20)], [[LANDING, 20.96]]);
    expect(h.replay(20.5, "live")?.pressMs ?? null).toBeNull();
    expect(h.replay(20.5, "review")?.pressMs).toBe(START + 20_000);
    expect(h.replay(20.96, "live")?.pressMs).toBe(START + 20_000);
    expect(h.stack(20.5)).toEqual({ state: "unknown", code: "press-landing-due" });
    expect(h.stack(19.9)?.code).not.toBe("press-landing-due");
  });

  it("眼棱开出的形态不是按下:不记消费,也不留疑问", () => {
    const h = hunter([form(20)], [[EYE_BEAM, 20.05]]);
    expect(h.replay(40, "review")?.pressMs ?? null).toBeNull();
    expect(h.stack(20.5)?.code).not.toBe("press-landing-due");
    expect(h.stack(40)).toEqual(hunter([], []).stack(40));
  });

  it("没有恶魔化天赋时眼棱解释不了形态;只有落地行时用落地行", () => {
    const own = hunter([form(20)], [[EYE_BEAM, 20.05], [LANDING, 20.96]], NO_DEMONIC);
    expect(own.replay(40, "live")?.pressMs).toBe(START + 20_000);
    expect(hunter([], [[LANDING, 20.96]]).replay(40, "live")?.pressMs).toBe(START + 20_960);
  });

  it("上一次还没转好时又升起形态:照旧是「没好」,疑问只压「好了」", () => {
    // a Demonic form is up at 104.332; its Eye Beam is logged 1 ms later
    const h = hunter(
      [form(29.554), form(104.332)],
      [[LANDING, 30.513], [EYE_BEAM, 104.333]],
    );
    for (const s of [104.331, 104.332, 104.333])
      expect(h.stack(s)).toMatchObject({ state: "down", readyMs: START + 149_554 });
  });

  it("日志直接写了按钮成功:那就是按下,不等落地", () => {
    const h = hunter([form(20)], [[META, 20]]);
    for (const s of [20, 20.3, 21])
      expect(h.stack(s)).toMatchObject({ state: "down", readyMs: START + 140_000 });
  });

  it("形态里再按一次:刷新行就是按下时刻", () => {
    const h = hunter(
      [form(20), form(23, LogEvent.SPELL_AURA_REFRESH)],
      [[EYE_BEAM, 20.05], [LANDING, 23.9]],
    );
    expect(h.replay(40, "live")?.pressMs).toBe(START + 23_000);
  });

  /** The real order of the round the rows were found in (3v3, 2026-12): a
   * press, its recharge, a Demonic form 1.8 s before the second press, and
   * that press 0.96 s before its landing row. */
  describe("真实对局的两次按键:第二次按下时第一次已经转好", () => {
    const { SPELL_AURA_REMOVED: OFF } = LogEvent;
    const auras = [form(29.554), form(49.6, OFF), form(179.298), form(181.08, OFF), form(181.08)];
    const casts: Array<[string, number]> = [
      [LANDING, 30.513],
      [EYE_BEAM, 179.299],
    ];
    let full: ReturnType<typeof hunter>;
    let before: ReturnType<typeof hunter>;
    beforeEach(() => {
      full = hunter(auras, [...casts, [LANDING, 182.039]]);
      before = hunter(auras, casts);
    });
    const at = [170, 179.298, 179.299, 181.079, 181.5, 182.038];

    it("跃起期间行动栈和实时回放都不说好了,落地行出现后才说没好", () => {
      expect(full.stack(170)?.state).toBe("ready");
      expect(full.replay(170, "live")?.state).toBe("ready-modeled");
      expect(full.stack(181.5)).toEqual({ state: "unknown", code: "press-landing-due" });
      expect(full.replay(181.5, "live")).toMatchObject({ state: "unknown", readyMs: null });
      expect(full.stack(182.039)).toMatchObject({ state: "down", readyMs: START + 301_080 });
      expect(full.replay(182.039, "live")).toMatchObject({
        state: "on-cooldown-modeled",
        pressMs: START + 181_080,
      });
    });

    it("落地行以前的答案不看落地行:有没有它都一样", () => {
      expect(at.map((s) => full.stack(s))).toEqual(at.map((s) => before.stack(s)));
      const live = (h: typeof full, s: number) => {
        const { nextPressMs: _later, ...said } = h.replay(s, "live")!;
        return said;
      };
      expect(at.map((s) => live(full, s))).toEqual(at.map((s) => live(before, s)));
    });

    it("回看知道这一次:3:01 的资源行写在转", () => {
      expect(full.replay(181.5, "review")).toMatchObject({
        state: "on-cooldown-modeled",
        pressMs: START + 181_080,
      });
      const row = buildResourceSnapshot({
        timeSeconds: 181.5,
        ownerName: "Me",
        ownerSpec: "Havoc Demon Hunter",
        ownerCDs: [entryOf(full.combat, META)],
        teammateCDs: [],
        ccTrinketSummaries: [],
        enemyCDTimeline: { players: [], alignedBurstWindows: [], enemyCDs: [] } as never,
        ownerUnit: full.combat.units[HERO]!,
      });
      expect(row).toMatch(/rdy:—\s+cd:Metamorphosis\(120s\)/);
    });

    it("回合在落地行以前结束:没有这次按下", () => {
      const over = hunter(auras, casts, DEMONIC, 181.5);
      expect(over.replay(181.5, "review")?.pressMs).toBe(START + 29_554);
    });
  });
});
