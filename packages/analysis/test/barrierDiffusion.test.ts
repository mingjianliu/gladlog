import { type AtomicArenaCombat, CombatUnitClass, CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { makeReplayCooldown, type RechargeTrace } from "../src/utils/replayCooldown";
import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);
const start = Date.UTC(2026, 11, 13);
const who = "Player-1";
const ice = "11426", arcane = "235450", fire = "235313";
function trial(id = ice, mode = "") {
  const spec = id === ice ? CombatUnitSpec.Mage_Frost :
    id === arcane ? CombatUnitSpec.Mage_Arcane : CombatUnitSpec.Mage_Fire;
  const charge = id === ice ? [108655, 134185] : id === arcane ? [108664, 134194] : [108656, 134186];
  function aura(t: number, line: number, event: LogEvent, spell = id) {
    const row = makeAuraEvent(event, spell, start + t, who, who, "BUFF");
    row.logLine.lineIndex = line;
    return row;
  }
  function cast(t: number, line: number) {
    const row = makeSpellCastEvent(id, start + t, "0000000000000000", "", who);
    row.logLine.lineIndex = line;
    return row;
  }
  const gain = aura(2000, 10, LogEvent.SPELL_AURA_APPLIED);
  const press = cast(2001, 11);
  const drop = aura(6000, 20, LogEvent.SPELL_AURA_REMOVED);
  const events = [gain, drop], casts = [press];
  if (mode === "stale") drop.timestamp = drop.logLine.timestamp = start + 80000;
  if (mode === "stolen") drop.destUnitId = "Player-2";
  if (mode === "other") gain.srcUnitId = "Player-2";
  if (mode === "orphan") events.shift();
  if (mode === "backwards") drop.logLine.lineIndex = 9;
  if (mode === "clock") drop.logLine.timestamp++;
  if (mode === "duplicate") events.push(aura(6000, 21, LogEvent.SPELL_AURA_REMOVED));
  if (mode === "refresh" || mode === "unbound" || mode === "reversed") {
    drop.logLine.event = LogEvent.SPELL_AURA_REFRESH;
    if (mode !== "unbound") casts.push(cast(6000, mode === "reversed" ? 19 : 21));
    events.push(aura(9000, 30, LogEvent.SPELL_AURA_REMOVED));
  }
  if (mode === "resync")
    for (let i = 0; i < 6; i++) events.push(aura(6003, 21 + i, LogEvent.SPELL_AURA_APPLIED, String(i)));
  if (mode === "relist") events.splice(1, 0, aura(4000, 15, LogEvent.SPELL_AURA_APPLIED));
  const unit = makeUnit(who, {
    class: CombatUnitClass.Mage, spec,
    info: { pvpTalents: [], talents: [
      { id1: charge[0], id2: charge[1], count: 1 },
      ...(mode === "absent" ? [] : [{ id1: 62091, id2: 80147, count: 1 }]),
    ] },
    spellCastEvents: casts, auraEvents: events, actionOut: events,
  });
  const combat = { units: { [who]: unit }, startTime: start, endTime: start + 100000,
    rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
  const read = makeReplayCooldown(combat, unit, candidate => candidate === id);
  return (at: number, beforeLine?: number) => {
    let trace: RechargeTrace | undefined;
    const row = read(start + at, "live", { id, beforeLine, record: t => { trace = t; } }).find(r => r.id === id);
    return { row, trace, credits: trace?.adjustments?.filter(e => e.source === "455428") ?? [] };
  };
}

it.each([ice, arcane])("estimates a witnessed self barrier end only after the batch and the receipt %s", id => {
  const at = trial(id);
  expect(at(6005).credits).toEqual([]);
  expect(at(6006, 20).credits).toEqual([]);
  expect(at(6006, 21).credits).toMatchObject([{ atMs: start + 6000, seconds: 2.5, lines: [10, 11, 20] }]);
});

it("closes once before a same-ms refresh spend, then tracks its replacement separately", () => {
  const at = trial(ice, "refresh");
  expect(at(6010, 21).credits).toEqual([]);
  expect(at(6010).credits.map(e => e.lines)).toEqual([[10, 11, 20, 21]]);
  expect(at(10000).credits.map(e => e.lines)).toEqual([[10, 11, 20, 21], [20, 21, 30]]);
  expect(at(28000).trace?.modeledCharges).toBe(1);
  expect(at(28000).row).toMatchObject({ state: "unknown", uncertainAdjustment: true });
});

it("does not generalize the reduction to Fire, missing talent or ambiguous endpoints", () => {
  expect(trial(ice, "stale")(81000).credits).toEqual([]);
  expect(trial(fire)(10000).credits).toEqual([]);
  for (const mode of ["absent", "stolen", "other", "orphan", "backwards", "clock",
    "duplicate", "resync", "relist", "unbound", "reversed"])
    expect(trial(ice, mode)(10000).credits, mode).toEqual([]);
});
