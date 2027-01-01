import { CombatUnitReaction, type CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { missedCleanseEvents } from "../src/analysis/candidateFindings";
import { CORPUS_OBSERVED_DISPEL_IDS } from "../src/data/dispelObservedGenerated";
import { ensureAnalysisData } from "../src/data/ensure";
import { effectiveCooldownSeconds, getEnglishSpellName } from "../src/data/spellEffectData";
import { outOfCleanses, reconstructDispelSummary } from "../src/utils/dispelAnalysis";
import { makeAdvancedAction, makeAuraEvent, makeUnit } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);

const START = 1_000_000;
const affected = ["62", "63", "64", "102", "103", "104"].map(
  (spec) => [spec, Number(spec) < 100 ? "475" : "2782"] as const,
);

function sample(
  spec: string,
  id: string,
  gapMs: number,
  { teammate = false, talent = false, magic = false, charges = false,
    effects = 1, shuffle = true, duration = 6000, presses = [10000], mass = "absent", late = false, distance = 10,
    deathAt = 0, spendElsewhere = false, farFrom = Infinity, mateDistance = 10, mateRemoved = false, stun = [] as number[], mateStun = [] as number[], windowCount = 1 } = {},
) {
  const timestamp = START + 10_000;
  const at = timestamp + gapMs;
  const spell = magic ? "118" : "51514";
  const talents = id === "475"
    ? [[62116, 80175], ...(talent ? [[110078, 136576]] : [])]
    : id === "2782" ? [[82241, 103320]] : [];
  const row = (event: LogEvent, lineIndex: number, timestamp: number) => ({
    timestamp,
    logLine: { timestamp, event, lineIndex, parameters: [] },
    srcUnitId: "h", destUnitId: "t", destUnitName: "t",
    spellId: id, spellName: getEnglishSpellName(id),
  });
  const owner = makeUnit("h", {
    spec: spec as CombatUnitSpec,
    info: id === "32375" ? {} : {
      talents: (mass === "absent" ? talents : [[109890, 136157]]).map(([id1, id2]) => ({ id1, id2, count: 1 })),
      pvpTalents: charges ? ["196439"] : [],
    },
    spellCastEvents: [
      ...presses.map((t, j) => row(LogEvent.SPELL_CAST_SUCCESS, j * (effects + 1), START + t)),
      ...(mass === "spent" ? [{
        ...row(LogEvent.SPELL_CAST_SUCCESS, 7, START + 5000),
        spellId: "32375", spellName: "Mass Dispel",
      }] : []),
    ].sort((a, b) => a.timestamp - b.timestamp),
    actionOut: presses.flatMap((t, j) => Array.from({ length: effects }, (_, i) => {
      const extraSpellId = magic ? (i ? "122" : "118") : (i ? "702" : "1714");
      return { ...row(LogEvent.SPELL_DISPEL, j * (effects + 1) + i + 1, START + t), extraSpellId,
        extraSpellName: getEnglishSpellName(extraSpellId) };
    })),
  });
  if (late) {
    owner.spellCastEvents.push(row(LogEvent.SPELL_CAST_SUCCESS, 30, at + duration) as never);
    owner.actionOut.push({ ...row(LogEvent.SPELL_DISPEL, 31, at + duration),
      extraSpellId: spell, extraSpellName: getEnglishSpellName(spell) } as never);
  }
  const target = makeUnit("t", {
    spec: "71" as CombatUnitSpec,
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, spell, at, "e", "t"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, spell, at + duration, "e", "t"),
    ],
  });
  const grid = Array.from({ length: Math.ceil(duration / 1000) + 1 }, (_, i) => i * 1000);
  const control = (id: string, times: number[]) => times.length ? [
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", START + times[0]!, "e", id),
    makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", START + times[1]!, "e", id),
  ] : [];
  Object.assign(owner, {
    auraEvents: control("h", stun),
    advancedActions: distance ? grid.map(dt => makeAdvancedAction(at + dt,
      100 + (dt >= farFrom ? 90 : dt < 4000 ? distance : 5), 100)) : [],
  });
  Object.assign(target, { advancedActions: grid.map(dt => makeAdvancedAction(at + dt, 100, 100)) });
  const friends = [owner, target, makeUnit("m", {
    auraEvents: control("m", mateStun),
    advancedActions: grid.map(dt => makeAdvancedAction(at + dt, 100 + mateDistance, 100)),
    spec: (teammate ? "105" : "71") as CombatUnitSpec,
    info: { talents: [], pvpTalents: [] },
  })];
  if (deathAt) Object.assign(owner, { deathRecords: [{ timestamp: START + deathAt }] });
  if (spendElsewhere) {
    for (const event of [...owner.actionOut, ...owner.spellCastEvents]) {
      Object.assign(event, { destUnitId: "m", destUnitName: "m" });
    }
  }
  if (mateRemoved) {
    const mate = friends[2]!;
    mate.spellCastEvents.push({ ...owner.spellCastEvents.pop()!, srcUnitId: mate.id } as never);
    mate.actionOut.push({ ...owner.actionOut.pop()!, srcUnitId: mate.id } as never);
  }
  const enemies = ["e", "w", "a"].map((key, i) => makeUnit(key, {
    spec: ["264", "265", "71"][i] as CombatUnitSpec, reaction: CombatUnitReaction.Hostile,
  }));
  const units = [...friends, ...enemies];
  const combat = { startTime: START, endTime: START + 160000,
    units: Object.fromEntries(units.map((u) => [u.id, u])), startInfo: { bracket: shuffle ? "Rated Solo Shuffle" : "3v3" } };
  const ds = reconstructDispelSummary(friends, enemies, combat as never);
  if (late) {
    expect(ds.missedCleanseWindows).toHaveLength(0);
    const w = ds.lateCleanseWindows[0];
    return { menu: missedCleanseEvents(ds.lateCleanseWindows, owner, friends, shuffle,
      { matchStartMs: START, enemyIds: new Set(enemies.map((u) => u.id)) },
      { roundUnits: units, roundEndAtMs: combat.endTime }),
      spent: false, latency: w?.lateDispelSeconds, reach: w?.losReachable, first: w?.reachFromSeconds };
  }
  const windows = ds.missedCleanseWindows.filter((w) => CORPUS_OBSERVED_DISPEL_IDS.has(w.spellId));
  expect(windows).toHaveLength(windowCount);
  expect(ds.allyCleanse.filter((c) => c.dispelKind === "deliberate")).toHaveLength(presses.length * effects);
  const menu = missedCleanseEvents(windows, owner, friends, shuffle,
    { matchStartMs: START, enemyIds: new Set(enemies.map((u) => u.id)) },
    { roundUnits: units, roundEndAtMs: combat.endTime });
  return { menu, spent: windows[0]?.cleanseWasOnCD };
}

