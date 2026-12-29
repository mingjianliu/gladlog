import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import items from "../../analysis/src/data/trinketItemIds.json";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildOpeningProbe } from "../scripts/roundState/actionOpening";

const start = parseRawTimestamp("11/30/2026 20:10:00.000-8")!;
const actor = "Player-1";
const ally = "Player-2";
const paladin = "Player-3";
const timestamp = (ms: number) => {
  const t = new Date(start + ms - 8 * 3600000).toISOString();
  return "11/30/2026 " + t.slice(11, 23) + "-8";
};
const line = (when: number, event: string) => timestamp(when) + "  " + event;
const gate = line(0, "ARENA_MATCH_START,572,42,Rated Solo Shuffle,0");
const roster = line(2, "COMBATANT_INFO," + actor);
const tick = (when: number) => line(when, "SPELL_DAMAGE,Player-2");
const opening = [
  gate,
  line(-1, "SPELL_AURA_REMOVED,Player-2"),
  roster,
  tick(1200),
  tick(4500),
];

function fixture(
  rawLines = opening,
  changes: Parameters<typeof makeUnit>[1] = {},
  targetChanges: Parameters<typeof makeUnit>[1] = {},
) {
  const unit = makeUnit(actor, {
    spec: CombatUnitSpec.Paladin_Holy,
    class: CombatUnitClass.Paladin,
    info: {
      equipment: Array.from({ length: 14 }, (_, index) => ({
        id: index === 12 ? items.gladiatorItemIds[0] : "0",
      })),
    },
    ...changes,
  }) as ICombatUnit;
  const target = makeUnit(ally, targetChanges) as ICombatUnit;
  const caster = makeUnit(paladin, {
    spec: CombatUnitSpec.Paladin_Holy,
  }) as ICombatUnit;
  return buildOpeningProbe(
    {
      startTime: start,
      endTime: start + 20000,
      rawLines,
      units: { [actor]: unit, [ally]: target, [paladin]: caster },
    } as unknown as AtomicArenaCombat,
    unit,
  );
}

