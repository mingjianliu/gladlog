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

const CLOAK = "31224";
/** pressed 0:10; the stack's answer at the second `s` */
const use = (
  unknown: "accuse" | "drop",
  stateAt: (s: number) => StackAnswer["state"],
  /** the button nobody presses */
  unpressedAt: (s: number) => StackAnswer["state"] = () => "ready",
) => {
  restore = setActionStack("A", { unknown });
  registerStackProvider({
    ...real,
    cooldown: (_round, _unit, spell, ms) => ({
      state: (spell === CLOAK ? unpressedAt : stateAt)((ms - START) / 1000),
      code: "x",
    }),
  });
  const combat = round({ ...rogue, spellCastEvents: [cast(VIAL, 10)] });
  const cd = entryOf(combat);
  // (an entry of its own, as the ledger has one for it)
  const cloak = {
    ...entryOf(combat, CLOAK),
    spellName: "Cloak",
    casts: [],
    neverUsed: true,
  };
  return { cd, cloak, owner: combat.units[HERO]! };
};

const rows = ({ cd, cloak, owner }: ReturnType<typeof use>, times: number[]) => {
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
    resOwnerCDs: [cd, cloak],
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

  it("从没按过的按钮也要问:栈证不了在手就不印,并有图例;开场头 5 秒也一样", () => {
    const asked: string[] = [];
    const u = use("drop", () => "ready", (s) => (s < 15 ? "unknown" : "ready"));
    const answering = stackProvider();
    registerStackProvider({
      ...answering,
      cooldown: (...a) => (asked.push(a[2]), answering.cooldown(...a)),
    });
    const { rows: got, resUntoldRows } = rows(u, [3, 12, 30]);
    expect(asked).toContain(CLOAK);
    for (const r of got.slice(0, 2)) expect(r).not.toContain("Cloak");
    expect(got[2]).toContain("Cloak");
    expect(resUntoldRows).toBeGreaterThan(0);
  });

  it("开场头 5 秒:没按过又不知道的不让整行印出来,按过的才让", () => {
    const quiet = use("drop", () => "ready", () => "unknown");
    expect(rows(quiet, [3]).rows).toEqual([""]);
    restore();
    const pressed = use("drop", (s) => (s < 5 ? "unknown" : "ready"));
    pressed.cd.casts = [{ ...pressed.cd.casts[0]!, timeSeconds: 2 }];
    expect(rows(pressed, [4]).rows[0]).toContain("[RES]");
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