it.each(affected)("charges spec %s for successful removals with %s", (spec, id) => {
  expect(effectiveCooldownSeconds(id)).toBe(8);
  expect(sample(spec, id, 1700).menu).toHaveLength(0);
  expect(sample(spec, id, 4999).spent).toBe(true);
  expect(sample(spec, id, 8000).menu[0]?.facts.ownerDispelSpell).toBe(getEnglishSpellName(id));
  expect(sample(spec, id, 1700, { effects: 0 }).menu).toHaveLength(1);
  expect(sample(spec, id, 8000, { effects: 2 }).menu).toHaveLength(1);
});

it("applies the extra twenty seconds of 1270847", () => {
  for (const gap of [10000, 24999]) {
    expect(sample("64", "475", gap, { talent: true }).spent).toBe(true);
  }
  expect(sample("64", "475", 28000, { talent: true }).menu).toHaveLength(1);
});

const other = [
  ["105", "88423", true],
  ["65", "4987", true],
  ["257", "527", true],
  ["264", "77130", true],
  ["270", "115450", true],
  ["1468", "360823", true],
  ["1468", "374251", false],
] as const;

it.each([...affected.map(([spec, id]) => [spec, id, false] as const), ...other])(
  "keeps a teammate's removal separate from spec %s button %s",
  (spec, id, magic) => {
    const opts = { teammate: true, magic };
    const back = id === "374251" ? 60_000 : 8000;
    const opportunity = sample(spec, id, 1700, opts);
    expect(opportunity.spent).toBe(false);
    expect(sample(spec, id, back, opts).menu[0]?.facts.ownerDispelSpell).toContain(getEnglishSpellName(id));
    expect(opportunity.menu).toHaveLength(0);
    const teamMenu = sample(spec, id, 1700, { ...opts, shuffle: false }).menu;
    expect(teamMenu).toHaveLength(1);
    expect(teamMenu[0]?.facts.ownerDispelSpell).toBeUndefined();
  },
);

