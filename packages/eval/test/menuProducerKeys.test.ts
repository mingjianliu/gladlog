import { buildFindingsPrompt } from "@gladlog/analysis";
import { cdWasteEvents } from "@gladlog/analysis/src/analysis/candidateFindings";
import {
  BACKLASH_WORTH_MIN_DOTS,
  backlashDispelEvents,
  backlashDispelWindowEvents,
  type IBacklashDispelPoint,
} from "@gladlog/analysis/src/analysis/candidates/backlashDispel";
import {
  cdHoardedEvents,
  type SpendableDefensiveCd,
} from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";
import {
  type IKickPriorityPoint,
  type KickPriorityFriend,
  kickPriorityMissedEvents,
  kickPriorityTeamEvents,
} from "@gladlog/analysis/src/analysis/candidates/kickPriority";
import {
  MENU_FACT_KEYS,
  MENU_TYPES,
} from "@gladlog/analysis/src/context/promptCarrierGrammar";
import {
  lookupBacklashPrior,
  lookupBacklashWorth,
} from "@gladlog/analysis/src/data/backlashDispelPrior";
import * as priors from "@gladlog/analysis/src/data/backlashDispelPrior";
import { lookupKickPriorityPrior } from "@gladlog/analysis/src/data/kickPriorityPrior";
import { expect, it, vi } from "vitest";

import * as gates from "../src/quality/promptQualityCheck";

type Candidate = Parameters<typeof buildFindingsPrompt>[0][number];

function verify(kind: keyof typeof MENU_FACT_KEYS, events: Candidate[]) {
  const keys = new Set<string>();
  for (const event of events) {
    expect(event.type).toBe(MENU_TYPES[kind]);
    const lines = buildFindingsPrompt([event], "", "").split("\n");
    const row = lines.find((l) => l.includes(" type=" + event.type + " "))!;
    for (const key of Object.keys(event.facts)) {
      expect(row).toContain(key + "=");
      keys.add(key);
    }
    const extra: Record<string, string> = { unregisteredFact: "1" };
    expect(() =>
      buildFindingsPrompt(
        [{ ...event, facts: { ...event.facts, ...extra } }],
        "",
        "",
      ),
    ).toThrow("unknown menu fact");
    const gate =
      kind === "waste"
        ? gates.checkCdWasteReadScope
        : kind === "backlash" || kind === "backlashWindow"
          ? gates.checkBacklashRefConsistency
          : gates.checkKickPriorityRefConsistency;
    const evidence: string[] =
      kind === "waste"
        ? [
            "1:41 [MATCH END] damp: 9% (the log runs on to 3:00; nothing after this death is read)",
          ]
        : [];
    if (kind === "backlash") {
      evidence.push(
        '<unit id="1" name="Dps" spec="Mage" role="teammate"/>',
        '<unit id="2" name="Mate" spec="Mage" role="teammate"/>',
        "1:10  [CC ON TEAM]   2(Mage) ← Fear (by 3(Warlock)) | 6s [DR: Disorient Full]",
      );
      for (const [key, value] of Object.entries({
        cdCcTarget: "Dps",
        cdCcSpell: "Hex",
        cdCcT: "69",
        cdCcDr: "Half",
        cdCcBlockedS: "7",
      })) {
        const bad = row.replace(new RegExp(key + "=[^,}]+"), key + "=" + value);
        expect(gate([...evidence, bad]).join()).toContain("cdCc");
      }
      expect(
        gate([...evidence, row.replace(", cdCcT=70", "")]).join(),
      ).toContain("cdCc");
      expect(gate([...evidence.slice(0, 2), row]).join()).toContain("cdCc");
    }
    if (kind === "priorityMissed" || kind === "priorityTeam") {
      evidence.push(
        '<unit id="1" name="Priest" spec="Priest" role="enemy"/>',
        '<unit id="2" name="Mage" spec="Mage" role="enemy"/>',
        '<unit id="3" name="Me" spec="Mage" role="log owner"/>',
      );
      expect(
        gate([...evidence, row.replace("target=Mage", "target=Me")]).join(),
      ).toContain("target");
    }
    expect(gate([...evidence, row], (c) => expect(c.checked).toBe(1))).toEqual(
      [],
    );
    if (kind === "backlash") {
      const cleanse =
        "1:05  [CLEANSE]   1(Priest) dispelled Unstable Affliction off 2(Mage) (Cleanse)";
      const counts: number[] = [];
      expect(
        gates.checkBacklashDispelWasPressed([cleanse, row], (c) =>
          counts.push(c.checked ?? 0),
        ),
      ).toEqual([]);
      expect(counts).toEqual([1]);
    }
    const key =
      kind === "waste"
        ? "readTo"
        : kind === "backlash"
          ? "refN"
          : kind === "backlashWindow"
            ? "refND"
            : "refNCompleted";
    const bad = row.replace(key + "=", key + "=999");
    expect(gate([...evidence, bad]).join()).toContain(key);
    expect(gate([...evidence, bad.replace("type=", "TYPE=")]).join()).toContain(
      "格式错误",
    );
  }
  expect(keys).toEqual(MENU_FACT_KEYS[kind]);
}

