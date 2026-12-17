import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  type IAuraEvent,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { cdSecondsUntilReady, unitCooldownEntry } from "../src/utils/cooldowns";
import { makeReplayCooldown } from "../src/utils/replayCooldown";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});
const start = Date.UTC(2026, 11, 13);
const owner = "Player-shaman";
const pet = "Creature-totem";
const victim = "Player-target";
const cap = "192058",
  grab = "51485";
function setup(id = cap, talented = true) {
  const press = makeSpellCastEvent(id, start + 1000, "", "", owner);
  const summon = makeSpellCastEvent(id, start + 1001, pet, "", owner);
  summon.logLine.event = LogEvent.SPELL_SUMMON;
  const shaman = makeUnit(owner, {
    class: CombatUnitClass.Shaman,
    spec: CombatUnitSpec.Shaman_Enhancement,
    info: { talents: [], pvpTalents: talented ? ["445027"] : [] },
    spellCastEvents: [press],
    actionOut: [summon],
  });
  const totem = makeUnit(pet, { ownerId: owner });
  totem.type = CombatUnitType.Guardian;
  const hit = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    id === cap ? "118905" : "64695",
    start + 3000,
    pet,
    victim,
  );
  const enemy = makeUnit(victim, {
    reaction: CombatUnitReaction.Hostile,
    auraEvents: [
      hit,
      {
        ...hit,
        timestamp: start + 4000,
        logLine: { ...hit.logLine, timestamp: start + 4000 },
      },
    ],
  });
  const combat = {
    startTime: start,
    endTime: start + 120000,
    units: Object.fromEntries([shaman, totem, enemy].map((u) => [u.id, u])),
    startInfo: {},
    rawLines: [],
  } as unknown as AtomicArenaCombat;
  return {
    shaman,
    enemy,
    totem,
    combat,
    read: () => {
      const entry = unitCooldownEntry(shaman, combat, id)!;
      const replay = makeReplayCooldown(combat, shaman, () => true);
      const at = (ms: number) =>
        replay(start + ms, "live").find((x) => x.id === id)!;
      return { entry, at, base: entry.cooldownSeconds };
    },
  };
}
it.each([cap, grab])(
  "credits %s once only from the landed control in ledger and live replay",
  (id) => {
    const { entry, at, base } = setup(id).read();
    expect(cdSecondsUntilReady(entry, 2)).toBe(base - 1);
    expect(cdSecondsUntilReady(entry, 5)).toBe(base - 9);
    expect(at(2999).readyMs).toBe(start + 1000 + base * 1000);
    expect(at(3000).readyMs).toBe(start + 1000 + (base - 5) * 1000);
    expect(at((base - 4) * 1000).state).toBe("ready-modeled");
  },
);
it.each([
  "no talent",
  "no summon",
  "another summon",
  "ally",
  "neutral",
  "no landing",
  "refresh",
  "slow",
  "late",
  "wrong owner",
  "after cut",
])("no credit for %s", (reason) => {
  const { shaman, totem, enemy, combat, read } = setup(
    cap,
    reason !== "no talent",
  );
  if (reason === "no summon") shaman.actionOut = [];
  if (reason === "another summon")
    shaman.actionOut[0]!.destUnitId = "Creature-other";
  if (reason === "ally") enemy.reaction = CombatUnitReaction.Friendly;
  if (reason === "neutral") enemy.reaction = CombatUnitReaction.Neutral;
  if (reason === "no landing") enemy.auraEvents = [];
  if (reason === "wrong owner") totem.ownerId = "Player-other";
  if (reason === "after cut") combat.endTime = start + 2500;
  for (const a of enemy.auraEvents) {
    if (reason === "refresh") a.logLine.event = LogEvent.SPELL_AURA_REFRESH;
    if (reason === "slow") a.spellId = "116947";
    if (reason === "late") a.timestamp = a.logLine.timestamp = start + 80000;
  }
  const { entry, base, at } = read();
  expect(cdSecondsUntilReady(entry, 5)).toBe(base - 4);
  expect(at(reason === "after cut" ? 2000 : 5000).readyMs).toBe(
    start + 1000 + base * 1000,
  );
});

it.each([19_999, 20_000])(
  "checks a second totem's first landing %i ms later against the per-spell lockout",
  (gap) => {
    const { shaman, enemy, combat, read } = setup();
    const second = makeUnit("Creature-second", { ownerId: owner });
    second.type = CombatUnitType.Guardian;
    combat.units[second.id] = second;
    shaman.spellCastEvents.push(
      makeSpellCastEvent(cap, start + 1000 + gap, "", "", owner) as ISpellEvent,
    );
    const summon = makeSpellCastEvent(
      cap,
      start + 1000 + gap,
      second.id,
      "",
      owner,
    );
    summon.logLine.event = LogEvent.SPELL_SUMMON;
    shaman.actionOut.push(summon as ISpellEvent);
    enemy.auraEvents.push(
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "118905",
        start + 3000 + gap,
        second.id,
        victim,
      ) as IAuraEvent,
    );
    const { entry } = read();
    expect(entry.casts[0]!.reductions?.map((r) => r.seconds)).toEqual([5]);
    expect(entry.casts[1]!.reductions?.map((r) => r.seconds) ?? []).toEqual(
      gap === 20_000 ? [5] : [],
    );
  },
);

