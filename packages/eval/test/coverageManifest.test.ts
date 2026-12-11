import { CombatUnitType } from "@gladlog/parser-compat";

import { buildCoverageManifest } from "../src/quality/coverageManifest";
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

describe("buildCoverageManifest talent reach", () => {
  it("distinguishes a missing PvP talent list from a known empty list", () => {
    const match = loadLegacyMatchFixture();
    const player = Object.values(match.units).find(
      (unit) => unit.type === CombatUnitType.Player && unit.info,
    );
    if (!player?.info)
      throw new Error("fixture lacks a player with combatant info");
    const info = player.info;
    const reach = (pvpTalents?: string[]) => {
      const combatantInfo = { ...info, pvpTalents: pvpTalents ?? [] };
      // Old parsed records can omit the field even though the current type requires it.
      if (pvpTalents === undefined) Reflect.deleteProperty(combatantInfo, "pvpTalents");
      const units = {
        ...match.units,
        [player.id]: { ...player, info: combatantInfo },
      };
      return buildCoverageManifest(
        { ...match, units },
        "fixture-match",
      ).players.find((row) => row.name === player.name)?.allyReachBySpell?.[
        "414664"
      ];
    };
    expect(reach(undefined)).toBeUndefined();
    expect(reach([])).toBe(false);
    expect(reach(["415945"])).toBeNull();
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
