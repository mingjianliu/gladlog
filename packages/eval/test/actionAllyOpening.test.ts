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
  makeHealEvent,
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
    heal = "",
    recipient = other,
    source = actor,
    tracked = false,
    side = "0",
    aura = "",
    cast = "",
    at = 300,
    pvp = [],
    rawPvp = pvp.join(","),
    carried = actor + ",465,1",
    missingThird = false,
    rosterOffset = 0,
    query = 1500,
    gap = false,
    cleanup = false,
  }: {
    heal?: string;
    recipient?: string;
    source?: string;
    tracked?: boolean;
    side?: string;
    aura?: string;
    cast?: string;
    at?: number;
    pvp?: string[];
    rawPvp?: string;
    carried?: string;
    missingThird?: boolean;
    rosterOffset?: number;
    query?: number;
    gap?: boolean;
    cleanup?: boolean;
  } = {},
) {
  const { spec, class: cls, id1, id2 } = kit;
  const auras = (dest: string) => aura && recipient === dest
    ? [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, aura, start + at, source, dest, "BUFF")]
    : [];
  const u = makeUnit(actor, {
    auraEvents: auras(actor),
    spec,
    class: cls,
    info: { teamId: "0", talents: [{ id1, id2, count: 1 }], pvpTalents: pvp },
    healOut: heal
      ? [{ ...makeHealEvent(start + at, source, 1), spellId: heal, destUnitId: recipient }]
      : [],
    spellCastEvents: cast
      ? [makeSpellCastEvent(cast, start + at, other, "other", actor)]
      : [],
  });
  const target = makeUnit(ally, { info: { teamId: side }, auraEvents: auras(ally) });
  const third = makeUnit(other, { info: { teamId: "0" }, auraEvents: auras(other) });
  const rawLines = [
    stamp + "  ARENA_MATCH_START,572,42,3v3,0",
    stamp + "  COMBATANT_INFO," + actor + ",0,0",
    stamp + "  COMBATANT_INFO," + ally + "," + side + ",0",
  ];
  if (id === "410358") {
    const roster = (guid: string, team: string, auras = actor + ",465,1") =>
      stamp.replace(".000", "." + String(rosterOffset).padStart(3, "0")) +
      "  COMBATANT_INFO," + guid + "," + team + "," + "0,".repeat(22) +
      (guid === actor ? spec + ",[(76046,96174,1)],(" + rawPvp + ")" : "65,[],()") +
      ",[(42,100,(),(),())],[" + auras + "],0,0";
    rawLines.splice(1, 2, roster(actor, "0"), roster(ally, side));
    if (!missingThird) rawLines.push(roster(other, "0", carried));
    if (cleanup) rawLines.splice(1, 0,
      "11/30/2026 20:09:59.999-8  SPELL_AURA_REMOVED," + other);
  }
  for (let ms = 4000; ms < query; ms += 4000) {
    if (gap && ms === 8000) continue;
    const time = new Date(start + ms - 8 * 3600000).toISOString().slice(11, 23);
    rawLines.push("11/30/2026 " + time + "-8  SPELL_DAMAGE," + other);
  }
  const combat = {
    startTime: start,
    endTime: start + Math.max(50000, query + 1000),
    units: { [actor]: u, [ally]: target, [other]: third },
    rawLines,
  } as unknown as AtomicArenaCombat;
  return buildActionCooldown(combat, u, historyClock(start, rawLines))(
    id,
    start + query,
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
  const wrongSide = open({ side: "1" });
  expect(wrongSide).toMatchObject({ code: "arena-gate", state: "supported" });
  expect(wrongSide.refs).not.toContain("active-talent:1044");
  expect(selected(wrongSide)).toBe(false);
  expect(selected(open({ side: "?" }))).toBe(false);
  expect(selected(open({ aura: "1044", at: 1500 }))).toBe(false);
  expect(selected(open({ aura: "1044", at: 1501 }))).toBe(true);
  expect(selected(open({ cast: "1044", at: 1500 }))).toBe(false);
  expect(selected(open({ cast: "1044", at: 1501 }))).toBe(true);
  expect(selected(read("1044", { ...freedom, id2: 0 }, { tracked: true }))).toBe(false);
});

const rally = {
  spec: CombatUnitSpec.Warrior_Arms,
  class: CombatUnitClass.Warrior,
  id1: 90331,
  id2: 112188,
};
const hymn = {
  spec: CombatUnitSpec.Priest_Holy,
  class: CombatUnitClass.Priest,
  id1: 82621,
  id2: 103755,
};
it("keeps the timer separate from receipts on any recipient through this instant", () => {
  for (const [id, kit, receipt] of [
    ["97462", rally, { aura: "97463" }],
    ["64843", hymn, { heal: "64844" }],
    ["194509", radiance, { heal: "194509" }],
    ["194509", radiance, { cast: "472433" }],
  ] as const) {
    const check = (options: Parameters<typeof read>[2]) => {
      const gate = read(id, kit, { tracked: true, ...options });
      expect(gate).toMatchObject({ code: "arena-gate", state: "supported" });
      return selectedFollowUp(actor, id, start + 1500, [gate]);
    };
    for (const recipient of "cast" in receipt ? [other] : [actor, ally, other]) {
      expect(check({ ...receipt, recipient, at: 1501 })).toBe(true);
      expect(check({ ...receipt, recipient, at: 1500 })).toBe(false);
      expect(check({ ...receipt, recipient, at: 500 })).toBe(false);
      if (!("cast" in receipt))
        expect(check({ ...receipt, recipient, at: 500, source: other })).toBe(true);
    }
  }
});

