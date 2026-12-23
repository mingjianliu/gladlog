import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, CombatUnitSpec as Spec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { makeAuraEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { buildStepPayment } from "../scripts/roundState/actionPayment";
import { indexPower, stepCost, tokenBudget } from "../scripts/roundState/stepPower";

const id = "Player-1";
const other = "Player-2";
const stamp = "12/4/2026 20:07:14.100-5";
const units = (source: string, target: string) =>
  source + ",nil,0x511,0x0," + target + ",nil,0x511,0x0";
const raw = (event: string, source: string, target: string, spell: string, suffix = "") =>
  parseLine(stamp + "  " + event + "," + units(source, target) + "," + spell + ",fixture,1" + suffix)!;

function at(button: string, spec = Spec.Druid_Feral, opts: { source?: string; end?: boolean; age?: number; restated?: boolean } = {}) {
  const row = raw(LogEvent.SPELL_AURA_APPLIED, opts.source ?? id, id, "135700", ",BUFF");
  const gain = row.timestamp;
  const auras = [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "135700", gain, opts.source ?? id, id, "BUFF")];
  if (opts.restated)
    auras.push(...Array.from({ length: 6 }, (_, i) =>
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(i + 100), gain + 3, id, id, "BUFF")));
  const unit = makeUnit(id, { spec, auraEvents: auras as ICombatUnit["auraEvents"] });
  const activity: Parameters<typeof indexPower>[0] = new Map();
  indexPower(activity, row, 11);
  if (opts.end)
    indexPower(activity, { ...raw(LogEvent.SPELL_AURA_REMOVED, id, id, "135700", ",BUFF"), timestamp: gain + 9 }, 12);
  const budget = stepCost(button, String(spec), "12.1.7.71319")!;
  return tokenBudget(unit, activity.get(id) ?? [], gain - 1000, gain + (opts.age ?? 15),
    budget.costs[0]!, () => false, budget.grants);
}

it.each(["5221", "106785"])("野德本人节能施法的可见前缀单独豁免 %s 能量", button => {
  const cost = stepCost(button, "103", "12.1.7.71319");
  expect(cost?.grants).toEqual([{ aura: "135700", ms: 15000, effect: 177253 }]);
  expect(at(button)).toMatchObject({ type: 3, state: "granted", waiver: { line: 11, effect: 177253 } });
});

it("早于完整证据、已消耗、重报、异源和恢复专精均保留费用", () => {
  for (const opts of [{ age: 5 }, { age: 15000 }, { end: true }, { source: other }, { restated: true }])
    expect(at("5221", Spec.Druid_Feral, opts).state).not.toBe("granted");
  expect(at("5221", Spec.Druid_Restoration).state).not.toBe("granted");
});

it("后手只解决能量疑问，保留公共冷却和独立解控费用", () => {
  const spec = Spec.Druid_Feral;
  const aura = stamp + "  SPELL_AURA_APPLIED," + units(id, id) + ",135700,Clearcasting,1,BUFF";
  const gate = stamp.replace(".100", ".000");
  const start = parseLine(gate + "  ARENA_MATCH_START,572,42,3v3,0")!.timestamp;
  const unit = makeUnit(id, { spec, info: { teamId: "0" } });
  const combat = {
    startTime: start,
    units: { [id]: unit },
    rawLines: [
      gate + "  ARENA_MATCH_START,572,42,3v3,0",
      gate + "  COMBATANT_INFO," + id + ",0," + "0,".repeat(26) + spec + ",[],(),[],[],2500,0",
      aura,
    ],
  } as unknown as AtomicArenaCombat;
  const read = buildStepPayment(combat, () => start);
  const query = (breaker: string) => read(unit, { spellId: "5221", targetId: other, refs: [], delaysMs: [0, 250],
    openInputs: ["gcd", "resource"] }, start + 250, breaker);
  expect(query("336126")).toMatchObject({
    openInputs: ["gcd"], delaysMs: [0, 250],
    payment: { token: { state: "granted", required: 40, waiver: { line: 2, effect: 177253 } } },
  });
  expect(query("99999999")).toMatchObject({ openInputs: ["gcd", "resource"], payment: { breakMana: null } });
});
