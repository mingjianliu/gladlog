import { CombatUnitReaction, type ILogLine,LogEvent } from "@gladlog/parser-compat";

import { buildCoverageManifest } from "../src/quality/coverageManifest";
import { checkFriendlyDeaths } from "../src/quality/promptQualityCheck";
import { loadLegacyMatchFixture } from "./helpers/legacyFixture";

describe("buildCoverageManifest", () => {
  it("fixture 清单:玩家齐、友方死亡与 CC 数组形状正确", () => {
    const m = loadLegacyMatchFixture();
    const manifest = buildCoverageManifest(m, "fixture-match");
    expect(manifest.players.length).toBeGreaterThanOrEqual(4);
    for (const p of manifest.players) {
      expect(typeof p.name).toBe("string");
      expect(typeof p.spec).toBe("string");
    }
    for (const d of manifest.deaths) {
      expect(["friendly", "hostile"]).toContain(d.reaction);
      expect(typeof d.tRelSec).toBe("number");
    }
    expect(manifest.counts.trinketCasts).toBeGreaterThanOrEqual(0);
    for (const e of manifest.ccApplied) {
      expect(e.spellId ?? e.spellName).toBeTruthy();
    }
  });
});

describe("buildCoverageManifest — Adaptation 算一次饰品使用", () => {
  it("自身光环 283167 APPLIED 计入 trinketCasts（codex 62-POSTHOC-13g #3）", () => {
    const m = loadLegacyMatchFixture();
    const before = buildCoverageManifest(m, "fixture-match").counts
      .trinketCasts;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = Object.values(m.units as Record<string, any>).find(
      (u) => u.type === 1 && u.auraEvents?.length,
    );
    expect(p).toBeTruthy();
    const proto = p.auraEvents[0];
    const t = m.startTime + 57_756;
    const row = {
      ...proto,
      spellId: "283167",
      spellName: "PvP Trinket",
      srcUnitName: p.name,
      destUnitName: p.name,
      timestamp: t,
      logLine: { ...proto.logLine, event: "SPELL_AURA_APPLIED", timestamp: t },
    };
    p.auraEvents.push(row);
    // the same row on another unit's array is the same use
    const after = buildCoverageManifest(m, "fixture-match");
    expect(after.counts.trinketCasts).toBe(before + 1);
    expect(after.trinketCasts.some((e) => e.spellId === "283167")).toBe(true);
    // someone else's Adaptation aura row seen on this unit is not its use
    p.auraEvents.push({ ...row, destUnitName: "Someone-Else", timestamp: t + 1 });
    expect(buildCoverageManifest(m, "fixture-match").counts.trinketCasts).toBe(
      before + 1,
    );
  });
});

describe("friendly death coverage uses the analyzed end", () => {
  const deathFixture = (bracket: string) => {
    const m = loadLegacyMatchFixture();
    m.startInfo = { ...m.startInfo, bracket };
    m.endTime = m.startTime + 90_000;
    const roster = Object.values(m.units).filter((u) => u.info);
    for (const u of roster) {
      u.deathRecords = [];
      u.auraEvents = [];
    }
    const [first, second] = roster.filter(
      (u) => u.reaction === CombatUnitReaction.Friendly,
    );
    const enemy = roster.find((u) => u.reaction === CombatUnitReaction.Hostile)!;
    const death = (atMs: number, lineIndex: number): ILogLine => ({
      event: LogEvent.UNIT_DIED,
      timestamp: m.startTime + atMs,
      parameters: [],
      lineIndex,
    });
    first!.deathRecords = [death(42_010, 30)];
    return { m, first: first!, second: second!, enemy, death };
  };

  it.each([42_010, 42_011])(
    "retains the deciding death and excludes a tail death at %d ms",
    (tailMs) => {
      const { m, first, second, death } = deathFixture("3v3");
      second.deathRecords = [death(tailMs, 31)];
      const manifest = buildCoverageManifest(m, "boundary");
      expect(manifest.deathCoverageEnd).toEqual({ tRelMs: 42_010, lineIndex: 30 });
      expect(manifest.counts.friendlyDeaths).toBe(2);
      expect(manifest.deaths.map((d) => d.tRelSec)).toEqual([42, 42]);
      expect(checkFriendlyDeaths([`0:42  [DEATH] ${first.name}`], manifest)).toEqual({
        present: 1,
        total: 1,
        missing: [],
      });
      expect(checkFriendlyDeaths(["0:42  [MATCH END]"], manifest)).toEqual({
        present: 0,
        total: 1,
        missing: [`${first.name} @ 42s`],
      });
    },
  );

  it("keeps both friendly deaths when the first was traded within five seconds", () => {
    const { m, second, enemy, death } = deathFixture("3v3");
    enemy.deathRecords = [death(47_010, 31)];
    second.deathRecords = [death(48_010, 32)];
    const manifest = buildCoverageManifest(m, "trade");
    expect(manifest.deathCoverageEnd).toEqual({ tRelMs: 48_010, lineIndex: 32 });
    expect(checkFriendlyDeaths([], manifest).total).toBe(2);
  });

  it("keeps the Solo Shuffle death lines through the logged end", () => {
    const { m, second, death } = deathFixture("Rated Solo Shuffle");
    second.deathRecords = [death(43_010, 31)];
    const manifest = buildCoverageManifest(m, "shuffle");
    expect(manifest.deathCoverageEnd).toBeUndefined();
    expect(checkFriendlyDeaths([], manifest).total).toBe(2);
  });
});
