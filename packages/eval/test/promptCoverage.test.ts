import {
  CombatUnitReaction,
  type ICombatUnit,
  type ILogLine,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildPromptCoverage } from "../src/corpus/promptCoverage";
import { checkFriendlyDeaths } from "../src/quality/promptQualityCheck";
import { loadLegacyMatchFixture } from "./helpers/legacyFixture";

function fixture() {
  const combat = loadLegacyMatchFixture();
  combat.startInfo = { ...combat.startInfo, bracket: "3v3" };
  const players = (Object.values(combat.units) as ICombatUnit[]).filter(
    (u) => u.info,
  );
  for (const p of players) {
    p.deathRecords = [];
    p.auraEvents = [];
  }
  const [one, two] = players.filter(
    (p) => p.reaction === CombatUnitReaction.Friendly,
  );
  const enemy = players.find((p) => p.reaction === CombatUnitReaction.Hostile)!;
  const die = (p: ICombatUnit, ms: number, lineIndex?: number) =>
    p.deathRecords.push({
      event: LogEvent.UNIT_DIED,
      timestamp: combat.startTime + ms,
      lineIndex,
      parameters: [],
    } as ILogLine);
  return { combat, one, two, enemy, die };
}
describe("prompt coverage at the actual analysis boundary", () => {
  it("retains the logged evidence and fails on an omitted in-scope death, even within one displayed tenth", () => {
    const { combat, one, two, die } = fixture();
    die(one, 3000, 40);
    die(two, 3001, 41);
    const { manifest, logged, cut } = buildPromptCoverage(combat, "same-tenth");
    expect(logged.deaths).toHaveLength(2);
    expect(cut?.atMs).toBe(combat.startTime + 3000);
    expect(manifest.deaths.map((d) => d.unitName)).toEqual([one.name]);
    expect(checkFriendlyDeaths([], manifest).missing).toEqual([
      one.name + " @ 3s",
    ]);
    expect(two.deathRecords).toHaveLength(1);
  });
  it.each([
    [41, 1],
    [undefined, 2],
  ] as const)(
    "keeps end-tick rows unless the line proves they are later (%s)",
    (line, n) => {
      const { combat, one, two, die } = fixture();
      die(one, 3000, 40);
      die(two, 3000, line);
      const { manifest, logged } = buildPromptCoverage(combat, "end-tick");
      expect(manifest.deaths).toHaveLength(n);
      expect(logged.deaths).toHaveLength(2);
    },
  );
  it("keeps both sides of a trade", () => {
    const { combat, one, enemy, die } = fixture();
    die(enemy, 3000, 40);
    die(one, 7999, 41);
    const { manifest, logged, cut } = buildPromptCoverage(combat, "trade");
    expect(cut).toBeUndefined();
    expect(manifest).toEqual(logged);
    expect(manifest.counts.friendlyDeaths).toBe(1);
  });
  it("does not impose a new end on a shuffle death", () => {
    const { combat, one, two, die } = fixture();
    combat.startInfo.bracket = "Rated Solo Shuffle";
    die(one, 3000, 40);
    die(two, 3001, 41);
    const { manifest, cut } = buildPromptCoverage(combat, "shuffle");
    expect(cut).toBeUndefined();
    expect(manifest.deaths).toHaveLength(2);
  });
});
