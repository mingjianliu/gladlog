/**
 * scan5 `hasteScaledExactBack` (pipeline T111, ruling R47): a line pricing a
 * haste-scaled cooldown of its holder's spec prints no exact return.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { CombatUnitSpec } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/t111";

const START = 1_000_000;

function scan(
  lines: string[],
  mateSpec: string = CombatUnitSpec.Paladin_Retribution,
  more: Record<string, object> = {},
): { checked: number; kinds: string[] } {
  const owner = {
    id: "O",
    name: "Owner",
    spec: CombatUnitSpec.Paladin_Protection,
    info: { teamId: "0" },
  };
  const players = [
    owner,
    { id: "M", name: "Mate", spec: mateSpec, info: { teamId: "0" } },
    {
      id: "E",
      name: "Enemy",
      spec: CombatUnitSpec.DemonHunter_Devourer,
      info: { teamId: "1" },
    },
  ];
  const base: Record<string, { id: string; name: string; spec: string }> = {
    "2": { id: "M", name: "Mate", spec: CombatUnitSpec.Paladin_Retribution },
    "6": { id: "E", name: "Enemy", spec: CombatUnitSpec.DemonHunter_Devourer },
    "5": {
      id: "P",
      name: "EnemyProt",
      spec: CombatUnitSpec.Paladin_Protection,
    },
  };
  const units: Record<string, object> = Object.fromEntries(
    Object.entries(base).map(([pid, u]) => [pid, { ...u, ...more[pid] }]),
  );
  let checked = 0;
  const kinds: string[] = [];
  run({
    lines,
    start: START,
    roundEndAt: START + 600_000,
    owner,
    players,
    unitOfPid: (pid: string | undefined) =>
      pid === undefined ? undefined : units[pid],
    bump: () => checked++,
    violate: (_c: string, k: string) => kinds.push(k),
  } as unknown as Parameters<typeof run>[0]);
  return { checked, kinds };
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("hasteScaledExactBack", () => {
  it("a Devourer's Pierce the Veil [PRESS] with an exact back is a violation", () => {
    expect(
      scan([
        "0:24  [PRESS]   6(DDHunter) (Devourer Demon Hunter): Pierce the Veil (30s cd, back 0:54)",
      ]),
    ).toEqual({ checked: 1, kinds: ["press"] });
    expect(
      scan([
        "0:24  [PRESS]   6(DDHunter) (Devourer Demon Hunter): Pierce the Veil (30s cd, cooldown shortens with haste)",
      ]),
    ).toEqual({ checked: 1, kinds: [] });
  });
  it("T638: with a haste rating in the log the exact back is the line, the note a violation", () => {
    const statValues = Array<number>(22).fill(0);
    statValues[15] = 817;
    const rated = { "6": { info: { statValues } } };
    expect(
      scan(
        [
          "0:24  [PRESS]   6(DDHunter) (Devourer Demon Hunter): Pierce the Veil (30s cd, back 0:49)",
        ],
        undefined,
        rated,
      ),
    ).toEqual({ checked: 1, kinds: [] });
    expect(
      scan(
        [
          "0:24  [PRESS]   6(DDHunter) (Devourer Demon Hunter): Pierce the Veil (30s cd, cooldown shortens with haste)",
        ],
        undefined,
        rated,
      ),
    ).toEqual({ checked: 1, kinds: ["pressNoteWithRating"] });
    // a reset at the press states neither
    expect(
      scan(
        [
          "0:24  [PRESS]   6(DDHunter) (Devourer Demon Hunter): Pierce the Veil (30s cd, reset, ready again)",
        ],
        undefined,
        rated,
      ),
    ).toEqual({ checked: 1, kinds: [] });
  });
  it("an enemy Protection kick with `; back` is a violation", () => {
    expect(
      scan([
        "0:16  [KICK]   5(PPaladin) interrupted 1(HPriest)'s Flash Heal (Avenger's Shield; back 0:31)",
      ]),
    ).toEqual({ checked: 1, kinds: ["kick"] });
  });
  it("[RES]: the owner's (Protection) entry must read ≤Ns; a Retribution mate's is not checked", () => {
    expect(
      scan([
        "      [RES] rdy:—  cd:Execution Sentence(40s),2:Execution Sentence(40s)",
      ]),
    ).toEqual({ checked: 1, kinds: ["res"] });
    expect(scan(["      [RES] rdy:—  cd:Execution Sentence(≤40s)"])).toEqual({
      checked: 1,
      kinds: [],
    });
  });
  it("[KILL WINDOW] `back inside`: a friendly Devourer's Soul Immolation must read ≤m:ss; an enemy's spec does not count", () => {
    const kw = (item: string) =>
      `  [KILL WINDOW] 2:10–2:24 on Discipline Priest (X): team offensive CDs ready at 2:10: none (back inside: The Hunt 2:20、${item}; pressed inside: Soul Immolation 2:13)`;
    expect(
      scan(
        [kw("Soul Immolation [press-only] 2:13")],
        CombatUnitSpec.DemonHunter_Devourer,
      ),
    ).toEqual({ checked: 1, kinds: ["killWindow"] });
    expect(
      scan(
        [kw("Soul Immolation [press-only] ≤2:13")],
        CombatUnitSpec.DemonHunter_Devourer,
      ),
    ).toEqual({ checked: 1, kinds: [] });
    expect(scan([kw("Soul Immolation [press-only] 2:13")])).toEqual({
      checked: 0,
      kinds: [],
    });
  });
});