it.each([
  [CombatUnitType.Pet, 0x1148, true],
  [CombatUnitType.Guardian, 0x2148, true],
  [CombatUnitType.Guardian, 0x2112, false],
  [CombatUnitType.Pet, 0, false],
] as const)(
  "checks enemy companion allegiance on its landing row (%i, %i)",
  (type, flags, earned) => {
    const { enemy, read } = setup();
    enemy.type = type;
    for (const a of enemy.auraEvents) {
      a.srcUnitFlags = 0x2111;
      a.destUnitFlags = flags;
    }
    const { at, entry, base } = read();
    expect(at(3000).readyMs).toBe(
      start + 1000 + (base - (earned ? 5 : 0)) * 1000,
    );
    expect(cdSecondsUntilReady(entry, 5)).toBe(base - 4 - (earned ? 5 : 0));
  },
);

it.each([true, false])(
  "Earthgrab after lockout on a new target (%s) versus restating the first root",
  (fresh) => {
    const { shaman, enemy, combat, read } = setup(grab);
    enemy.auraEvents = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "64695",
        start + 10000,
        pet,
        victim,
      ) as IAuraEvent,
    ];
    const other = makeUnit("Player-other", {
      reaction: CombatUnitReaction.Hostile,
    });
    combat.units[other.id] = other;
    for (const [ms, land] of [
      [26000, 26500],
      [52000, 52500],
    ]) {
      const id = "Creature-" + ms;
      const obj = makeUnit(id, { ownerId: owner });
      obj.type = CombatUnitType.Guardian;
      combat.units[id] = obj;
      shaman.spellCastEvents.push(
        makeSpellCastEvent(grab, start + ms, "", "", owner) as ISpellEvent,
      );
      const summon = makeSpellCastEvent(
        grab,
        start + ms,
        id,
        "",
        owner,
      ) as ISpellEvent;
      summon.logLine.event = LogEvent.SPELL_SUMMON;
      shaman.actionOut.push(summon);
      enemy.auraEvents.push(
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "64695",
          start + land,
          id,
          victim,
        ) as IAuraEvent,
      );
    }
    const target = fresh ? other : enemy;
    target.auraEvents.push(
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "64695",
        start + 44000,
        "Creature-26000",
        target.id,
      ) as IAuraEvent,
    );
    const { entry, at } = read();
    expect(at(43999).readyMs).toBe(start + 56000);
    expect(at(44000).readyMs).toBe(start + (fresh ? 51000 : 56000));
    expect(entry.casts.map((c) => c.reductions?.length ?? 0)).toEqual(
      fresh ? [1, 1, 0] : [1, 0, 1],
    );
    expect(at(52500).readyMs).toBe(start + (fresh ? 82000 : 77000));
  },
);

function tremor(reason = "", aura = "8122") {
  const data = setup("8143", reason !== "no talent");
  const { shaman, enemy, totem } = data;
  const ally = makeUnit("ally", {
    reaction: reason === "enemy" ? CombatUnitReaction.Hostile : CombatUnitReaction.Friendly,
  });
  data.combat.units[ally.id] = ally;
  const applied = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, aura, start + 100, enemy.id, ally.id);
  const removed = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, aura,
    start + (reason === "late" ? 1003 : 1002), enemy.id, ally.id);
  applied.logLine.lineIndex = 2;
  if (reason === "friendly source") enemy.reaction = CombatUnitReaction.Friendly;
  shaman.spellCastEvents[0]!.logLine.lineIndex = reason === "press gap" ? 4 : 5;
  const summon = shaman.actionOut[0]!;
  summon.logLine.timestamp = start + 1000;
  summon.logLine.lineIndex = 6;
  removed.logLine.lineIndex = reason === "gap" ? 8 : 7;
  if (reason === "wrong owner") totem.ownerId = "other";
  if (reason === "prior close") applied.logLine.event = LogEvent.SPELL_AURA_REMOVED;
  if (reason === "no summon") shaman.actionOut.length = 0;
  if (reason === "no opening") applied.srcUnitId = "other";
  ally.auraEvents = [applied, removed] as IAuraEvent[];
  return data;
}

it.each(["8122", "360806"])("bounds a possible Tremor return after %s without granting credit", (aura) => {
  const { at, base, entry } = tremor("", aura).read();
  const due = 1000 + base * 1000;
  expect(at(due - 5501).possibleRecall).toBeUndefined();
  expect(at(due - 5500)).toMatchObject({
    state: "on-cooldown-modeled", readyMs: start + due,
    possibleRecall: { nominalMs: start + due, lines: [2, 5, 6, 7] },
  });
  expect(at(due - 501).possibleRecall).toBeDefined();
  expect(at(due).possibleRecall).toBeUndefined();
  expect(at(due).state).toBe("ready-modeled");
  expect(cdSecondsUntilReady(entry, base - 2)).toBe(3);
});
it.each(["friendly source", "press gap", "no talent", "no opening", "wrong owner", "no summon", "late", "gap", "prior close", "enemy", "different aura"])(
  "does not widen the Tremor window for %s", (reason) => {
    const { at, base } = tremor(reason, reason === "different aura" ? "118" : "8122").read();
    expect(at(base * 1000 - 1000).possibleRecall).toBeUndefined();
  },
);
it("does not carry possible Tremor credit across a later press", () => {
  const data = tremor();
  data.shaman.spellCastEvents.push(makeSpellCastEvent("8143", start + 55000, "", "", owner) as ISpellEvent);
  const { at } = data.read();
  const due = at(55000).readyMs!;
  expect(due).toBeGreaterThan(start + 60000);
  const next = at(due - start - 2000);
  expect(next).toMatchObject({ state: "on-cooldown-modeled", readyMs: due, pressMs: start + 55000 });
  expect(next.possibleRecall).toBeUndefined();
});
