import { ensureAnalysisData } from "@gladlog/analysis";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildVariableProbe } from "../scripts/roundState/actionVariable";

const actor = "Player-1",
  start = Date.UTC(2026, 11, 10),
  id = "33891";
const buff = (
  ms: number,
  event = LogEvent.SPELL_AURA_APPLIED,
  spell = "117679",
) => makeAuraEvent(event, spell, start + ms, actor, actor, "BUFF");
const apply = buff(3003),
  end = buff(43003, LogEvent.SPELL_AURA_REMOVED);
function read(rows: ReturnType<typeof buff>[], ms = 50000) {
  const press = makeSpellCastEvent(
    id,
    start + 3000,
    actor,
    "player",
    actor,
  ) as ISpellEvent;
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Druid_Restoration,
    class: CombatUnitClass.Druid,
    info: {
      talents: [
        { id1: 82064, id2: 103120, count: 1 },
        { id1: 82063, id2: 103118, count: 1 },
      ],
      pvpTalents: [],
    },
    spellCastEvents: [press],
    auraEvents: rows,
  });
  const combat = {
    startTime: start,
    endTime: start + 240000,
    units: { [actor]: u },
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(
    id,
    start + ms,
    press,
    {
      id,
      name: id,
      kind: "other",
      state: "unknown",
      basis: "recovery can vary; exact time unobserved",
      pressMs: start + 3000,
      readyMs: null,
      returnWithinSlack: false,
      nextPressMs: null,
    },
    start,
  );
}
beforeAll(async () => {
  await ensureAnalysisData();
});
it("requires both ends of the Incarnation buff before applying the activation clock", () => {
  expect(read([apply, end])).toMatchObject({
    code: "variable-prefix-floor",
    state: "restricted",
    refs: expect.arrayContaining([
      "L" + apply.logLine.lineIndex,
      "L" + end.logLine.lineIndex,
    ]),
  });
  expect(read([apply, end], 41000)).toBeUndefined();
  expect(read([apply, end], 43004)).toBeUndefined();
  expect(read([apply])).toBeUndefined();
  expect(read([end])).toBeUndefined();
  expect(read([buff(3300), end])).toBeUndefined();
  expect(read([apply, end], 156000)?.state).not.toBe("restricted");
});
it("does not deny a form shift during a new grant or after a conflicting form application", () => {
  for (const spell of ["117679", "33891"]) {
    expect(
      read([apply, end, buff(49500, LogEvent.SPELL_AURA_APPLIED, spell)]),
    ).toBeUndefined();
    expect(
      read([apply, end, buff(50000, LogEvent.SPELL_AURA_APPLIED, spell)]),
    ).toBeUndefined();
    expect(
      read([apply, end, buff(50001, LogEvent.SPELL_AURA_APPLIED, spell)])
        ?.state,
    ).toBe("restricted");
  }
});
