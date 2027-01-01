import { ensureAnalysisData } from "@gladlog/analysis";
import * as globalClock from "@gladlog/analysis/src/actionWindows/actionGcd";
import * as hostileAnchor from "@gladlog/analysis/src/actionWindows/actionHostile";
import { evaluateActionWindows } from "@gladlog/analysis/src/actionWindows/alternatives";
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { projectActions } from "@gladlog/analysis/src/actionWindows/inspect";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it, vi } from "vitest";

import items from "../../analysis/src/data/trinketItemIds.json";
import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { reviewCastEndpoints } from "../scripts/roundState/actionReach";
import {
  actionSamples,
  type AlternativeConstraint,
  alternativeConstraintStatus,
  analyzeAlternatives,
  gapSets,
  medallionLayers,
  observationHistories,
  observationRecoveries,
  observationSlot,
} from "../scripts/roundState/alternatives";
import type { IContext } from "../scripts/verify/rounds";

beforeAll(async () => {
  await ensureAnalysisData();
}, 60000);

const start = 1789990000000;
const ms = (offset: number) => start + offset;
const ready = (
  key: string,
  state: AlternativeConstraint["state"],
  required = true,
) => ({
  key,
  state,
  required,
  reason: key,
  refs: ["L1"],
});

it("separates medallion eligibility, matching controls and hypothetical follow-ups", () => {
  const gates = ["life", "cooldown", "control", "school", "reach", "commitment", "gcd", "castTime"]
    .map(key => ready(key, "supported"));
  const option = {
    kind: "break-control" as const, spellId: "336126", snapshotMs: 123, firstObservedMs: null, localChange: null,
    constraints: [...gates, ready("resource", "unknown", false), ready("break-mechanic", "unknown"),
      ready("follow-up", "unknown")],
    gapSets: [{ firstMs: 123, keys: ["break-mechanic", "follow-up"], slots: 1 },
      { firstMs: 456, keys: ["follow-up"], slots: 1 }],
  };
  expect(medallionLayers(option)).toEqual({
    atMs: 123, button: "conditional", removal: "unknown",
    followUp: "prerequisite-unmet", firstFollowUpOnlyGapMs: 456,
  });
  expect(medallionLayers({ ...option, spellId: "48792" })).toBeUndefined();
  expect(medallionLayers({ ...option, snapshotMs: null })).toBeUndefined();
  expect(medallionLayers({ ...option, constraints: option.constraints.slice(1) })?.button).toBe("unknown");
  const withGate = (gate: AlternativeConstraint) => medallionLayers({
    ...option, constraints: [...option.constraints.filter(c => c.key !== gate.key), gate],
  });
  expect(withGate(ready("cast-refusal", "restricted", false))?.button).toBe("blocked");
  expect(withGate(ready("cooldown", "unknown"))?.button).toBe("unknown");
  expect(withGate(ready("break-mechanic", "restricted"))).toMatchObject({
    button: "conditional", removal: "restricted", followUp: "prerequisite-unmet",
  });
  const waived = {
    ...option, gapSets: [], constraints: [...gates, ready("resource", "supported"),
      ready("break-mechanic", "supported"), ready("follow-up", "unknown", false)],
  };
  expect(medallionLayers(waived)).toMatchObject({ button: "conditional", followUp: "unknown" });
  const change = { controlIds: ["3355"], newlyUnblockedSpellIds: ["17"], observedControlEndMs: null,
    observedSeparationYards: null, observedOwnSeparationYards: null, observedEnemySeparationYards: null };
  expect(medallionLayers({ ...waived, localChange: change })).toMatchObject({
    button: "conditional", followUp: "conditional",
  });
  expect(medallionLayers({ ...waived, localChange: { ...change, newlyUnblockedSpellIds: [] } })
    ?.followUp).toBe("unknown");
  expect(medallionLayers({ ...waived, localChange: change,
    constraints: [...waived.constraints.slice(0, -1), ready("follow-up", "unknown")] })
    ?.followUp).toBe("unknown");
  const spent = { ...option, gapSets: undefined, constraints: option.constraints.map(
    gate => gate.key === "cooldown" ? ready("cooldown", "restricted") : gate,
  ) };
  expect(medallionLayers({ ...spent, firstObservedMs: 123 })).toMatchObject({
    button: "observed", removal: "unknown", followUp: "prerequisite-unmet",
  });
  for (const firstObservedMs of [122, 124])
    expect(medallionLayers({ ...spent, firstObservedMs })?.button).toBe("blocked");
  const root = { ...option, gapSets: [], constraints: [...gates, ready("resource", "unknown", false),
    ready("break-mechanic", "supported"),
    { ...ready("follow-up", "restricted"), code: "root-only-follow-up" }] };
  expect(medallionLayers(root)).toMatchObject({
    button: "conditional", removal: "supported", followUp: "root-only",
  });
});

it("requires a witness for each necessary input and preserves restriction precedence", () => {
  const cooldown = ready("cooldown", "supported");
  const unknown = ready("range", "unknown");
  const block = ready("control", "restricted");
  expect(alternativeConstraintStatus([cooldown, unknown])).toBe("unknown");
  expect(alternativeConstraintStatus([cooldown, unknown, block])).toBe(
    "blocked",
  );
  expect(
    alternativeConstraintStatus([cooldown, ready("path", "unknown", false)]),
  ).toBe("conditional");
});

