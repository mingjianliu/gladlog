/**
 * spellRangeGroundTruth (pipeline T298): an ally buff is measured to the
 * ally its aura landed on, not to the cast row's destination.
 */
import { spellRangeForCaster } from "@gladlog/analysis/src/utils/spellRange";
import { LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  buffLandingsByCaster,
  buffRecipientOf,
  enemyNonPlayerPrescienceRecipient,
  isEnemyRow,
  isRangeScanPlaceholder,
  leavesAllyAura,
  readsNoDestRow,
  RECIPIENT_LEAD_MS,
  RECIPIENT_MS,
  rowNamesNobody,
  scanRangeAtCast,
  spellReachesAllies,
} from "../scripts/spellRangeGroundTruth";

type Players = Parameters<typeof buffLandingsByCaster>[0];

it("uses Tricks of the Trade's advertised range and still flags pet commands and effects (#227)", () => {
  const tricks = spellRangeForCaster(null, "57934")!;
  expect(tricks).toBe(100);
  expect(isRangeScanPlaceholder("57934", tricks)).toBe(false);
  for (const [id, expected] of [["119910", 50000], ["19577", 100]] as const) {
    const model = spellRangeForCaster(null, id)!;
    expect(model).toBe(expected);
    expect(isRangeScanPlaceholder(id, model)).toBe(true);
  }
});
const aura = (
  src: string,
  dest: string,
  spellId: string,
  ms: number,
  auraType = "BUFF",
  event: string = LogEvent.SPELL_AURA_APPLIED,
) => ({
  srcUnitId: src,
  destUnitId: dest,
  spellId,
  auraType,
  logLine: { event, timestamp: ms },
});
const TEAM: Record<string, string> = { E: "0", A: "0", B: "0", X: "1" };
const unit = (id: string, auraEvents: unknown[] = []) => ({
  id,
  info: { teamId: TEAM[id] },
  auraEvents,
});
const landingsOf = (players: unknown[], from = 0, to = 1e9) =>
  buffLandingsByCaster(players as Players, from, to).get("E");
/** the evoker E casts Prescience 409311 at the enemy X; `others` are E's
 * other cast rows (the list is in log order, ties to the earlier row) */
const recipient = (
  players: unknown[],
  castMs: number,
  castsMs: number[] = [castMs],
  spellId = "409311",
  others: { spellId: string; ms: number }[] = [],
) => {
  const casts = [...castsMs.map((ms) => ({ spellId, ms })), ...others].sort(
    (a, b) => a.ms - b.ms,
  );
  const cast = casts.find((c) => c.spellId === spellId && c.ms === castMs)!;
  return buffRecipientOf(landingsOf(players), cast, casts, "E", "X");
};

