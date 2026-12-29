import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { reconcile } from "../scripts/reconcile";
import type { IContext } from "../scripts/verify/rounds";

beforeAll(async () => {
  await ensureAnalysisData();
}, 60000);
const start = 1000000;
const { SPELL_AURA_APPLIED: on, SPELL_AURA_REMOVED: off } = LogEvent;
function scan(
  lines: string[],
  actor: ReturnType<typeof makeUnit>,
  ally: ReturnType<typeof makeUnit>,
) {
  const players = [actor, ally];
  const legacy = {
    startTime: start,
    endTime: start + 90000,
    units: { a: actor, b: ally },
  };
  return reconcile({
    legacy,
    logged: legacy,
    players,
    units: players,
    start,
    end: legacy.endTime,
    roundEndAt: legacy.endTime,
    owner: actor,
    byName: new Map(players.map((x) => [x.name, x])),
    unitOfPid: (id: string) => players[Number(id) - 1],
    lines,
    text: lines.join("\n"),
  } as unknown as IContext).hits;
}
it("同一效果在队友身上先出现才质疑不可见按键，移除后不跨段", () => {
  const line =
    "0:03  [PRESS]   1(BDruid) (Balance Druid): Stampeding Roar (120s cd) [pressed while unseen]";
  const a = makeUnit("a", {
    auraEvents: [makeAuraEvent(on, "77764", start + 3600, "a", "a", "BUFF")],
  });
  const first = makeAuraEvent(on, "77764", start + 311, "a", "b", "BUFF");
  expect(
    scan([line, line], a, makeUnit("b", { auraEvents: [first] })),
  ).toMatchObject([{ rule: "unseen" }]);
  expect(
    scan(
      [line],
      a,
      makeUnit("b", {
        auraEvents: [
          first,
          makeAuraEvent(off, "77764", start + 2800, "a", "b", "BUFF"),
        ],
      }),
    ),
  ).toEqual([]);
});
it("定身期间只反驳超过剩余秒数的不可达声明", () => {
  const a = makeUnit("a", {
    auraEvents: [
      makeAuraEvent(on, "339", start + 2000, "b", "a"),
      makeAuraEvent(off, "339", start + 6000, "b", "a"),
    ],
    spellCastEvents: [makeSpellCastEvent("85948", start + 3200, "b", "B", "a")],
  });
  const b = makeUnit("b", { name: "B", reaction: CombatUnitReaction.Hostile });
  const line =
    "0:02  [ROOT]   Entangling Roots (from 2(BDruid)) rooted friendly 1(UDKnight) (melee) for 4.0s — nearest enemy beyond 12yd in 4 sampled seconds — could not attack";
  expect(scan([line], a, b)).toMatchObject([{ rule: "root" }]);
  expect(scan([line.replace("in 4 sampled", "in 3 sampled")], a, b)).toEqual([]);
  // a prompt rendered before 2026-12-27 words the count `for Ns`: still read
  const historical = line.replace("in 4 sampled seconds", "for 4s");
  expect(scan([historical], a, b)).toMatchObject([{ rule: "root" }]);
  expect(scan([historical.replace("for 4s —", "for 3s —")], a, b)).toEqual([]);
});
it("区分队友所按护盾与脱离该次按键的同名护盾", () => {
  const a = makeUnit("a", {
    spellCastEvents: [makeSpellCastEvent("17", start + 1000, "b", "B", "a")],
  });
  const b = makeUnit("b", {
    name: "B",
    auraEvents: [makeAuraEvent(on, "17", start + 1000, "a", "b", "BUFF")],
  });
  b.absorbsIn = [
    {
      srcUnitId: "a",
      destUnitId: "b",
      spellId: "17",
      absorbedAmount: 500,
      logLine: {
        timestamp: start + 3600,
        event: LogEvent.SPELL_ABSORBED,
        parameters: [],
      },
    },
  ] as unknown as typeof b.absorbsIn;
  const line =
    "  [KILL WINDOW] 0:01–0:08 on Warrior (B): team burst 50k (defenseless 0:01–0:08)";
  expect(scan([line], a, b)).toMatchObject([
    { rule: "shield", corroborated: true },
  ]);
  const fresh = makeUnit("b", {
    name: "B",
    absorbsIn: b.absorbsIn,
    auraEvents: [
      ...b.auraEvents,
      makeAuraEvent(off, "17", start + 2000, "a", "b", "BUFF"),
      makeAuraEvent(on, "17", start + 3200, "a", "b", "BUFF"),
    ],
  });
  expect(scan([line], a, fresh)).toMatchObject([
    { rule: "shield", corroborated: false },
  ]);
});
it("固定冷却低于间隔不报，双充能不按固定间隔判错", () => {
  const a = makeUnit("a", {
    class: CombatUnitClass.Shaman,
    spec: CombatUnitSpec.Shaman_Restoration,
    info: { talents: [{ id1: 103584, id2: 127857, count: 1 }], pvpTalents: [] },
    spellCastEvents: [1000, 44000].map((ms) =>
      makeSpellCastEvent("79206", start + ms, "", "Target", "a"),
    ),
  } as unknown as Parameters<typeof makeUnit>[1]);
  const lines = [
    '  <unit id="1" name="A">',
    "    <cooldowns>Spiritwalker's Grace [45s]</cooldowns>",
  ];
  const b = makeUnit("b");
  expect(scan(lines, a, b)).toMatchObject([{ rule: "fixed" }]);
  for (const label of ["45s, 2 Charges", "42s"])
    expect(
      scan(
        lines.map((l) => l.replace("45s", label)),
        a,
        b,
      ),
    ).toEqual([]);
});

it("同一按键的载体在可见性批次重列，保留人工复核，移除后不延续", () => {
  const a = makeUnit("a", {
    spellCastEvents: [
      makeSpellCastEvent("432459", start + 1000, "b", "B", "a"),
    ],
  });
  const make = (event: LogEvent, id: string, s: number) =>
    makeAuraEvent(event, id, start + 1000 * s, "a", "b", "BUFF");
  const batch = ["432496", "17", "139", "774", "48438", "53563", "194384"].map(
    (id) => make(on, id, 6),
  );
  const line =
    "  [KILL WINDOW] 0:05–0:10 on Warrior (B): team burst 50k (defenseless 0:05–0:10)";
  for (const cut of [false, true]) {
    const b = makeUnit("b", {
      name: "B",
      auraEvents: [
        make(on, "432496", 2.3),
        ...(cut ? [make(off, "432496", 4)] : []),
        ...batch,
        make(on, "432607", 7),
      ],
      absorbsIn: [
        {
          srcUnitId: "a",
          destUnitId: "b",
          spellId: "432607",
          absorbedAmount: 500,
          logLine: { event: LogEvent.SPELL_ABSORBED, timestamp: start + 7200 },
        },
      ],
    });
    expect(scan([line], a, b)).toMatchObject([
      { rule: "shield", relisted: !cut },
    ]);
  }
});