function arena(canSee: boolean, stunned: boolean) {
  const victim = "Player-1-victim",
    helper = "Player-1-helper",
    enemy = "Player-2-enemy";
  const save = makeSpellCastEvent("33206", ms(3737), victim, "Victim", helper);
  const sameMsDeath = makeSpellCastEvent(
    "33206",
    ms(4000),
    victim,
    "Victim",
    helper,
  );
  const victimHp = [1300, 2200, 2900, 3800].map((t) => ({
    ...makeAdvancedAction(ms(t), 10, 5, 500000, 180000),
    advancedActorId: victim,
  }));
  const healerPos = canSee
    ? [1300, 2200, 2900, 3800].map((t) => ({
        ...makeAdvancedAction(ms(t), 12, 6),
        advancedActorId: helper,
      }))
    : [];
  const units = [
    makeUnit(victim, {
      info: {},
      class: CombatUnitClass.Druid,
      spec: CombatUnitSpec.Druid_Feral,
      advancedActions: victimHp,
      deathRecords: [{ timestamp: ms(4000), lineIndex: 99 }],
      auraEvents: stunned
        ? [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "853",
              ms(1900),
              enemy,
              victim,
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "853",
              ms(4000),
              enemy,
              victim,
            ),
          ]
        : [],
    }),
    makeUnit(helper, {
      info: {},
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Discipline,
      advancedActions: healerPos,
      spellCastEvents: [save, sameMsDeath],
    }),
    makeUnit(enemy, { info: {}, reaction: CombatUnitReaction.Hostile }),
  ];
  const legacy = {
    startTime: start,
    endTime: ms(4500),
    startInfo: { bracket: "3v3", zoneId: 0 },
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  };
  const c = {
    legacy,
    logged: legacy,
    start,
    end: ms(4500),
    roundEndAt: ms(4500),
    rawLines: [],
    rawStreams: () => ({ available: false, manaSamples: [], castFailed: [] }),
  } as unknown as IContext;
  return { c, save, helper, victim };
}

it.each(["131347", "185313"])("keeps the real %s press without offering a rescue heal", spellId => {
  const { c, victim } = arena(true, false);
  const press = makeSpellCastEvent(spellId, ms(2900), victim, "Victim", victim);
  const unit = { ...c.legacy.units[victim]!, spellCastEvents: [press] };
  const legacy = { ...c.legacy, units: { ...c.legacy.units, [victim]: unit } };
  const result = analyzeAlternatives({ ...c, legacy });
  const w = result.windows[0]!;
  const presses = (rows: Record<string, number>) => Object.values(rows).reduce((a, b) => a + b, 0);
  expect(presses(result.pressChecks!.counts)).toBe(presses(analyzeAlternatives(c).pressChecks!.counts) + 1);
  expect(w.actual).toContainEqual(expect.objectContaining({ actorId: victim, spellId, atMs: ms(2900) }));
  expect(w.options.some(o => o.spellId === spellId && o.kind === "heal")).toBe(false);
});

function frozenArena(mode: "removed" | "missing" | "stun" | "tail") {
  const { c, helper } = arena(true, false);
  const enemy = (id: string, at: number, kind = LogEvent.SPELL_AURA_APPLIED) =>
    makeAuraEvent(kind, id, ms(at), "Player-2-enemy", helper);
  const extra = mode === "tail" ? [
    enemy("406971", -5900),
    enemy("360806", -5302),
    enemy("406971", -1300, LogEvent.SPELL_AURA_REMOVED),
  ] : mode === "stun" ? [enemy("853", 600)] : [];
  const up = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "378441",
    ms(mode === "missing" ? -2000 : 800), "evo", helper, "BUFF");
  const off = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "378441", ms(3100), "evo", helper, "BUFF");
  const unit = { ...c.legacy.units[helper]!, auraEvents: [
    ...extra, up, ...(mode === "missing" ? [] : [off]),
  ] };
  const legacy = { ...c.legacy, startTime: ms(-7300), units: { ...c.legacy.units, [helper]: unit } };
  const window = analyzeAlternatives({ ...c, legacy, start: legacy.startTime }).windows[0]!;
  const option = (spell: string) => window.options.find(
    (o) => o.actorId === helper && o.spellId === spell,
  )!;
  const gate = (spell: string) => option(spell).constraints.find((g) => g.key === "control")!;
  const lines = [...extra.slice(0, 2), up].map((r) => "L" + r.logLine.lineIndex);
  return { option, gate, lines };
}

it("rechecks a non-break spell after early removal or the last possible frozen millisecond", () => {
  for (const mode of ["removed", "missing"] as const) {
    const { option, gate, lines } = frozenArena(mode);
    expect(option("2061").snapshotMs).toBe(ms(1000));
    expect(gate("2061")).toMatchObject({
      code: "actor-time-stop", state: "unknown", refs: expect.arrayContaining(lines),
    });
    expect(gate("336126").state).toBe("supported");
    expect(gate("336126").code).toBeUndefined();
    const released = option("2061").gapSets!.find((g) => !g.keys.includes("control"));
    expect(released?.firstMs).toBe(ms(3101));
    expect(released?.keys).toContain("cooldown");
  }
});

it.each(["stun", "tail"] as const)(
  "retains the %s and its evidence alongside an independent friendly freeze", (mode) => {
    const { gate, lines } = frozenArena(mode);
    expect(gate("2061")).toMatchObject({
      code: "actor-time-stop",
      state: mode === "stun" ? "restricted" : "unknown",
      refs: expect.arrayContaining(lines),
    });
    expect(gate("2061").reason).toContain("Time Stop");
    expect(gate("2061").reason).toMatch(mode === "stun" ? /Hammer of Justice|853/ : /extend control/);
  },
);

