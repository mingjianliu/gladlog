import { ensureAnalysisData } from "@gladlog/analysis";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildIdentityProbe } from "../scripts/roundState/actionIdentity";

const start = Date.UTC(2026, 11, 10);
const actor = "Player-1",
  ally = "Player-2";
const aura = (
  ms: number,
  event = LogEvent.SPELL_AURA_APPLIED,
  id = "1253591",
  dest = actor,
) => makeAuraEvent(event, id, start + ms, actor, dest, "BUFF");
const spend = (id: string, ms: number) =>
  makeSpellCastEvent(id, start + ms, ally, "ally", actor);
type Aura = ReturnType<typeof aura>;
function probe(
  carriers: Aura[],
  effects: Aura[] = [],
  id = "17",
  more: ReturnType<typeof spend>[] = [],
) {
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Priest_Discipline,
    class: CombatUnitClass.Priest,
    info: { talents: [{ id1: 82593, id2: 103722, count: 1 }], pvpTalents: [] },
    spellCastEvents: [spend(id, 3000), ...more],
    auraEvents: carriers,
  });
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [actor]: u, [ally]: makeUnit(ally, { auraEvents: effects }) },
  } as unknown as AtomicArenaCombat;
  const read = buildIdentityProbe(combat, u);
  return (ms = 8000, since = 0, button = "17", press = 3000, slack = false) =>
    read(button, start + ms, undefined, slack ? "display-slack-only" : "press-identity", start + since, {
      state: slack || ms >= 9300 ? "ready-modeled" : "on-cooldown-modeled",
      pressMs: start + press,
      readyMs: start + 9300,
    });
}
beforeAll(async () => {
  await ensureAnalysisData();
});
it("only replaces the ordinary shield during the witnessed grant", () => {
  const grant = aura(5000);
  const read = probe([grant, aura(8800, LogEvent.SPELL_AURA_REMOVED)]);
  expect(read()).toMatchObject({
    code: "override-active",
    state: "restricted",
  });
  expect(read(8000, 0, "1253593")?.code).not.toBe("override-active");
  expect(read(8800)?.code).not.toBe("override-active");
  expect(read(8000, 3500)?.code).not.toBe("override-active");
  expect(read(8000, 0, "17", 2500)?.code).not.toBe("override-active");
  expect(probe([grant])(35000)?.code).not.toBe("override-active");
  expect(probe([aura(7600)])()?.code).not.toBe("override-active");
  expect(probe([grant])(4200)?.code).toBe("shared-shield-recovery");
});
it("vetoes missing consumption on any shield recipient, not a future effect", () => {
  const grant = aura(5000);
  const hit = (ms: number) =>
    aura(ms, LogEvent.SPELL_AURA_APPLIED, "1253593", ally);
  expect(probe([grant], [hit(6000)])()?.code).not.toBe("override-active");
  expect(probe([grant], [hit(8000)])()?.code).not.toBe("override-active");
  expect(probe([grant], [hit(8001)])()?.code).toBe("override-active");
  expect(
    probe([grant], [], "17", [spend("1253593", 5400)])(10000, 0, "17", 5400)
      ?.code,
  ).not.toBe("override-active");
});
it("a simultaneous spend requires explicit leftover stack and refresh", () => {
  const refresh = aura(3000, LogEvent.SPELL_AURA_REFRESH);
  const dose = { ...aura(3000, LogEvent.SPELL_AURA_REMOVED_DOSE), amount: 1 };
  expect(probe([refresh], [], "1253593")()?.code).not.toBe("override-active");
  expect(
    probe(
      [dose, aura(3000, LogEvent.SPELL_AURA_REFRESH)],
      [aura(3003, LogEvent.SPELL_AURA_APPLIED, "1253593", ally)],
      "1253593",
    )()?.code,
  ).toBe("override-active");
});

it("requires a still-unspent replacement to exclude the base shield in display slack", () => {
  const grant = aura(5000);
  const read = probe([grant, aura(9100, LogEvent.SPELL_AURA_REMOVED)]);
  expect(read(8900, 0, "17", 3000, true)).toMatchObject({
    state: "restricted",
    code: "override-active",
  });
  const consumed = aura(8800, LogEvent.SPELL_AURA_APPLIED, "1253593", ally);
  for (const check of [
    read(9100, 0, "17", 3000, true),
    read(8900, 3500, "17", 3000, true),
    read(8900, 0, "17", 3100, true),
    read(8900, 0, "1253593", 3000, true),
    probe([])(8900, 0, "17", 3000, true),
    probe([aura(8500)])(8900, 0, "17", 3000, true),
    probe([grant], [consumed])(8900, 0, "17", 3000, true),
  ]) expect(check).toBeUndefined();
});