it("keeps a second charge after one Purify removed two effects", () => {
  const opts = { teammate: true, magic: true, charges: true, effects: 2 };
  expect(sample("257", "527", 1700, opts).menu).toHaveLength(1);
  expect(sample("257", "527", 1700, { ...opts, teammate: false }).spent).toBe(false);
});

it.each([false, true])("requires three seconds after recovery with talent %s", (talent) => {
  const opts = { teammate: true, talent };
  const cd = talent ? 28000 : 8000;
  expect(sample("64", "475", cd - 6001, opts).menu).toHaveLength(0);
  expect(sample("64", "475", cd - 6000, opts).menu).toHaveLength(0);
  expect(sample("64", "475", cd - 5999, opts).menu).toHaveLength(0);
  for (const teammate of [false, true]) {
    expect.soft(sample("64", "475", cd - 3001, { teammate, talent }).menu).toHaveLength(0);
    expect.soft(sample("64", "475", cd - 3000, { teammate, talent }).menu).toHaveLength(1);
  }
  expect(sample("64", "475", cd - 1, opts).menu).toHaveLength(1);
  expect(sample("64", "475", cd, opts).menu).toHaveLength(1);
  expect(sample("64", "475", 1700, { ...opts, effects: 0 }).menu).toHaveLength(1);
});


it("requires three seconds after a queued Purify returns", () => {
  const opts = { magic: true, charges: true, shuffle: false, presses: [0, 1000, 8500] };
  const atTen = sample("257", "527", 0, opts);
  expect.soft(atTen.menu).toHaveLength(0);
  expect.soft(atTen.spent).toBe(true);
  expect(sample("257", "527", 2999, opts).spent).toBe(true);
  expect(sample("257", "527", 3000, opts).spent).toBe(false);
  expect(sample("257", "527", 0, { ...opts, teammate: true }).spent).toBe(false);
});

it("reads Purify alone as spent, whether Mass Dispel is ready or not", () => {
  const opts = { magic: true, charges: true, shuffle: false, presses: [0, 1000, 8500] };
  expect(sample("257", "527", 0, { ...opts, mass: "ready" }).spent).toBe(true);
  expect(sample("257", "527", 0, { ...opts, mass: "spent" }).spent).toBe(true);
});

it("does not charge Detox for a Revival dispel", () => {
  const result = sample("270", "115310", 2000, { magic: true, shuffle: false });
  expect.soft(result.spent).toBe(false);
  expect(result.menu[0]?.facts.ownerDispelSpell).toBe("Detox");
});

it("checks the held button even after another ordinary removal or a friendly purge", () => {
  const spent = (ids: string[], used: string) => outOfCleanses(
    makeUnit("o", { spec: "264" as CombatUnitSpec }), "Magic", 10000, 16000, 0,
    [{ timeSeconds: 9, sourceName: "o", dispelSpellId: used, dispelKind: "deliberate" }] as never,
    [], ids,
  );
  expect.soft(spent(["370"], "77130")).toBe(false);
  expect.soft(spent(["77130", "527"], "77130")).toBe(false);
  expect(spent(["77130"], "77130")).toBe(true);
});

it("starts the late clock when the first queued charge returns", () => {
  const opts = { magic: true, charges: true, presses: [0, 1000, 8500], late: true };
  expect.soft(sample("257", "527", 0, { ...opts, duration: 6100 }).latency).toBeUndefined();
  expect.soft(sample("257", "527", 0, { ...opts, duration: 8999 }).latency).toBeUndefined();
  expect.soft(sample("257", "527", 0, { ...opts, duration: 9000 }).latency).toBe(3);
  expect(sample("257", "527", 0, { ...opts, teammate: true, duration: 6100 }).latency).toBe(6.1);
});