const shellKit = {
  spec: CombatUnitSpec.DeathKnight_Unholy,
  class: CombatUnitClass.DeathKnight,
  id1: 76046,
  id2: 96174,
};

it("proves the selected Spellwarden shell from the opening roster without a later cast", () => {
  const gate = read("410358", shellKit, { pvp: ["410320"] });
  expect(gate).toMatchObject({
    state: "supported", code: "opening-roster",
    refs: expect.arrayContaining(["selected-pvp:410320/410358", "timer-ms:30000"]),
  });
  expect(read("410358", shellKit, { pvp: ["410320"], carried: "" }).state).toBe("supported");
  const tracked = read("410358", shellKit, { pvp: ["410320"], tracked: true });
  for (const proof of [gate, tracked]) {
    expect(selectedFollowUp(actor, "410358", start + 1500, [proof])).toBe(false);
  }
  for (const opts of [{ side: "1" }, { rawPvp: "0" }, { missingThird: true }, { carried: "broken" },
    { carried: actor + ",48707,1" }, { carried: actor + ",410358,1" }]) {
    expect(read("410358", shellKit, { pvp: ["410320"], ...opts }).state).not.toBe("supported");
  }
  expect(read("410358", shellKit, { rawPvp: "410320" }).state).not.toBe("supported");
});

it("withholds Spellwarden opening on a same-source receipt, including another recipient", () => {
  const query = (opts: Parameters<typeof read>[2]) =>
    read("410358", shellKit, { pvp: ["410320"], ...opts }).state;
  for (const id of ["410358", "48707"]) {
    expect(query({ cast: id, at: 1500 })).not.toBe("supported");
    expect(query({ cast: id, at: 1501 })).toBe("supported");
    expect(query({ aura: id, at: 500 })).not.toBe("supported");
    expect(query({ aura: id, source: "0000000000000000" })).not.toBe("supported");
    expect(query({ carried: "0000000000000000," + id + ",1" })).not.toBe("supported");
    for (const recipient of [actor, ally, other]) {
      expect(query({ aura: id, at: 1500, recipient })).not.toBe("supported");
      expect(query({ aura: id, at: 1501, recipient })).toBe("supported");
      expect(query({ aura: id, at: 1500, recipient, source: ally })).toBe("supported");
    }
  }
});

it("uses the witnessed roster batch even across opening aura cleanup", () => {
  const query = (rosterOffset: number, cleanup = false) =>
    read("410358", shellKit, { pvp: ["410320"], rosterOffset, cleanup }).state;
  expect(query(0, true)).toBe("supported");
  expect(query(1)).toBe("supported");
  expect(query(2)).toBe("supported");
  expect(query(3)).toBe("unknown");
});

it("preserves elapsed timers but requires independent selection for a later rescue", () => {
  const late = 193000;
  const check = (opts: Parameters<typeof read>[2]) => {
    const gate = read("97462", rally, { tracked: true, query: late, ...opts });
    expect(gate).toMatchObject({ code: "elapsed", state: "supported" });
    const selected = selectedFollowUp(actor, "97462", start + late, [gate], ally);
    if (selected) expect(gate.refs).toContain("ally-relative-line:3:" + ally);
    return selected;
  };
  expect(check({})).toBe(true);
  expect(check({ side: "1" })).toBe(false);
  expect(check({ side: "?" })).toBe(false);
  for (const recipient of [actor, ally, other]) {
    expect(check({ recipient, aura: "97463", at: late + 1 })).toBe(true);
    expect(check({ recipient, aura: "97463", at: late })).toBe(false);
    expect(check({ recipient, aura: "97463", at: 500 })).toBe(false);
  }
  const gapped = read("97462", rally, { tracked: true, query: late, gap: true });
  expect(gapped).toMatchObject({ code: "elapsed", state: "supported" });
  expect(gapped.refs).not.toContain("selection:opening-roster");
  expect(selectedFollowUp(actor, "97462", start + late, [gapped], ally)).toBe(false);
  const future = read("97462", rally, { tracked: true, query: late, cast: "97462", at: late + 1 });
  expect(future).toMatchObject({ code: "elapsed", state: "supported" });
  expect(selectedFollowUp(actor, "97462", start + late, [future], ally)).toBe(true);
});

it("checks companion rows and their caster separately from elapsed time", () => {
  const query = 193000;
  for (const [id, kit, receipt] of [
    ["97462", rally, { aura: "97463" }],
    ["64843", hymn, { heal: "64844" }],
    ["194509", radiance, { heal: "194509" }],
    ["194509", radiance, { cast: "472433" }],
  ] as const) {
    for (const recipient of "cast" in receipt ? [other] : [actor, ally, other]) {
      const selected = (at: number, source = actor) => {
        const gate = read(id, kit, { ...receipt, recipient, at, source, tracked: true, query });
        return selectedFollowUp(actor, id, start + query, [gate], ally);
      };
      expect(selected(query + 1)).toBe(true);
      expect(selected(query)).toBe(false);
      expect(selected(500)).toBe(false);
      if (!("cast" in receipt)) expect(selected(500, other)).toBe(true);
    }
  }
});