describe("开局证据按原始行序与查询时点判断", () => {
  it("接受同批 +2ms roster 和 -1ms 清光环，查询前没有 roster 时仍未知", () => {
    const model = fixture();
    expect(model("1022", start + 1, ally, false, 180000)).toBeUndefined();
    expect(model("1022", start + 1800, ally, false, 180000)).toMatchObject({
      state: "supported",
      code: "opening-roster",
    });
    expect(model("336126", start + 1800, actor, true, 90000)).toMatchObject({
      state: "supported",
      code: "opening-roster-trinket",
    });
  });

  it("开局后按过和徽章共享锁的种族技能，锁没过时徽章读成受限——只有自身增益、没有施法行的也一样", () => {
    // control: Will to Survive is logged as a cast
    const willToSurvive = makeSpellCastEvent(
      "59752",
      start + 1300,
      actor,
      actor,
      actor,
    );
    expect(
      fixture(opening, { spellCastEvents: [willToSurvive] })(
        "336126",
        start + 1800,
        actor,
        true,
        90000,
      ),
    ).toMatchObject({ state: "restricted", code: "opening-racial-lock" });
    // Stoneform / Fireblood: the game logs no cast, only the buff going up
    for (const buff of ["65116", "273104"]) {
      const applied = makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        buff,
        start + 1300,
        actor,
        actor,
        "BUFF",
      );
      const model = fixture(opening, { auraEvents: [applied] });
      // not yet pressed: the roster reading stands
      expect(
        model("336126", start + 1250, actor, true, 90000),
        buff,
      ).toMatchObject({ state: "supported", code: "opening-roster-trinket" });
      const locked = model("336126", start + 1800, actor, true, 90000);
      expect(locked, buff).toMatchObject({
        state: "restricted",
        code: "opening-racial-lock",
      });
      // the witness is the buff's own row
      expect(locked?.refs.at(-1)).toContain(String(applied.logLine.lineIndex));
    }
  });

  it("种族技能的施法行在查询之后才记下来时不提前读成受限，重新列出的增益也不延长锁", () => {
    // Will to Survive: its own buff at 1.300 s, the cast row at 1.400 s
    const buff = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      "59752",
      start + 1300,
      actor,
      actor,
      "BUFF",
    );
    const press = makeSpellCastEvent(
      "59752",
      start + 1400,
      actor,
      actor,
      actor,
    );
    const full = fixture(opening, {
      auraEvents: [buff],
      spellCastEvents: [press],
    });
    const prefix = fixture(opening, { auraEvents: [buff] });
    expect(full("336126", start + 1350, actor, true, 90000)).toEqual(
      prefix("336126", start + 1350, actor, true, 90000),
    );
    expect(full("336126", start + 1450, actor, true, 90000)).toMatchObject({
      state: "restricted",
      code: "opening-racial-lock",
    });
    // Stoneform listed again while up: one press, one lock
    const stoneform = (ms: number) =>
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "65116",
        start + ms,
        actor,
        actor,
        "BUFF",
      );
    const first = stoneform(1300);
    const again = stoneform(3300);
    const relisted = fixture(opening, { auraEvents: [first, again] });
    const locked = relisted("336126", start + 4400, actor, true, 90000);
    expect(locked).toMatchObject({ code: "opening-racial-lock" });
    expect(locked?.refs.at(-1)).toContain(String(first.logLine.lineIndex));
  });

  it("增益在开局前 1 毫秒挂上、开局后又被列出一次：徽章仍读成受限", () => {
    for (const buffId of ["65116", "273104"]) {
      const row = (ms: number) =>
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          buffId,
          start + ms,
          actor,
          actor,
          "BUFF",
        );
      const again = row(1300);
      const model = fixture(opening, { auraEvents: [row(-1), again] });
      const locked = model("336126", start + 2000, actor, true, 90000);
      expect(locked, buffId).toMatchObject({
        state: "restricted",
        code: "opening-racial-lock",
      });
      expect(locked?.refs.at(-1)).toContain(String(again.logLine.lineIndex));
    }
  });

  it("首个战斗动作后的 roster 不属于开局，晚事件也不能跨缺口补证据", () => {
    expect(
      fixture([gate, tick(1), roster, tick(1000)])(
        "1022",
        start + 1500,
        ally,
        false,
        180000,
      ),
    ).toBeUndefined();
    const short = fixture([gate, roster, tick(1500)]);
    const full = fixture([gate, roster, tick(1500), tick(10500)]);
    expect(full("1022", start + 1600, ally, false, 180000)).toEqual(
      short("1022", start + 1600, ally, false, 180000),
    );
    expect(full("1022", start + 10600, ally, false, 180000)).toBeUndefined();
  });

  it("自己的同批免疫光环不证明按键受限，先前独立批次仍可以证明", () => {
    const applied = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      "41425",
      start + 4499,
      actor,
      actor,
    );
    const futurePress = makeSpellCastEvent(
      "45438",
      start + 4501,
      actor,
      "Paladin",
      actor,
    );
    const hint = fixture(opening, {
      auraEvents: [applied],
      spellCastEvents: [futurePress],
    });
    expect(hint("45438", start + 4500, actor, false, 180000)).toBeUndefined();
    expect(hint("45438", start + 4500, actor, false, 180000)).toEqual(
      fixture(opening, { auraEvents: [applied] })(
        "45438",
        start + 4500,
        actor,
        false,
        180000,
      ),
    );
    const older = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      "41425",
      start + 1200,
      actor,
      actor,
    );
    expect(
      fixture(opening, { auraEvents: [older] })(
        "45438",
        start + 4500,
        actor,
        false,
        180000,
      ),
    ).toMatchObject({ state: "restricted", code: "hypothermia-active" });
  });

  it("只使用已观测的同一共享充能消费，不能先拿未来消耗否定就绪", () => {
    const shared = makeSpellCastEvent(
      "204018",
      start + 2500,
      paladin,
      "Target",
      actor,
    );
    const read = fixture(opening, { spellCastEvents: [shared] });
    expect(read("1022", start + 2400, ally, false, 300000)).toMatchObject({
      state: "supported",
      code: "opening-roster",
    });
    expect(read("1022", start + 2600, ally, false, 300000)).toBeUndefined();
    const after = read("1022", start + 4500, ally, false, 300000);
    expect(after?.state).not.toBe("supported");
  });

  it("按受者活动 Forbearance 区分到期与同批，未来移除不提前解除", () => {
    const open = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      "25771",
      start + 1200,
      paladin,
      ally,
    );
    const close = makeAuraEvent(
      LogEvent.SPELL_AURA_REMOVED,
      "25771",
      start + 4510,
      paladin,
      ally,
    );
    const read = fixture(opening, {}, { auraEvents: [open, close] });
    expect(read("1022", start + 4500, ally, false, 180000)).toMatchObject({
      state: "restricted",
      code: "forbearance-active",
    });
    expect(read("1022", start + 4515, ally, false, 180000)).toMatchObject({
      state: "supported",
      code: "opening-roster",
    });
    const ownAura = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      "25771",
      start + 4498,
      actor,
      ally,
    );
    expect(
      fixture(opening, {}, { auraEvents: [ownAura] })(
        "1022",
        start + 4500,
        ally,
        false,
        180000,
      ),
    ).toBeUndefined();
  });
});
