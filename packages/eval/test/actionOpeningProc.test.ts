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
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildOpeningProbe } from "../scripts/roundState/actionOpening";

const actor = "Player-1",
  id = "114052";
const stamp = (time: number) =>
  "11/30/2026 20:10:" + String(time).padStart(2, "0") + ".000-8";
const start = parseRawTimestamp(stamp(0))!;
const rawLines = [
  stamp(0) + "  ARENA_MATCH_START,572,42,3v3,0",
  stamp(0) + "  COMBATANT_INFO," + actor + ",0,0",
  ...[4, 8, 12, 16, 20, 24, 28].map(
    (t) => stamp(t) + "  SPELL_DAMAGE,Player-2",
  ),
];
const up = (ms: number) =>
  makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED,
    id,
    start + ms,
    actor,
    actor,
    "BUFF",
  );
const down = (ms: number) =>
  makeAuraEvent(
    LogEvent.SPELL_AURA_REMOVED,
    id,
    start + ms,
    actor,
    actor,
    "BUFF",
  );
const cast = (ms: number, spell = "61295") =>
  makeSpellCastEvent(spell, start + ms, actor, "player", actor);
function probe(
  auras: ReturnType<typeof up>[],
  spells = [cast(3000)],
  { proc = true, death = 0 } = {},
) {
  const u = makeUnit(actor, {
    class: CombatUnitClass.Shaman,
    spec: CombatUnitSpec.Shaman_Restoration,
    info: {
      talents: [
        { id1: 81032, id2: 101912, count: 1 },
        ...(proc ? [{ id1: 81051, id2: 101937, count: 1 }] : []),
      ],
      pvpTalents: [],
    },
    spellCastEvents: spells,
    auraEvents: auras,
    deathRecords: death ? [{ timestamp: start + death }] : [],
  });
  const combat = {
    units: { [actor]: u },
    rawLines,
    startTime: start,
    endTime: start + 45000,
  } as unknown as AtomicArenaCombat;
  const read = buildOpeningProbe(combat, u);
  return (time = 10000) => read(id, start + time, actor, false, 180000);
}
beforeAll(async () => {
  await ensureAnalysisData();
});
it("accepts only completed, paired talent procs, never a later end or future button", () => {
  const a = up(3001),
    b = down(9001),
    trigger = cast(3000);
  const reading = probe([a, b], [trigger]);
  expect(reading()).toMatchObject({
    state: "supported",
    refs: expect.arrayContaining(
      [trigger, a, b].map((e) => "L" + e.logLine.lineIndex),
    ),
  });
  expect(reading(8980)).toBeUndefined();
  expect(reading(9100)).toBeUndefined();
  expect(probe([a, b, up(12000)], [trigger, cast(12000, id)])()).toEqual(
    reading(),
  );
  expect(
    probe([a, b, up(12000), down(18000)], [trigger, cast(12000)])(19000)?.state,
  ).toBe("supported");
});
it("keeps real, incomplete, untalented, interrupted and unpaired activations out", () => {
  const run = [up(3000), down(9000)];
  for (const q of [
    probe(run, []),
    probe(run, [cast(3000, id)]),
    probe(run, [cast(3000)], { proc: false }),
    probe(run, [cast(3000)], { death: 9150 }),
    probe([up(3000)]),
    probe([down(9000)]),
    probe([up(3000), down(18000)]),
    probe([up(3000), down(7000)]),
    probe([...run, up(12000)]),
  ])
    expect(q(20000)).toBeUndefined();
});
