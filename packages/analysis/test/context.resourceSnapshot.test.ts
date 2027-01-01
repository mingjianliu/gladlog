import {
  CombatUnitPowerType,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  buildPlayerLoadout,
  buildResourceSnapshot,
  chargesReadyCount,
  computeOnCDDisplayNames,
  computeReadyNames,
  countActiveAtonements,
} from "../src/context/resourceSnapshot";
import { analyzePlayerCCAndTrinket } from "../src/utils/ccTrinketAnalysis";
import {
  extractMajorCooldowns,
  IMajorCooldownInfo,
  specToString,
} from "../src/utils/cooldowns";
import {
  IEnemyCDTimeline,
  reconstructEnemyCDTimeline,
} from "../src/utils/enemyCDs";
import { loadLegacyMatchFixture } from "./helpers/legacyFixture";
import { makeAuraEvent, makeUnit } from "./ported/testHelpers";

describe("context.resourceSnapshot unit tests", () => {
  // ── 1. countActiveAtonements ────────────────────────────────────────────────
  describe("countActiveAtonements", () => {
    it("0个/空态: 无友方或无Aura事件 -> 计数为0", () => {
      const friends = [
        makeUnit("player-1"),
        undefined,
        makeUnit("player-2", { auraEvents: [] }),
      ];
      expect(countActiveAtonements(friends, 1000)).toBe(0);
    });

    it("典型态: 精确计数处于激活的Atonement(194384)", () => {
      const p1 = makeUnit("player-1", {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "194384",
            1000,
            "player-1",
            "player-1",
            "BUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "194384",
            5000,
            "player-1",
            "player-1",
            "BUFF",
          ),
        ],
      });
      const p2 = makeUnit("player-2", {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "194384",
            2000,
            "player-1",
            "player-2",
            "BUFF",
          ),
        ],
      });
      // At t=3000, p1's Atonement is active over [1000, 5000] and p2's over [2000, inf)
      expect(countActiveAtonements([p1, p2], 3000)).toBe(2);
      // At t=6000, p1's was removed at 5000 while p2's is still active
      expect(countActiveAtonements([p1, p2], 6000)).toBe(1);
    });

    it("边界态: Aura恰好在查询时刻过期(SPELL_AURA_REMOVED的timestamp等于查询时刻)", () => {
      const p1 = makeUnit("player-1", {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "194384",
            1000,
            "player-1",
            "player-1",
            "BUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "194384",
            5000,
            "player-1",
            "player-1",
            "BUFF",
          ),
        ],
      });
      const p2 = makeUnit("player-2", {
        auraEvents: [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "194384",
            1000,
            "player-1",
            "player-2",
            "BUFF",
          ),
          makeAuraEvent(
            LogEvent.SPELL_AURA_REMOVED,
            "194384",
            5001,
            "player-1",
            "player-2",
            "BUFF",
          ),
        ],
      });
      // Exactly at t=5000:
      // p1's removal fires at 5000; timestamp <= 5000 is processed, so it turns inactive
      // p2's removal fires at 5001; timestamp > 5000 is not processed, so it stays active
      expect(countActiveAtonements([p1, p2], 5000)).toBe(1);
    });
  });

  // ── 2. chargesReadyCount ────────────────────────────────────────────────────
  describe("chargesReadyCount", () => {
    it("0个/空态: 充能CD无释放记录 -> 返回最大充能数", () => {
      const cd = {
        spellId: "102342",
        spellName: "Ironbark",
        tag: "Defensive",
        cooldownSeconds: 60,
        maxChargesDetected: 2,
        charges: 2,
        casts: [],
        availableWindows: [],
        neverUsed: true,
      } as unknown as IMajorCooldownInfo;
      expect(chargesReadyCount(cd, 10)).toBe(2);
    });

    it("典型态: 部分释放, 部分充能完毕/正在充能", () => {
      const cd = {
        spellId: "102342",
        spellName: "Ironbark",
        tag: "Defensive",
        cooldownSeconds: 60,
        maxChargesDetected: 2,
        charges: 2,
        casts: [{ timeSeconds: 10 }, { timeSeconds: 15 }],
        availableWindows: [],
        neverUsed: false,
      } as unknown as IMajorCooldownInfo;
      // Query t=20: both casts are still recharging (10+60=70 > 20+0.5, 15+60=75 > 20+0.5)
      expect(chargesReadyCount(cd, 20)).toBe(0);
      // Query t=71: the first charge is back (10+60=70 <= 71+0.5), the second still recharging (15+60=75 > 71+0.5)
      expect(chargesReadyCount(cd, 71)).toBe(1);
    });

    it("边界态: 恰好在充能转好/消耗的边界 (timeSeconds + 0.5)", () => {
      const cd = {
        spellId: "102342",
        spellName: "Ironbark",
        tag: "Defensive",
        cooldownSeconds: 60,
        maxChargesDetected: 1,
        casts: [{ timeSeconds: 10 }],
        availableWindows: [],
        neverUsed: false,
      } as unknown as IMajorCooldownInfo;
      // Boundary 1: the consumption test is <= timeSeconds + 0.5
      // Query t=9.49 -> 10 <= 9.99 (false), not yet counted as consumed
      expect(chargesReadyCount(cd, 9.49)).toBe(1);
      // Query t=9.50 -> 10 <= 10.00 (true), counted as consumed in the same rendered second
      expect(chargesReadyCount(cd, 9.5)).toBe(0);

      // Boundary 2: the recharge test is earliestSlotReady <= timeSeconds + 0.5
      // Cast at 10s, cooldown=60s -> ready at 70s
      // Query t=69.49 -> earliestSlotReady(70) <= 69.99 (false), still on CD
      expect(chargesReadyCount(cd, 69.49)).toBe(0);
      // Query t=69.50 -> earliestSlotReady(70) <= 70.00 (true), CD is back up
      expect(chargesReadyCount(cd, 69.5)).toBe(1);
    });
  });

  // ── 3. computeReadyNames ────────────────────────────────────────────────────
  describe("computeReadyNames", () => {
    it("空态: 无任何CD配置 -> 返回空数组", () => {
      expect(computeReadyNames(10, [], [])).toEqual([]);
    });

    it("典型态: 提取就绪的CD display name(队友带 playerLabel 前缀)", () => {
      const ownerCDs = [
        {
          spellId: "102342",
          spellName: "Ironbark",
          cooldownSeconds: 60,
          maxChargesDetected: 1,
          casts: [{ timeSeconds: 10 }],
        } as unknown as IMajorCooldownInfo,
      ];
      const teammateCDs = [
        {
          cds: [
            {
              spellId: "1022",
              spellName: "Sacrifice",
              cooldownSeconds: 120,
              maxChargesDetected: 1,
              casts: [{ timeSeconds: 15 }],
            } as unknown as IMajorCooldownInfo,
          ],
          playerLabel: "2",
        },
      ];
      // Query t=80:
      // Ironbark: 10 + 60 = 70 <= 80 + 0.5 (ready)
      // Sacrifice: 15 + 120 = 135 > 80 + 0.5 (on CD)
      expect(computeReadyNames(80, ownerCDs, teammateCDs)).toEqual([
        "Ironbark",
      ]);
    });

    it("边界态: timeSeconds <= 5 规则与充能恰好转好的判断边界", () => {
      const ownerCDs = [
        {
          spellId: "102342",
          spellName: "Ironbark",
          cooldownSeconds: 60,
          maxChargesDetected: 1,
          casts: [],
        } as unknown as IMajorCooldownInfo,
      ];
      // Rule: if timeSeconds <= 5 and priorCasts.length === 0, do not add to the ready list
      expect(computeReadyNames(5.0, ownerCDs, [])).toEqual([]);
      expect(computeReadyNames(5.01, ownerCDs, [])).toEqual(["Ironbark"]);

      // The exact recharge boundary (cast at 10s, 60s CD)
      const ownerCasts = [
        {
          spellId: "102342",
          spellName: "Ironbark",
          cooldownSeconds: 60,
          maxChargesDetected: 1,
          casts: [{ timeSeconds: 10 }],
        } as unknown as IMajorCooldownInfo,
      ];
      expect(computeReadyNames(69.49, ownerCasts, [])).toEqual([]);
      expect(computeReadyNames(69.5, ownerCasts, [])).toEqual(["Ironbark"]);
    });
  });

  // ── 4. computeOnCDDisplayNames ──────────────────────────────────────────────
  describe("computeOnCDDisplayNames", () => {
    it("空态: 无 any CD配置 -> 返回空数组", () => {
      expect(computeOnCDDisplayNames(10, [], [])).toEqual([]);
    });

    it("典型态: 提取在冷却中的CD(队友带 playerLabel 前缀)", () => {
      const ownerCDs = [
        {
          spellId: "102342",
          spellName: "Ironbark",
          cooldownSeconds: 60,
          maxChargesDetected: 1,
          casts: [{ timeSeconds: 10 }],
        } as unknown as IMajorCooldownInfo,
      ];
      const teammateCDs = [
        {
          cds: [
            {
              spellId: "1022",
              spellName: "Sacrifice",
              cooldownSeconds: 120,
              maxChargesDetected: 1,
              casts: [{ timeSeconds: 15 }],
            } as unknown as IMajorCooldownInfo,
          ],
          playerLabel: "2",
        },
      ];
      // Query t=80: Ironbark is back up (not part of cd), Sacrifice is still on CD (2:Sacrifice)
      // entries are B35 delta keys: name @ the press it is cooling from
      expect(computeOnCDDisplayNames(80, ownerCDs, teammateCDs)).toEqual([
        "2:Sacrifice@15",
      ]);
    });

    it("边界态: 冷却恰好转好边界", () => {
      const ownerCDs = [
        {
          spellId: "102342",
          spellName: "Ironbark",
          cooldownSeconds: 60,
          maxChargesDetected: 1,
          casts: [{ timeSeconds: 10 }],
        } as unknown as IMajorCooldownInfo,
      ];
      // Cast at 10s, 60s CD -> back up at 70s
      // t=69.49: earliestSlotReady(70) > 69.99 (true) -> still on cooldown
      expect(computeOnCDDisplayNames(69.49, ownerCDs, [])).toEqual([
        "Ironbark@10",
      ]);
      // t=69.50: earliestSlotReady(70) > 70.00 (false) -> cooldown finished
      expect(computeOnCDDisplayNames(69.5, ownerCDs, [])).toEqual([]);
    });
  });

  // ── 5. buildPlayerLoadout ───────────────────────────────────────────────────
  describe("buildPlayerLoadout", () => {
    it("空info/极简配置下优雅降级", () => {
      const owner = makeUnit("player-1", { name: "Player1" });
      const enemyCDTimeline = {
        players: [],
        alignedBurstWindows: [],
      } as unknown as IEnemyCDTimeline;
      const res = buildPlayerLoadout(
        owner,
        "Restoration Druid",
        [],
        [],
        enemyCDTimeline,
      );

      expect(res.text).toContain("<player_loadout>");
      expect(res.text).toContain(
        '<unit id="1" name="Player1" spec="Restoration Druid" role="log owner" refused_presses="unknown">',
      );
      expect(res.text).toContain("<cooldowns>none tracked</cooldowns>");
      expect(res.text).toContain("</player_loadout>");
      expect(res.friendlyIdMap.get("Player1")).toBe(1);
    });

    it("FT-T04 follow-up: Guardian Angel 下的 Guardian Spirit 写明 60 秒从光环到期起算、救到人是官方的 180 秒", () => {
      const owner = makeUnit("player-1", {
        name: "Player1",
        spellCastEvents: [],
      });
      const cd = (
        spellId: string,
        spellName: string,
        cooldownSeconds: number,
      ) =>
        ({
          spellId,
          spellName,
          tag: "Defensive",
          cooldownSeconds,
          maxChargesDetected: 1,
          neverUsed: false,
          casts: [{ timeSeconds: 10 }],
        }) as unknown as IMajorCooldownInfo;
      const text = (cds: IMajorCooldownInfo[]) =>
        buildPlayerLoadout(owner, "Holy Priest", cds, [], {
          players: [],
          alignedBurstWindows: [],
        } as unknown as IEnemyCDTimeline).text;
      expect(text([cd("47788", "Guardian Spirit", 60)])).toContain(
        "Guardian Spirit [60s from when it expires unused, 180s after a save, lasts",
      );
      // 没有 Guardian Angel(条目就是官方冷却)和别的技能:照旧一个数字
      expect(text([cd("47788", "Guardian Spirit", 180)])).toContain(
        "Guardian Spirit [180s, lasts",
      );
      expect(text([cd("33206", "Pain Suppression", 180)])).toContain(
        "Pain Suppression [180s",
      );
    });

    it("FT-T06: 起手过但没读完的技能,[UNUSED] 写明试过", () => {
      const ev = (event: string, spellId: string) =>
        ({
          spellId,
          logLine: { event, timestamp: 1, parameters: [] },
        }) as never;
      const owner = makeUnit("player-1", {
        name: "Player1",
        spellCastEvents: [],
        castStartEvents: [
          ev("SPELL_CAST_START", "51514"),
          ev("SPELL_CAST_START", "51514"),
        ],
      });
      const cd = (spellId: string, spellName: string) =>
        ({
          spellId,
          spellName,
          cooldownSeconds: 30,
          maxChargesDetected: 1,
          neverUsed: true,
          casts: [],
        }) as unknown as IMajorCooldownInfo;
      const res = buildPlayerLoadout(
        owner,
        "Restoration Shaman",
        [
          cd("51514", "Hex"),
          cd("109304", "Exhilaration"),
          cd("108271", "Astral Shift"),
        ],
        [],
        { players: [], alignedBurstWindows: [] } as unknown as IEnemyCDTimeline,
      );
      expect(res.text).toContain(
        "Hex [30s] [UNUSED — started 2×, never finished]",
      );
      // a cast bar started after the round is not this round's attempt (codex review)
      const late = makeUnit("player-1", {
        name: "Player1",
        spellCastEvents: [],
        castStartEvents: [
          {
            spellId: "51514",
            logLine: {
              event: "SPELL_CAST_START",
              timestamp: 105_000,
              parameters: [],
            },
          } as never,
        ],
      });
      const lateRes = buildPlayerLoadout(
        late,
        "Restoration Shaman",
        [cd("51514", "Hex")],
        [],
        { players: [], alignedBurstWindows: [] } as unknown as IEnemyCDTimeline,
        undefined,
        undefined,
        { startTime: 0, endTime: 100_000 },
      );
      expect(lateRes.text).toMatch(/Hex \[30s[^\]]*\] \[UNUSED\]/);
      expect(res.text).toMatch(/Exhilaration \[30s[^\]]*\] \[UNUSED\]/);
      expect(res.text).toMatch(/Astral Shift \[30s[^\]]*\] \[UNUSED\]/);
    });

    it("GH #225 B1: 无施放记录的 (no press) 出现与同名技能是一个条目", () => {
      // 2c47e3d5: Malevolence 的光环先在无施放时出现(0:13),0:28 才按下
      const owner = makeUnit("player-1", { name: "Player1" });
      const occ = (spellName: string, unknown: boolean) => ({
        spellId: "442726",
        spellName,
        cooldownSeconds: 60,
        castTimeSeconds: unknown ? 13 : 28,
        buffEndSeconds: unknown ? 33 : 48,
        availableAgainAtSeconds: unknown ? null : 88,
        ...(unknown ? { availabilityUnknown: true } : {}),
      });
      const enemies = [makeUnit("enemy-1", { name: "Enemy1" })];
      const kitOf = (
        offensiveCDs: unknown[],
        kit: IMajorCooldownInfo[] = [],
      ) => {
        const res = buildPlayerLoadout(
          owner,
          "Restoration Druid",
          [],
          [],
          {
            players: [
              {
                playerName: "Enemy1",
                specName: "Affliction Warlock",
                offensiveCDs,
              },
            ],
            alignedBurstWindows: [],
          } as unknown as IEnemyCDTimeline,
          enemies,
          kit.length ? [{ player: enemies[0]!, cds: kit }] : [],
        );
        return /role="enemy">\s*<cooldowns>(.*?)<\/cooldowns>/s.exec(
          res.text,
        )?.[1];
      };
      // the kit lists it: the no-press occurrence adds nothing
      expect(
        kitOf(
          [occ("Malevolence (no press)", true), occ("Malevolence", false)],
          [
            {
              spellId: "442726",
              spellName: "Malevolence",
              cooldownSeconds: 60,
              maxChargesDetected: 1,
              neverUsed: false,
            } as unknown as IMajorCooldownInfo,
          ],
        ),
      ).toBe("Malevolence [60s]");
      // no kit row: the pressed occurrence stands for both
      expect(
        kitOf([occ("Malevolence (no press)", true), occ("Malevolence", false)]),
      ).toBe("Malevolence [60s]");
      // never pressed: the no-press entry is all there is
      expect(kitOf([occ("Malevolence (no press)", true)])).toBe(
        "Malevolence (no press) [?]",
      );
    });

    it("典型态: 携带天赋/PVP技能、未使用CD标签、队友CD、敌方CD时间轴与技能组", () => {
      // 1246126 Call of Ohn'ahra (Restoration Druid PvP Talent), maps to abilitySpellId: 33786
      const owner = makeUnit("player-1", {
        name: "Player1",
        info: { pvpTalents: ["1246126"] },
        spellCastEvents: [], // 33786 never cast -> should carry [UNUSED]
      });

      const ownerCDs = [
        {
          spellId: "102342",
          spellName: "Ironbark",
          cooldownSeconds: 60,
          maxChargesDetected: 1,
          neverUsed: true,
        } as unknown as IMajorCooldownInfo,
      ];

      const teammateCDs = [
        {
          player: makeUnit("player-2", { name: "Teammate1" }),
          spec: "Holy Paladin",
          cds: [
            {
              spellId: "1022",
              spellName: "Sacrifice",
              cooldownSeconds: 120,
              maxChargesDetected: 2,
              charges: 2,
              neverUsed: false,
            } as unknown as IMajorCooldownInfo,
          ],
        },
      ];

      const enemyCDTimeline = {
        players: [
          {
            playerName: "Enemy1",
            specName: "Frost Mage",
            offensiveCDs: [
              {
                spellId: "31884",
                spellName: "Combustion",
                cooldownSeconds: 120,
                castTimeSeconds: 10,
                buffEndSeconds: 20,
                availableAgainAtSeconds: 130,
              },
            ],
          },
        ],
        alignedBurstWindows: [],
      } as unknown as IEnemyCDTimeline;

      const enemies = [
        makeUnit("enemy-1", {
          name: "Enemy1",
          spec: CombatUnitSpec.Mage_Frost,
        }),
      ];
      const enemyCooldowns = [
        {
          player: enemies[0],
          cds: [
            {
              spellId: "45438",
              spellName: "Ice Block",
              cooldownSeconds: 240,
              maxChargesDetected: 1,
              neverUsed: true,
            } as unknown as IMajorCooldownInfo,
          ],
        },
      ];

      const res = buildPlayerLoadout(
        owner,
        "Restoration Druid",
        ownerCDs,
        teammateCDs,
        enemyCDTimeline,
        enemies,
        enemyCooldowns,
      );

      // Assert friendly ID assignment
      expect(res.friendlyIdMap.get("Player1")).toBe(1);
      expect(res.friendlyIdMap.get("Teammate1")).toBe(2);
      expect(res.enemyIdMap.get("Enemy1")).toBe(3);

      // Assert the content fields
      expect(res.text).toContain(
        '<unit id="1" name="Player1" spec="Restoration Druid" role="log owner" refused_presses="unknown">',
      );
      expect(res.text).toContain(
        "<cooldowns>Ironbark [60s] [UNUSED]</cooldowns>",
      );
      expect(res.text).toContain(
        "<pvp_toolkit>Call of Ohn'ahra (Nature's Swiftness → instant Cyclone) [UNUSED]</pvp_toolkit>",
      );

      expect(res.text).toContain(
        '<unit id="2" name="Teammate1" spec="Holy Paladin" role="teammate">',
      );
      expect(res.text).toContain(
        "<cooldowns>Sacrifice [120s, 2 Charges]</cooldowns>",
      );

      expect(res.text).toContain(
        '<unit id="3" name="Enemy1" spec="Frost Mage" role="enemy">',
      );
      // Contains the union of the enemyCDTimeline and enemyCooldowns kits
      expect(res.text).toContain("Ice Block [240s] [UNUSED]");
      expect(res.text).toContain("Combustion [120s]");
    });
  });

  // ── 6. buildResourceSnapshot ────────────────────────────────────────────
  describe("buildResourceSnapshot with real fixture", () => {
    it("使用真实 units 驱动 buildResourceSnapshot: 验证 Discipline Priest 及 Atonements/focus/enemy/cc 等输出结构与资源字段", () => {
      const match = loadLegacyMatchFixture();
      const units = Object.values(match.units).filter((u) => u.name && u.spec);

      // Extract information from the real match.units
      const friends = units.filter(
        (u) => u.reaction === CombatUnitReaction.Hostile,
      ); // treat Hostile as friends so the Priest becomes the owner
      const enemies = units.filter(
        (u) => u.reaction === CombatUnitReaction.Friendly,
      );

      const owner = friends.find(
        (p) => specToString(p.spec) === "Discipline Priest",
      )!;
      const ownerSpec = specToString(owner.spec);

      const ownerCDs = extractMajorCooldowns(owner, match);
      const teammateCDs = friends
        .filter((p) => p.id !== owner.id)
        .map((p) => ({
          player: p,
          spec: specToString(p.spec),
          cds: extractMajorCooldowns(p, match),
        }));

      const ccTrinketSummaries = friends.map((p) =>
        analyzePlayerCCAndTrinket(p, enemies, match, []),
      );

      const enemyCDTimeline = reconstructEnemyCDTimeline(
        enemies,
        match,
        owner,
        friends,
      );

      const playerIdMap = new Map<string, number>([
        [owner.name, 1],
        [teammateCDs[0].player.name, 2],
      ]);

      const resText = buildResourceSnapshot({
        timeSeconds: 10,
        ownerCDs,
        ownerName: owner.name,
        ownerSpec,
        teammateCDs,
        ccTrinketSummaries,
        enemyCDTimeline,
        playerIdMap,
        matchStartMs: match.startTime,
        ownerUnit: owner,
      });

      // Verify the Atonements resource output for the Discipline Priest
      expect(resText).toContain("Atonements: 0");
      // Verify the focus field and its mapped ID
      expect(resText).toContain("focus:2");
      // Verify the enemy CD information
      // Meteor beside it since user ruling R19 (2026-11-10, pipeline T72):
      // an offensive cooldown. It runs to its impact (T72 attempt 2,
      // `pressDeliveryEndSeconds`: the log shows the hit ~2 s after the
      // press), no longer the instant member's 8 s
      // Combustion: pressed at 9.92 s, two Fired Up stacks gained inside it
      // (11.66 / 13.16 s) — 10 s + 1 s each (pipeline T309 c)
      expect(resText).toContain(
        "enemy:Meteor/Fire Mage(1s left),Combustion/Fire Mage(12s left)",
      );
      // Verify the CC information
      // Counterspell locks for 6 s (user ruling 2026-09-18 over the official
      // DB2 PvP 5 s, which rendered "-3s" here; the old 3 s fallback rendered
      // "-1s" for the same fixture)
      expect(resText).toContain("cc:1/Counterspell-4s[kick]");
      expect(resText).toContain("2/Rake-1s[stun]");
    });

    it("用例证明: 采样时刻必须与渲染网格一致，证明小数秒输入与 floor 后整数秒输入产出相同快照", () => {
      const match = loadLegacyMatchFixture();
      const units = Object.values(match.units).filter((u) => u.name && u.spec);

      const friends = units.filter(
        (u) => u.reaction === CombatUnitReaction.Hostile,
      );
      const enemies = units.filter(
        (u) => u.reaction === CombatUnitReaction.Friendly,
      );

      const owner = friends.find(
        (p) => specToString(p.spec) === "Discipline Priest",
      )!;
      const ownerSpec = specToString(owner.spec);

      const ownerCDs = extractMajorCooldowns(owner, match);
      const teammateCDs = friends
        .filter((p) => p.id !== owner.id)
        .map((p) => ({
          player: p,
          spec: specToString(p.spec),
          cds: extractMajorCooldowns(p, match),
        }));

      const ccTrinketSummaries = friends.map((p) =>
        analyzePlayerCCAndTrinket(p, enemies, match, []),
      );

      const enemyCDTimeline = reconstructEnemyCDTimeline(
        enemies,
        match,
        owner,
        friends,
      );

      const playerIdMap = new Map<string, number>([
        [owner.name, 1],
        [teammateCDs[0].player.name, 2],
      ]);

      const params10_0 = {
        timeSeconds: 10.0,
        ownerCDs,
        ownerName: owner.name,
        ownerSpec,
        teammateCDs,
        ccTrinketSummaries,
        enemyCDTimeline,
        playerIdMap,
        matchStartMs: match.startTime,
        ownerUnit: owner,
      };

      const params10_2 = {
        ...params10_0,
        timeSeconds: 10.2, // fractional-second input; must produce the same snapshot as the whole second 10.0
      };

      const snapshot10_0 = buildResourceSnapshot(params10_0);
      const snapshot10_2 = buildResourceSnapshot(params10_2);

      // Verify the two are byte-identical at render precision
      expect(snapshot10_2).toBe(snapshot10_0);
    });
  });
});

