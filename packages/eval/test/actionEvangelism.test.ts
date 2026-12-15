import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { evangelismInstant } from "../scripts/roundState/actionEvangelism";
import { buildActionTiming } from "../scripts/roundState/actionTiming";

const who = "Player-1";
const start = 1796100000000;
function read(opts: {
  offset?: number;
  paid?: boolean;
  spend?: boolean;
  extra?: boolean;
  missing?: boolean;
  mismatch?: boolean;
  dose?: number;
  removed?: number;
  opened?: number;
  since?: number;
  timing?: boolean;
  companionStart?: number;
} = {}) {
  const cast = (id: string, at: number, cost = 0, target = "ally") => ({
    ...makeSpellCastEvent(id, start + at, target, "target", who),
    powerCosts: [{ type: CombatUnitPowerType.Mana, cost }],
  });
  const aura = (type: LogEvent, at: number, amount = 0) => ({
    ...makeAuraEvent(type, "472433", start + at, who, who, "BUFF"), amount,
  });
  const companion = makeSpellCastEvent("194509", start + (opts.companionStart ?? 2999), "ally", "ally", who);
  companion.logLine.event = LogEvent.SPELL_CAST_START;
  const free = cast("194509", 2999, opts.paid ? 2000 : 0);
  const grant = aura(LogEvent.SPELL_AURA_APPLIED, 3000);
  const press = cast("472433", 3000, 0, opts.mismatch ? "other" : "ally");
  const first = cast("194509", 6000, 2000);
  const bar = makeSpellCastEvent("194509", start + (opts.opened ?? 5999), "ally", "ally", who);
  bar.logLine.event = LogEvent.SPELL_CAST_START;
  const u = makeUnit(who, {
    spec: CombatUnitSpec.Priest_Discipline,
    class: CombatUnitClass.Priest,
    auraEvents: [
      grant,
      ...(opts.dose == null ? [] : [aura(LogEvent.SPELL_AURA_REMOVED_DOSE, 6001, opts.dose)]),
      ...(opts.removed ? [aura(LogEvent.SPELL_AURA_REMOVED, opts.removed)] : []),
    ],
    spellCastEvents: [
      ...(opts.missing ? [] : [free]), press,
      ...(opts.spend ? [first] : []),
      ...(opts.extra ? [cast("194509", 7000, 2000)] : []),
    ],
    castStartEvents: [
      ...(opts.companionStart ? [companion] : []),
      ...(opts.opened || opts.spend ? [bar] : []),
    ],
  }) as ICombatUnit;
  if (opts.timing) {
    const combat = { startTime: start, endTime: start + 30000, units: { [who]: u } } as unknown as AtomicArenaCombat;
    const query = buildActionTiming(combat, u, () => start);
    const result = query("194509", start + 8000, start + 8010);
    expect(result.code).toBe("witnessed-instant-proc");
    expect(query("194509", start + 8000, start + 8000).state).toBe("restricted");
    expect(buildActionTiming(combat, u)("194509", start + 8000, start + 8010).state).toBe("unknown");
  }
  return evangelismInstant(u, start + (opts.offset ?? 8000), start + (opts.since ?? 0));
}

it("separates the free companion from an independently evidenced remaining dose", () => {
  expect(read({ timing: true })).toContain("DB2:SpellEffect/1199858");
  expect(read({ companionStart: 2999, timing: true })).toContain("DB2:SpellEffect/1199858");
  expect(read({ companionStart: 2999, spend: true, dose: 1 })).toContain("remaining-dose:1");
  expect(read({ spend: true, dose: 1 })).toContain("remaining-dose:1");
  expect(read({ spend: true, dose: 1, removed: 8001 })).toEqual(expect.any(Array));
  expect(read({ spend: true, dose: 1, offset: 5500 })).toEqual(expect.any(Array));
});

it("withholds the instant for an ambiguous grant, ledger gap or possible spend", () => {
  for (const opts of [
    { companionStart: 2850 }, { companionStart: 3000 }, { offset: 3100 }, { paid: true }, { mismatch: true }, { missing: true },
    { since: 3000 }, { opened: 5500 }, { spend: true }, { dose: 1 },
    { spend: true, dose: 2 }, { spend: true, dose: 1, opened: 4500 },
    { spend: true, dose: 1, extra: true }, { removed: 7999 },
    { removed: 8000 }, { spend: true, dose: 1, offset: 6050 },
  ]) expect(read(opts)).toBeUndefined();
});
