// Exercise the same historical event sequences through the analysis reader,
// the recorder's cancel ledger and both replay modes. Each has its own oracle:
// e.g. a stop bounded only by the next start is countable but has no exact
// review interval, and a future success can never supply a live end time.
import {
  type AtomicArenaCombat,
  CombatResult,
  CombatUnitReaction,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { castBarOutcomesOf } from "../src/utils/castBarOutcomes";
import { ownerCastCancels } from "../src/utils/castCancels";
import type { CastFailedEvent } from "../src/utils/rawStreams";
import { makeReplayControl } from "../src/utils/replayControl";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

const startMs = 1_800_000_000_000;
const glare = "410126";
const polymorph = "118";
const cast = (id: string, ms: number) =>
  makeSpellCastEvent(id, startMs + ms, "e", "Enemy", "p", "Me");
type Row = ReturnType<typeof cast>;

function read(
  starts: Row[],
  successes: Row[],
  failures: CastFailedEvent[] = [],
  kickAt?: number,
) {
  const owner = makeUnit("p", {
    reaction: CombatUnitReaction.Friendly,
    info: {},
    castStartEvents: starts.map((row) => ({
      ...row,
      logLine: { ...row.logLine, event: LogEvent.SPELL_CAST_START },
    })),
    spellCastEvents: successes,
  });
  const enemy = makeUnit("e", {
    reaction: CombatUnitReaction.Hostile,
    info: {},
    spellCastEvents:
      kickAt === undefined
        ? []
        : [
            makeSpellCastEvent(
              "183752",
              startMs + kickAt,
              "p",
              "Me",
              "e",
              "Enemy",
            ),
          ],
  });
  const combat: AtomicArenaCombat = {
    dataType: "ArenaMatch",
    startInfo: { bracket: "2v2", zoneId: "1", isRanked: true },
    playerId: owner.id,
    playerTeamId: null,
    result: CombatResult.Win,
    winningTeamId: null,
    hasAdvancedLogging: true,
    timezone: "UTC",
    wowVersion: "retail",
    startTime: startMs,
    endTime: startMs + 60_000,
    durationInSeconds: 60,
    units: { p: owner, e: enemy },
    rawLines: [],
  };
  // An unrelated failed press establishes the owner as the log recorder.
  const failed = [
    {
      tSeconds: 5,
      unitGuid: "p",
      spellId: 20271,
      spellName: "Judgment",
      reason: "Not yet recovered",
    },
    ...failures,
  ];
  const replay = makeReplayControl(combat, owner, [enemy], failed);
  return {
    bars: castBarOutcomesOf({ unit: owner, startMs, failed }),
    ledger: ownerCastCancels({
      owner,
      enemies: [enemy],
      friends: [owner],
      combat,
      rawStreams: { available: true, manaSamples: [], castFailed: failed },
    })!,
    live: (ms: number) => replay(startMs + ms, "live").castEvidence,
    review: (ms: number) => replay(startMs + ms, "review").castEvidence,
  };
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("historical cast ownership across analysis, cancel ledger and replay", () => {
  it("T47 keeps an unlogged Searing Glare stop and its baited kick without inventing an exact end", () => {
    // 1d26a991. The third bar proves that the spell completes as itself.
    const r = read(
      [28_020, 29_140, 35_170].map((ms) => cast(glare, ms)),
      [cast(glare, 36_350)],
      [],
      28_770,
    );
    expect(r.bars[0].end).toMatchObject({
      kind: "none",
      superseded: { atS: 29.14 },
    });
    expect(r.ledger.cancels).toMatchObject([
      { startS: 28.02, cancelS: 29.14, unlogged: true, progressPct: null },
    ]);
    expect(r.ledger.baitedKicks.map((k) => k.atSeconds)).toEqual([28.77]);
    expect(r.review(28_770)).toBeNull();
    expect(r.live(29_140)).toMatchObject({ from: startMs + 29_140, to: null });
    expect(r.review(36_349)).toMatchObject({ to: startMs + 36_350 });
    expect(r.review(36_350)).toBeNull();
  });

  it("one success inside a same-spell queue overlap yields neither a second completion nor a baited kick", () => {
    const starts = [cast(glare, 28_020), cast(glare, 29_140)];
    const r = read(starts, [cast(glare, 29_240)], [], 28_770);
    expect(r.bars.map((b) => b.end)).toEqual([
      { kind: "none", contestedCompletion: true },
      { kind: "completed", atS: 29.24 },
    ]);
    expect(r.ledger.cancels).toEqual([]);
    expect(r.ledger.baitedKicks).toEqual([]);
    expect(r.review(28_770)).toBeNull();
    expect(r.review(29_150)).toMatchObject({
      from: startMs + 29_140,
      to: startMs + 29_240,
    });
    expect(r.live(29_150)).toEqual(read(starts, []).live(29_150));
    expect(r.live(29_240)).toBeNull();
  });

  it("an already observed queued Aimed Shot does not cancel Wailing Arrow", () => {
    const starts = [cast("19434", 14_304), cast("392060", 15_630)];
    const queued = cast("19434", 15_631);
    const prefix = read(starts, [queued]);
    const extended = read(starts, [queued, cast("392060", 16_330)]);
    expect(prefix.bars[0].end).toEqual({
      kind: "completed",
      atS: 15.631,
      queued: true,
    });
    expect(prefix.live(15_731)).toMatchObject({
      id: "392060",
      from: startMs + 15_630,
      to: null,
    });
    expect(extended.live(15_731)).toEqual(prefix.live(15_731));
    expect(extended.live(16_330)).toBeNull();
    expect(prefix.review(15_731)).toBeNull();
  });

  it("a new Flash of Light press still ends Searing Glare inside the queue window", () => {
    // The older Flash of Light already completed at 3.184 s. Spell id and
    // temporal proximity alone must not make the next success its own.
    const starts = [cast("19750", 1795), cast(glare, 33_543)];
    const r = read(starts, [cast("19750", 3184), cast("19750", 33_938)]);
    expect(r.bars[0].end).toEqual({ kind: "completed", atS: 3.184 });
    expect(r.live(33_937)?.id).toBe(glare);
    expect(r.live(33_938)).toBeNull();
  });

  it("does not exempt a success after an interrupted bar, a duplicate or a late press", () => {
    const starts = [cast("116", 10_000), cast(polymorph, 11_300)];
    const success = cast("116", 11_400);
    const interrupted = read(
      starts,
      [success],
      [
        {
          tSeconds: 11,
          unitGuid: "p",
          spellId: 116,
          spellName: "Frostbolt",
          reason: "Interrupted",
        },
      ],
    );
    expect(interrupted.bars[0].end.kind).toBe("stopped");
    expect(interrupted.live(11_400)).toBeNull();
    expect(
      read(starts, [success, cast("116", 11_400)]).live(11_400),
    ).toBeNull();
    expect(read(starts, [cast("116", 11_701)]).live(11_701)).toBeNull();
    const secondPress = read(starts, [success, cast("116", 11_500)]);
    expect(secondPress.live(11_500)).toBeNull();
    expect(secondPress.live(11_400)?.id).toBe(polymorph);
  });

  it("D5 retains a new bar after a same-ms success logged before its start", () => {
    const first = cast(polymorph, 10_000);
    const finish = cast(polymorph, 11_300);
    const second = cast(polymorph, 11_300);
    const r = read([first, second], [finish, cast(polymorph, 12_650)]);
    expect(r.bars.map((b) => b.end)).toEqual([
      { kind: "completed", atS: 11.3 },
      { kind: "completed", atS: 12.65 },
    ]);
    expect(r.ledger.cancels).toEqual([]);
    expect(r.review(11_299)?.endLine).toBe(finish.logLine.lineIndex);
    expect(r.review(11_300)).toMatchObject({
      line: second.logLine.lineIndex,
      to: startMs + 12_650,
    });
    expect(r.live(11_300)).toMatchObject({
      line: second.logLine.lineIndex,
      to: null,
    });
  });

  it("T148 / T373 Counterspell ends the bar before a later line-of-sight refusal", () => {
    // 2c47e3d5, translated to a 20 s start as in t373BarRefusalBound.
    const r = read(
      [0, 10_000, 20_000, 23_090].map((ms) => cast(polymorph, ms)),
      [cast(polymorph, 1370), cast(polymorph, 11_390), cast("2139", 20_700)],
      [
        {
          tSeconds: 22,
          unitGuid: "p",
          spellId: 118,
          spellName: "Polymorph",
          reason: "Target not in line of sight",
        },
      ],
    );
    expect(r.bars[2]).toMatchObject({
      end: { kind: "none", superseded: { atS: 20.7 } },
      laterPress: { afterPressS: 20.7, readAsRefusal: true },
    });
    expect(r.ledger.cancels).toMatchObject([
      { startS: 20, cancelS: 20.7, unlogged: true },
    ]);
    expect(r.live(20_699)).toMatchObject({ id: polymorph, to: null });
    expect(r.live(20_700)).toBeNull();
    expect(r.review(21_000)).toBeNull();
  });
});
