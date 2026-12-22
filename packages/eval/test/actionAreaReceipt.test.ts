import { allyTargetKind } from "@gladlog/analysis/src/data/spellAllyTargetKind";
import { type ICombatUnit,LogEvent } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { areaReceipt } from "../scripts/roundState/actionAreaReceipt";
import routes from "../scripts/roundState/actionAreaReceipts.json";
import { observedPress } from "../scripts/roundState/alternatives";

const p = { actorId: "a", spellId: "64843", atMs: 1000, line: 10 };
const heal = {
  srcUnitId: "a", destUnitId: "b", timestamp: 1100, spellId: "64844",
  logLine: { lineIndex: 11, event: LogEvent.SPELL_HEAL },
};
const read = (r = heal, until = 1101, duplicate = false) =>
  areaReceipt(p.spellId, {
    id: "a", healOut: [r], spellCastEvents: duplicate ? [{
      srcUnitId: "a", spellId: p.spellId, timestamp: 1050, logLine: { lineIndex: 12 },
    }] : [],
  } as unknown as ICombatUnit, { id: "b" } as ICombatUnit, [p], until, []);

it("requires a single matching source, child spell and actual ally before the deadline", () => {
  expect(read()).toEqual({
    pressLine: 10, line: 11, atMs: 1100, spellId: "64844", event: "SPELL_HEAL",
  });
  expect(read(heal, 1100)).toBeUndefined();
  expect(read(heal, 1200, true)).toBeUndefined();
  for (const change of [
    { srcUnitId: "x" }, { destUnitId: "x" }, { timestamp: 999 },
    { timestamp: 1101 }, { spellId: "64843" },
    { logLine: { lineIndex: 10, event: LogEvent.SPELL_HEAL } },
    { logLine: { lineIndex: 11, event: LogEvent.SPELL_PERIODIC_HEAL } },
  ]) expect(read({ ...heal, ...change }, 1200)).toBeUndefined();
});

it("accepts a new team buff and excludes a refresh or any unsupported selector", () => {
  const actor = { id: "a", spellCastEvents: [] } as unknown as ICombatUnit;
  const use = (event: LogEvent, spellId = "97462") =>
    areaReceipt(spellId, actor, {
      id: "b", auraEvents: [{ ...heal, spellId: "97463", logLine: { event, lineIndex: 0 } }],
    } as unknown as ICombatUnit, [{ ...p, spellId }], 1101, []);
  expect(use(LogEvent.SPELL_AURA_APPLIED)?.line).toBe(0);
  expect(use(LogEvent.SPELL_AURA_REFRESH)).toBeUndefined();
  expect(use(LogEvent.SPELL_AURA_APPLIED, "2061")).toBeUndefined();
});

it("binds direct Radiance splash and the immediate Ascendance split only to real casts", () => {
  function receipt(button: string, effect: string, opts: {
    offset?: number;
    other?: string;
    noAura?: boolean;
    noPress?: boolean;
    extraAura?: boolean;
    refreshOnly?: boolean;
    recipient?: string;
  } = {}) {
    const press = { ...p, spellId: button };
    const cast = {
      srcUnitId: "a", destUnitId: "c", spellId: button, timestamp: p.atMs,
      logLine: { lineIndex: p.line, event: LogEvent.SPELL_CAST_SUCCESS },
    };
    const applied = {
      ...cast, destUnitId: "a", auraType: "BUFF",
      logLine: { lineIndex: 8, event: opts.refreshOnly ? LogEvent.SPELL_AURA_REFRESH : LogEvent.SPELL_AURA_APPLIED },
    };
    return areaReceipt(button, {
      id: "a",
      spellCastEvents: [
        cast, ...(opts.other ? [{ ...cast, spellId: opts.other, logLine: { ...cast.logLine, lineIndex: 7 } }] : []),
      ],
      auraEvents: [
        ...(opts.noAura ? [] : [applied]),
        ...(opts.extraAura ? [{ ...applied, timestamp: 999 }] : []),
      ],
      healOut: [{ ...heal, spellId: effect, timestamp: p.atMs + (opts.offset ?? 0) }],
    } as unknown as ICombatUnit, { id: opts.recipient ?? "b" } as ICombatUnit,
    opts.noPress ? [] : [press], 1200, []);
  }
  for (const [button, effect] of [["194509", "194509"], ["114052", "294020"], ["1237885", "1238467"]] as const) {
    expect(receipt(button, effect)).toMatchObject({ pressLine: 10, line: 11, atMs: 1000 });
    expect(receipt(button, effect, { offset: 100 })?.atMs).toBe(1100);
    for (const opts of [
      { offset: -1 }, { offset: 101 }, { other: button }, { noPress: true },
      { recipient: "c" }, { recipient: "a" },
    ]) expect(receipt(button, effect, opts)).toBeUndefined();
  }
  expect(receipt("194509", "194509", { other: "472433" })).toBeUndefined();
  expect(receipt("114052", "294020", { noAura: true })).toBeUndefined();
  expect(receipt("114052", "294020", { extraAura: true })).toBeUndefined();
  expect(receipt("114052", "294020", { refreshOnly: true })).toBeUndefined();
  expect(receipt("114052", "114083")).toBeUndefined();
});

it("does not count a secondary Serenity heal as a direct cast on that ally", () => {
  const press = { ...p, spellId: "2050", selectedTargetId: "c" };
  const cast = {
    ...heal, spellId: press.spellId, destUnitId: "c", timestamp: p.atMs,
    logLine: { lineIndex: press.line, event: LogEvent.SPELL_CAST_SUCCESS },
  };
  const main = {
    ...heal, spellId: press.spellId, destUnitId: "c",
    logLine: { lineIndex: 12, event: LogEvent.SPELL_HEAL },
  };
  const option = { actorId: "a", targetId: "b", kind: "heal" as const, spellId: "2050" };
  expect(observedPress({ ...option, targetId: "c" }, [press])).toBe(press);
  expect(observedPress(option, [press])).toBeUndefined();
  expect(areaReceipt(press.spellId, {
    id: "a", spellCastEvents: [cast],
    healOut: [{ ...heal, spellId: "1250581" }, main],
  } as unknown as ICombatUnit, { id: "b" } as ICombatUnit, [press], 1101, [])).toBeUndefined();
});

it("requires the same spell for a unit button with a reviewed group effect", () => {
  for (const [button, [effect]] of Object.entries(routes))
    if (allyTargetKind(button) === "unit") expect(effect).toBe(button);
});
