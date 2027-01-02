import { ensureAnalysisData } from "@gladlog/analysis";
import { buildVariableProbe } from "@gladlog/analysis/src/actionWindows/actionVariable";
import type { IMajorCooldownInfo } from "@gladlog/analysis/src/utils/cooldowns";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { type AtomicArenaCombat, CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { makeAuraEvent, makeHealEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { armamentWait } from "../scripts/roundState/actionArmament";

beforeAll(async () => { await ensureAnalysisData(); });
const start = 1797208840749;
const holy = CombatUnitSpec.Paladin_Holy;
const traits = [
  { id1: 81615, id2: 102603, count: 1 },
  { id1: 95236, id2: 117885, count: 1 },
  { id1: 81573, id2: 102556, count: 1 },
];
const reductions = [10, 20, 30, 40, 50].map((atSeconds) => ({ atSeconds, seconds: 15 }));
const spend = { timeSeconds: 5, reductions, cooldownSecondsOverride: 177 };
const entry: IMajorCooldownInfo = {
  spellId: "471195", spellName: "Lay on Hands", tag: "fixture",
  cooldownSeconds: 252, earliestCooldownSeconds: 118.7,
  casts: [spend], maxChargesDetected: 1, charges: 1, neverUsed: false, availableWindows: [],
};
type Aura = ICombatUnit["auraEvents"][number];
type Action = ICombatUnit["actionOut"][number];
const events: Aura[] = [7, 10, 20, 30, 40, 50].map((s, i) => {
  const event = makeAuraEvent(i === 0 ? LogEvent.SPELL_AURA_APPLIED :
    i === 5 ? LogEvent.SPELL_AURA_REMOVED : LogEvent.SPELL_AURA_REFRESH,
  "432496", start + s * 1000, "a", "a", "BUFF");
  return { ...event, logLine: { ...event.logLine, lineIndex: i + 10 } } as unknown as Aura;
});
function check({ ms = 60000, spec = holy as CombatUnitSpec, info = traits,
  auras = events, row = entry, exact = undefined as number | undefined,
  actionOut = [] as ICombatUnit["actionOut"],
  spellCastEvents = [] as ICombatUnit["spellCastEvents"] } = {}) {
  const actor = { ...makeUnit("a"), spec, info: { talents: info }, logStatedStartMs: start,
    auraEvents: auras, actionOut, spellCastEvents } as unknown as ICombatUnit;
  return armamentWait(actor, row, start, start + ms, exact ?? 177 - (ms - 5000) / 1000, row.earliestCooldownSeconds!, 0.2);
}

describe("Holy Lay on Hands Armament credits", () => {
  it("requires both shortened clocks and retains all five source rows", () => {
    expect(check()).toMatchObject({
      state: "restricted", code: "armament-prefix-estimate",
      refs: expect.arrayContaining(["L11", "L12", "L13", "L14", "L15", "creditSeconds:75"]),
    });
    expect(check({ ms: 99959 })).toBeDefined();
    expect(check({ ms: 99960 })).toBeUndefined();
  });
  it("also stops at the shortened base when many credits arrive", () => {
    const credits = Array.from({ length: 9 }, (_, i) => ({ atSeconds: 10 + 5 * i, seconds: 15 }));
    const row = { ...entry, casts: [{ ...spend, cooldownSecondsOverride: 117, reductions: credits }] };
    const auras = [events[0]!, ...credits.map(({ atSeconds }, i) => {
      const source = i === 8 ? events[5]! : events[1]!;
      const timestamp = start + 1000 * atSeconds;
      return { ...source, timestamp, logLine: { ...source.logLine, timestamp, lineIndex: 11 + i } };
    })];
    expect(check({ ms: 71599, exact: 50.401, row, auras })).toBeDefined();
    expect(check({ ms: 71600, exact: 50.4, row, auras })).toBeUndefined();
  });
  it("keeps the longer loadout distinct and ignores a later credit outside the prefix", () => {
    const row = { ...entry, cooldownSeconds: 420, earliestCooldownSeconds: 197.8,
      casts: [{ ...spend, cooldownSecondsOverride: 345 }] };
    const info = [traits[0]!, traits[1]!];
    expect(check({ row, info, exact: 290 })?.refs).toContain("base:420");
    expect(check({ row, exact: 290 })).toBeUndefined();
    const timestamp = start + 60001;
    const future = { ...events[5]!, timestamp, logLine: { ...events[5]!.logLine, timestamp, lineIndex: 16 } };
    expect(check({ auras: [...events, future] })).toEqual(check());
    expect(check({ auras: [...events, future], ms: 60002 })).toBeUndefined();
  });
  it("withholds an estimate on mismatched credits, foreign effects or unrelated talents", () => {
    for (const opts of [
      { spec: CombatUnitSpec.Paladin_Retribution }, { info: traits.slice(1) },
      { info: traits.slice(0, 2) }, { auras: events.slice(0, -1) },
      { auras: [...events, { ...events[5]!, srcUnitId: "other" }] },
      { row: { ...entry, charges: 2 } }, { row: { ...entry, casts: [{ ...spend, freeRecast: true }] } },
      { row: { ...entry, rateWindows: [{ fromSeconds: 10, toSeconds: 11, mult: 2 }] } },
      { row: { ...entry, casts: [{ ...spend, reductions: [...reductions].reverse() }] } },
      { exact: 121 }, { exact: 0 },
    ]) expect(check(opts)).toBeUndefined();
  });
});

function witnessedBatch(asRefresh = false, at = asRefresh ? 10000 : 9000, surround = 5) {
  const mark = (event: LogEvent, id: string, lineIndex: number, dt = 0) => {
    const row = makeAuraEvent(event, id, start + at + dt, "a", "a", "BUFF");
    row.logLine.lineIndex = lineIndex;
    return row as unknown as Aura;
  };
  const armament = mark(asRefresh ? LogEvent.SPELL_AURA_REFRESH : LogEvent.SPELL_AURA_APPLIED,
    "432502", 100);
  const energy = mark(LogEvent.SPELL_ENERGIZE, "432472", 101);
  const summon = mark(LogEvent.SPELL_SUMMON, "434132", 102);
  summon.destUnitId = "summon";
  const wings = mark(LogEvent.SPELL_AURA_APPLIED, "216331", 103, 3);
  const press = makeSpellCastEvent("216331", start + at + 4, "", "", "a") as unknown as Action;
  press.logLine.lineIndex = 104;
  const batch = Array.from({ length: 6 }, (_, i) =>
    mark(LogEvent.SPELL_AURA_APPLIED, String(900000 + i), 105 + i, surround));
  const auras = (asRefresh ? events.map(row => ({ ...row, spellId: "432502" })) : events)
    .filter(row => !asRefresh || row.timestamp !== armament.timestamp)
    .concat(armament, wings, ...batch)
    .sort((a, b) => a.timestamp - b.timestamp || a.logLine.lineIndex! - b.logLine.lineIndex!);
  return {
    opts: { auras, actionOut: [energy, summon], spellCastEvents: [press] },
    armament, energy, summon, wings, press, batch,
  };
}

it.each([false, true])("有本人回能和完整 216331 施放的武装批可以沿用旧账本减秒，刷新=%s", (refresh) => {
  const { opts } = witnessedBatch(refresh);
  expect(check(opts)).toMatchObject({
    state: "restricted", code: "armament-prefix-estimate",
    refs: expect.arrayContaining(["L100", "L101", "L102", "L103", "L104", "creditSeconds:75"]),
  });
});

it("光环、回能和施放原始行有唯一归属，并等待重报窗口的最后一毫秒", () => {
  for (const change of [
    ({ energy }) => { energy.srcUnitId = "other"; },
    ({ energy }) => { energy.destUnitId = "other"; },
    ({ energy }) => { energy.spellId = "432459"; },
    ({ armament }) => { armament.logLine.timestamp++; },
    ({ armament, energy }) => { armament.spellId = "432496"; energy.spellId = "432459"; },
    ({ summon }) => { summon.srcUnitId = "other"; },
    ({ energy }) => { energy.logLine.lineIndex = 99; },
    ({ energy }) => { energy.timestamp = ++energy.logLine.timestamp; },
    ({ energy }) => { delete energy.logLine.lineIndex; },
    ({ energy, opts }) => { opts.actionOut.push({ ...energy, logLine: { ...energy.logLine, lineIndex: 110 } }); },
    ({ armament, opts }) => { opts.auras.push({ ...armament, spellId: "432496", logLine: { ...armament.logLine, lineIndex: 111 } }); },
    ({ armament, opts }) => { opts.auras.push({ ...armament, logLine: { ...armament.logLine, lineIndex: 111 } }); },
    ({ wings, opts }) => { opts.auras = opts.auras.filter(row => row !== wings); },
    ({ press }) => { press.srcUnitId = "other"; },
    ({ press }) => { press.logLine.lineIndex = 101; },
    ({ press, opts }) => { opts.spellCastEvents.push({ ...press, logLine: { ...press.logLine, lineIndex: 110 } }); },
  ] satisfies Array<(fixture: ReturnType<typeof witnessedBatch>) => void>) {
    const fixture = witnessedBatch();
    change(fixture);
    expect(check(fixture.opts), String(change)).toBeUndefined();
  }
  const { opts } = witnessedBatch(false, 59995, 4);
  expect(check({ ...opts, ms: 60000 })).toBeUndefined();
  expect(check({ ...opts, ms: 60001 })).toBeDefined();
  const unmarked = witnessedBatch(false, 59995).opts;
  expect(check({ ...unmarked, ms: 60000 })).toEqual(check({ ms: 60000 }));
});

it("重报里的两种旧武装没有施放链，且其他一次成功的回能不可移作证明", () => {
  const { opts, armament } = witnessedBatch();
  const other = { ...armament, spellId: "432496", logLine: { ...armament.logLine, lineIndex: 110 } };
  expect(check({ ...opts, auras: [...opts.auras, other], actionOut: [], spellCastEvents: [] })).toBeUndefined();
  expect(check({ ...opts, auras: [...opts.auras, other] })).toBeUndefined();
  const batched = opts.auras.find(row => row.spellId === "900000")!;
  const earlier = {
    ...batched, timestamp: start + 7001,
    logLine: { ...batched.logLine, timestamp: start + 7001, lineIndex: 99 },
  };
  expect(check({ ...opts, auras: [earlier, ...opts.auras] })).toBeUndefined();
});

it("光环覆盖状态不完整时保留原限制", () => {
  const apply = witnessedBatch();
  const earlier = { ...events[0]!, spellId: "432502" };
  expect(check({ ...apply.opts, auras: [earlier, ...apply.opts.auras] })).toBeUndefined();

  const refresh = witnessedBatch(true);
  expect(check({ ...refresh.opts, auras: refresh.opts.auras.filter(row => row.timestamp !== earlier.timestamp) }))
    .toBeUndefined();

  const priorMs = start + 4000;
  const initial = { ...earlier, timestamp: priorMs, logLine: { ...earlier.logLine, timestamp: priorMs } };
  const restated = refresh.batch.map((row) => ({
    ...row, timestamp: priorMs, logLine: { ...row.logLine, timestamp: priorMs },
  }));
  const intervening = refresh.opts.auras.filter(row => row.timestamp !== earlier.timestamp);
  expect(check({ ...refresh.opts, auras: [initial, ...restated, ...intervening] })).toBeUndefined();
});

// A full Herald loadout excludes the Lightsmith credit mechanism. A
// same-ms heal can precede the success in the file (including self heals).
function herald({
  elapsed = 150000, delta = 0, sameLine = false, wrongTarget = false, missing = false,
  extra = "", rawExtra = "", hero = 123362, rate = "", compressed = false, duplicate = false,
  alternate = false, spec = holy as CombatUnitSpec, queryCast = false, missingCheck = false,
  override = undefined as number | undefined, recast = false, wrongRemaining = false,
} = {}) {
  const stamp = "12/12/2026 19:00:00.000-5", begin = parseRawTimestamp(stamp)!;
  const actor = "Player-1", target = "Player-2", from = begin + 5000;
  const id = "471195";
  const button = makeSpellCastEvent(id, from, target, "target", actor);
  const heal = makeHealEvent(from + delta, actor, 850000);
  button.logLine.lineIndex = 15;
  heal.logLine.lineIndex = sameLine ? 15 : delta ? 17 : 14;
  heal.destUnitId = wrongTarget ? actor : target;
  heal.spellId = id;
  const talents = [traits[0]!, traits[2]!, { id1: 103859, id2: 128255, count: 1 },
    { id1: 99839, id2: hero, count: 1 }, { id1: 95099, id2: 117696, count: 1 }];
  if (extra === "arms") talents.push(traits[1]!);
  if (extra === "mixed") talents.push({ id1: 110257, id2: 136795, count: 1 });
  if (missing) talents.splice(2, 1);
  const u = makeUnit(actor, { spec, info: { talents, teamId: "0", pvpTalents: [] },
    spellCastEvents: [button, ...(alternate ? [makeSpellCastEvent("633", from + 10, target, "target", actor)] : [])],
    healOut: recast ? [] : duplicate ? [heal, heal] : [heal],
    auraEvents: rate ? [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, rate, from + 50, actor, actor, "BUFF")] : [],
  });
  const listed = talents.map(t => "(" + [t.id1, t.id2, t.count] + ")").join(",");
  const full = queryCast ? { ...u, spellCastEvents: [...u.spellCastEvents,
    makeSpellCastEvent(id, from + elapsed, target, "target", actor)] } : u;
  const combat = { startTime: begin, endTime: begin + 400000, units: { [actor]: full },
    rawLines: [stamp + "  ARENA_MATCH_START,572,42,3v3,0", stamp + "  COMBATANT_INFO," + actor +
      ",0," + "0,".repeat(22) + spec + ",[" + listed + rawExtra + "],(),[],[],0,0"],
  } as unknown as AtomicArenaCombat;
  const row = { ...entry, casts: [{ timeSeconds: 5, cooldownSecondsOverride: override }] };
  return armamentWait(u, row, begin, from + elapsed, 252 - elapsed / 1000 + Number(wrongRemaining),
    118.7, 0.2, { combat, compressedAt: missingCheck ? undefined : () => compressed });
}

it("bounds only a paid Herald Lay on Hands under both static modifiers, keeping the 20% margin", () => {
  expect(herald({ elapsed: 201599 })).toMatchObject({
    state: "restricted", code: "herald-prefix-estimate",
    refs: expect.arrayContaining(["L14", "L15", "roster-relative-line:2", "base:252", "allowanceFraction:0.2"]),
  });
  expect(herald({ delta: 2 })?.state).toBe("restricted");
  for (const opts of [
    { elapsed: 201600 }, { elapsed: 294631 }, { spec: CombatUnitSpec.Paladin_Protection },
    { spec: CombatUnitSpec.Paladin_Retribution }, { missing: true }, { extra: "arms" },
    { extra: "mixed" }, { hero: 123359 }, { rawExtra: ",(95236,117885,1)" },
    { delta: -1 }, { delta: 100 }, { sameLine: true }, { wrongTarget: true },
    { duplicate: true }, { recast: true }, { alternate: true }, { compressed: true },
    { rate: "432502" }, { rate: "328622" }, { wrongRemaining: true },
    { override: 252 }, { queryCast: true }, { missingCheck: true },
  ]) expect(herald(opts), JSON.stringify(opts)).toBeUndefined();
});

it("圣疗术在完整天赋与实效下预付两种武装的全部可见机会", () => {
  const stamp = "12/12/2026 19:00:00.000-5", begin = parseRawTimestamp(stamp)!;
  const actor = "Player-1", id = "471195", from = begin + 5000;
  const talents = [...traits, { id1: 103859, id2: 128255, count: 1 }];
  const listed = talents.map(t => "(" + [t.id1, t.id2, t.count].join(",") + ")").join(",");
  function checkAt(elapsed: number, missing = false, extra = 0, gap = false) {
    const button = makeSpellCastEvent(id, from, actor, "target", actor);
    const heal = makeHealEvent(from, actor, 10000);
    heal.spellId = id;
    heal.destUnitId = actor;
    const marks = events.map(a => makeAuraEvent(a.logLine.event as LogEvent, a.spellId,
      begin + a.timestamp - start, actor, actor, "BUFF"));
    if (extra) marks.push(makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "432502", from + extra, actor, actor, "BUFF"));
    const u = makeUnit(actor, { spec: holy, info: { talents, teamId: "0", pvpTalents: [] },
      spellCastEvents: [button], healOut: missing ? [] : [heal], auraEvents: marks });
    const combat = { startTime: begin, endTime: begin + 400000, units: { [actor]: u },
      rawLines: [stamp + "  ARENA_MATCH_START,572,42,3v3,0", stamp + "  COMBATANT_INFO," + actor +
        ",0," + "0,".repeat(22) + holy + ",[" + listed + "],(),[],[],0,0"],
    } as unknown as AtomicArenaCombat;
    return buildVariableProbe(combat, u, () => false)(id, from + elapsed, u.spellCastEvents[0], {
      id, name: id, kind: "other", state: "unknown", variableRecovery: true, basis: "variable",
      pressMs: from, readyMs: null, returnWithinSlack: false, nextPressMs: null,
    }, begin + Number(gap));
  }
  expect(checkAt(110000)).toMatchObject({ state: "restricted", code: "armament-opportunities" });
  expect(checkAt(110000, true)?.state ?? "unknown").toBe("unknown");
  expect(checkAt(110000, false, 0, true)?.state ?? "unknown").toBe("unknown");
  expect(checkAt(110000, false, 110000)?.code).toBe("armament-opportunities");
  expect(checkAt(110000, false, 109999)?.state ?? "unknown").toBe("unknown");
  expect(checkAt(117099)?.code).toBe("armament-opportunities");
  expect(checkAt(117100)?.state ?? "unknown").toBe("unknown");
});
