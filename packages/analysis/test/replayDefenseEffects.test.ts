import {
  type AtomicArenaCombat,
  CombatResult,
  type IAbsorbEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import { roundState } from "../src/utils/roundState";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

const start = 1_794_000_000_000;
const aura = (
  event: LogEvent,
  ms: number,
  line: number,
  spell = "102342",
  amount?: number,
) => {
  const row = makeAuraEvent(event, spell, start + ms, "p", "p", "BUFF");
  return { ...row, amount, logLine: { ...row.logLine, lineIndex: line } };
};
const apply = LogEvent.SPELL_AURA_APPLIED;
const remove = LogEvent.SPELL_AURA_REMOVED;
const refresh = LogEvent.SPELL_AURA_REFRESH;

function setup(
  rows: ReturnType<typeof aura>[],
  deathAt?: number,
  spell = "102342",
  absorbsIn: IAbsorbEvent[] = [],
) {
  const player = makeUnit("p", { auraEvents: rows, absorbsIn });
  if (deathAt !== undefined)
    player.deathRecords.push({
      timestamp: start + deathAt,
      event: LogEvent.UNIT_DIED,
      parameters: [],
    });
  const opponent = makeUnit("q");
  const combat: AtomicArenaCombat = {
    dataType: "ShuffleRound",
    sequenceNumber: 1,
    playerId: player.id,
    playerTeamId: "0",
    result: CombatResult.Unknown,
    winningTeamId: null,
    durationInSeconds: 26,
    hasAdvancedLogging: true,
    timezone: "UTC",
    wowVersion: "retail",
    startTime: start,
    endTime: start + 26_000,
    rawLines: [],
    units: { p: player, q: opponent },
    startInfo: {
      bracket: "Rated Solo Shuffle",
      zoneId: "unknown",
      isRanked: true,
    },
  };
  const replay = roundState(combat, [player], [opponent]);
  return (seconds: number, mode: "review" | "live" = "review") =>
    replay
      .at(seconds, mode)
      .unit(player.id)
      .effects.find((row) => row.id === spell);
}

it("uses the same-caster defensive removal only for retrospective duration", () => {
  const effects = setup([aura(apply, 1000, 4), aura(remove, 19_000, 5)]);
  expect(effects(1, "live")?.line).toBe(4);
  expect(effects(18.999, "live")).toBeUndefined();
  expect(effects(18.999)?.line).toBe(4);
  expect(effects(19)).toBeUndefined();
});

it("does not import an unpaired removal across a refresh, duplicate or same-ms reopen", () => {
  const open = aura(apply, 1000, 1);
  const close = aura(remove, 19_000, 4);
  expect(setup([open, aura(refresh, 1200, 2), close])(18.999)).toBeUndefined();
  expect(setup([open, aura(apply, 1200, 2), close])(18.999)).toBeUndefined();
  const effects = setup([
    open,
    close,
    aura(apply, 19_000, 5),
    aura(remove, 25_000, 6),
  ]);
  expect(effects(18.999)).toBeUndefined();
  expect(effects(19)?.line).toBe(5);
});

it("does not extend a defense past a re-listing or across death", () => {
  const restated = [
    aura(apply, 1000, 1),
    ...Array.from({ length: 5 }, (_, index) =>
      aura(apply, 1000, 2 + index, String(10000 + index)),
    ),
    aura(remove, 19_000, 8),
  ];
  expect(setup(restated)(1)?.line).toBe(1);
  expect(setup(restated)(18.999)).toBeUndefined();
  const unpaired = setup(
    [aura(apply, 1000, 1), aura(remove, 19_000, 8)],
    18_000,
  );
  expect(unpaired(17)).toBeUndefined();
});

it("shows positive retained stacks only at their observed time", () => {
  const bulwark = "1271383";
  const stackRow = aura(
    "SPELL_AURA_REMOVED_DOSE" as LogEvent,
    18_000,
    2,
    bulwark,
  );
  const positive = { ...stackRow, amount: 2 };
  const effects = setup([positive], undefined, bulwark);
  expect(effects(17.999)).toBeUndefined();
  expect(effects(18, "live")?.line).toBe(2);
  expect(effects(18)?.line).toBe(2);
  expect(effects(18.001)).toBeUndefined();
  expect(
    setup([{ ...stackRow, amount: 0 }], undefined, bulwark)(18),
  ).toBeUndefined();
  expect(
    setup([positive, aura(remove, 18_000, 3, bulwark)], undefined, bulwark)(18),
  ).toBeUndefined();
});

it("renders the holder's positive absorption before death only at its witnessed time", () => {
  const spell = "366155";
  const ms = start + 18_999;
  const hit: IAbsorbEvent = {
    timestamp: ms,
    spellId: spell,
    spellName: "Reversion",
    srcUnitId: "p",
    srcUnitName: "Holder",
    srcUnitFlags: 0,
    destUnitId: "p",
    destUnitName: "Holder",
    destUnitFlags: 0,
    absorbedAmount: 1137,
    logLine: {
      event: LogEvent.SPELL_ABSORBED,
      timestamp: ms,
      lineIndex: 4,
      parameters: [],
    },
  };
  const close = aura(remove, 19_000, 5, spell);
  const effects = setup([close], 19_000, spell, [hit]);
  expect(effects(18.998)).toBeUndefined();
  expect(effects(18.999)).toMatchObject({ source: "p", line: 4, from: ms });
  expect(effects(18.999, "live")?.line).toBe(4);
  expect(effects(19)).toBeUndefined();
  const laterClose = setup([aura(remove, 18_999, 5, spell)], undefined, spell, [
    hit,
  ]);
  expect(laterClose(18.999)).toBeUndefined();
  const earlierClose = setup(
    [aura(remove, 18_999, 3, spell)],
    undefined,
    spell,
    [hit],
  );
  expect(earlierClose(18.999)?.line).toBe(4);
  const invalid = setup([], undefined, spell, [
    { ...hit, absorbedAmount: 0 },
    { ...hit, destUnitId: "q" },
  ]);
  expect(invalid(18.999)).toBeUndefined();
});

it("does not use a sixth later aura to hide a live effect before the batch is visible", () => {
  const rows = [
    aura(apply, 1008, 1, "1261393"),
    aura(apply, 1008, 2, "1261395"),
    aura(apply, 1009, 3, "1252613"),
    aura(apply, 1009, 4, "410355"),
    aura(apply, 1009, 5, "433874"),
  ];
  const prefix = setup(rows, undefined, "410355");
  const complete = setup(
    [...rows, aura(apply, 1011, 6, "1266165")],
    undefined,
    "410355",
  );
  expect(prefix(1.01, "live")).toMatchObject({ line: 4 });
  expect(complete(1.01, "live")).toEqual(prefix(1.01, "live"));
  expect(complete(1.011, "live")).toBeUndefined();
  expect(complete(1.01, "review")).toBeUndefined();
  expect(complete(1.009, "live")).toMatchObject({ line: 4 });
});
