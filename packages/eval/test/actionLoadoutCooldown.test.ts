import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeHealEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  buildActionCooldown,
  historyClock,
} from "../scripts/roundState/actionCooldown";

const actor = "Player-1";
const stamp = (time: string) => "11/30/2026 20:10:" + time + "-8";
const start = parseRawTimestamp(stamp("00.000"))!;
const gate =
  stamp("00.000") + "  ARENA_MATCH_START,572,42,Rated Solo Shuffle,0";
const roster = stamp("00.002") + "  COMBATANT_INFO," + actor;
const rogue = {
  spec: CombatUnitSpec.Rogue_Assassination,
  class: CombatUnitClass.Rogue,
  info: { talents: [{ id1: 90740, id2: 112630, count: 1 }] },
};
const druid = {
  spec: CombatUnitSpec.Druid_Restoration,
  class: CombatUnitClass.Druid,
  info: { talents: [{ id1: 82220, id2: 103298, count: 1 }] },
};
function fixture(
  changes: Parameters<typeof makeUnit>[1] = {},
  rawLines = [gate, roster],
) {
  const u = makeUnit(actor, { ...rogue, ...changes }) as ICombatUnit;
  const combat = {
    units: { [actor]: u },
    startTime: start,
    endTime: start + 60000,
    rawLines,
  } as unknown as AtomicArenaCombat;
  const query = buildActionCooldown(combat, u, historyClock(start, rawLines));
  return (id = "185311", target = actor, ms = 1500) =>
    query(id, start + ms, undefined, undefined, target);
}
beforeAll(async () => {
  await ensureAnalysisData();
});
describe("self-heal timer before any witnessed press", () => {
  it("derives the same class timer with or without a later Crimson Vial", () => {
    const read = fixture()();
    expect(read).toMatchObject({ code: "opening-roster", state: "supported" });
    expect(
      fixture({
        spellCastEvents: [
          makeSpellCastEvent("185311", start + 1501, actor, "player", actor),
        ],
      })(),
    ).toEqual(read);
  });
  it("requires a positive active selection for the talented heal", () => {
    expect(fixture(druid)("22842")).toMatchObject({
      code: "opening-roster",
      state: "supported",
    });
    expect(
      fixture({
        ...druid,
        info: { talents: [{ id1: 82199, id2: 103277, count: 1 }] },
      })("22842").state,
    ).not.toBe("supported");
  });
  it("does not manufacture class access, item inventory or a target", () => {
    for (const read of [
      fixture(druid)(),
      fixture({ class: CombatUnitClass.Druid })(),
      fixture({ info: { talents: [] } })(),
      fixture()("6262"),
      fixture()("452930"),
      fixture()("185311", "Player-2"),
    ])
      expect(read.state).toBe("unknown");
  });
  it("vetoes prior effects, boundary casts and incomplete opening history", () => {
    for (const read of [
      fixture({}, [gate])(),
      fixture({}, [roster])(),
      fixture()("185311", actor, 1),
      fixture()("185311", actor, 6100),
      fixture({
        spellCastEvents: [
          makeSpellCastEvent("185311", start + 1500, actor, "player", actor),
        ],
      })(),
      fixture({
        healOut: [
          {
            ...makeHealEvent(start + 200, actor, 200),
            spellId: "185311",
            destUnitId: actor,
          },
        ],
      })(),
      fixture({
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "185311",
            start + 300,
            actor,
            actor,
          ),
        ],
      })(),
    ])
      expect(read.state).toBe("unknown");
  });
});
