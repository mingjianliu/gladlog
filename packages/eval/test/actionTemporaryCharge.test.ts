import { ensureAnalysisData } from "@gladlog/analysis";
import { buildActionCooldown } from "@gladlog/analysis/src/actionWindows/actionCooldown";
import { temporaryCharge } from "@gladlog/analysis/src/actionWindows/temporaryCharge";
import { type AtomicArenaCombat, CombatUnitClass, CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";

beforeAll(ensureAnalysisData);
const start = Date.UTC(2026, 11, 13);
const actor = "Player-1";
const cases = [
  ["198793", "1223157", CombatUnitSpec.DemonHunter_Devourer, CombatUnitClass.DemonHunter, 108136, 133531],
  ["1833", "257506", CombatUnitSpec.Rogue_Subtlety, CombatUnitClass.Rogue, 90701, 112589],
] as const;

it.each(cases)("临时授权按行序核对 %s 的前次消费与当前机会", (id, aura, spec, cls, id1, id2) => {
  function check(gain: number, end?: number, source = actor) {
    const on = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, aura, start + gain, source, actor, "BUFF");
    const past = makeSpellCastEvent(id, start + 5000, actor, "self", actor);
    const off = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, aura, start + (end ?? 12000), source, actor, "BUFF");
    const u = makeUnit(actor, {
      spec, class: cls, info: { talents: [{ id1, id2, count: 1 }], pvpTalents: [] },
      spellCastEvents: [past], auraEvents: [on, off],
    });
    const combat = { startTime: start, endTime: start + 60000, units: { [actor]: u },
      rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
    const ms = start + 9000;
    const original = buildActionCooldown(combat, u, () => start)(id, ms, undefined, u.spellCastEvents[0]);
    if (original.code !== "fixed-recharge") return original.state;
    return temporaryCharge(u, id, u.spellCastEvents[0], ms)?.state ?? original.state;
  }
  expect(check(9000)).toBe("restricted");
  expect(check(3000, 4000)).toBe("restricted");
  expect(check(7000, undefined, "other")).toBe("restricted");
  expect(check(4000, 5000)).toBe("unknown");
  expect(check(7000)).toBe("unknown");
});