it("does not infer a movement opportunity from position while the victim is frozen", () => {
  const { c, victim } = arena(true, false);
  const up = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "378441", ms(800), "evo", victim, "BUFF");
  const off = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "378441", ms(3100), "evo", victim, "BUFF");
  const move = (closed: boolean) => {
    const unit = { ...c.legacy.units[victim]!, auraEvents: closed ? [up, off] : [up] };
    const legacy = { ...c.legacy, units: { ...c.legacy.units, [victim]: unit } };
    return analyzeAlternatives({ ...c, legacy }).windows[0]!.options.find((o) => o.kind === "move")!;
  };
  expect(move(false)).toMatchObject({
    status: "unknown",
    constraints: expect.arrayContaining([expect.objectContaining({
      key: "movement-control", state: "unknown", refs: expect.arrayContaining(["L" + up.logLine.lineIndex]),
    })]),
  });
  expect(move(true)).toMatchObject({ status: "hypothesis", snapshotMs: ms(3101) });
});

it("rechecks the released actor without borrowing Divine Shield's global slot", () => {
  const run = (press: string, at = 2377, control = "24394") => {
    const { helper, victim, c } = arena(true, false);
    const enemy = "Player-2-enemy";
    const point = (unit: string, x: number, t: number) => ({
      ...makeAdvancedAction(ms(t), -2060 + x, 6655), advancedActorId: unit,
    });
    const stun = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, control, ms(700), enemy, helper);
    const off = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, control, ms(at), enemy, helper);
    const shield = makeSpellCastEvent(press, ms(at), helper, "Healer", helper);
    const units = {
      ...c.legacy.units,
      [victim]: makeUnit(victim, {
        info: {}, spec: CombatUnitSpec.Druid_Feral, class: CombatUnitClass.Druid,
        deathRecords: [{ timestamp: ms(4000), lineIndex: 99 }],
        advancedActions: [900, 2200, 3400].map((t) => point(victim, 10, t)),
      }),
      [helper]: makeUnit(helper, {
        info: { talents: [{ id1: 81605, id2: 102592, count: 1 }], pvpTalents: [] },
        class: CombatUnitClass.Paladin, spec: CombatUnitSpec.Paladin_Holy,
        advancedActions: [900, 2200, 3400].map((t) => point(helper, 0, t)),
        spellCastEvents: [makeSpellCastEvent("19750", ms(50), victim, "Victim", helper), shield],
        auraEvents: [stun, off],
      }),
    };
    const legacy = { ...c.legacy, startInfo: { ...c.legacy.startInfo, zoneId: "1505" }, units };
    const rawLines = ["9/21/2026 11:26:40.000+0  ARENA_MATCH_START,1,42,Rated Solo Shuffle,0"];
    const w = analyzeAlternatives({ ...c, legacy, rawLines }).windows[0]!;
    const heal = w.options.find((o) => o.actorId === helper && o.spellId === "19750")!;
    return { heal, refs: [stun, off, shield].map((r) => "L" + r.logLine.lineIndex) };
  };
  const { heal, refs } = run("642");
  expect(heal).toMatchObject({
    status: "unknown", snapshotMs: ms(2377),
    constraints: expect.arrayContaining([expect.objectContaining({
      key: "gcd", code: "gcd-control-release", refs: expect.arrayContaining(refs),
    })]),
  });
  // The collision stays unpriced. Only the next millisecond includes
  // the new timer in the strict history. It does not make the heal ready.
  expect(heal.gcdBudget).toMatchObject({
    eligible: 2, unpriced: 1, best: { atMs: ms(2378), startMs: ms(2377), spellId: "642" },
  });
  expect(run("642", 3999, "853").heal.gapSets).toEqual([
    { firstMs: ms(3999), keys: ["castTime", "gcd"], slots: 1 },
  ]);
  expect(run("336126").heal).toMatchObject({ status: "conditional", snapshotMs: ms(2377) });
});

it.each([
  ["at its full length", 2500, false],
  ["14 ms late, Blink before the removal", 2514, true],
  ["14 ms late, Blink after the removal", 2514, false],
] as const)("does not reuse Blink's global slot for Ice Barrier as Kidney Shot ends %s", (_, at, blinkFirst) => {
  const { c, victim } = arena(true, false);
  const enemy = "Player-2-enemy";
  // Kidney Shot runs its whole 5 s to 2500: only the log is late, not the control
  const up = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "408", ms(-2500), enemy, victim);
  const press = () => makeSpellCastEvent("1953", ms(at), victim, "Mage", victim);
  const early = blinkFirst ? press() : undefined;
  const off = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "408", ms(at), enemy, victim);
  const blink = early ?? press();
  const mage = {
    ...c.legacy.units[victim]!,
    class: CombatUnitClass.Mage, spec: CombatUnitSpec.Mage_Frost,
    auraEvents: [up, off], spellCastEvents: [makeSpellCastEvent("11426", ms(-28000), victim, "Mage", victim), blink],
  };
  const legacy = { ...c.legacy, startTime: ms(-30000), units: { ...c.legacy.units, [victim]: mage } };
  const barrier = () => analyzeAlternatives({ ...c, legacy, start: legacy.startTime }).windows[0]!
    .options.find((o) => o.actorId === victim && o.spellId === "11426");
  // with the stack off the review reads a late removal as it did before it
  if (at > 2500) expect(barrier()).toMatchObject({ status: "conditional" });
  const lines = [up, off, blink].map((r) => "L" + r.logLine.lineIndex);
  const back = setActionStack("D");
  try {
    expect(barrier()).toMatchObject({
      status: "unknown", snapshotMs: ms(at),
      constraints: expect.arrayContaining([expect.objectContaining({
        key: "gcd", code: "gcd-control-release", required: true, refs: expect.arrayContaining(lines),
      })]),
    });
  } finally {
    back();
  }
});

