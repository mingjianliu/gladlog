import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  buildActionCooldown,
  historyClock,
} from "../scripts/roundState/actionCooldown";
import { selectedFollowUp } from "../scripts/roundState/actionSequence";

const actor = "Player-1",
  ally = "Player-2",
  other = "Player-3";
const stamp = "11/30/2026 20:10:00.000-8",
  start = parseRawTimestamp(stamp)!;
const freedom = {
  spec: CombatUnitSpec.Paladin_Retribution,
  class: CombatUnitClass.Paladin,
  id1: 81631,
  id2: 128251,
};
const radiance = {
  spec: CombatUnitSpec.Priest_Discipline,
  class: CombatUnitClass.Priest,
  id1: 82593,
  id2: 103722,
};
const growth = {
  spec: CombatUnitSpec.Druid_Restoration,
  class: CombatUnitClass.Druid,
  id1: 82205,
  id2: 103283,
};
function read(
  id: string,
  kit: typeof freedom,
  {
    tracked = false,
    side = "0",
    aura = "",
    cast = "",
    at = 300,
    pvp = [],
  }: {
    tracked?: boolean;
    side?: string;
    aura?: string;
    cast?: string;
    at?: number;
    pvp?: string[];
  } = {},
) {
  const { spec, class: cls, id1, id2 } = kit;
  const u = makeUnit(actor, {
    spec,
    class: cls,
    info: { teamId: "0", talents: [{ id1, id2, count: 1 }], pvpTalents: pvp },
    spellCastEvents: cast
      ? [makeSpellCastEvent(cast, start + at, other, "other", actor)]
      : [],
  });
  const target = makeUnit(ally, { info: { teamId: side } });
  const third = makeUnit(other, {
    info: { teamId: "0" },
    auraEvents: aura
      ? [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            aura,
            start + at,
            actor,
            other,
            "BUFF",
          ),
        ]
      : [],
  });
  const rawLines = [
    stamp + "  ARENA_MATCH_START,572,42,3v3,0",
    stamp + "  COMBATANT_INFO," + actor + ",0,0",
    stamp + "  COMBATANT_INFO," + ally + "," + side + ",0",
  ];
  const combat = {
    startTime: start,
    endTime: start + 50000,
    units: { [actor]: u, [ally]: target, [other]: third },
    rawLines,
  } as unknown as AtomicArenaCombat;
  return buildActionCooldown(combat, u, historyClock(start, rawLines))(
    id,
    start + 1500,
    tracked ? {
      id, name: id, kind: "defensive", state: "unknown", pressMs: null,
      readyMs: null, basis: "no prior observed spend",
    } : undefined,
    undefined,
    ally,
  );
}
beforeAll(async () => {
  await ensureAnalysisData();
});
it("opens a selected ally button from its actual active node and choice", () => {
  for (const [id, kit] of [
    ["1044", freedom],
    ["194509", radiance],
    ["48438", growth],
  ] as const) {
    expect(read(id, kit)).toMatchObject({
      state: "supported",
      code: "opening-roster",
      refs: expect.arrayContaining(["active-talent:" + id]),
    });
    expect(read(id, kit, { side: "1" }).state).toBe("unknown");
    expect(read(id, kit, { side: "?" }).state).toBe("unknown");
  }
  expect(read("1044", { ...freedom, id2: 0 }).state).toBe("unknown");
  expect(read("48438", growth, { pvp: ["473909"] }).state).not.toBe(
    "supported",
  );
});
it("a previous recipient or a possible companion is not a clear opening", () => {
  expect(read("1044", freedom, { aura: "1044" }).state).toBe("unknown");
  expect(read("1044", freedom, { aura: "1044", at: 1501 }).state).toBe(
    "supported",
  );
  expect(read("194509", radiance, { cast: "472433" }).state).toBe("unknown");
  expect(read("194509", radiance, { cast: "472433", at: 1501 }).state).toBe(
    "supported",
  );
});

it("retains independent ally selection proof alongside a defensive timer", () => {
  const open = (opts: Parameters<typeof read>[2] = {}) =>
    read("1044", freedom, { tracked: true, ...opts });
  const selected = (gate: ReturnType<typeof read>) =>
    selectedFollowUp(actor, "1044", start + 1500, [gate]);
  expect(open()).toMatchObject({ state: "supported", code: "arena-gate" });
  expect(selected(open())).toBe(true);
  expect(selected(open({ side: "1" }))).toBe(false);
  expect(selected(open({ side: "?" }))).toBe(false);
  expect(selected(open({ aura: "1044", at: 1500 }))).toBe(false);
  expect(selected(open({ aura: "1044", at: 1501 }))).toBe(true);
  expect(selected(open({ cast: "1044", at: 1500 }))).toBe(false);
  expect(selected(open({ cast: "1044", at: 1501 }))).toBe(true);
  expect(selected(read("1044", { ...freedom, id2: 0 }, { tracked: true }))).toBe(false);
});