describe("spellRangeGroundTruth — ally-buff recipient (T298)", () => {
  const onA = [
    unit("E"),
    unit("A", [aura("E", "A", "410089", 1_000)]),
    unit("X", [aura("E", "X", "410089", 1_000, "DEBUFF")]),
  ];

  it("measures Prescience aimed at a known hostile pet only to its unique aura recipient (#227)", () => {
    const pet = "Pet-0-0-0-0-1-1";
    const cast = { spellId: "409311", ms: 1_000 };
    const hostile = { srcUnitFlags: 0x10, destUnitFlags: 0x1048 };
    const read = (
      row = hostile,
      knownPet: string | null = pet,
      players = onA,
      press = cast,
    ) =>
      enemyNonPlayerPrescienceRecipient(
        row,
        knownPet ?? undefined,
        landingsOf(players),
        press,
        [press],
        "E",
      );
    expect(read()).toBe("A");
    // An opposing evoker sees the log owner's friendly summon as an enemy.
    expect(read({ srcUnitFlags: 1352, destUnitFlags: 8465 })).toBe("A");
    expect(read({ ...hostile, destUnitFlags: 0x1010 })).toBeUndefined();
    expect(read({ ...hostile, srcUnitFlags: 0x40 })).toBeUndefined();
    expect(read({ ...hostile, destUnitFlags: 0x1000 })).toBeUndefined();
    expect(
      read({ ...hostile, destUnitFlags: 0x0440 }, "Player-1-1"),
    ).toBeUndefined();
    expect(read({ ...hostile, destUnitFlags: 0x0040 })).toBeUndefined();
    expect(read(hostile, "0000000000000000")).toBeUndefined();
    expect(read(hostile, null)).toBeUndefined();
    expect(read(hostile, pet, [unit("E")])).toBeUndefined();
    expect(
      read(hostile, pet, [unit("E", [aura("E", "E", "410089", 1_000)])]),
    ).toBeUndefined();
    expect(
      read(hostile, pet, [...onA, unit("B", [aura("E", "B", "410089", 1_000)])]),
    ).toBeUndefined();
    expect(read(hostile, pet, onA, { ...cast, spellId: "774" })).toBeUndefined();
  });

  it("measures Prescience to the ally its aura 410089 landed on", () => {
    expect(recipient(onA, 1_000)).toEqual({ kind: "ally", id: "A" });
    // logged up to RECIPIENT_MS after, or RECIPIENT_LEAD_MS ahead of, the row
    expect(recipient(onA, 1_000 - RECIPIENT_MS)).toEqual({
      kind: "ally",
      id: "A",
    });
    expect(recipient(onA, 1_000 + RECIPIENT_LEAD_MS)).toEqual({
      kind: "ally",
      id: "A",
    });
  });

  it("outside the window, or another spell: no recipient", () => {
    expect(recipient(onA, 1_000 - RECIPIENT_MS - 1).kind).toBe("none");
    expect(recipient(onA, 1_000 + RECIPIENT_LEAD_MS + 1).kind).toBe("none");
    expect(recipient(onA, 1_000, [1_000], "853").kind).toBe("none");
  });

  it("a landing belongs to the caster's nearest cast of the spell (review #2)", () => {
    // casts at 1 000 and 1 050: a landing at 1 013 is the first cast's
    const two = [
      unit("E"),
      unit("A", [aura("E", "A", "410089", 1_013)]),
      unit("B", [aura("E", "B", "410089", 1_061)]),
    ];
    expect(recipient(two, 1_050, [1_000, 1_050])).toEqual({
      kind: "ally",
      id: "B",
    });
    expect(recipient(two, 1_000, [1_000, 1_050])).toEqual({
      kind: "ally",
      id: "A",
    });
  });

  it("the row's destination, the caster, several allies", () => {
    // a buff on the destination itself (a mind-controlled player): keep it
    expect(
      recipient(
        [unit("E"), unit("X", [aura("E", "X", "410089", 1_000)])],
        1_000,
      ),
    ).toEqual({ kind: "dest" });
    // on the caster only (review #3): the effect aura, or the cast's own id
    expect(
      recipient([unit("E", [aura("E", "E", "410089", 999)])], 1_000),
    ).toEqual({ kind: "self" });
    expect(
      recipient(
        [unit("E", [aura("E", "E", "36554", 1_000)])],
        1_000,
        [1_000],
        "36554",
      ),
    ).toEqual({ kind: "self" });
    expect(
      recipient(
        [
          unit("E"),
          unit("A", [aura("E", "A", "410089", 1_000)]),
          unit("B", [
            aura(
              "E",
              "B",
              "410089",
              1_100,
              "BUFF",
              LogEvent.SPELL_AURA_REFRESH,
            ),
          ]),
        ],
        1_000,
      ).kind,
    ).toBe("several");
  });

  it("landings outside the round's bounds are not read (review #1)", () => {
    expect(landingsOf(onA, 2_000, 9_000)).toBeUndefined();
    expect(landingsOf(onA, 0, 9_000)?.map((l) => l.destId)).toEqual(["A"]);
  });

  it("a landing another cast id can produce belongs to the nearer cast (review 1b #4)", () => {
    // Verdant Embrace: an enemy-row 360995 at 1 000, then 361195 on A at
    // 1 050; their shared aura 409895 lands on A at 1 061
    const ve = [unit("E"), unit("A", [aura("E", "A", "409895", 1_061)])];
    expect(
      recipient(ve, 1_000, [1_000], "360995", [
        { spellId: "361195", ms: 1_050 },
      ]).kind,
    ).toBe("none");
  });

  it("the row's own reaction flags decide an enemy row (review 1b #3)", () => {
    const FRIENDLY = 0x10;
    const HOSTILE = 0x40;
    // a mind-controlled enemy reads friendly at the cast
    expect(
      isEnemyRow({ srcUnitFlags: FRIENDLY, destUnitFlags: FRIENDLY }, false),
    ).toBe(false);
    expect(
      isEnemyRow({ srcUnitFlags: HOSTILE, destUnitFlags: FRIENDLY }, true),
    ).toBe(true);
    // no reaction on the row: the roster's teams
    expect(isEnemyRow({}, false)).toBe(true);
    expect(isEnemyRow({}, true)).toBe(false);
  });

  it("reaches allies: the spell or its effect aura, by DB2 (review 1b #1)", () => {
    expect(spellReachesAllies("409311")).toBe(true); // Prescience
    expect(spellReachesAllies("406732")).toBe(true); // Spatial Paradox → 406789
    expect(spellReachesAllies("1269383")).toBe(false); // Heroic Strike → own buff
    expect(spellReachesAllies("36554")).toBe(false); // Shadowstep
  });

  it("a row naming nobody is read only for a one-ally press, by DB2 (T302)", () => {
    expect(readsNoDestRow("409311")).toBe(true); // Prescience (21 beside an area dummy)
    expect(readsNoDestRow("406732")).toBe(true); // Spatial Paradox (a 21 dummy)
    expect(readsNoDestRow("33076")).toBe(true); // Prayer of Mending
    expect(readsNoDestRow("121536")).toBe(false); // Angelic Feather (placed, 31)
    expect(readsNoDestRow("64843")).toBe(false); // Divine Hymn (caster rows only)
  });

  it("a row naming nobody is the empty GUID, not a unit without a player (review 85-tk-L7-T302-1 #1)", () => {
    expect(rowNamesNobody("0000000000000000")).toBe(true);
    expect(rowNamesNobody("")).toBe(true);
    expect(rowNamesNobody(undefined)).toBe(true);
    expect(rowNamesNobody("Pet-0-1234-0-5678-416-0100ABCDEF")).toBe(false);
    expect(rowNamesNobody("Creature-0-1234-0-5678-5925-0000ABCDEF")).toBe(
      false,
    );
  });

  it("ownership: equal timestamps and the other cast's window (review 1c #5, #6)", () => {
    const ve = (ms: number) => [
      unit("E"),
      unit("A", [aura("E", "A", "409895", ms)]),
    ];
    // two cast rows at one ms (one list, as the scan builds it): exactly
    // one of them owns the landing
    const rows = [
      { spellId: "360995", ms: 1_000 },
      { spellId: "361195", ms: 1_000 },
    ];
    const kinds = rows.map(
      (row) => buffRecipientOf(landingsOf(ve(1_010)), row, rows, "E", "X").kind,
    );
    expect(kinds).toEqual(["ally", "none"]);
    // two rows of one spell id at one ms (review 1d #4): one owner too
    const same = [
      { spellId: "409311", ms: 1_000 },
      { spellId: "409311", ms: 1_000 },
    ];
    expect(
      same.map(
        (row) => buffRecipientOf(landingsOf(onA), row, same, "E", "X").kind,
      ),
    ).toEqual(["ally", "none"]);
    // a later cast whose window does not hold the landing does not take it
    expect(
      recipient(ve(1_400), 1_000, [1_000], "360995", [
        { spellId: "361195", ms: 1_600 },
      ]).kind,
    ).toBe("ally");
  });

  it("a landing's side comes from its own reaction flags (review 1c #4)", () => {
    // the recipient is on the other roster team but friendly at the landing
    const mc = [
      unit("E"),
      unit("X", []),
      {
        id: "Y",
        info: { teamId: "1" },
        auraEvents: [
          {
            ...aura("E", "Y", "410089", 1_000),
            srcUnitFlags: 0x10,
            destUnitFlags: 0x10,
          },
        ],
      },
    ];
    expect(recipient(mc, 1_000)).toEqual({ kind: "ally", id: "Y" });
  });

  it("leaves an ally-reaching aura: DB2 on the effect aura (review 1d #1, #2)", () => {
    expect(leavesAllyAura("409311")).toBe(true); // Prescience → 410089
    expect(leavesAllyAura("406732")).toBe(true); // Spatial Paradox → 406789
    for (const id of ["370665", "33763", "204361", "48438", "10060", "20473"])
      expect(leavesAllyAura(id)).toBe(false); // Rescue, Lifebloom, Bloodlust,
    // Wild Growth, Power Infusion, Holy Shock
  });
});