it("rechecks an unpressed Medallion while a new ally sample and the trap overlap", () => {
  const run = (mode: "inside" | "late" | "other" | "pressed" | "frozen" | "selfFrozen") => {
    const { helper, victim, c } = arena(true, false);
    const enemy = "Player-2-enemy";
    const other = "Player-1-other";
    const point = (id: string, x: number, t: number) => ({
      ...makeAdvancedAction(ms(t), -2060 + x, 6655), advancedActorId: id,
    });
    const near = point(mode === "other" ? other : victim, 10, mode === "late" ? 2472 : 2376);
    const units = {
      ...c.legacy.units,
      [victim]: makeUnit(victim, {
        info: {}, spec: CombatUnitSpec.Druid_Feral, class: CombatUnitClass.Druid,
        deathRecords: [{ timestamp: ms(4000), lineIndex: 99 }],
        advancedActions: [
          point(victim, 60, 900), point(victim, 60, 1800),
          ...(mode === "other" ? [] : [near]), point(victim, 10, 3450),
        ],
        auraEvents: mode === "frozen" ? [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "378441", ms(2200), other, victim, "BUFF"),
        ] : [],
      }),
      [other]: makeUnit(other, {
        info: {}, class: CombatUnitClass.Evoker, spec: CombatUnitSpec.Evoker_Preservation,
        advancedActions: mode === "other" ? [near] : [],
      }),
      [helper]: makeUnit(helper, {
        info: {
          equipment: Array.from({ length: 14 }, (_, i) => ({
            id: i === 12 ? items.gladiatorItemIds[0] : 0,
          })),
          talents: [{ id1: 82593, id2: 103722, count: 1 }], pvpTalents: [],
        },
        class: CombatUnitClass.Priest, spec: CombatUnitSpec.Priest_Discipline,
        advancedActions: [900, 1800, 3450].map((t) => point(helper, 0, t)),
        spellCastEvents: [
          makeSpellCastEvent("200829", ms(50), victim, "Victim", helper),
          ...(mode === "pressed" ? [makeSpellCastEvent("336126", ms(2470), helper, "Healer", helper)] : []),
        ],
        auraEvents: [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "3355", ms(1000), enemy, helper),
          ...(mode === "selfFrozen" ? [
            makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "378441", ms(2200), other, helper, "BUFF"),
          ] : []),
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "3355", ms(2471), enemy, helper),
        ],
      }),
    };
    const legacy = { ...c.legacy, startInfo: { ...c.legacy.startInfo, zoneId: "1505" }, units };
    const prefix = "9/21/2026 11:26:40.000+0  ";
    const rawLines = [
      prefix + "ARENA_MATCH_START,1,42,Rated Solo Shuffle,0",
      prefix + "COMBATANT_INFO," + helper + ",0",
    ];
    const w = analyzeAlternatives({ ...c, legacy, rawLines }).windows[0]!;
    const button = w.options.find((o) => o.actorId === helper && o.spellId === "336126")!;
    const chains = (w.chains ?? []).filter((chain) => chain.actorId === helper);
    return { victim, button, chains };
  };
  const { victim, button, chains } = run("inside");
  expect(button).toMatchObject({ status: "conditional", snapshotMs: ms(2377) });
  expect(button.medallion).toEqual({
    atMs: ms(2377), button: "conditional", removal: "supported",
    followUp: "conditional", firstFollowUpOnlyGapMs: null,
  });
  expect(chains).toContainEqual(expect.objectContaining({
    atMs: ms(2377), breakId: "336126", removed: ["3355"],
    step: expect.objectContaining({ spellId: "200829", targetId: victim }),
  }));
  for (const mode of ["late", "other", "pressed", "frozen", "selfFrozen"] as const) {
    const result = run(mode);
    expect(result.chains).toEqual([]);
    expect(result.button.medallion?.followUp).not.toBe("conditional");
    if (mode === "late") {
      expect(result.button.medallion).toMatchObject({
        button: "conditional", removal: "supported", followUp: "unknown",
        firstFollowUpOnlyGapMs: result.button.snapshotMs,
      });
    }
    expect(result.button.status).toBe(mode === "pressed" ? "observed" : "unknown");
  }
});

it("replays the actual press even when spatial data is missing and excludes the death millisecond", () => {
  const { c, helper, victim, save } = arena(false, false);
  const { windows } = analyzeAlternatives(c);
  expect(windows).toHaveLength(1);
  const w = windows[0]!;
  expect(w).toMatchObject({
    cause: "death",
    targetId: victim,
    fromMs: ms(1000),
    toMs: ms(4000),
  });
  expect(w.actual).toHaveLength(1);
  expect(w.actual[0]).toMatchObject({
    actorId: helper,
    spellId: "33206",
    atMs: ms(3737),
    line: save.logLine.lineIndex,
  });
  const observed = w.options.find(
    (o) => o.actorId === helper && o.spellId === "33206",
  )!;
  expect(observed).toMatchObject({
    status: "observed",
    firstObservedMs: ms(3737),
    firstEvidenceMs: ms(3737),
  });
  expect(observed.constraints).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: "target", state: "supported" }),
      expect.objectContaining({ key: "range", state: "unknown" }),
      expect.objectContaining({ key: "sight", state: "unknown" }),
    ]),
  );
  expect(w.evidence).toMatchObject({
    level: "observed",
    refs: expect.arrayContaining(["L99"]),
  });
  expect(JSON.parse(JSON.stringify(w))).toEqual(w);
});

it("does not invent a walking route under a recorded stun", () => {
  const { c } = arena(true, true);
  const move = analyzeAlternatives(c).windows[0]!.options.find(
    (o) => o.kind === "move",
  )!;
  expect(move).toMatchObject({ status: "hypothesis", firstEvidenceMs: null });
  expect(move.blockingCounts["movement-control"]).toBeGreaterThan(0);
  expect(move.constraints).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: "path", state: "unknown" }),
    ]),
  );
});

