import type { ICombatUnit } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { breakToolsFor } from "../src/utils/ccTargetState";

// T656 fact fixes on ccTargetState's immunity route: Time Stop (an ALLY's
// stasis) is no breaker, and a hard control with no usable-while table lets
// no immunity be pressed.
const DIVINE_SHIELD = "642";
const ICE_BLOCK = "45438";
const TIME_STOP = "378441";
const BERSERKER_RAGE = "18499";
const BLINK = "1953";

const STUN = 12;
const ROOT = 7;
const INCAP = 14;
const POLYMORPH = 17;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T656 — ccTargetState breakToolsFor (fact fixes)", () => {
  const target = (ids: string[]) =>
    ({
      id: "t",
      name: "t",
      spellCastEvents: ids.map((spellId) => ({ spellId })),
    }) as unknown as ICombatUnit;
  const kit = target([
    DIVINE_SHIELD,
    ICE_BLOCK,
    TIME_STOP,
    BERSERKER_RAGE,
    BLINK,
  ]);

  it("a polymorph / incapacitate: no immunity is pressed through a hard control with no table", () => {
    expect(breakToolsFor(kit, POLYMORPH, true)).toEqual([]);
    // the designed breaker stays
    expect(breakToolsFor(kit, INCAP, true)).toEqual([BERSERKER_RAGE]);
  });

  it("a root: Time Stop (an ally's stasis) is no breaker; a self immunity still is", () => {
    const tools = breakToolsFor(kit, ROOT, false);
    expect(tools).toContain(BLINK);
    expect(tools).not.toContain(TIME_STOP);
    expect(tools).toContain(DIVINE_SHIELD);
  });

  it("a stun keeps the usable-while table's reading", () => {
    expect(breakToolsFor(kit, STUN, true)).toContain(DIVINE_SHIELD);
  });
});