it("serializes both priority variants including pets and grouped casts", () => {
  const owner = { id: "P1", name: "Rogue" };
  const friend = (
    over: Partial<KickPriorityFriend> = {},
  ): KickPriorityFriend => ({
    id: owner.id,
    name: owner.name,
    kickSpellId: "1766",
    kickSpellName: "Kick",
    cdRemainingS: 0,
    neverObserved: false,
    locked: false,
    distanceYd: 4,
    inRange: true,
    feasible: true,
    reachableBeforeLanding: true,
    rootedThroughCast: false,
    rangeYd: 5,
    reachYd: 12,
    kickReadyForS: 20.4,
    ...over,
  });
  const point = (
    over: Partial<IKickPriorityPoint> = {},
  ): IKickPriorityPoint => ({
    healerId: "E3",
    healerName: "Priest",
    spellId: "2061",
    spellName: "Flash Heal",
    castStartS: 100,
    castEndS: 101.6,
    durationS: 1.6,
    outcome: "completed",
    interruptedById: null,
    interruptedByName: null,
    targetId: "E1",
    targetName: "Mage",
    targetHpPct: 32,
    healAmount: 900_000,
    healOtherName: null,
    healOtherAmount: 0,
    healCasts: 1,
    windowFromS: 95,
    windowToS: 110,
    friends: [friend()],
    ...over,
  });
  const probes = {
    lookup: lookupKickPriorityPrior,
    ownerBusyWith: () => "Heal",
  };
  verify("priorityMissed", [
    ...kickPriorityMissedEvents([point({ healCasts: 2 })], owner, probes),
    ...kickPriorityMissedEvents(
      [
        point({
          friends: [
            friend({
              kickerPet: "Felhunter",
              kickSpellName: "Spell Lock",
              kickSpellId: "19647",
            }),
          ],
        }),
      ],
      owner,
      probes,
    ),
  ]);
  verify(
    "priorityTeam",
    kickPriorityTeamEvents(
      [point({ healCasts: 2, friends: [friend({ id: "P2", name: "Mate" })] })],
      owner,
      probes,
    ),
  );
});
it("serializes backlash decisions, control cost and both opportunity branches", () => {
  const UA = "1259790";
  const VT = "34914";
  const owner = { id: "P1", name: "Healer" };

  function point(
    over: Partial<IBacklashDispelPoint> = {},
  ): IBacklashDispelPoint {
    return {
      spellId: UA,
      spellName: "Unstable Affliction",
      casterId: "E1",
      targetId: "P2",
      targetName: "Dps",
      targetHealer: false,
      applyS: 60,
      auraEndS: 72,
      available: true,
      availableDispellerIds: [owner.id],
      dispelled: true,
      dispelS: 65,
      dispellerId: owner.id,
      dispellerName: owner.name,
      dispellerHealer: true,
      dispelSpellName: "Cleanse",
      t0S: 65,
      stacks: 1,
      coRemoved: [{ spellName: "Corruption", priority: "Low" }],
      coRemovedCritical: false,
      targetHpPct: 90,
      backlashLanded: true,
      immuneBuffIds: [],
      refDispellerId: owner.id,
      refDispellerBuffIds: [],
      dispellerDmgBefore: 20_000,
      dispellerDmgAfter: 240_000,
      healerHealBefore: 300_000,
      healerHealAfter: 150_000,
      dotCountPre: 3,
      casterDmgAfter: 120_000,
      cdCcHit: null,
      ...over,
    };
  }
  const left = (over: Partial<IBacklashDispelPoint> = {}) =>
    point({
      spellId: VT,
      spellName: "Vampiric Touch",
      dispelled: false,
      dispelS: null,
      dispellerId: null,
      dispellerName: null,
      dispellerHealer: null,
      dispelSpellName: null,
      backlashLanded: null,
      dispellerDmgBefore: null,
      dispellerDmgAfter: null,
      coRemoved: [],
      t0S: 65,
      targetHpPct: 50,
      dotCountPre: BACKLASH_WORTH_MIN_DOTS,
      ...over,
    });
  const probes = {
    lookup: lookupBacklashPrior,
    lookupWorth: lookupBacklashWorth,
  };
  verify(
    "backlash",
    backlashDispelEvents(
      [
        point({
          cdCcHit: {
            targetName: "Mate",
            spellName: "Fear",
            atS: 70,
            durationS: 6,
            drLevel: "Full",
            blockedS: 0.328,
          },
        }),
      ],
      owner,
      probes,
    ),
  );
  // The shipped VT table has no eligible opportunity cell. Inject a
  // reference through the producer probe and the same lookup in the gate.
  const synthetic = {
    spellId: VT,
    nD: 466,
    nL: 10522,
    deathDPct: 5,
    deathLPct: 12,
    netK: 65,
  };
  const testRef = {
    ...lookupBacklashPrior(UA)!,
    spellId: VT,
    backlashKind: "horror" as const,
    backlashS: 3,
  };
  const fixtures = { lookup: () => testRef, lookupWorth: () => synthetic };
  const windows = [
    ...backlashDispelWindowEvents([left()], owner, fixtures),
    ...backlashDispelWindowEvents(
      [left({ targetHpPct: 85, dotCountPre: 1, immuneBuffIds: ["642"] })],
      owner,
      fixtures,
    ),
  ];
  expect(windows.map((e) => e.facts.reason)).toEqual(["worth", "immune"]);
  const spy = vi
    .spyOn(priors, "lookupBacklashWorth")
    .mockReturnValue(synthetic);
  try {
    verify("backlashWindow", windows);
  } finally {
    spy.mockRestore();
  }
});
it("serializes whole-round costs, attempts and read limits", () => {
  verify(
    "waste",
    cdWasteEvents(
      ["1022", "642"].map((spellId) => ({
        spellId,
        spellName:
          spellId === "642" ? "Divine Shield" : "Blessing of Protection",
        neverUsed: true,
        isThroughput: false,
      })),
      { id: "a", name: "Me" },
      30,
      {
        rawStreams: {
          available: true,
          manaSamples: [],
          castFailed: [
            {
              tSeconds: 96.2,
              unitGuid: "a",
              spellId: 1022,
              spellName: "Blessing of Protection",
              reason: "Not yet recovered",
            },
          ],
        },
        untilS: 101,
        ownCastSuccessSeconds: [95.33],
      },
      { readToS: 101, logRanToS: 180 },
    ),
  );
});

