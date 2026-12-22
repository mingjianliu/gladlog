import { ensureAnalysisData } from "@gladlog/analysis";
import { nodeMaps } from "@gladlog/analysis/src/data/talentStrings";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ISpellEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  bankStillWaiting,
  buildIdentityProbe,
  radianceTrigger,
} from "../scripts/roundState/actionIdentity";

const start = Date.UTC(2026, 11, 10);
const actor = "Player-1";
beforeAll(async () => {
  await ensureAnalysisData();
}, 60000);

function fixture(
  events: [string, number, string?][],
  spec = CombatUnitSpec.Priest_Discipline,
  cls = CombatUnitClass.Priest,
  resolved = false,
) {
  const classMap = nodeMaps[Number(spec)]?.classNodeMap;
  const node =
    resolved && classMap ? Number(Object.keys(classMap)[0]) : undefined;
  const u = makeUnit(actor, {
    spec,
    class: cls,
    info: {
      pvpTalents: [],
      talents: node ? [{ id1: node, id2: 0, count: 1 }] : [],
    },
    spellCastEvents: events.map(([id, ms, recipient = actor]) =>
      makeSpellCastEvent(id, start + ms, recipient, "recipient", actor),
    ),
  });
  const combat = {
    startTime: start,
    endTime: start + 260000,
    startInfo: { bracket: "3v3" },
    units: { [actor]: u },
  } as unknown as AtomicArenaCombat;
  return buildIdentityProbe(combat, u);
}

it("uses the observed racial and the intervening shared lock, with no future cast leak", () => {
  const base = fixture([
    ["7744", 3000],
    ["336126", 125000],
  ]);
  const future = fixture([
    ["7744", 3000],
    ["336126", 125000],
    ["336126", 170000],
  ]);
  expect(
    base("7744", start + 120000, undefined, "notTracked", start)?.state,
  ).toBe("restricted");
  expect(
    base("7744", start + 130000, undefined, "notTracked", start)?.state,
  ).toBe("restricted");
  expect(
    base("7744", start + 160000, undefined, "notTracked", start)?.state,
  ).toBe("supported");
  expect(
    future("7744", start + 160000, undefined, "notTracked", start),
  ).toEqual(base("7744", start + 160000, undefined, "notTracked", start));
  expect(
    base("7744", start + 160000, undefined, "notTracked", start + 3001),
  ).toBeUndefined();
});

it("uses the 1s standalone interval and will not count a future or same-ms cast", () => {
  const probe = fixture([
    ["131347", 1000],
    ["131347", 2500],
  ]);
  expect(
    probe("131347", start + 1000, undefined, "noTable", start),
  ).toBeUndefined();
  expect(
    probe("131347", start + 1999, undefined, "noTable", start),
  ).toBeUndefined();
  expect(
    probe("131347", start + 2000, undefined, "noTable", start),
  ).toMatchObject({
    state: "supported",
    code: "identity-short-timer",
    refs: expect.arrayContaining(["recovery-ms:1000"]),
  });
  expect(
    probe("131347", start + 2000, undefined, "noTable", start + 1001),
  ).toBeUndefined();
});

it("does not turn 750ms spacing into a Divine Steed charge", () => {
  const probe = fixture(
    [["190784", 1000]],
    CombatUnitSpec.Paladin_Holy,
    CombatUnitClass.Paladin,
    true,
  );
  expect(
    probe("190784", start + 2000, undefined, "noTable", start),
  ).toBeUndefined();
});

it("shares the Germination timer with exactly its same-target Rejuvenation companion", () => {
  const run = (other = "Player-2") =>
    fixture(
      [
        ["155777", 1000, "Player-2"],
        ["774", 1000, other],
      ],
      CombatUnitSpec.Druid_Restoration,
      CombatUnitClass.Druid,
      true,
    );
  expect(
    run()("155777", start + 2100, undefined, "noTable", start),
  ).toMatchObject({
    state: "supported",
    code: "identity-companion-timer",
  });
  expect(
    run("Player-3")("155777", start + 2100, undefined, "noTable", start),
  ).toBeUndefined();
});

it("can use a dated shared cooldown only after the confirmed spender's return", () => {
  const probe = fixture(
    [
      ["17", 1000, "Player-2"],
      ["1253593", 9000, "Player-2"],
    ],
    CombatUnitSpec.Priest_Discipline,
    CombatUnitClass.Priest,
    true,
  );
  expect(
    probe("17", start + 11000, undefined, "press-identity", start),
  ).toMatchObject({ state: "restricted", code: "shared-shield-recovery" });
  expect(
    probe("17", start + 11500, undefined, "press-identity", start),
  ).toBeUndefined();
  expect(
    probe("17", start + 17000, undefined, "press-identity", start),
  ).toMatchObject({
    state: "supported",
    code: "identity-replay",
    refs: expect.arrayContaining([
      "shared:17",
      actor + "@" + (start + 9000) + "/1253593",
    ]),
  });
  expect(
    probe("1253593", start + 17000, undefined, "press-identity", start),
  ).toBeUndefined();
});

