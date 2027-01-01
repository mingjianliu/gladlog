/**
 * User ruling 2026-12-31: a button whose state is not known is on neither list
 * of a [RES] row — `rdy:` and `cd:` each say something nothing shows.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { setActionStack } from "../src/actionWindows/enable";
import {
  buildResourceSnapshot,
  computeOnCDDisplayNames,
  computeReadyNames,
} from "../src/context/resourceSnapshot";
import type { DeferredSnapshot } from "../src/context/timelineSections/ctx";
import { resolveDeferredSnapshots } from "../src/context/timelineSections/resolveSnapshots";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  registerStackProvider,
  type StackAnswer,
  stackProvider,
} from "../src/utils/stackReadiness";
import { cast, entryOf, HERO, rogue, round, START, VIAL } from "./support/stackRounds";

beforeAll(() => ensureAnalysisData());
const real = stackProvider();
let restore = () => {};
afterEach(() => {
  registerStackProvider(real);
  restore();
  restore = () => {};
});

/** pressed 0:10; the stack's answer at the second `s` */
const use = (
  unknown: "accuse" | "drop",
  stateAt: (s: number) => StackAnswer["state"],
) => {
  restore = setActionStack("A", { unknown });
  registerStackProvider({
    ...real,
    cooldown: (_round, _unit, _spell, ms) => ({
      state: stateAt((ms - START) / 1000),
      code: "x",
    }),
  });
  const combat = round({ ...rogue, spellCastEvents: [cast(VIAL, 10)] });
  return { cd: entryOf(combat), owner: combat.units[HERO]! };
};

const rows = ({ cd, owner }: ReturnType<typeof use>, times: number[]) => {
  const entries = times.map((t, id) => ({
    timeSeconds: t,
    lines: [
      {
        type: "resource_snapshot",
        timeSeconds: t,
        forceFull: false,
        bypassDebounce: true,
        id,
      },
    ] as Array<string | DeferredSnapshot>,
  }));
  const { resUntoldRows } = resolveDeferredSnapshots({
    entries,
    teammateCDs: [],
    playerIdMap: undefined,
    matchStartMs: START,
    owner,
    // a second button, never pressed: a row with nothing on it is not printed
    resOwnerCDs: [cd, { ...cd, spellId: "31224", spellName: "Cloak", casts: [] }],
    snapshotFn: buildResourceSnapshot,
    ownerSpec: "Rogue_Assassination",
    ccTrinketSummaries: [],
    enemyCDTimeline: { players: [], alignedBurstWindows: [] },
    rosterSides: undefined,
    manaFallback: undefined,
    roundBounds: { startTime: START, endTime: START + 300_000 },
    _allUnits: [owner],
  } as never);
  return {
    rows: entries.map((e) => (e.lines[0] as string | undefined) ?? ""),
    resUntoldRows,
  };
};
const NAME = "Crimson Vial";

describe("[RES]:状态不知道的技能整项不印", () => {
  it.each(["ready", "down", "unknown"] as const)("栈答 %s", (state) => {
    const { cd } = use("drop", () => state);
    expect([
      computeReadyNames(20, [cd], []),
      computeOnCDDisplayNames(20, [cd], []),
    ]).toEqual([
      state === "ready" ? [NAME] : [],
      state === "down" ? [`${NAME}@10`] : [],
    ]);
  });

  it("照旧(accuse):未知仍印旧台账的答案", () => {
    const { cd } = use("accuse", () => "unknown");
    expect(computeOnCDDisplayNames(20, [cd], [])).toEqual([`${NAME}@10`]);
  });

  it("变成不知道、又知道了,那一行都是全量:没有 `-X`「刚按掉」,也没有 `+X`「转好了」", () => {
    const { rows: got, resUntoldRows } = rows(
      use("drop", (s) => (s < 15 ? "down" : s < 25 ? "unknown" : "ready")),
      [12, 20, 22, 30],
    );
    expect(got[0]).toContain(`${NAME}(`);
    for (const r of got.slice(1, 3)) expect(r).not.toContain(NAME);
    expect(got[1]).not.toContain("Δ");
    expect(got[3]).toMatch(new RegExp(`rdy:.*${NAME}.*cd:`));
    expect(got[3]).not.toContain("Δ");
    expect(resUntoldRows).toBeGreaterThan(0);
  });

  it("知道的照旧写增量,也不提「不知道」", () => {
    const { rows: got, resUntoldRows } = rows(
      use("drop", (s) => (s < 25 ? "down" : "ready")),
      [12, 30],
    );
    expect(got[1]).toContain(`+${NAME}`);
    expect(resUntoldRows).toBe(0);
  });
});