it("covers optional hoard evidence after all conditional spreads", () => {
  const owner = { id: "a", name: "Me" };
  const mate = { id: "b", name: "Mate" };
  const cd = (
    spellId: string,
    spellName: string,
    casts: SpendableDefensiveCd["casts"],
    tag = "Defensive",
  ): SpendableDefensiveCd => ({
    spellId,
    spellName,
    casts,
    tag,
    cooldownSeconds: 180,
    neverUsed: !casts.length,
  });
  const rows = cdHoardedEvents(
    [
      {
        own: false,
        crisisUnit: mate,
        points: [
          {
            tSec: 60,
            hpPct: 30,
            dmg2s: 0.3,
            attackers2s: 1,
            enemyBurst: false,
            inCC: false,
            dangerous: true,
          },
        ],
      },
    ],
    [
      cd("33206", "Pain Suppression", [
        { timeSeconds: 67, targetName: "Mate" },
      ]),
      cd("1022", "Blessing of Protection", [
        { timeSeconds: 25, targetName: "Me" },
      ]),
      cd("47788", "Guardian Spirit", [
        { timeSeconds: 61, targetName: "Third" },
      ]),
      cd("107574", "Avatar", [{ timeSeconds: 59 }], "Offensive"),
    ],
    owner,
    undefined,
    {
      available: true,
      manaSamples: [],
      castFailed: [33206, 1022].map((spellId) => ({
        tSeconds: 61.5,
        unitGuid: "a",
        spellId,
        spellName:
          spellId === 33206 ? "Pain Suppression" : "Blessing of Protection",
        reason: "Not yet recovered",
      })),
    },
    [],
    () => true,
    undefined,
    () => ({
      blocks: [{ spellId: "853", fromS: 62, toS: 63, lockout: false }],
      freeAfterS: 3,
      freeLongestS: 2,
      endS: 64,
    }),
    [
      { unit: mate, cds: [], returns: [{ atS: 62, name: "Alter Time" }] },
      {
        unit: { id: "c", name: "Third" },
        cds: [],
        redirects: [{ atS: 61, name: "Intervene", onUnitId: "b" }],
      },
    ],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => ({
      kind: "samples",
      total: 2,
      outOfReach: 1,
      blocked: 0,
      missing: 0,
    }),
  );
  expect(rows).toHaveLength(1);
  const event = rows[0]!;
  expect(new Set(Object.keys(event.facts))).toEqual(MENU_FACT_KEYS.hoarded);
  const lines = buildFindingsPrompt(rows, "", "").split("\n");
  for (const gate of [
    gates.checkCdHoardedOwnerFree,
    gates.checkCdHoardedAttemptInWindow,
  ])
    expect(gate(lines, (c) => expect(c.checked).toBe(1))).toEqual([]);
  const extra: Record<string, string> = { unregisteredFact: "1" };
  expect(() =>
    buildFindingsPrompt(
      [{ ...event, facts: { ...event.facts, ...extra } }],
      "",
      "",
    ),
  ).toThrow("unknown menu fact");
});