it("keeps repeat rejects separate and leaves earlier options untouched", () => {
  const { c, helper } = arena(false, false);
  const initial = analyzeAlternatives(c);
  const original = c.rawStreams();
  const reject = (tSeconds: number) => ({
    tSeconds,
    unitGuid: helper,
    spellId: 33206,
    spellName: "Pain Suppression",
    reason: "Not yet recovered",
  });
  const fresh = analyzeAlternatives({
    ...c,
    rawStreams: () => ({
      ...original,
      available: true,
      castFailed: [reject(4.037), reject(4.038)],
    }),
  });
  expect(fresh.windows).toEqual(initial.windows);
  const counts = fresh.actionChecks!.counts;
  expect(counts["not-ready/repeated"]).toBe(1);
  expect(
    ["unknown", "restricted", "both-clear"].reduce(
      (sum, k) => sum + (counts["not-ready/" + k] ?? 0),
      0,
    ),
  ).toBe(1);
});

it("rechecks the monk's two heals at the first own sample after a gap", () => {
  // 12.1.7: control clears at 118.037, the healer returns at 118.056,
  // then another press at 118.388 closes the slot before the next scan.
  const healer = makeUnit("healer", {
    advancedActions: [
      { ...makeAdvancedAction(114000, 1, 1), advancedActorId: "healer" },
      { ...makeAdvancedAction(118045, 1, 1), advancedActorId: "pet" },
      { ...makeAdvancedAction(118056, 1, 1), advancedActorId: "healer" },
      { ...makeAdvancedAction(118056, 2, 2), advancedActorId: "healer" },
      { ...makeAdvancedAction(118122, 2, 2), advancedActorId: "healer" },
    ],
  });
  // The test helper normally stamps every sample with the unit ID.
  healer.advancedActions[1]!.advancedActorId = "pet";
  const recoveries = new Map([
    ["healer", observationRecoveries(healer, 119000)],
    ["target", { health: [117915], position: [117915] }],
    ["bystander", { health: [118321], position: [118321] }],
  ]);
  for (const spellId of ["124682", "116670"]) {
    const option = {
      actorId: "healer", targetId: "target", kind: "heal" as const,
      spellId, label: "Heal",
    };
    expect(actionSamples(
      [118000, 118037, 118500], 119000, option, [option],
      () => [], () => null, recoveries,
    )).toEqual([118000, 118037, 118057, 118500]);
  }
});

it("recovers HP and position separately using the final live row of each millisecond", () => {
  const row = (t: number, x: number, hp: number) => ({
    ...makeAdvancedAction(t, x, 0, 100, hp),
    advancedActorId: "self",
  });
  const unit = makeUnit("self", {
    advancedActions: [
      row(1, 0, 105), row(2, 1, 105), row(3, 1, 75), row(3, 0, 105),
      row(4, 0, 70), row(5, 1, 75), row(1505, 1, 80), row(3006, 1, 70),
      row(5000, 1, 50),
    ],
  });
  expect(observationRecoveries(unit, 4000)).toEqual({
    health: [4, 3006],
    position: [2, 5, 3006],
  });
});

it("keeps recoveries local to each target, movement, and the break's own instant steps", () => {
  const a = {
    actorId: "self", targetId: "first", spellId: "33206",
    label: "Pain Suppression", kind: "defensive" as const,
  };
  const b = { ...a, targetId: "second" };
  const move = { ...a, targetId: "self", kind: "move" as const, spellId: null };
  const trinket = { ...move, kind: "break-control" as const, spellId: "336126" };
  const other = { ...a, actorId: "other", targetId: "other" };
  const choices = [a, b, move, trinket, other];
  const recoveries = new Map([
    ["self", { health: [98, 100], position: [101] }],
    ["first", { health: [102], position: [103] }],
    ["second", { health: [104], position: [105, 109] }],
    ["other", { health: [106], position: [107] }],
  ]);
  const times = (option: (typeof choices)[number]) =>
    actionSamples([100], 110, option, choices, () => [], () => 109, recoveries);
  expect(times(a)).toEqual([100, 101, 102, 103, 104, 109]);
  expect(times(b)).toEqual([100, 101, 102, 105, 106, 109]);
  expect(times(move)).toEqual([100, 101, 102]);
  expect(times(trinket)).toEqual([100, 101, 102, 103, 104, 105, 106, 109]);
});

it("finds short observed slots without borrowing a cooldown or looking ahead", () => {
  for (const key of ["gcd", "range", "sight", "commitment", "life", "reach"]) {
    const slot = (atMs: number, state: AlternativeConstraint["state"]) => ({
      atMs, constraints: [ready(key, state), ready("cooldown", "supported")],
      localChange: null,
    });
    const picks = [slot(1000, "unknown"), slot(1500, "restricted")];
    const calls: number[] = [];
    const recovered = observationSlot(
      picks, 1600,
      [[900, 1000, 1000, 1499, 1599], [1000, 1260, 1700]],
      (ms) => {
        calls.push(ms);
        return slot(ms, ms === 1261 ? "supported" : "restricted");
      },
    );
    expect(recovered?.atMs).toBe(1261);
    expect(calls).toEqual([1001, 1261]);
    expect(picks).toHaveLength(2);
    expect(observationSlot(picks, 1261, [[1260, 1261]], () => {
      throw Error("read beyond window");
    })).toBeUndefined();
  }
});

