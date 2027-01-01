/**
 * GH #148 item 4: two kicks on one player that round to the same second
 * shared one kick-eaten id (605 capture: 2 prompts). The earlier keeps the
 * id it always had, the later gets `#2`; ids that never collided are
 * unchanged.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeAll, describe, expect, it } from "vitest";

import {
  kickEatenEvents,
  suffixCollidingIds,
} from "../src/analysis/candidateFindings";
import { ensureAnalysisData } from "../src/data/ensure";

beforeAll(async () => {
  await ensureAnalysisData();
});

const kick = (atSeconds: number, sourceName: string, spell: string) => ({
  atSeconds,
  lockoutDurationSeconds: 3,
  kickSpellName: "Counter Shot",
  interruptedSpellName: spell,
  sourceName,
  postKick: "idle" as const,
  firstActionDelayS: null,
  switchSpellName: null,
  switchDelayS: null,
  switchWasHardCast: null,
  nearestKickerDistYd: null,
  kickersInRange: null,
  kickDepthPct: null,
  ccInWindowS: null,
});
const owner = { id: "o", name: "Owner" };

describe("kick-eaten ids (GH #148 item 4)", () => {
  it("two kicks rounding to one second get distinct ids, the earlier unchanged", () => {
    // the later kick first in the input: the suffix follows the clock
    const out = kickEatenEvents(
      [
        kick(51.1, "Rogue", "Fireball"),
        kick(50.8, "Hunter", "Polymorph"),
      ] as any[],
      owner,
    );
    const idOf = (src: string) => out.find((e) => e.unitNames[1] === src)!.id;
    expect(idOf("Hunter")).toBe("kick-eaten:o:51");
    expect(idOf("Rogue")).toBe("kick-eaten:o:51#2");
  });

  it("leaves ids that never collided byte-for-byte as they were", () => {
    const out = kickEatenEvents(
      [
        kick(40.2, "Rogue", "Fireball"),
        kick(50.8, "Hunter", "Polymorph"),
      ] as any[],
      owner,
    );
    expect(out.map((e) => e.id).sort()).toEqual([
      "kick-eaten:o:40",
      "kick-eaten:o:51",
    ]);
  });

  it("a collision is numbered before the cap: whether the refused presses can be read never moves an id to another kick (review 2026-12-31)", () => {
    const side = (over: object = {}) => ({ burstAgainst: [], ...over });
    const burst = side({ burstAgainst: ["Avatar"] });
    const crisis = side({ low: { unit: "Mate", pct: 20, atSec: 52 } });
    const acted = { postKick: "acted", firstActionDelayS: 1 };
    const kicks = [
      { ...kick(10, "A", "Fireball"), ...acted },
      { ...kick(25, "B", "Fireball"), ...acted },
      kick(50.8, "Idle", "Fireball"),
      { ...kick(51.1, "Crisis", "Fireball"), ...acted },
    ] as any[];
    const idsBySource = (recorder: string) =>
      Object.fromEntries(
        kickEatenEvents(
          kicks,
          owner,
          {
            rawStreams: {
              available: true,
              manaSamples: [],
              castFailed: [
                {
                  tSeconds: 1,
                  rawLineNumber: 1,
                  unitGuid: recorder,
                  spellId: 133,
                  spellName: "Fireball",
                  reason: "Not yet recovered",
                },
              ],
            } as any,
            ownerCasts: [],
          },
          undefined,
          (k) =>
            ({
              ours: k.sourceName === "Crisis" ? crisis : burst,
              theirs: side(),
              burstReady: [],
            }) as any,
        ).map((e) => [e.unitNames[1], e.id]),
      );
    expect(idsBySource("o")).toEqual({
      Idle: "kick-eaten:o:51",
      Crisis: "kick-eaten:o:51#2",
      A: "kick-eaten:o:10",
    });
    // read from someone else's log the idle kick loses its slot, not its id
    expect(idsBySource("x")).toEqual({
      Crisis: "kick-eaten:o:51#2",
      A: "kick-eaten:o:10",
      B: "kick-eaten:o:25",
    });
  });

  it("numbers a third collision #3, in time order", () => {
    const rows = [
      { id: "x:1", t: 1.3 },
      { id: "x:1", t: 0.6 },
      { id: "x:1", t: 1.1 },
      { id: "y:1", t: 1.0 },
    ];
    expect(suffixCollidingIds(rows).map((r) => r.id)).toEqual([
      "x:1#3",
      "x:1",
      "x:1#2",
      "y:1",
    ]);
  });
});
