/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T671 (claude review T583-1): a dispel Stasis stores is named on
 * the [STASIS] lines — one a dose took (605 699295c9 r0: Naturalize at
 * 00:17:41.715, its dose at .734, then Dream Breath and Echo; the held line
 * named only `Dream Breath, Echo`). A dispel cast with no dose beside it
 * was not stored and stays unnamed.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { extractStasisEvents } from "../src/utils/combatStates";

const combat = { startTime: 0, endTime: 200_000 } as never;
const aura = (event: LogEvent, spellId: string, ms: number): any => ({
  logLine: { event, timestamp: ms },
  timestamp: ms,
  spellId,
  spellName: "Stasis",
});
const cast = (spellId: string, spellName: string, ms: number): any => ({
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms },
  spellId,
  spellName,
});
const unit = (auraEvents: any[], spellCastEvents: any[]): any => ({
  id: "evoker",
  auraEvents,
  spellCastEvents,
});

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T671 — a stored dispel is named", () => {
  const storing = (firstDoseMs: number) => [
    aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99_900),
    aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", firstDoseMs),
    aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101_800),
    aura(LogEvent.SPELL_AURA_REMOVED, "370537", 102_900),
    aura(LogEvent.SPELL_AURA_APPLIED, "370562", 102_900),
  ];
  const casts = [
    cast("370537", "Stasis", 99_901),
    cast("360823", "Naturalize", 100_715),
    cast("355936", "Dream Breath", 101_800),
    cast("364343", "Echo", 102_900),
  ];
  it("699295c9 r0 的形状:驱散吃了一层,按储存顺序列在最前", () => {
    const [e] = extractStasisEvents(unit(storing(100_734), casts), combat);
    expect(e!.spells).toEqual(["Naturalize", "Dream Breath", "Echo"]);
  });
  it("一层旁边同时有回春和驱散:这一层算回春的,驱散不占名字(codex -1 #1)", () => {
    const storing3 = [
      aura(LogEvent.SPELL_AURA_APPLIED, "370537", 1_000),
      aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 2_000),
      aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 3_300),
      aura(LogEvent.SPELL_AURA_REMOVED, "370537", 4_700),
    ];
    const [e] = extractStasisEvents(
      unit(storing3, [
        cast("370537", "Stasis", 1_001),
        cast("366155", "Reversion", 2_000),
        cast("360823", "Naturalize", 2_000),
        cast("364343", "Echo", 3_300),
        cast("360995", "Verdant Embrace", 4_700),
      ]),
      combat,
    );
    expect(e!.spells).toEqual(["Reversion", "Echo", "Verdant Embrace"]);
  });
  const run3 = (doses: number[], casts: any[]) => {
    const [e] = extractStasisEvents(
      unit(
        [
          aura(LogEvent.SPELL_AURA_APPLIED, "370537", 1_000),
          ...doses
            .slice(0, -1)
            .map((ms) => aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", ms)),
          aura(LogEvent.SPELL_AURA_REMOVED, "370537", doses.at(-1)!),
        ],
        [cast("370537", "Stasis", 1_001), ...casts],
      ),
      combat,
    );
    return e!.spells;
  };
  it("前一层已被回声吃掉,下一层的驱散照列(codex -1b #2)", () => {
    expect(
      run3(
        [2_200, 2_700, 4_700],
        [
          cast("364343", "Echo", 2_000),
          cast("360823", "Naturalize", 2_690),
          cast("360995", "Verdant Embrace", 4_700),
        ],
      ),
    ).toEqual(["Echo", "Naturalize", "Verdant Embrace"]);
  });
  it("最后一层之后 10 ms 才记到的驱散也列(codex -1 #2)", () => {
    expect(
      run3(
        [2_000, 3_300, 4_700],
        [
          cast("366155", "Reversion", 2_000),
          cast("364343", "Echo", 3_300),
          cast("360823", "Naturalize", 4_710),
        ],
      ),
    ).toEqual(["Reversion", "Echo", "Naturalize"]);
  });
  it("驱散旁边没有层被吃(这一层在 1 s 之后):没存,照旧不列", () => {
    const [e] = extractStasisEvents(unit(storing(101_715), casts), combat);
    expect(e!.spells).toEqual(["Dream Breath", "Echo"]);
  });
});
