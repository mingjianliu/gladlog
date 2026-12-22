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
import { buildOpeningProbe } from "../scripts/roundState/actionOpening";

const actor = "Player-1";
const stamp = (time: string) => "11/30/2026 20:10:" + time + "-8";
const start = parseRawTimestamp(stamp("00.000"))!;
const gate =
  stamp("00.000") + "  ARENA_MATCH_START,572,42,Rated Solo Shuffle,0";
const roster = stamp("00.002") + "  COMBATANT_INFO," + actor;
const id = "22842";
const marker = makeAuraEvent(
  LogEvent.SPELL_AURA_APPLIED,
  "382912",
  start + 3000,
  actor,
  actor,
  "DEBUFF",
);
const on = makeAuraEvent(
  LogEvent.SPELL_AURA_APPLIED,
  id,
  start + 3000,
  actor,
  actor,
  "BUFF",
);
const off = makeAuraEvent(
  LogEvent.SPELL_AURA_REMOVED,
  id,
  start + 6000,
  actor,
  actor,
  "BUFF",
);
const heal = (at: number): ReturnType<typeof makeHealEvent> => ({
  ...makeHealEvent(start + at, actor, 100),
  spellId: id,
  destUnitId: actor,
});
const first = heal(3000);
function fixture(changes: Parameters<typeof makeUnit>[1] = {}) {
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Druid_Restoration,
    class: CombatUnitClass.Druid,
    info: {
      talents: [
        { id1: 82220, id2: 103298, count: 1 },
        { id1: 82235, id2: 103313, count: 1 },
      ],
    },
    auraEvents: [marker, on, off],
    healOut: [first, heal(3900)],
    ...changes,
  });
  const rawLines = [gate, roster, stamp("04.000") + "  SPELL_DAMAGE,Player-2"];
  const combat = {
    units: { [actor]: u },
    startTime: start,
    endTime: start + 60000,
    rawLines,
  } as unknown as AtomicArenaCombat;
  const query = buildActionCooldown(combat, u, historyClock(start, rawLines));
  return (at = 7000) => query(id, start + at, undefined, undefined, actor);
}
beforeAll(async () => {
  await ensureAnalysisData();
});
it("keeps the opening charge after a marker-paired autonomous heal only when the whole run is visible", () => {
  const reading = fixture()();
  expect(reading).toMatchObject({
    code: "opening-marker-proc",
    state: "supported",
    refs: expect.arrayContaining(
      [marker, on, first, off].map((e) => "L" + e.logLine.lineIndex),
    ),
  });
  expect(
    fixture({
      spellCastEvents: [
        makeSpellCastEvent(id, start + 7001, actor, "player", actor),
      ],
      healOut: [first, heal(7001)],
    })(),
  ).toEqual(reading);
  for (const at of [4000, 6000, 6100])
    expect(fixture()(at).state).toBe("unknown");
});
it("never erases a real press, unrelated healing, incomplete effect or ambiguous marker", () => {
  for (const changes of [
    {
      spellCastEvents: [
        makeSpellCastEvent(id, start + 3001, actor, "player", actor),
      ],
    },
    { healOut: [] },
    { healOut: [heal(3010)] },
    { healOut: [first, heal(7000)] },
    { healOut: [first, heal(6100)] },
    { healOut: [heal(1000), first] },
    { healOut: [first, { ...heal(3900), destUnitId: "Player-2" }] },
    { auraEvents: [on, off] },
    { auraEvents: [marker, on, on, off] },
    { auraEvents: [{ ...marker, srcUnitId: "Player-2" }, on, off] },
    { auraEvents: [{ ...marker, destUnitId: "Player-2" }, on, off] },
    {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "382912",
          start + 2899,
          actor,
          actor,
          "DEBUFF",
        ),
        on,
        off,
      ],
    },
    { deathRecords: [{ timestamp: start + 6000 }] },
  ])
    expect(fixture(changes)().code).not.toBe("opening-marker-proc");
});

