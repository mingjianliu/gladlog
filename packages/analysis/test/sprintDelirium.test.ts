import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { cdAvailableAt, pressReadyAgainAtSeconds, unitCooldownEntry } from "../src/utils/cooldowns";
import { extractOffListPresses } from "../src/utils/offListPress";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const ROGUE = "player-1";
const DEATH_KNIGHT = "player-2";
const SPRINT = "2983";
const DELIRIUM = "233397";

beforeAll(async () => {
  await ensureAnalysisData();
});

const aura = (event: LogEvent, t: number, target = ROGUE, source = DEATH_KNIGHT) =>
  makeAuraEvent(event, DELIRIUM, t, source, target, "DEBUFF");

function replay(
  auras: ReturnType<typeof aura>[],
  castAt = 10_000,
  spec = CombatUnitSpec.Rogue_Assassination,
) {
  const rogue = makeUnit(ROGUE, {
    class: CombatUnitClass.Rogue,
    spec,
    info: { talents: [{id1: 90687, id2: 112575, count: 1}], pvpTalents: [] },
    spellCastEvents: [makeSpellCastEvent(SPRINT, castAt, ROGUE, "", ROGUE)],
    auraEvents: [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, SPRINT, castAt, ROGUE, ROGUE, "BUFF"),
      ...auras,
    ],
  });
  const combat = {
    startTime: 0,
    endTime: 200000,
    units: { [ROGUE]: rogue },
  } as unknown as AtomicArenaCombat;
  const entry = unitCooldownEntry(rogue, combat, SPRINT)!;
  const back = extractOffListPresses([rogue], combat, 200000)
    .find((p) => p.spellId === SPRINT)?.readyAgainAtSeconds;
  return { entry, back };
}

it("applies half recovery during the three observed target windows, including a refresh", () => {
  const { entry, back } = replay([
    aura(LogEvent.SPELL_AURA_APPLIED, 53708),
    aura(LogEvent.SPELL_AURA_REMOVED, 65710),
    aura(LogEvent.SPELL_AURA_APPLIED, 77527),
    aura(LogEvent.SPELL_AURA_REFRESH, 85052),
    aura(LogEvent.SPELL_AURA_REMOVED, 97062),
    aura(LogEvent.SPELL_AURA_APPLIED, 100694),
    aura(LogEvent.SPELL_AURA_REMOVED, 101468),
  ], 40549);
  expect(entry.cooldownSeconds).toBe(60);
  expect(pressReadyAgainAtSeconds(entry, 40.549)).toBeCloseTo(116.7045, 5);
  expect(back).toBeCloseTo(116.7045, 5);
  expect(cdAvailableAt(entry, 112.607)).toBe(false);
  expect(cdAvailableAt(entry, 113.865)).toBe(false);
  expect(cdAvailableAt(entry, 127.893)).toBe(true);
});

it("leaves a Sprint after removal at ordinary recovery", () => {
  const { entry } = replay([
    aura(LogEvent.SPELL_AURA_APPLIED, 1000),
    aura(LogEvent.SPELL_AURA_REMOVED, 5000),
  ]);
  expect(pressReadyAgainAtSeconds(entry, 10)).toBe(70);
});

it("does not use a Delirium applied to a different unit", () => {
  const { entry } = replay([
    aura(LogEvent.SPELL_AURA_APPLIED, 20000, "player-3"),
    aura(LogEvent.SPELL_AURA_REMOVED, 25000, "player-3"),
  ]);
  expect(pressReadyAgainAtSeconds(entry, 10)).toBe(70);
});

it("counts overlapping Delirium sources only once on the common recovery clock", () => {
  const { entry } = replay([
    aura(LogEvent.SPELL_AURA_APPLIED, 20_000),
    aura(LogEvent.SPELL_AURA_APPLIED, 23_000, ROGUE, "player-4"),
    aura(LogEvent.SPELL_AURA_REMOVED, 28_000),
    aura(LogEvent.SPELL_AURA_REMOVED, 33_000, ROGUE, "player-4"),
  ]);
  expect(pressReadyAgainAtSeconds(entry, 10)).toBeCloseTo(76.5, 6);
});

it.each([CombatUnitSpec.Rogue_Outlaw, CombatUnitSpec.Rogue_Subtlety])(
  "keeps spec %s outside the verified Delirium path",
  (spec) => {
    const { entry } = replay([
      aura(LogEvent.SPELL_AURA_APPLIED, 20_000),
      aura(LogEvent.SPELL_AURA_REMOVED, 25_000),
    ], 10_000, spec);
    expect(pressReadyAgainAtSeconds(entry, 10)).toBe(70);
  },
);
