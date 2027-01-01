import { CombatUnitReaction, type CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { missedCleanseEvents } from "../src/analysis/candidateFindings";
import { CORPUS_OBSERVED_DISPEL_IDS } from "../src/data/dispelObservedGenerated";
import { ensureAnalysisData } from "../src/data/ensure";
import { effectiveCooldownSeconds, getEnglishSpellName } from "../src/data/spellEffectData";
import { reconstructDispelSummary } from "../src/utils/dispelAnalysis";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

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
    effects = 1, shuffle = true, duration = 6000, presses = [10000], mass = "absent" } = {},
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
  const target = makeUnit("t", {
    spec: "71" as CombatUnitSpec,
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, spell, at, "e", "t"),
      makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, spell, at + duration, "e", "t"),
    ],
  });
  const friends = [owner, target, makeUnit("m", {
    spec: (teammate ? "105" : "71") as CombatUnitSpec,
    info: { talents: [], pvpTalents: [] },
  })];
  const enemies = ["e", "w", "a"].map((key, i) => makeUnit(key, {
    spec: ["264", "265", "71"][i] as CombatUnitSpec, reaction: CombatUnitReaction.Hostile,
  }));
  const units = [...friends, ...enemies];
  const combat = { startTime: START, endTime: START + 160000,
    units: Object.fromEntries(units.map((u) => [u.id, u])), startInfo: { bracket: "Rated Solo Shuffle" } };
  const ds = reconstructDispelSummary(friends, enemies, combat as never);
  const windows = ds.missedCleanseWindows.filter((w) => CORPUS_OBSERVED_DISPEL_IDS.has(w.spellId));
  expect(windows).toHaveLength(1);
  expect(ds.allyCleanse.filter((c) => c.dispelKind === "deliberate")).toHaveLength(presses.length * effects);
  const menu = missedCleanseEvents(windows, owner, friends, shuffle,
    { matchStartMs: START, enemyIds: new Set(enemies.map((u) => u.id)) },
    { roundUnits: units, roundEndAtMs: combat.endTime });
  return { menu, spent: windows[0]!.cleanseWasOnCD };
}

it.each(affected)("charges spec %s for successful removals with %s", (spec, id) => {
  expect(effectiveCooldownSeconds(id)).toBe(8);
  expect(sample(spec, id, 1700).menu).toHaveLength(0);
  expect(sample(spec, id, 7999).spent).toBe(true);
  expect(sample(spec, id, 8000).menu[0]?.facts.ownerDispelSpell).toBe(getEnglishSpellName(id));
  expect(sample(spec, id, 1700, { effects: 0 }).menu).toHaveLength(1);
  expect(sample(spec, id, 8000, { effects: 2 }).menu).toHaveLength(1);
});

it("applies the extra twenty seconds of 1270847", () => {
  for (const gap of [10000, 27999]) {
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
  ["258", "32375", true],
] as const;

it.each([...affected.map(([spec, id]) => [spec, id, false] as const), ...other])(
  "keeps a teammate's removal separate from spec %s button %s",
  (spec, id, magic) => {
    const opts = { teammate: true, magic };
    const back = id === "374251" ? 60_000 : id === "32375" ? 120_000 : 8000;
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

it.each([false, true])("only excludes a fully spent window with talent %s", (talent) => {
  const opts = { teammate: true, talent };
  const cd = talent ? 28000 : 8000;
  expect(sample("64", "475", cd - 6001, opts).menu).toHaveLength(0);
  expect(sample("64", "475", cd - 6000, opts).menu).toHaveLength(0);
  expect(sample("64", "475", cd - 5999, opts).menu).toHaveLength(1);
  expect(sample("64", "475", cd - 1, opts).menu).toHaveLength(1);
  expect(sample("64", "475", cd, opts).menu).toHaveLength(1);
  expect(sample("64", "475", 1700, { ...opts, effects: 0 }).menu).toHaveLength(1);
});


it("replays queued Purify charges for the team at application", () => {
  const opts = { magic: true, charges: true, shuffle: false, presses: [0, 1000, 8500] };
  const atTen = sample("257", "527", 0, opts);
  expect.soft(atTen.menu).toHaveLength(0);
  expect.soft(atTen.spent).toBe(true);
  expect(sample("257", "527", 5999, opts).spent).toBe(true);
  expect(sample("257", "527", 6000, opts).spent).toBe(false);
  expect(sample("257", "527", 0, { ...opts, teammate: true }).spent).toBe(false);
});

it("requires both Purify and Mass Dispel to be spent at application", () => {
  const opts = { magic: true, charges: true, shuffle: false, presses: [0, 1000, 8500] };
  expect(sample("257", "527", 0, { ...opts, mass: "ready" }).spent).toBe(false);
  expect(sample("257", "527", 0, { ...opts, mass: "spent" }).spent).toBe(true);
});

it("preserves the team's existing exemption after an unlisted deliberate removal", () => {
  expect(sample("270", "115310", 2000, { magic: true, shuffle: false }).spent).toBe(true);
});