it("preserves earlier observation checks when the only blocker is a later lethal sample", () => {
  const life = {
    ...ready("life", "restricted"), code: "lethal-overkill",
    lethal: { atMs: 1416, hitMs: 1397, victim: "ally", line: 33, since: 0, killLine: null },
  };
  const earlier = { atMs: 1228, localChange: null, constraints: [ready("control", "unknown")] };
  const last = { atMs: 1416, localChange: null, constraints: [life, ready("range", "unknown")] };
  const calls: number[] = [];
  const histories = [[1228, 1228, 1300, 1396, 1397, 1415]];
  const slot = observationSlot([earlier, last], 1417, histories, (atMs) => {
    calls.push(atMs);
    return { atMs, localChange: null, constraints: [ready("life", "supported"),
      ready("control", "supported"), ready("range", "supported")] };
  });
  expect(slot?.atMs).toBe(1229);
  expect(calls).toEqual([1229]);
  calls.length = 0;
  expect(observationSlot([earlier, last], 1417, histories, (atMs) => {
    calls.push(atMs);
    return { atMs, localChange: null, constraints: [ready("cooldown", "restricted")] };
  })).toBeUndefined();
  expect(calls).toEqual([1229, 1301]);
  for (const other of [ready("gcd", "restricted"), ready("cooldown", "unknown")]) {
    expect(observationSlot([earlier, { ...last, constraints: [life, other] }], 1417, histories,
      () => { throw Error("independent blocker"); })).toBeUndefined();
  }
  // Independent gaps keep their original schedule. The new prefix can
  // still establish a restriction, even if another input has cleared.
  const gap = { ...earlier, atMs: 1417, constraints: [ready("range", "unknown")] };
  const probes: number[] = [];
  expect(observationSlot([earlier, last, gap], 1500, [[1420]], (atMs) => {
    probes.push(atMs);
    return { atMs, localChange: null, constraints: [life, ready("range", "supported")] };
  })).toBeUndefined();
  expect(probes).toEqual([1421]);
  expect(last.constraints[0]?.state).toBe("restricted");
});

it("never fills in missing cooldown evidence, overrides a restriction or replaces a known slot", () => {
  for (const constraints of [
    [ready("cooldown", "unknown")],
    [ready("range", "unknown"), ready("life", "restricted")],
    [ready("gcd", "supported")],
  ]) {
    const pick = { atMs: 10, constraints, localChange: null };
    expect(observationSlot([pick], 100, [[30]], () => {
      throw Error("invalid refinement");
    })).toBeUndefined();
  }
  const gap = { atMs: 10, constraints: [ready("range", "unknown")], localChange: null };
  expect(observationSlot([gap], 100, [[20]], (atMs) => ({
    atMs, constraints: [ready("range", "supported"), ready("gcd", "restricted")],
    localChange: null,
  }))).toBeUndefined();
});

it("uses only the pressing actor and that actor's candidate recipients for a second step", () => {
  const sources = new Map([
    ["self", { samples: [17000], casts: [17500], releases: [] }],
    ["ally", { samples: [20376], casts: [20377], releases: [20380] }],
    ["other", { samples: [20360], casts: [], releases: [] }],
  ]);
  expect(observationHistories("self", [
    { actorId: "other", targetId: "other" },
    { actorId: "self", targetId: "self" },
    { actorId: "self", targetId: "ally" },
    { actorId: "self", targetId: "ally" },
  ], sources)).toEqual([[17000], [17500], [20376], [20380]]);
});

it("rechecks a break and its instant step together after a new ally reading", () => {
  const change = {
    controlIds: ["3355"], observedControlEndMs: null, newlyUnblockedSpellIds: [] as string[],
    observedSeparationYards: null, observedOwnSeparationYards: null, observedEnemySeparationYards: null,
  };
  const prior = {
    atMs: 20000, localChange: change,
    constraints: [ready("break-mechanic", "supported"), ready("cooldown", "supported"),
      ready("follow-up", "unknown")],
  };
  const follow = (atMs: number) => ({
    atMs,
    localChange: { ...change, newlyUnblockedSpellIds: ["17"] },
    steps: [{ spellId: "17", targetId: "ally", refs: ["L1322"], openInputs: [], delaysMs: [0] }],
    constraints: [...prior.constraints.slice(0, 2), ready("follow-up", "unknown", false)],
  });
  const calls: number[] = [];
  const slot = observationSlot([prior], 20471, [[20000], [20376, 20470]], (ms) => {
    calls.push(ms);
    return ms === 20377 ? follow(ms) : { ...prior, atMs: ms };
  });
  const terminal = {
    ...prior, atMs: 20470,
    constraints: [...prior.constraints, {
      ...ready("life", "restricted"), code: "lethal-party-kill",
      lethal: { atMs: 20470, hitMs: 20455, victim: "self", line: 58, since: 0, killLine: 57 },
    }],
  };
  const early = { ...prior, localChange: null };
  expect(observationSlot([early, terminal], 20471, [[20376]], follow)).toEqual(follow(20377));
  expect(observationSlot([early, terminal], 20471, [[20376]], (ms) =>
    ({ ...follow(ms), steps: [] }))).toBeUndefined();
  expect(slot).toEqual(follow(20377));
  expect(calls).toEqual([20001, 20377]);
  for (const candidate of [
    { ...prior, localChange: null },
    { ...prior, constraints: [...prior.constraints, ready("cooldown", "unknown")] },
    { ...prior, constraints: [...prior.constraints, ready("control", "restricted")] },
  ]) expect(observationSlot([candidate], 20471, [[20376]], () => {
    throw Error("no independent evidence for this break");
  })).toBeUndefined();
  for (const result of [
    { ...follow(20377), steps: [] },
    { ...follow(20377), constraints: [ready("break-mechanic", "restricted")] },
    { ...follow(20377), constraints: [ready("cooldown", "restricted")] },
    { ...follow(20377), localChange: null },
    { ...follow(20377), constraints: [...prior.constraints, ready("life", "restricted")] },
  ]) expect(observationSlot([prior], 20471, [[20376]], () => result)).toBeUndefined();
});

