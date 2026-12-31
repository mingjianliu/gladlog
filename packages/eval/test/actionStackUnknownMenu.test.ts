/**
 * What an unknown may do to a menu (`policyMenus.ts`), on the reproductions of
 * the round-2 review (part B, P1-2 … P1-5). `it.fails` = red today.
 */
import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { cdWasteEvents } from "@gladlog/analysis/src/analysis/candidateFindings";
import { missedSyncWindowEvents } from "@gladlog/analysis/src/analysis/candidates/cooldownTiming";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { kickersAtCastStart } from "@gladlog/analysis/src/utils/ccTrinketAnalysis";
import {
  asAccusation,
  registerStackProvider,
  type StackAnswer,
  stackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { makeAuraEvent } from "../../analysis/test/ported/testHelpers";
import {
  entryOf,
  FOE,
  HERO,
  MATE,
  round,
  START,
} from "../../analysis/test/support/stackRounds";
import {
  demoteViolations,
  pairById,
  strengthened,
} from "../src/actionStack/policyMenus";

let restore = () => {};
beforeAll(() => ensureAnalysisData());
afterEach(() => {
  restore();
  restore = () => {};
});
/** the ledger's menu, and the one `drop` leaves when `unknownAt` is unknown */
function menus(
  unknownAt: (spellId: string, ms: number) => boolean,
  read: () => CandidateEvent[],
) {
  const off = read();
  const real = stackProvider();
  const unknown: StackAnswer = { state: "unknown", code: "forced" };
  registerStackProvider({
    ...real,
    cooldown: (_r, _u, id, ms) => (unknownAt(id, ms) ? unknown : undefined),
    spans: (r, _u, id) =>
      unknownAt(id, r.combat.startTime)
        ? [{ fromMs: r.combat.startTime, ...unknown }]
        : undefined,
  });
  restore = setActionStack("A", { unknown: "drop" });
  try {
    return { off, drop: asAccusation(read) };
  } finally {
    registerStackProvider(real);
  }
}

const card = (over: Partial<CandidateEvent>): CandidateEvent => ({
  id: "a",
  type: "cd-hoarded",
  t: 20,
  unitNames: ["h"],
  facts: { t: "20", readyCds: "A; B" },
  ...over,
});

describe("尺子自己", () => {
  it("只许少一张卡,或一张卡少点几个按钮", () => {
    const two = card({ spell: "A", spellId: "1" });
    const one = card({ spell: "B", spellId: "2", facts: { t: "20", readyCds: "B" } });
    expect(strengthened([two], [])).toEqual([]);
    expect(strengthened([two], [one])).toEqual([]);
    const what = (menu: CandidateEvent[]) =>
      strengthened([two], menu).map((v) => v.field ?? v.what);
    expect(what([card({ facts: { t: "20", readyCds: "C" } })])).toContain("readyCds");
    expect(what([card({ facts: { t: "20", readyCds: "A; B", othersFeasible: "x" } })])).toContain(
      "othersFeasible",
    );
    expect(what([two, card({ id: "b" })])).toEqual(["new-card"]);
  });
  it("责任转移也是多出来的卡", () => {
    const missed = card({ id: "kick-priority-missed:h:20", type: "kick-priority-missed" });
    const team = card({ id: "kick-priority-team:h:20", type: "kick-priority-team" });
    expect(strengthened([missed], [team])).toMatchObject([
      { what: "new-card", type: "kick-priority-team" },
    ]);
  });
  it("同一个 id 的两张卡各自配对,不互相盖掉", () => {
    const pairs = pairById([card({}), card({ t: 30 })], [card({})]);
    expect(pairs.map((p) => [p.a?.t, p.b?.t, p.shared])).toEqual([
      [20, 20, true],
      [30, undefined, true],
    ]);
  });
  it("降级 = 照旧的卡加标记,且恰好标在撤卡拿走的那些上", () => {
    const [a, b] = [card({}), card({ id: "b" })];
    const marked = { ...b, readiness: "unverified" as const, unverified: { buttons: ["A"], facts: [] } };
    expect(demoteViolations([a, b], [a, marked], [a])).toEqual([]);
    expect(demoteViolations([a, b], [a, b], [a])).toHaveLength(1);
    expect(demoteViolations([a, b], [a, marked], [a, b])).toHaveLength(1);
    // B5: marked, and no button named
    expect(
      demoteViolations([b], [{ ...marked, unverified: { buttons: [], facts: [] } }], []),
    ).toMatchObject([{ field: ".unverified" }]);
  });
});

const paladin = {
  spec: CombatUnitSpec.Paladin_Holy,
  class: CombatUnitClass.Paladin,
  info: { teamId: "0", talents: [{ id1: 81616, id2: 102604, count: 1 }] },
};
const priest = {
  spec: CombatUnitSpec.Priest_Shadow,
  class: CombatUnitClass.Priest,
  info: { teamId: "0", talents: [{ id1: 82665, id2: 103808, count: 1 }] },
};
const INFUSION = "10060";
const BLOOD_FURY = "20572";

describe("B 段复现:撤卡只减不增", () => {
  it.fails("B2 未知的敌方打断从起读时的打断者里消失", () => {
    const mage = {
      spec: CombatUnitSpec.Mage_Frost,
      class: CombatUnitClass.Mage,
    };
    const combat = round(paladin);
    const foe = Object.assign(combat.units[FOE]!, mage);
    const count = () =>
      kickersAtCastStart({
        enemies: [foe],
        castStartMs: START + 20_000,
        kickMs: START + 20_500,
        roundUnits: Object.values(combat.units),
        roundCombat: combat,
        hostileToEnemies: new Set([HERO, MATE]),
      }).kickers.length;
    const n = menus(
      () => true,
      () => Array.from({ length: count() }, () => card({})),
    );
    expect(n.off).toHaveLength(1);
    expect(n.drop).toHaveLength(1);
  });

  it.fails("B3 共用冷却:被拒的那一下跟着未知的按钮一起没了", () => {
    const combat = round(paladin);
    const cds = () =>
      ["1022", "204018"].map((id) => ({
        ...entryOf(combat, id),
        tag: "Defensive" as const,
      }));
    const { off, drop } = menus(
      (id) => id === "204018",
      () =>
        cdWasteEvents(cds(), combat.units[HERO]!, null, {
          rawStreams: {
            available: true,
            manaSamples: [],
            castFailed: [
              {
                tSeconds: 24.7,
                unitGuid: HERO,
                spellId: 204018,
                spellName: "Blessing of Spellwarding",
                reason: "Can't do that while stunned",
              },
            ],
          },
          untilS: 60,
        }),
    );
    expect(off[0]!.facts.attempted).toBeDefined();
    expect(strengthened(off, drop)).toEqual([]);
  });

  const sync = (
    combat: AtomicArenaCombat,
    ids: string[],
    locks: [number, number, string][],
    refused?: { id: string; tS: number },
  ) => {
    const owner = combat.units[HERO]!;
    return missedSyncWindowEvents(
      locks.map(([fromSeconds, toSeconds, spellName]) => ({
        fromSeconds,
        toSeconds,
        spellName,
        spellId: spellName,
        healerName: "H1",
      })),
      ids.map((id) => ({
        ...entryOf(combat, id),
        owner,
        ownerEnemyIds: new Set([FOE]),
        matchStartMs: combat.startTime,
        roundUnits: Object.values(combat.units),
      })) as never,
      {
        enemyMinHpPctAt: () => 50,
        enemyDeathS: [],
        ownerId: HERO,
        ownerName: owner.name,
        ownerRefusedAt: (wanted: readonly string[], from: number, to: number) =>
          refused &&
          wanted.includes(refused.id) &&
          refused.tS >= from &&
          refused.tS <= to
            ? [{ spellName: refused.id, tS: refused.tS, why: "not ready yet" }]
            : [],
        ref: {
          cellKey: "3v3",
          nEntered: 174,
          killEnteredPct: 18,
          nUnentered: 174,
          killUnenteredPct: 8,
        },
      } as never,
    );
  };

  it.fails("B4 第一个起点未知:改从第二个起点算,凭空多一张", () => {
    const stun = (event: LogEvent, s: number) =>
      makeAuraEvent(event, "118", START + s * 1000, FOE, HERO, "DEBUFF");
    const combat = round({
      ...priest,
      auraEvents: [
        stun(LogEvent.SPELL_AURA_APPLIED, 40),
        stun(LogEvent.SPELL_AURA_REMOVED, 44),
      ],
    });
    combat.units[FOE]!.reaction = CombatUnitReaction.Hostile;
    const { off, drop } = menus(
      (_id, ms) => ms < START + 43_000,
      () =>
        sync(combat, [INFUSION], [
          [40, 44, "Fear"],
          [44, 46, "Blind"],
        ]),
    );
    expect(off).toHaveLength(0);
    expect(strengthened(off, drop)).toEqual([]);
  });

  it.fails("B5 未知的那个按钮带走了锁内被拒的尝试", () => {
    const combat = round(priest);
    const { off, drop } = menus(
      (id) => id === BLOOD_FURY,
      () =>
        sync(combat, [INFUSION, BLOOD_FURY], [[40, 44, "Fear"]], {
          id: BLOOD_FURY,
          tS: 41,
        }),
    );
    expect(off[0]!.facts.refusedInLock).toBeDefined();
    expect(drop).toHaveLength(1);
    expect(strengthened(off, drop)).toEqual([]);
  });
});
