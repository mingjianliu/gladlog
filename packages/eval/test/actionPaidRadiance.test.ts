import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildIdentityProbe } from "../scripts/roundState/actionIdentity";

const actor = "Player-1",
  ally = "Player-2",
  id = "194509";
const stamp = "11/30/2026 20:10:00.000-8",
  start = parseRawTimestamp(stamp)!;
function cast(ms: number, spell = id, cost = 13500, target = ally) {
  return {
    ...makeSpellCastEvent(spell, start + ms, target, "ally", actor),
    powerCosts: [{ type: 0, cost }],
  } as ISpellEvent;
}
type Opts = {
  single?: boolean;
  choice?: number;
  side?: string;
  roster?: boolean;
  since?: number;
  ms?: number;
  last?: number;
};
function read(
  rows: ISpellEvent[],
  {
    single = false,
    choice,
    side = "0",
    roster = true,
    since = 0,
    ms = 18000,
    last = 12000,
  }: Opts = {},
) {
  const talents = [
    { id1: 82593, id2: 103722, count: 1 },
    ...(!single ? [{ id1: 82592, id2: 103721, count: 1 }] : []),
    ...(choice != null ? [{ id1: 82591, id2: choice, count: 1 }] : []),
  ];
  const u = makeUnit(actor, {
    class: CombatUnitClass.Priest,
    spec: CombatUnitSpec.Priest_Discipline,
    info: { teamId: "0", talents, pvpTalents: [] },
    spellCastEvents: rows,
  });
  const target = makeUnit(ally, { info: { teamId: side } });
  const rawLines = [
    stamp + "  ARENA_MATCH_START,572,42,3v3,0",
    ...(roster ? [stamp + "  COMBATANT_INFO," + actor + ",0,0"] : []),
    stamp + "  COMBATANT_INFO," + ally + "," + side + ",0",
  ];
  const combat = {
    units: { [actor]: u, [ally]: target },
    startTime: start,
    endTime: start + 70000,
    rawLines,
  } as unknown as AtomicArenaCombat;
  const previous = rows.find((r) => r.timestamp === start + last);
  return buildIdentityProbe(combat, u)(
    id,
    start + ms,
    previous,
    "early-return-unverified",
    start + since,
    {
      state: "on-cooldown-modeled",
      pressMs: start + last,
      readyMs: start + last + 18000,
    },
  );
}
beforeAll(async () => {
  await ensureAnalysisData();
});
it("keeps a full safety margin for the actual talent price and stock", () => {
  const seq = [cast(3000), cast(12000)];
  expect(read(seq)).toMatchObject({
    state: "restricted",
    code: "radiance-paid-queue",
    refs: expect.arrayContaining([
      "roster-relative-line:2",
      "capacity:2",
      "empirical-clock:17000ms",
    ]),
  });
  expect(read(seq, { choice: 103719 })?.code).toBe("radiance-paid-queue");
  expect(read(seq, { choice: 103720 })?.code).not.toBe("radiance-paid-queue");
  expect(read(seq, { choice: 0 })?.code).not.toBe("radiance-paid-queue");
  expect(read(seq, { ms: 19500 })).toBeUndefined();
  expect(read([cast(12000)], { single: true })?.code).toBe(
    "radiance-paid-queue",
  );
  expect(read([cast(12000)])?.code).toBe("radiance-spare-charge");
});
it("rejects an incomplete opening, a gap, an ambiguous payor and an impossible earlier queue", () => {
  const seq = [cast(3000), cast(12000)];
  for (const opts of [
    { roster: false },
    { since: 1 },
    { side: "1" },
    { side: "?" },
  ])
    expect(read(seq, opts)?.code).not.toBe("radiance-paid-queue");
  for (const first of [
    cast(3000, id, 0),
    cast(3000, id, 13500, "0000000000000000"),
    cast(3000, "1253593"),
    cast(3000, "472433"),
  ])
    expect(read([first, cast(12000)])?.code).not.toBe("radiance-paid-queue");
  const interrupted = cast(3000);
  interrupted.logLine.event = LogEvent.SPELL_INTERRUPT;
  expect(read([interrupted, cast(12000)])?.code).not.toBe(
    "radiance-paid-queue",
  );
  const failed = cast(3000);
  failed.logLine.event = LogEvent.SPELL_CAST_FAILED;
  expect(read([failed, cast(12000)])?.code).not.toBe("radiance-paid-queue");
  expect(read([cast(3000), cast(8000), cast(12000)])?.code).not.toBe(
    "radiance-paid-queue",
  );
  expect(read([cast(900), cast(12000)], { ms: 16000 })?.code).not.toBe(
    "radiance-paid-queue",
  );
});
it("uses only confirmed Evangelism companions and the strict prefix", () => {
  const seq = [
    cast(3000),
    cast(7200, id, 0),
    cast(7200, "472433", 0),
    cast(12000),
  ];
  expect(read(seq)?.refs).toContain(
    "free-pair:" + seq[1].logLine.lineIndex + "/" + seq[2].logLine.lineIndex,
  );
  expect(read(seq)?.code).toBe("radiance-paid-queue");
  expect(read([...seq, cast(18001, "472433")])).toEqual(read(seq));
  expect(
    read([cast(3000), cast(12000, id, 0), cast(12001, "472433")])?.code,
  ).not.toBe("radiance-paid-queue");
});