it("counts simultaneous required gaps without mixing timestamps or blocked slots", () => {
  const gap = (key: string): AlternativeConstraint => ({
    key, state: "unknown", refs: [], reason: key,
  });
  const slot = (atMs: number, ...constraints: AlternativeConstraint[]) =>
    ({ atMs, constraints, localChange: null });
  expect(gapSets([
    slot(5, gap("range"), gap("gcd")),
    slot(2, gap("gcd"), gap("range"), gap("gcd")),
    slot(4, gap("range"), { ...gap("resource"), required: false }),
    slot(3, gap("gcd"), { ...gap("life"), state: "restricted" }),
    slot(7, { ...gap("life"), state: "supported" }),
  ])).toEqual([
    { firstMs: 2, keys: ["gcd", "range"], slots: 2 },
    { firstMs: 4, keys: ["range"], slots: 1 },
  ]);
});

it("scopes confirmed bar recovery to the same actor's GCD interventions", () => {
  const heal = {
    actorId: "actor", targetId: "ally", kind: "heal" as const,
    spellId: "17", label: "Shield",
  };
  const trinket = {
    ...heal, targetId: "actor", kind: "break-control" as const, spellId: "336126",
  };
  const scan = (option: typeof heal | typeof trinket, actorId: string) =>
    actionSamples([100, 300], 400, option, [{ ...heal, actorId }],
      () => [], () => null, undefined, undefined, undefined,
      () => [0, 200, 200, 201.5, 300, 400, 401]);
  expect(scan(heal, "other")).toEqual([100, 200, 300]);
  expect(scan(trinket, "other")).toEqual([100, 300]);
  expect(scan(trinket, "actor")).toEqual([100, 200, 300]);
});

it("rechecks a release only for unresolved control eligibility", () => {
  const run = (code: string) => observationSlot([{
    atMs: 100, localChange: null, constraints: [{ ...ready("target", "unknown"), code }],
  }], 500, [[220]], (atMs) => ({
    atMs, localChange: null, constraints: [ready("target", "supported")],
  }));
  expect(run("unit-recipient-control")?.atMs).toBe(221);
  expect(run("area-recipient-control")?.atMs).toBe(221);
  expect(run("hostile-anchor")).toBeUndefined();
});

it("distinguishes unavailable raw attempts from a verified empty list for both clocks", () => {
  const { c } = arena(false, false);
  const gcd = vi.spyOn(globalClock, "buildActionGcd");
  const hostile = vi.spyOn(hostileAnchor, "buildHostileAnchor");
  try {
    for (const available of [false, true]) {
      const streams = { ...c.rawStreams(), available };
      analyzeAlternatives({ ...c, rawStreams: () => streams });
      const expected = available ? streams.castFailed : null;
      expect(gcd).toHaveBeenCalled();
      expect(hostile).toHaveBeenCalled();
      for (const args of gcd.mock.calls) expect(args[3]).toBe(expected);
      for (const args of hostile.mock.calls) expect(args[2]).toBe(expected);
      gcd.mockClear();
      hostile.mockClear();
    }
  } finally {
    gcd.mockRestore();
    hostile.mockRestore();
  }
});

it("retrospective cast endpoints do not alter live constraints, choices or follow-ups", () => {
  const { c } = arena(true, false);
  const live = analyzeAlternatives(c);
  const reviewed = analyzeAlternatives(c, { reviewEndpoints: true });
  const pairs = reviewed.windows.flatMap((w) => w.options.flatMap((o) => {
    const pair = o.castEndpointReview;
    delete o.castEndpointReview;
    return pair ? [pair] : [];
  }));
  expect(pairs.length).toBeGreaterThan(0);
  expect(pairs.every((p) => p.opening.ms < p.estimatedEnd.ms)).toBe(true);
  expect(reviewed.windows).toEqual(live.windows);
});

it("samples only the estimated finish and never fills either axis from the other endpoint", () => {
  const timing = {
    ...ready("castTime", "supported"),
    code: "modeled-completion-in-time", latestFinishMs: ms(2400),
  };
  const candidate = {
    actorId: "p", targetId: "q", spellId: "2061", snapshotMs: ms(1000),
    constraints: [timing, ready("range", "supported"), ready("sight", "unknown")],
  };
  const read = vi.fn((at: number) => {
    expect(at).toBe(ms(2400));
    return [ready("range", "restricted"), ready("sight", "supported")];
  });
  const pair = reviewCastEndpoints(candidate, ms(2401), read);
  expect(pair?.opening.sight.state).toBe("unknown");
  expect(pair?.estimatedEnd.range.state).toBe("restricted");
  expect(pair?.estimatedEnd.sight.state).toBe("supported");
  expect(reviewCastEndpoints(candidate, ms(2400), read)).toBeUndefined();
  expect(reviewCastEndpoints({ ...candidate, targetId: "p" }, ms(3000), read)).toBeUndefined();
  for (const code of ["instant", "channel-first-period", "modeled-completion-too-late"]) {
    expect(reviewCastEndpoints({ ...candidate,
      constraints: [{ ...timing, code }, ready("range", "supported")],
    }, ms(3000), read)).toBeUndefined();
  }
  expect(read).toHaveBeenCalledTimes(1);
});

