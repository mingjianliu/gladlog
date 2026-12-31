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
) {
  const combat = round(
    {
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: { teamId: "0", talents, pvpTalents: [] } as never,
      auraEvents: auras,
      spellCastEvents: casts.map(([id, s]) => cast(id, s)),
    },
    { endS: 240 },
  );
  const unit = combat.units[HERO]!;
  const replay = makeReplayCooldown(combat, unit);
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

  it("形态里再按一次:刷新行就是按下时刻", () => {
    const h = hunter(
      [form(20), form(23, LogEvent.SPELL_AURA_REFRESH)],
      [[EYE_BEAM, 20.05], [LANDING, 23.9]],
    );
    expect(h.replay(40, "live")?.pressMs).toBe(START + 23_000);
  });
});