// Triage 2026-09-29, res-readiness F-C3 (user ruling 2026-09-30, res R2 = A):
// an owner cooldown that is off cooldown but costs more mana than the owner
// has at that rendered second stays `rdy` and carries `(no mana a/b)`.
describe("[RES] rdy: (no mana a/b) on an unaffordable owner cooldown (res-readiness F-C3)", () => {
  const T0 = 1_000_000;
  const mana = (s: number, current: number) => ({
    advancedActorId: "Player-MW",
    logLine: { timestamp: T0 + s * 1000 },
    advancedActorPowers: [
      { type: CombatUnitPowerType.Mana, current, max: 262_500 },
    ],
  });
  const owner = (samples: unknown[]) =>
    ({
      id: "Player-MW",
      name: "Monk-Realm",
      spec: "270",
      advancedActions: samples,
      damageIn: [],
      absorbsIn: [],
    }) as never;
  const cd = (spellId: string, spellName: string): IMajorCooldownInfo => ({
    spellId,
    spellName,
    tag: "Defensive",
    cooldownSeconds: 180,
    maxChargesDetected: 1,
    casts: [],
    availableWindows: [],
    neverUsed: true,
  });
  const snapshot = (
    ownerUnit: unknown,
    extra: Partial<Parameters<typeof buildResourceSnapshot>[0]> = {},
  ) =>
    buildResourceSnapshot({
      timeSeconds: 374.6,
      ownerCDs: [cd("388615", "Restoral"), cd("115203", "Fortifying Brew")],
      ownerName: "Monk-Realm",
      ownerSpec: "Mistweaver Monk",
      teammateCDs: [],
      ccTrinketSummaries: [],
      enemyCDTimeline: { players: [], alignedBurstWindows: [] },
      matchStartMs: T0,
      ownerUnit: ownerUnit as never,
      ...extra,
    });

  it("prints only a definite shortfall when Rejuvenation's debit is uncertain", () => {
    const line = (current: number) => snapshot({
      id: "self", spec: "105", damageIn: [], absorbsIn: [], auraEvents: [],
      advancedActions: [{ ...mana(374, current), advancedActorId: "self",
        logLine: { timestamp: T0 + 374000, lineIndex: 1 } }],
      spellCastEvents: [{ srcUnitId: "self", spellId: "774", powerCosts: [{ type: 0, cost: 4725 }],
        logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: T0 + 374000, lineIndex: 1 } }],
    }, { ownerSpec: "Restoration Druid", ownerCDs: [cd("740", "Tranquility")] });
    expect(line(5000)).toContain("[RES] rdy:Tranquility(no mana)  cd:—");
    expect(line(12000)).toContain("rdy:Tranquility  cd:—");
    expect(line(30000)).toContain("rdy:Tranquility  cd:—");
  });

  it("55b830df round 3, 2:34 death: Shadow Mend spent the mana for Leap of Faith", () => {
    const points = [[152959,14154,"186263",10000],[154623,6311,"47540",3200]] as const;
    const priest = {
      id:"payer", spec:"256", damageIn:[], absorbsIn:[], auraEvents:[],
      advancedActions:points.map(([ms,value],lineIndex)=>({
        ...mana(ms/1000,value),advancedActorId:"payer",
        logLine:{event:"ADVANCED_SAMPLE",timestamp:T0+ms,lineIndex},
      })),
      spellCastEvents:points.map(([ms,,spellId,cost],lineIndex)=>({
        spellId,srcUnitId:"payer",powerCosts:[{type:0,cost}],
        logLine:{event:LogEvent.SPELL_CAST_SUCCESS,timestamp:T0+ms,lineIndex},
      })),
    };
    expect(snapshot(priest,{timeSeconds:154, ownerSpec:"Discipline Priest",
      ownerCDs:[cd("73325","Leap of Faith")]})).toContain("Leap of Faith(no mana 4.2k/6.5k)");
  });

  it("full form: the unaffordable cooldown stays ready and is tagged with mana / cost at the rendered second", () => {
    // the reading of the rendered second 374 (not of 374.6)
    const line = snapshot(owner([mana(374, 6_055), mana(374.6, 200_000)]));
    expect(line).toContain("rdy:Restoral(no mana 6.1k/10.9k),Fortifying Brew");
  });

  it("delta form: the tag rides on the +added entry; the delta keys are the bare names", () => {
    const line = snapshot(owner([mana(374, 6_055)]), {
      prevReadyNames: ["Fortifying Brew"],
    });
    expect(line).toContain("rdy:Δ +Restoral(no mana 6.1k/10.9k)");
    // already-ready and unchanged → nothing re-printed
    expect(
      snapshot(owner([mana(374, 6_055)]), {
        prevReadyNames: ["Restoral", "Fortifying Brew"],
      }),
    ).not.toContain("no mana");
    expect(
      computeReadyNames(
        374,
        [cd("388615", "Restoral"), cd("115203", "Fortifying Brew")],
        [],
      ),
    ).toEqual(["Restoral", "Fortifying Brew"]);
  });

  it("enough mana, no reading, or a spell without a mana cost → no tag (fail open)", () => {
    expect(snapshot(owner([mana(374, 200_000)]))).toContain(
      "rdy:Restoral,Fortifying Brew",
    );
    expect(snapshot(owner([]))).toContain("rdy:Restoral,Fortifying Brew");
  });
});