it("跨组件核验保留菜单外拒绝、连按和未匹配角色，不改变候选", () => {
  const { c, helper } = arena(false, false);
  const baseline = analyzeAlternatives(c);
  expect(baseline.actionChecks?.refusals).toEqual({ available: false, total: 0, rows: [] });
  const hit = {
    tSeconds: 4.037,
    unitGuid: helper,
    spellId: 33206,
    spellName: "Pain Suppression",
    reason: "尚未恢复",
  };
  const run = analyzeAlternatives({
    ...c,
    rawStreams: () => ({
      ...c.rawStreams(),
      available: true,
      castFailed: [
        hit,
        { ...hit, spellId: 184575 },
        { ...hit, unitGuid: "absent" },
        { ...hit, reason: "没有目标" },
      ],
    }),
  });
  expect(run.windows).toEqual(baseline.windows);
  const checks = run.actionChecks!.refusals;
  expect(checks.available).toBe(true);
  expect(checks.rows).toHaveLength(3);
  expect(checks.rows[0]).toMatchObject({ index: 0, spell: "33206", repeat: true, line: null });
  expect(checks.rows[1]).toMatchObject({ index: 1, spell: "184575", repeat: false });
  expect(checks.rows[2]).toMatchObject({ index: 2, unavailable: "actor" });
});

it("核验控制只报告稳定的阻断，自动攻击不能当作独立按键", () => {
  const { c, victim } = arena(false, true);
  const swing = makeSpellCastEvent("408385", ms(2000), victim, "Victim", victim);
  const unit = { ...c.legacy.units[victim]!, spellCastEvents: [swing] };
  const result = analyzeAlternatives({
    ...c,
    legacy: { ...c.legacy, units: { ...c.legacy.units, [victim]: unit } },
    rawStreams: () => ({
      available: true,
      manaSamples: [],
      castFailed: [2.1, 4].map((tSeconds) => ({
        tSeconds,
        unitGuid: victim,
        spellId: 184575,
        spellName: "公正之剑",
        reason: "尚未恢复",
      })),
    }),
  });
  const [inside, edge] = result.actionChecks!.refusals.rows;
  expect(inside).toMatchObject({
    controls: [expect.objectContaining({ id: "853", self: true, other: true })],
    nearby: [expect.objectContaining({ kind: "automatic", gapMs: 100 })],
    repeat: false,
  });
  expect(edge).toMatchObject({ controls: [] });
});

it("同毫秒只取原行之前的成功，归档行号不匹配时不猜顺序", () => {
  const { c, helper, victim } = arena(false, false);
  const press = makeSpellCastEvent("33206", ms(2000), victim, "Victim", helper);
  const fail = '9/21/2026 07:26:42.000-4  SPELL_CAST_FAILED,' +
    helper + ',"A",0x511,0x0,0000000000000000,nil,0x0,0x0,33206,"Pain Suppression",0x2,"尚未恢复"';
  function at(line: number, rawLineNumber: number) {
    press.logLine.lineIndex = line;
    const unit = { ...c.legacy.units[helper]!, spellCastEvents: [press] };
    const result = analyzeAlternatives({
      ...c,
      rawLines: ["", fail, ""],
      legacy: { ...c.legacy, units: { ...c.legacy.units, [helper]: unit } },
      rawStreams: () => ({
        available: true, manaSamples: [],
        castFailed: [{ tSeconds: 2, unitGuid: helper, spellId: 33206, spellName: "Pain Suppression",
          reason: "尚未恢复", rawLineNumber }],
      }),
    });
    return result.actionChecks!.refusals.rows[0];
  }
  expect(at(0, 2)).toMatchObject({ repeat: true, nearby: [{ gapMs: 0, lineIndex: 0 }] });
  expect(at(2, 2)).toMatchObject({ repeat: false, nearby: [] });
  expect(at(0, 21)).toMatchObject({ repeat: false, nearby: [] });
});

it.each([true, false])("桌面与核验共用选点和所有状态，视野数据 %s", canSee => {
  const { c } = arena(canSee, false);
  const audit = analyzeAlternatives(c);
  const result = evaluateActionWindows(c);
  expect(result.windows.length).toBeGreaterThan(0);
  expect(result.windows).toEqual(audit.windows);
  expect(result).not.toHaveProperty("actionChecks");
  expect(result).not.toHaveProperty("pressChecks");
  const review = projectActions(result, c.rawLines.length);
  expect(review).toEqual(projectActions(audit, c.rawLines.length));
  expect(JSON.parse(JSON.stringify(review))).toEqual(review);
  const [w] = review.windows;
  expect(w!.options.some(o => o.status === "observed")).toBe(true);
  for (const [i, o] of w!.options.entries()) {
    const original = audit.windows[0]!.options[i]!;
    expect(o.snapshotMs).toBe(original.snapshotMs);
    expect(o.status).toBe(original.status);
    expect(o.constraints.map(p => p.state)).toEqual(original.constraints.map(p => p.state));
  }
});

it("展示只传结构字段与本轮行号，文案不决定事实", () => {
  const { c } = arena(true, false);
  const result = evaluateActionWindows(c);
  const gate = result.windows[0]!.options[0]!.constraints[0]!;
  gate.reason = "do not expose";
  gate.refs = ["L0", "L1", "L0", "L2", "L-1", "DB2:SpellEffect/123", "roster-relative-line:0"];
  gate.required = false;
  const review = projectActions(result, 2);
  expect(review.windows[0]!.options[0]!.constraints[0]).toMatchObject({
    key: gate.key, state: gate.state, lines: [1, 2], required: false,
  });
  expect(JSON.stringify(review)).not.toContain(gate.reason);
  gate.reason = "";
  expect(projectActions(result, 2)).toEqual(review);
});