function smoke({
  at = 6501, delay = 0, direct = 0, target = actor, source = actor,
  petDelay = -1, owner = actor, petEnd = 6000, petSpell = "128594",
  foreign = false, offAt = 6000, refresh = false, initial = "[]", selected = true,
  missingHeal = false, missingTrigger = false, repeated = false, rawSelected = true,
} = {}) {
  const wall = "264735";
  const on = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, wall, start + 3000, actor, actor, "BUFF");
  const off = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, wall, start + offAt, source, actor, "BUFF");
  const heal: ReturnType<typeof makeHealEvent> = {
    ...makeHealEvent(start + 3000 + delay, actor, 100),
    spellId: "109304", destUnitId: target,
  };
  const trigger = makeSpellCastEvent("109304", start + 3000 + delay, actor, "player", actor);
  on.logLine.lineIndex = 10;
  heal.logLine.lineIndex = 11;
  trigger.logLine.lineIndex = 12;
  off.logLine.lineIndex = 15;
  const talents = selected ? [{ id1: 94959, id2: 123779, count: 1 }] : [];
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Hunter_Marksmanship, class: CombatUnitClass.Hunter,
    info: { teamId: "0", talents, pvpTalents: [] },
    spellCastEvents: [
      ...(missingTrigger ? [] : [trigger]),
      ...(direct ? [makeSpellCastEvent(wall, start + direct, actor, "player", actor)] : []),
    ],
    auraEvents: [
      on,
      ...(foreign ? [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, wall, start + 4000, "Player-2", actor, "BUFF")] : []),
      ...(refresh ? [makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, wall, start + 3500, actor, actor, "BUFF")] : []),
      ...(offAt ? [off] : []),
    ],
    healOut: missingHeal ? [] : repeated ? [heal, heal] : [heal],
  });
  const rawLines = [
    gate, roster + ",0," + "0,".repeat(22) +
      "254," + (rawSelected ? "[(94959,123779,1)]" : "[]") + ",(),[(42,100,(),(),())]," + initial + ",0,0",
    stamp("04.000") + "  SPELL_DAMAGE,Player-2",
  ];
  const units: Record<string, typeof u> = { [actor]: u };
  if (petDelay >= 0) {
    const pet = "Pet-1";
    const applied = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, wall, start + 3000 + petDelay, actor, pet, "BUFF");
    const removed = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, wall, start + petEnd, actor, pet, "BUFF");
    applied.logLine.lineIndex = 14;
    removed.logLine.lineIndex = 16;
    units[pet] = makeUnit(pet, { ownerId: actor, auraEvents: [applied, removed] });
    rawLines.pop();
    while (rawLines.length < 13) rawLines.push(stamp("03.000") + "  SPELL_DAMAGE,Player-2");
    rawLines.push(stamp("03." + String(petDelay).padStart(3, "0")) +
      '  SPELL_HEAL,Player-1,"A",0x511,0,Pet-1,"B",0x1111,0,' + petSpell +
      ',"Exhilaration",0x1,Pet-1,' + owner +
      ",500,500,100,100,100,0,0,0,2,50,100,0,0,0,0,0,1,100,100,0,0,nil");
  }
  const combat = { startTime: start, endTime: start + 60000, rawLines,
    units } as unknown as AtomicArenaCombat;
  return buildOpeningProbe(combat, u)(wall, start + at, actor, false, 90000);
}
it("recognizes a closed Smoke Screen from its self-heal and Exhilaration, including a delayed success", () => {
  for (const delay of [0, 1, 27]) {
    const reading = smoke({ delay });
    expect(reading).toMatchObject({
      code: "opening-smoke-screen", state: "supported",
      refs: expect.arrayContaining(["L10", "L11", "L12", "L15", "roster-relative-line:2"]),
    });
    expect(smoke({ delay, direct: 6502 })).toEqual(reading);
  }
});
it("withholds Smoke Screen evidence on ambiguous, incomplete or overlapping use", () => {
  for (const change of [
    { at: 6500 }, { at: 6000 }, { direct: 2999 }, { direct: 3000 },
    { direct: 3001 }, { direct: 6501 }, { refresh: true }, { offAt: 0 },
    { foreign: true }, { source: "Player-2" }, { target: "Player-2" }, { offAt: 3200 },
    { delay: 151 }, { missingHeal: true }, { missingTrigger: true },
    { repeated: true }, { selected: false }, { rawSelected: false }, { initial: "nil" },
    { initial: "[" + actor + ",264735,1]" },
  ]) expect(smoke(change), JSON.stringify(change)).toBeUndefined();
});

it("ties a delayed pet copy to its own Exhilaration heal and the same expiry", () => {
  expect(smoke({ petDelay: 27 })).toMatchObject({
    code: "opening-smoke-screen", refs: expect.arrayContaining(["L13", "L14", "L16"]),
  });
  for (const change of [
    { owner: "Player-2" }, { petEnd: 6100 }, { petSpell: "109304" }, { petDelay: 151 },
  ]) expect(smoke({ petDelay: 27, ...change })).toBeUndefined();
});