describe("F20 D24 / D25 — the [RES] enemy: column", () => {
  const press = (
    spellId: string,
    spellName: string,
    castTimeSeconds: number,
    buffEndSeconds: number,
  ) => ({
    spellId,
    spellName,
    castTimeSeconds,
    cooldownSeconds: 120,
    availableAgainAtSeconds: castTimeSeconds + 120,
    dangerWeight: 1,
    buffEndSeconds,
  });
  const row = (
    timeSeconds: number,
    offensiveCDs: ReturnType<typeof press>[],
  ): string =>
    buildResourceSnapshot({
      timeSeconds,
      ownerCDs: [],
      ownerName: "Owner-Realm",
      ownerSpec: "Holy Priest",
      teammateCDs: [],
      ccTrinketSummaries: [],
      enemyCDTimeline: {
        players: [
          {
            playerName: "Dh-Realm",
            specName: "Devourer Demon Hunter",
            offensiveCDs,
          },
        ],
        alignedBurstWindows: [],
      } as unknown as IEnemyCDTimeline,
    });

  it("D24: a re-press that refreshes the running aura is one window with the latest end (1263fff6 1:41 + 1:45 Soul Immolation)", () => {
    const line = row(106.6, [
      press("1241937", "Soul Immolation", 101.75, 110.77),
      press("1241937", "Soul Immolation", 105.26, 110.77),
    ]);
    expect(line).toContain(
      "enemy:Soul Immolation/Devourer Demon Hunter(5s left)",
    );
    expect(line.match(/Soul Immolation/g)).toHaveLength(1);
  });

  it("D25: a press inside the row's own second is spent by it (pressSpentBy), not dropped by the floored row time (1263fff6 0:11 Avenging Wrath)", () => {
    // row at 11.85 floors to 11; the press at 11.10 is in that second
    const line = row(11.85, [press("454351", "Avenging Wrath", 11.1, 35.1)]);
    expect(line).toContain(
      "enemy:Avenging Wrath/Devourer Demon Hunter(24s left)",
    );
    // a press in the next second is not
    expect(
      row(10.9, [press("454351", "Avenging Wrath", 11.1, 35.1)]),
    ).not.toContain("enemy:");
  });
});