it("withholds racial lockouts inside the half-second tolerance", () => {
  const q = fixture([["7744", 3000]]);
  expect(
    q("7744", start + 122998, undefined, "notTracked", start),
  ).toBeUndefined();
  expect(q("7744", start + 122000, undefined, "notTracked", start)?.state).toBe(
    "restricted",
  );
});

it("prices two paid casts, a sequential recharge and its boundary", () => {
  expect(bankStillWaiting([2000], 5000, 14000)).toBe(false);
  expect(bankStillWaiting([2000, 4000], 15499, 14000)).toBe(true);
  expect(bankStillWaiting([2000, 4000], 15500, 14000)).toBe(false);
  expect(bankStillWaiting([2000, 4000, 17000], 29000, 14000)).toBe(true);
  expect(bankStillWaiting([2000, 4000, 17000], 30000, 14000)).toBe(false);
});
it("rejects faster prior spends, duplicate events and future rows", () => {
  for (const rows of [
    [2000, 4000, 15000],
    [2000, 2010],
    [2000, 25000],
    [3000, 2000],
  ])
    expect(bankStillWaiting(rows, 20000, 14000)).toBe(false);
});

it("only credits a proven Evangelism companion from the available prefix", () => {
  const free = makeSpellCastEvent(
    "194509",
    start + 3000,
    "target",
  ) as ISpellEvent;
  const trigger = makeSpellCastEvent(
    "472433",
    start + 3050,
    "target",
  ) as ISpellEvent;
  const other = makeSpellCastEvent(
    "472433",
    start + 3000,
    "other",
  ) as ISpellEvent;
  const late = makeSpellCastEvent(
    "472433",
    start + 3200,
    "target",
  ) as ISpellEvent;
  expect(radianceTrigger(free, [free])).toBeUndefined();
  expect(radianceTrigger(free, [free, other, late])).toBeUndefined();
  expect(radianceTrigger(free, [free, trigger])).toBe(trigger);
  const paid = {
    ...free,
    powerCosts: [{ type: 0, cost: 2000 }],
  } as typeof free;
  expect(radianceTrigger(paid, [paid, trigger])).toBeUndefined();
  const second = makeSpellCastEvent(
    "194509",
    start + 3050,
    "target",
  ) as ISpellEvent;
  expect(radianceTrigger(free, [free, second, trigger])).toBeUndefined();
  expect(radianceTrigger(second, [free, second, trigger])).toBe(trigger);
});

it("uses a prior base shield only inside the continuous suffix", () => {
  const probe = fixture([
    ["17", 5000],
    ["1253593", 12000],
  ]);
  expect(
    probe("1253593", start + 5500, undefined, "press-identity", start),
  ).toBeUndefined();
  expect(
    probe("1253593", start + 9000, undefined, "press-identity", start)?.code,
  ).toBe("override-base-observed");
  expect(
    probe("1253593", start + 9000, undefined, "press-identity", start + 5100),
  ).toBeUndefined();
  expect(
    probe("1253593", start + 18000, undefined, "press-identity", start),
  ).toBeUndefined();
});

it("同族消费必须属于最近的唯一原始行，不能把同名旧按键或同刻冲突当作消费", () => {
  const p = (events: [string,number][]) =>
    fixture(events,CombatUnitSpec.Priest_Discipline,CombatUnitClass.Priest,true);
  const first: [string,number] = ["17",3000], last: [string,number] = ["1253593",11000];
  const read = (events: [string,number][], since = start) =>
    p(events).sharedSpend("17",start+15000,start+11000,since);
  expect(read([first,last])?.spellId).toBe("1253593");
  expect(read([first,last],start+11001)).toBeUndefined();
  expect(read([first,last,["17",11000]])).toBeUndefined();
  expect(read([first,["17",11000],last])).toBeUndefined();
  expect(read([first,last,["17",13000]])).toBeUndefined();
  expect(read([first,last,["17",15000]])).toBeUndefined();
  expect(read([first,["1253593",12000]])).toBeUndefined();
  expect(p([first,last]).sharedSpend("1253593",start+15000,start+11000,start)).toBeUndefined();
});

it("跨职业复用有版本依据的共享按键，不接纳只有相同充能类别的歧义关系", () => {
  const warrior = fixture([["23881",3000],["335096",11000]],CombatUnitSpec.Warrior_Fury,CombatUnitClass.Warrior,true);
  expect(warrior.sharedSpend("23881",start+13500,start+11000,start)?.spellId).toBe("335096");
  const paladin = fixture([["275773",3000],["1241413",11000]],CombatUnitSpec.Paladin_Holy,CombatUnitClass.Paladin,true);
  expect(paladin.sharedSpend("275773",start+13500,start+11000,start)).toBeUndefined();
});
