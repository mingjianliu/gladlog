import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeHealEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  buildActionCooldown,
  historyClock,
} from "../scripts/roundState/actionCooldown";

const actor = "Player-1";
const stamp = (time: string) => "11/30/2026 20:10:" + time + "-8";
const start = parseRawTimestamp(stamp("00.000"))!;
const gate =
  stamp("00.000") + "  ARENA_MATCH_START,572,42,Rated Solo Shuffle,0";
const roster = stamp("00.002") + "  COMBATANT_INFO," + actor;
const id = "22842";
const marker = makeAuraEvent(
  LogEvent.SPELL_AURA_APPLIED,
  "382912",
  start + 3000,
  actor,
  actor,
  "DEBUFF",
);
const on = makeAuraEvent(
  LogEvent.SPELL_AURA_APPLIED,
  id,
  start + 3000,
  actor,
  actor,
  "BUFF",
);
const off = makeAuraEvent(
  LogEvent.SPELL_AURA_REMOVED,
  id,
  start + 6000,
  actor,
  actor,
  "BUFF",
);
const heal = (at: number): ReturnType<typeof makeHealEvent> => ({
  ...makeHealEvent(start + at, actor, 100),
  spellId: id,
  destUnitId: actor,
});
const first = heal(3000);
function fixture(changes: Parameters<typeof makeUnit>[1] = {}) {
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Druid_Restoration,
    class: CombatUnitClass.Druid,
    info: {
      talents: [
        { id1: 82220, id2: 103298, count: 1 },
        { id1: 82235, id2: 103313, count: 1 },
      ],
    },
    auraEvents: [marker, on, off],
    healOut: [first, heal(3900)],
    ...changes,
  });
  const rawLines = [gate, roster, stamp("04.000") + "  SPELL_DAMAGE,Player-2"];
  const combat = {
    units: { [actor]: u },
    startTime: start,
    endTime: start + 60000,
    rawLines,
  } as unknown as AtomicArenaCombat;
  const query = buildActionCooldown(combat, u, historyClock(start, rawLines));
  return (at = 7000) => query(id, start + at, undefined, undefined, actor);
}
beforeAll(async () => {
  await ensureAnalysisData();
});
it("keeps the opening charge after a marker-paired autonomous heal only when the whole run is visible", () => {
  const reading = fixture()();
  expect(reading).toMatchObject({
    code: "opening-marker-proc",
    state: "supported",
    refs: expect.arrayContaining(
      [marker, on, first, off].map((e) => "L" + e.logLine.lineIndex),
    ),
  });
  expect(
    fixture({
      spellCastEvents: [
        makeSpellCastEvent(id, start + 7001, actor, "player", actor),
      ],
      healOut: [first, heal(7001)],
    })(),
  ).toEqual(reading);
  for (const at of [4000, 6000, 6100])
    expect(fixture()(at).state).toBe("unknown");
});
it("never erases a real press, unrelated healing, incomplete effect or ambiguous marker", () => {
  for (const changes of [
    {
      spellCastEvents: [
        makeSpellCastEvent(id, start + 3001, actor, "player", actor),
      ],
    },
    { healOut: [] },
    { healOut: [heal(3010)] },
    { healOut: [first, heal(7000)] },
    { healOut: [first, heal(6100)] },
    { healOut: [heal(1000), first] },
    { healOut: [first, { ...heal(3900), destUnitId: "Player-2" }] },
    { auraEvents: [on, off] },
    { auraEvents: [marker, on, on, off] },
    { auraEvents: [{ ...marker, srcUnitId: "Player-2" }, on, off] },
    { auraEvents: [{ ...marker, destUnitId: "Player-2" }, on, off] },
    {
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "382912",
          start + 2899,
          actor,
          actor,
          "DEBUFF",
        ),
        on,
        off,
      ],
    },
    { deathRecords: [{ timestamp: start + 6000 }] },
  ])
    expect(fixture(changes)().code).not.toBe("opening-marker-proc");
});
