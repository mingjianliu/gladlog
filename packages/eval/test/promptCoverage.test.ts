import {
  CombatUnitReaction,
  CombatUnitSpec,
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
  it("lists the controls an enemy Demon Hunter refused as its form began, from the rows inside the round", () => {
    const refused = (
      dieAtMs?: number,
      misses: Array<[string, number, number]> = [
        ["33786", 10_000, 99], // the form's own millisecond, a row before it
        ["33786", 10_400, 110],
        ["589", 10_500, 111], // damage
        ["33786", 11_000, 140], // the immunity is over
      ],
      casts: number[] = [],
    ) => {
      const { combat, one, two, enemy, die } = fixture();
      const at = (ms: number) => combat.startTime + ms;
      enemy.spec = CombatUnitSpec.DemonHunter_Havoc;
      const self = {
        srcUnitId: enemy.id,
        srcUnitName: enemy.name,
        destUnitId: enemy.id,
        destUnitName: enemy.name,
      };
      const row = (event: LogEvent, ms: number, lineIndex: number) => ({
        timestamp: at(ms),
        logLine: { event, timestamp: at(ms), lineIndex, parameters: [] },
      });
      enemy.auraEvents = [
        {
          ...self,
          ...row(LogEvent.SPELL_AURA_APPLIED, 10_000, 100),
          spellId: "162264",
          spellName: "Metamorphosis",
          auraType: "BUFF",
        },
      ] as never;
      enemy.spellCastEvents = [
        {
          ...self,
          ...row(LogEvent.SPELL_CAST_SUCCESS, 10_945, 130),
          spellId: "200166",
          spellName: "Metamorphosis",
        },
      ] as never;
      one.spellCastEvents = casts.map((ms, i) => ({
        ...row(LogEvent.SPELL_CAST_SUCCESS, ms, 50 + i),
        srcUnitId: one.id,
        srcUnitName: one.name,
        destUnitId: enemy.id,
        destUnitName: enemy.name,
        spellId: "33786",
        spellName: "Cyclone",
      })) as never;
      one.missesOut = misses.map(([spellId, ms, line]) => ({
        ...row(LogEvent.SPELL_MISSED, ms, line),
        srcUnitId: one.id,
        srcUnitName: one.name,
        destUnitId: enemy.id,
        destUnitName: enemy.name,
        spellId,
        spellName: "x",
        missType: "IMMUNE",
      })) as never;
      if (dieAtMs) die(two, dieAtMs, 120);
      return {
        names: [one.name, enemy.name],
        at: at(10_400) - combat.startTime,
        ...buildPromptCoverage(combat, "form"),
      };
    };
    const whole = refused();
    const met = (m: typeof whole.manifest) =>
      m.demonFormRefusals!.filter((r) => r.form);
    expect(met(whole.manifest)).toEqual([
      expect.objectContaining({
        atMs: whole.at,
        srcUnitName: whole.names[0],
        destUnitName: whole.names[1],
        form: "Metamorphosis",
        control: true,
        lineName: "Cyclone",
        spellNames: expect.arrayContaining(["Cyclone"]),
      }),
    ]);
    const rows = (...a: Parameters<typeof refused>) =>
      refused(...a).manifest.demonFormRefusals!.map((r) => [
        r.atMs,
        r.spellId,
        !!r.form,
        r.castAtMs,
      ]);
    // with the rows beside it that decide which one a line is about
    expect(rows()).toEqual([
      [10_000, "33786", false, []],
      [10_400, "33786", true, []],
      [10_500, "589", false, []],
      [11_000, "33786", false, []],
    ]);
    expect(rows(undefined, [["33786", 9_000, 90]])).toEqual([]);
    // the press a row belongs to: the latest before it, by the cast lines' rule
    expect(rows(undefined, [["33786", 10_400, 110]], [8_500, 10_350])).toEqual([
      [10_400, "33786", true, [10_350]],
    ]);
    // a press speaks of the first row it was refused with on that target
    expect(
      rows(
        undefined,
        [
          ["33786", 9_990, 90],
          ["33786", 10_400, 110],
        ],
        [9_900],
      ),
    ).toEqual([
      [9_990, "33786", false, [9_900]],
      [10_400, "33786", true, []],
    ]);
    // the round is over before the landing row: the prompt cannot know a press
    const cut = refused(10_600);
    expect(cut.cut).toBeDefined();
    expect(cut.manifest.demonFormRefusals).toEqual([]);
    expect(cut.logged.demonFormRefusals!.filter((r) => r.form)).toHaveLength(1);
  });
});