it("expects nothing of a Shadow Priest's Mass Dispel, ready or not", () => {
  // the healer teammate keeps the window; the card is theirs alone
  const facts = sample("258", "32375", 117000,
    { teammate: true, magic: true, shuffle: false }).menu[0]?.facts;
  expect(facts?.eligibleDispellers).toBe("Restoration Druid");
  expect(facts?.ownerDispelSpell).toBeUndefined();
  expect(facts?.ownerCanDispel).toBe("no");
  expect(sample("258", "32375", 117000, { teammate: true, magic: true }).menu).toHaveLength(0);
});

it("leaves no window when Mass Dispel is the team's only Magic removal", () => {
  const opts = { magic: true, shuffle: false, windowCount: 0 };
  expect(sample("258", "32375", 117000, opts).menu).toHaveLength(0);
});

it.each([true, false])("does not call Purify late because Mass Dispel was ready (shuffle %s)", (shuffle) => {
  // Purify spent at 10 s, back at 18 s. The debuff lands at 17 s and Purify
  // takes it at 20 s, 2 s after it returned. Mass Dispel was never pressed.
  const card = sample("256", "527", 7000,
    { magic: true, late: true, shuffle, duration: 3000, mass: "ready" });
  expect.soft(card.latency).toBeUndefined();
  expect(card.menu).toHaveLength(0);
});

it("still calls Purify late when it was ready beside Mass Dispel", () => {
  const facts = sample("256", "527", 7000,
    { magic: true, late: true, duration: 3000, mass: "ready", presses: [0] }).menu[0]?.facts;
  expect(facts?.latencyS).toBe("3");
  expect(facts?.ownerDispelSpell).toBe("Purify");
});

it("does not infer early reach from a later successful cleanse", () => {
  const probe = (distance: number) => sample("257", "527", 0,
    { magic: true, late: true, duration: 5000, distance, presses: [] });
  expect.soft(probe(80).latency).toBeUndefined();
  expect.soft(probe(80).menu).toHaveLength(0);
  expect(probe(10).reach).toBe(true);
  expect(probe(10).menu).toHaveLength(1);
  expect(probe(0).menu).toHaveLength(0);
});

it("prices an offensive purge on a charmed ally by its own casts", () => {
  const unit = makeUnit("o", { spec: "264" as CombatUnitSpec, spellCastEvents: [{
    spellId: "378773", logLine: { timestamp: 9000, event: LogEvent.SPELL_CAST_SUCCESS },
  }] });
  const down = (id: string, end: number) =>
    outOfCleanses(unit, "Magic", 10000, end, 0, [], [], [id], true);
  expect(down("378773", 23999)).toBe(true);
  expect(down("378773", 24000)).toBe(false);
  expect(down("370", 16000)).toBe(false);
});

it("requires uninterrupted reach and control on the same ready button", () => {
  const opts = { magic: true, presses: [5000], duration: 10000 };
  for (const shuffle of [true, false]) {
    const check = (extra: Partial<NonNullable<Parameters<typeof sample>[3]>>) =>
      sample("257", "527", 0, { ...opts, shuffle, ...extra }).menu;
    expect.soft(check({ stun: [13000, 20000] })).toHaveLength(0);
    expect.soft(check({ farFrom: 3000 })).toHaveLength(0);
    expect.soft(check({ stun: [15000, 18000] })).toHaveLength(0);
    expect.soft(check({ stun: [15000, 17000] })).toHaveLength(1);
    expect.soft(check({ distance: 0 })).toHaveLength(0);
  }
});

it("starts latency at the first continuous opportunity anywhere in the window", () => {
  const opts = { magic: true, late: true, presses: [5000], duration: 7000 };
  expect.soft(sample("257", "527", 0, { ...opts, stun: [13000, 16500] }).latency).toBeUndefined();
  expect.soft(sample("257", "527", 0, { ...opts, duration: 15000, distance: 90 }).latency).toBe(11);
  const team = { ...opts, teammate: true, shuffle: false, presses: [8000] };
  expect.soft(sample("105", "88423", 0, { ...team, mateDistance: 90 }).menu).toHaveLength(0);
  expect.soft(sample("105", "88423", 0, { ...team, mateStun: [10000, 17000] }).menu).toHaveLength(0);
  const facts = sample("105", "88423", 0, team).menu[0]?.facts;
  expect(facts?.latencyS).toBe("7");
  expect(facts?.ownerCanDispel).toBeUndefined();
  expect(facts?.ownerDispelSpell).toBeUndefined();
  expect(facts?.eligibleDispellers).toBe("Restoration Druid");
});