describe("F20 D23 — an override variant is its kit row's button in the enemy loadout", () => {
  it("Predator's Wake pressed under its own name adds no second entry beside The Hunt", () => {
    const owner = makeUnit("player-1", { name: "Player1" });
    const dh = makeUnit("enemy-1", {
      name: "Dh",
      spec: CombatUnitSpec.DemonHunter_Devourer,
    });
    const res = buildPlayerLoadout(
      owner,
      "Holy Priest",
      [],
      [],
      {
        players: [
          {
            playerName: "Dh",
            specName: "Devourer Demon Hunter",
            offensiveCDs: [
              {
                spellId: "1259431",
                spellName: "Predator's Wake",
                cooldownSeconds: 90,
                castTimeSeconds: 146,
                buffEndSeconds: 148,
                availableAgainAtSeconds: 236,
              },
            ],
          },
        ],
        alignedBurstWindows: [],
      } as unknown as IEnemyCDTimeline,
      [dh],
      [
        {
          player: dh,
          cds: [
            {
              spellId: "1246167",
              spellName: "The Hunt",
              cooldownSeconds: 90,
              maxChargesDetected: 1,
              casts: [],
              neverUsed: false,
            } as unknown as IMajorCooldownInfo,
          ],
        },
      ],
    );
    expect(res.text).toContain("The Hunt");
    expect(res.text).not.toContain("Predator's Wake");
  });
});