describe("Prescience's logged Spatial Paradox range (#227)", () => {
  const round = { startTime: 1_000, endTime: 30_000 };
  const row = (
    event: LogEvent,
    timestamp: number,
    lineIndex: number,
    dest = "E",
    src = "E",
    id = "406732",
  ) => ({
    ...aura(src, dest, id, timestamp, "BUFF", event),
    timestamp,
    logLine: { event, timestamp, lineIndex },
  });
  const rangeAt = (
    rows: unknown[],
    timestamp: number,
    lineIndex: number,
    spellId = "409311",
    spellCastEvents: unknown[] = [],
  ) =>
    scanRangeAtCast(
      { ...unit("E", rows), spec: "1473", spellCastEvents } as never,
      {
        spellId,
        logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp, lineIndex },
      } as never,
      round,
    );

  it("reads application, refresh and removal in cast-row order", () => {
    const applied = row(LogEvent.SPELL_AURA_APPLIED, 2_000, 10);
    const refreshed = row(LogEvent.SPELL_AURA_REFRESH, 10_000, 20);
    const removed = row(LogEvent.SPELL_AURA_REMOVED, 15_000, 30);
    const rows = [applied, refreshed, removed];
    expect(rangeAt(rows, 2_000, 9)).toBe(25);
    expect(rangeAt(rows, 2_000, 11)).toBe(50);
    expect(rangeAt(rows, 14_000, 29)).toBe(50);
    expect(rangeAt(rows, 15_000, 29)).toBe(50);
    expect(rangeAt(rows, 15_000, 31)).toBe(25);
    expect(rangeAt([refreshed], 9_000, 19)).toBe(25);
    expect(rangeAt([refreshed], 10_000, 21)).toBe(50);
    expect(rangeAt([applied], 29_000, 100)).toBe(25);
    expect(rangeAt([applied, refreshed], 32_000, 100)).toBe(25);
  });

  it("requires the caster's own aura in the round and changes only Prescience", () => {
    const applied = row(LogEvent.SPELL_AURA_APPLIED, 2_000, 10);
    expect(
      rangeAt([row(LogEvent.SPELL_AURA_APPLIED, 800, 1)], 3_000, 20),
    ).toBe(25);
    expect(
      rangeAt([row(LogEvent.SPELL_AURA_APPLIED, 2_000, 1, "A")], 3_000, 20),
    ).toBe(25);
    expect(
      rangeAt(
        [row(LogEvent.SPELL_AURA_APPLIED, 2_000, 1, "E", "A", "406789")],
        3_000,
        20,
      ),
    ).toBe(25);
    expect(rangeAt([applied], 3_000, 20, "774")).toBe(
      spellRangeForCaster(null, "774"),
    );
  });

  it("reads Hammer of Justice through the CC reach predicate at the cast row (codex 85-tk-L2-T546-1 #1)", () => {
    // the evoker's 406789 on the paladin E, applied at 2 s, removed at 15 s
    const on = row(LogEvent.SPELL_AURA_APPLIED, 2_000, 10, "E", "A", "406789");
    const off = row(LogEvent.SPELL_AURA_REMOVED, 15_000, 30, "E", "A", "406789");
    expect(rangeAt([on, off], 8_000, 20, "853")).toBe(20);
    expect(rangeAt([on, off], 2_000, 9, "853")).toBe(10);
    expect(rangeAt([on, off], 16_000, 40, "853")).toBe(10);
  });

  it("keeps the Arcane Reach combination at the passive model pending evidence", () => {
    const applied = row(LogEvent.SPELL_AURA_APPLIED, 2_000, 10);
    const arcaneReach = {
      spellId: "454983",
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: 1_500 },
    };
    expect(rangeAt([applied], 3_000, 20, "409311", [arcaneReach])).toBe(30);
  });
});