it("does not lend Mass Dispel's extra reach to Purify", () => {
  const opts = { magic: true, presses: [] as number[], distance: 43 };
  expect(sample("257", "527", 0, { ...opts, mass: "ready" }).menu).toHaveLength(0);
  expect(sample("257", "527", 0, { ...opts, mass: "spent" }).menu).toHaveLength(0);
});

it("does not deny a later opportunity or transfer the earliest teammate's clock", () => {
  const opts = { magic: true, teammate: true, late: true, mateRemoved: true, presses: [8000], shuffle: false };
  const facts = sample("105", "88423", 0, { ...opts, duration: 9000 }).menu[0]?.facts;
  expect(facts?.latencyS).toBe("9");
  expect(facts?.eligibleDispellers).toBe("Restoration Druid");
  expect(facts?.ownerDispelSpell).toBeUndefined();
  expect(facts?.ownerCanDispel).toBeUndefined();
  expect(sample("105", "88423", 0, { ...opts, duration: 8999 }).menu[0]?.facts.ownerCanDispel).toBe("no");
  expect(sample("105", "88423", 0, { ...opts, duration: 9000, shuffle: true }).menu).toHaveLength(0);
});

it("interrupts readiness when Purify is spent elsewhere during control", () => {
  const opts = { magic: true, spendElsewhere: true, duration: 10000 };
  expect(sample("257", "527", 0, { ...opts, presses: [11000] }).menu).toHaveLength(0);
  expect(sample("257", "527", 0, { ...opts, presses: [13000] }).menu).toHaveLength(1);
});

it("stops the opportunity at the dispeller's death", () => {
  const opts = { magic: true, presses: [] as number[], shuffle: false };
  expect(sample("257", "527", 0, { ...opts, deathAt: 11000 }).menu).toHaveLength(0);
  expect(sample("257", "527", 0, { ...opts, deathAt: 13000 }).menu).toHaveLength(1);
});

it("keeps owner reach unknown when only the teammate has positions", () => {
  const opts = { magic: true, teammate: true, shuffle: false, presses: [] as number[] };
  const facts = sample("257", "527", 0, { ...opts, distance: 0 }).menu[0]?.facts;
  expect(facts?.eligibleDispellers).toBe("Restoration Druid");
  expect(facts?.ownerDispelSpell).toBeUndefined();
  expect(facts?.ownerCanDispel).toBeUndefined();
  expect(sample("257", "527", 0, { ...opts, farFrom: 0 }).menu[0]?.facts.ownerCanDispel).toBe("no");
});

it.each([true, false])("does not call a cleanse late 0.4 s after the button returned (shuffle %s)", (shuffle) => {
  // Spent at 10 s, back at 18 s. The debuff lands at 15.2 s and is removed
  // at 18.4 s: 3.2 s on the target, 0.4 s with a removal to press.
  const pressed = sample("264", "77130", 5200,
    { magic: true, late: true, shuffle, duration: 3200 });
  expect.soft(pressed.latency).toBeUndefined();
  expect(pressed.menu).toHaveLength(0);
});

it.each([true, false])("keeps the late card when the button was ready all along (shuffle %s)", (shuffle) => {
  // The same 3.2 s debuff, with the previous press long recharged.
  const waited = sample("264", "77130", 5200,
    { magic: true, late: true, shuffle, duration: 3200, presses: [0] });
  expect.soft(waited.latency).toBeCloseTo(3.2, 5);
  expect(waited.menu).toHaveLength(1);
  expect(waited.menu[0]?.facts.latencyS).toBe("3");
});

it("prints the delay from the button's return, not from the debuff", () => {
  // 6.8 s on the target, of which 4 s after the button came back at 18 s.
  const facts = sample("264", "77130", 5200,
    { magic: true, late: true, duration: 6800 }).menu[0]?.facts;
  expect(facts?.latencyS).toBe("4");
});
