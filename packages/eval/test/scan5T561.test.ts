/* eslint-disable @typescript-eslint/no-explicit-any -- fake round context, the check reads it untyped */
/**
 * scan5/t561 `kickEatenRefusalWentOut` (T561): a kick-eaten row's not-ready
 * list must not hold a refusal of a press that had gone out, under either
 * of its ids, after the kick (T561-1 check: the fix's whole effect was 11
 * kick-eaten rows, which the gate did not read; 605 b692663d r6, Time Stop
 * refused as 378441 89 ms after it went out as 383332).
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t561";

const START = 1_000_000;
const KICK_T = 24.3;

function scan(listed: boolean): string[] {
  const kinds: string[] = [];
  const owner = {
    id: "evoker",
    spellCastEvents: [
      {
        spellId: "383332",
        spellName: "Time Stop",
        timestamp: START + 28_706,
        logLine: {
          event: LogEvent.SPELL_CAST_SUCCESS,
          timestamp: START + 28_706,
        },
      },
    ],
  };
  const tail = listed
    ? "; outside the locked school 1x not ready yet — its own cooldown or the GCD (Time Stop +4.5s)"
    : "";
  run({
    owner,
    start: START,
    menu: `  - id=kick-eaten:evoker:24 type=kick-eaten t=${KICK_T}s units=a/b facts={t=${KICK_T}, postKick=acted on another school 1.8s later (Azure Strike; not a hard cast)${tail}, castStartT=23}`,
    rawStreams: () => ({
      available: true,
      castFailed: [
        {
          tSeconds: 28.795,
          unitGuid: "evoker",
          spellId: 378441,
          spellName: "Time Stop",
          reason: "Not yet recovered",
        },
      ],
    }),
    bump: () => {},
    violate: (c: string, kind: string) => kinds.push(`${c}/${kind}`),
  } as any);
  return kinds;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 kickEatenRefusalWentOut (T561)", () => {
  it("a refusal listed after its press went out under its other id", () => {
    expect(scan(true)).toEqual(["kickEatenRefusalWentOut/went out"]);
  });
  it("not listed: clean", () => {
    expect(scan(false)).toEqual([]);
  });
});
