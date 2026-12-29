import { CombatUnitSpec } from "@gladlog/parser-compat";

import { buildMatchTimeline } from "../src/context/matchTimeline";
import { RES_READY_SCOPE_LEGEND } from "../src/context/timelineSections/formatTimeline";
import { makeUnit } from "./ported/testHelpers";

// Advice repair 02 (C9): `rdy:` was legended as "abilities READY then" with
// nothing saying it is a cooldown reading — a spender listed at 23 of its 25
// rage, a button whose holder sat in a Polymorph, and a finisher with no combo
// points left were all read as pressable.
describe("[RES] 图例说明就绪只是冷却读数", () => {
  const render = (): string => {
    const owner = makeUnit("PlayerYou", { spec: CombatUnitSpec.Priest_Holy });
    const alice = makeUnit("Alice", {
      spec: CombatUnitSpec.Hunter_BeastMastery,
    });
    const bob = makeUnit("Bob", { spec: CombatUnitSpec.None });
    const charlie = makeUnit("Charlie", { spec: CombatUnitSpec.Mage_Fire });
    const enemyUnit = makeUnit("Enemy1", {
      spec: CombatUnitSpec.DemonHunter_Havoc,
    });

    const friends = [owner, alice, bob];
    const enemies = [enemyUnit];

    const playerIdMap = new Map<string, number>([
      ["PlayerYou", 0],
      ["Alice", 1],
      ["Bob", 2],
      ["Charlie", 3],
    ]);
    const enemyIdMap = new Map<string, number>([["Enemy1", 4]]);

    const teammateCDs = [
      {
        player: alice,
        spec: "Beast Mastery Hunter",
        cds: [
          {
            spellId: "19574",
            spellName: "Bestial Wrath",
            casts: [{ timeSeconds: 10 }],
          },
        ] as never,
      },
      {
        player: bob,
        spec: "Unknown",
        cds: [
          {
            spellId: "19574",
            spellName: "Bestial Wrath",
            casts: [{ timeSeconds: 20 }],
          },
        ] as never,
      },
      {
        player: charlie,
        spec: "Fire Mage",
        cds: [
          {
            spellId: "19574",
            spellName: "Bestial Wrath",
            casts: [{ timeSeconds: 30 }],
          },
        ] as never,
      },
    ];

    const timelineText = buildMatchTimeline({
      owner,
      ownerSpec: "Holy Priest",
      ownerCDs: [],
      teammateCDs,
      enemyCDTimeline: { players: [], alignedBurstWindows: [] } as never,
      ccTrinketSummaries: [],
      dispelSummary: {
        allyCleanse: [],
        ourPurges: [],
        hostilePurges: [],
        missedCleanseWindows: [],
        missedPurgeWindows: [],
      } as never,
      enemyDispelSummary: {
        allyCleanse: [],
        ourPurges: [],
        hostilePurges: [],
        missedCleanseWindows: [],
        missedPurgeWindows: [],
      } as never,
      enemyCCSummaries: [],
      friendlyDeaths: [],
      enemyDeaths: [],
      pressureWindows: [],
      healingGaps: [],
      friends,
      enemies,
      allUnits: [owner, alice, bob, charlie, enemyUnit],
      matchStartMs: 1000000,
      matchEndMs: 1060000,
      isHealer: true,
      playerIdMap,
      enemyIdMap,
      outgoingCCChains: [],
      criticalWindowSeconds: new Set<number>(),
    });

    return timelineText;
  };

  it("图例写明就绪不核对费用和持有者能否行动", () => {
    const lines = render().split("\n");
    const at = lines.findIndex((l) =>
      l.startsWith("  [RES] = the ledger at its second m:ss"),
    );
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBe(RES_READY_SCOPE_LEGEND);
  });

  it("说明点到费用、控制行和读条三件事，不把它们说成已核对", () => {
    expect(RES_READY_SCOPE_LEGEND).toMatch(/^ {4}\S/);
    expect(RES_READY_SCOPE_LEGEND).toContain("cooldown reading");
    expect(RES_READY_SCOPE_LEGEND).toContain("energy, rage, combo points");
    expect(RES_READY_SCOPE_LEGEND).toContain("its no-mana tag");
    // the tag's own legend is printed exactly when a row carries the tag
    // (F-C3) and is found by the tag's text: this line must not spell it
    expect(RES_READY_SCOPE_LEGEND).not.toContain("(no mana");
    expect(RES_READY_SCOPE_LEGEND).toContain("`cc:`");
    expect(RES_READY_SCOPE_LEGEND).toContain("global cooldown");
  });

  it("说明行不是账本行", async () => {
    const { isResRowLine } = await import("../src/context/resRow");
    expect(isResRowLine(RES_READY_SCOPE_LEGEND)).toBe(false);
  });
});