describe("T55 — a kit range's low end is the return the model gives the press", () => {
  it("Tree of Life under Control of the Dream: 17 guardians and a 15 s credit read [80–180s]", () => {
    const owner = makeUnit("player-1", { name: "Player1" });
    const druid = makeUnit("enemy-1", {
      name: "Druid",
      spec: CombatUnitSpec.Druid_Restoration,
    });
    // 605 s0/1-3: pressed 22.94 s and again 92.9 s later; the kit read
    // `[95–180s]`, the reductions walked from the full 180 s
    const fades = [
      29.7, 32.2, 40.9, 50.9, 52.3, 53.6, 58.1, 60.9, 66.4, 72.0, 76.4, 80.7,
      89.7, 90.9, 94.8, 100.9, 103.7,
    ];
    const kit = (idleCreditSeconds?: number) =>
      buildPlayerLoadout(
        owner,
        "Holy Priest",
        [],
        [],
        { players: [], alignedBurstWindows: [] } as unknown as IEnemyCDTimeline,
        [druid],
        [
          {
            player: druid,
            cds: [
              {
                spellId: "33891",
                spellName: "Incarnation: Tree of Life",
                cooldownSeconds: 180,
                maxChargesDetected: 1,
                casts: [
                  {
                    timeSeconds: 22.94,
                    reductions: fades.map((atSeconds) => ({
                      atSeconds,
                      seconds: 5,
                    })),
                    ...(idleCreditSeconds === undefined
                      ? {}
                      : // the ledger's own press: the credit and the model's
                        // return with it (`applyEventReductions`)
                        { idleCreditSeconds, cooldownSecondsOverride: 80.708 }),
                  },
                ],
                neverUsed: false,
              } as unknown as IMajorCooldownInfo,
            ],
          },
        ],
      ).text;
    expect(kit(15)).toContain("Incarnation: Tree of Life [80–180s");
    // no credit: the same walk from the full cooldown
    expect(kit()).toContain("Incarnation: Tree of Life [95–180s");
  });

  it("a free press is no return: Sprint under Time Spiral keeps the opener's 115 s (codex 85-tk-G-T55-1)", () => {
    const owner = makeUnit("player-1", { name: "Player1" });
    const rogue = makeUnit("enemy-1", {
      name: "Rogue",
      spec: CombatUnitSpec.Rogue_Outlaw,
    });
    // pressed at 10 s, 5 s taken off at 20 s (back at 125 s: 115 s), then a
    // Time Spiral free press at 63 s — the ledger copies the opener's
    // reductions onto it, and the model's time left there (125 − 63 = 62 s)
    // is what remains of the opener's cooldown, not a return
    const reductions = [{ atSeconds: 20, seconds: 5 }];
    const text = buildPlayerLoadout(
      owner,
      "Holy Priest",
      [],
      [],
      { players: [], alignedBurstWindows: [] } as unknown as IEnemyCDTimeline,
      [rogue],
      [
        {
          player: rogue,
          cds: [
            {
              spellId: "2983",
              spellName: "Sprint",
              cooldownSeconds: 120,
              maxChargesDetected: 1,
              casts: [
                // the ledger's own records (`applyEventReductions`, then
                // the free-press pass): the opener's realised return, and
                // the free press standing on what is left of it
                { timeSeconds: 10, reductions, cooldownSecondsOverride: 115 },
                {
                  timeSeconds: 63,
                  reductions,
                  freeRecast: true,
                  freeRecastOf: 10,
                  cooldownSecondsOverride: 62,
                },
              ],
              neverUsed: false,
            } as unknown as IMajorCooldownInfo,
          ],
        },
      ],
    ).text;
    expect(text).toContain("Sprint [115–120s");
  });

  it("a free press in the opener's own second does not answer for it (codex 85-tk-G-T55-1b)", () => {
    const owner = makeUnit("player-1", { name: "Player1" });
    const rogue = makeUnit("enemy-1", {
      name: "Rogue",
      spec: CombatUnitSpec.Rogue_Outlaw,
    });
    // pressed at 10 s, 5 s taken off at 20 s (back at 125 s: 115 s), then a
    // Time Spiral free press at 63 s — the ledger copies the opener's
    // reductions onto it, and the model's time left there (125 − 63 = 62 s)
    // is what remains of the opener's cooldown, not a return
    const reductions = [{ atSeconds: 20, seconds: 5 }];
    const text = buildPlayerLoadout(
      owner,
      "Holy Priest",
      [],
      [],
      { players: [], alignedBurstWindows: [] } as unknown as IEnemyCDTimeline,
      [rogue],
      [
        {
          player: rogue,
          cds: [
            {
              spellId: "2983",
              spellName: "Sprint",
              cooldownSeconds: 120,
              maxChargesDetected: 1,
              casts: [
                // the ledger's own records (`applyEventReductions`, then
                // the free-press pass): the opener's realised return, and
                // the free press standing on what is left of it
                { timeSeconds: 10.1, reductions, cooldownSecondsOverride: 115 },
                {
                  timeSeconds: 10.9,
                  reductions,
                  freeRecast: true,
                  freeRecastOf: 10.1,
                  cooldownSecondsOverride: 114.2,
                },
              ],
              neverUsed: false,
            } as unknown as IMajorCooldownInfo,
          ],
        },
      ],
    ).text;
    expect(text).toContain("Sprint [115–120s");
  });
  it("the opener of a used free-recast window is still asked for its return (codex 85-tk-G-T55-1c)", () => {
    const owner = makeUnit("player-1", { name: "Player1" });
    const rogue = makeUnit("enemy-1", {
      name: "Rogue",
      spec: CombatUnitSpec.Rogue_Outlaw,
    });
    // pressed at 10 s, 5 s taken off at 20 s (back at 125 s: 115 s), then a
    // Time Spiral free press at 63 s — the ledger copies the opener's
    // reductions onto it, and the model's time left there (125 − 63 = 62 s)
    // is what remains of the opener's cooldown, not a return
    const reductions = [{ atSeconds: 20, seconds: 5 }];
    const text = buildPlayerLoadout(
      owner,
      "Holy Priest",
      [],
      [],
      { players: [], alignedBurstWindows: [] } as unknown as IEnemyCDTimeline,
      [rogue],
      [
        {
          player: rogue,
          cds: [
            {
              spellId: "2983",
              spellName: "Sprint",
              cooldownSeconds: 120,
              maxChargesDetected: 1,
              casts: [
                // the ledger's own records (`applyEventReductions`, then
                // the free-press pass): the opener's realised return, and
                // the free press standing on what is left of it
                {
                  timeSeconds: 10.1,
                  reductions,
                  cooldownSecondsOverride: 115,
                  // the window the free press below used up
                  freeRecastUntil: 13.1,
                },
                {
                  timeSeconds: 10.9,
                  reductions,
                  freeRecast: true,
                  freeRecastOf: 10.1,
                  cooldownSecondsOverride: 114.2,
                },
              ],
              // recovery at twice the rate for 10 s: with the 5 s taken
              // off, only the model's own answer for the press carries both
              rateWindows: [{ fromSeconds: 20, toSeconds: 30, mult: 2 }],
              neverUsed: false,
            } as unknown as IMajorCooldownInfo,
          ],
        },
      ],
    ).text;
    // 120 − 5 − the 10 s the doubled rate recovered; each effect alone
    // reads 115 and 110
    expect(text).toContain("Sprint [105–120s");
  });
  const kitOfReturn = (cooldownSeconds: number, returned: number) => {
    const owner = makeUnit("player-1", { name: "Player1" });
    const rogue = makeUnit("enemy-1", {
      name: "Rogue",
      spec: CombatUnitSpec.Rogue_Outlaw,
    });
    return buildPlayerLoadout(
      owner,
      "Holy Priest",
      [],
      [],
      { players: [], alignedBurstWindows: [] } as unknown as IEnemyCDTimeline,
      [rogue],
      [
        {
          player: rogue,
          cds: [
            {
              spellId: "2983",
              spellName: "Sprint",
              cooldownSeconds,
              maxChargesDetected: 1,
              casts: [
                // 7da6cb8d r1's shape: a 60 s cooldown with nine 1 s
                // reductions, 51 s exactly — the ledger's realised return
                // for the press is 50.99999999999999 in floats
                {
                  timeSeconds: 62.016,
                  reductions: [{ atSeconds: 70, seconds: 9 }],
                  cooldownSecondsOverride: returned,
                  freeRecastUntil: 65,
                },
              ],
              neverUsed: false,
            } as unknown as IMajorCooldownInfo,
          ],
        },
      ],
    ).text;
  };
  it("a return a hair under a whole second is that second (codex 85-tk-G-T55-1d: 50.99999999999999 printed 50)", () => {
    expect(kitOfReturn(60, 50.99999999999999)).toContain("Sprint [51–60s");
  });
  it("a real fraction under a whole second stays under it (codex 85-tk-G-T55-1e: 141 − 1/3,800,000 s is 140)", () => {
    expect(kitOfReturn(180, 140.9999997368421)).toContain("Sprint [140–180s");
    expect(kitOfReturn(60, 50.999)).toContain("Sprint [50–60s");
  });
});
