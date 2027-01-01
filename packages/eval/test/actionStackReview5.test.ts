/**
 * What the two worlds (`worldViolations`) found on real logs that neither
 * review had (2026-12-31), as seeds: the card about something else went on
 * speaking for a button nothing proves. Red on d2fbd3e77, all three.
 */
import { extractCandidateFindings } from "@gladlog/analysis/src/analysis/candidateFindings";
import { kickPriorityMissedEvents } from "@gladlog/analysis/src/analysis/candidates/kickPriority";
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
} from "@gladlog/parser-compat";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { makeAdvancedAction } from "../../analysis/test/ported/testHelpers";
import {
  FOE,
  HERO,
  round,
  START,
} from "../../analysis/test/support/stackRounds";
import { type Force, restoreStack, ruled } from "./support/forcedStack";
import {
  BARK,
  eatenByWarrior,
  healedDruid,
  KICK_ID,
  kicksOn,
  placed,
  press,
  REF,
} from "./support/stage3Rounds";

beforeAll(() => ensureAnalysisData());
afterEach(restoreStack);

const ofType = (combat: AtomicArenaCombat, type: string) => () =>
  extractCandidateFindings(combat as never, HERO).filter(
    (c) => c.type === type,
  );

describe("危机说明的「Cooldown list」", () => {
  const CLOAK = "31224";
  /** hit to 35% at 130 s, Kidney Shot a second later, dead at 138 s; the
   * ledger has Cloak back at 121 s */
  const dies = () => {
    const hits = [129, 130, 130.5, 132, 134, 136, 138].map((s) => ({
      ...makeAdvancedAction(START + s * 1000, 0, 0),
      logLine: { event: "SPELL_DAMAGE", timestamp: START + s * 1000 },
      effectiveAmount: -30_000,
      amount: 30_000,
      srcUnitId: FOE,
      srcUnitName: FOE,
      destUnitId: HERO,
      destUnitName: HERO,
      spellId: "116",
      spellName: "Frostbolt",
      spellSchoolId: "16",
    }));
    return round(
      {
        spec: CombatUnitSpec.Rogue_Assassination,
        class: CombatUnitClass.Rogue,
        info: {
          teamId: "0",
          talents: [{ id1: 90697, id2: 112585, count: 1 }],
        },
        advancedActions: [
          ...placed(HERO, 0, 0, 100, 140).slice(0, 130),
          ...placed(HERO, 0, 0, 35, 140).slice(130, 138),
        ] as never,
        spellCastEvents: [press(CLOAK, 1), press("408", 131, HERO, FOE)],
        damageIn: hits as never,
        deathRecords: [{ timestamp: START + 138_000 }] as never,
      },
      { endS: 139 },
    );
  };
  it("列的是不明的斗篷:整条说明撤掉;有证据才留", () => {
    const combat = dies();
    const read = ofType(combat, "death");
    const says =
      (cloak: "ready" | "down" | "unknown"): Force =>
      (id) =>
        id === CLOAK ? cloak : undefined;
    const said = (c: { decisionNotes?: string[] } | undefined) =>
      (c?.decisionNotes ?? []).filter((n) => n.includes("Cooldown list"));
    const shown = ruled(says("ready"), read, combat);
    expect(shown.reports).toEqual([]);
    expect(said(shown.drop[0])).toHaveLength(1);
    expect(said(shown.drop[0])[0]).toContain("Cloak of Shadows");
    const got = ruled(says("unknown"), read, combat);
    expect(said(got.accuse[0])).toHaveLength(1);
    expect(got.reports).toEqual([]);
    expect(got.drop).toHaveLength(1);
    expect(said(got.drop[0])).toEqual([]);
  });
});

it("「其他人都断不了」:队友的断法不明就不说", () => {
  const MATE_R = "Player-1-00000004";
  const combat = healedDruid({
    spellCastEvents: [press(KICK_ID, 20, HERO, FOE)],
  });
  combat.units[MATE_R] = Object.assign({}, combat.units[HERO]!, {
    id: MATE_R,
    name: "Mate-R-US",
    // on cooldown in the ledger
    spellCastEvents: [press(KICK_ID, 66, MATE_R, FOE)],
    advancedActions: placed(MATE_R, 0, 1),
  });
  const read = () =>
    kickPriorityMissedEvents(
      kicksOn(combat, [HERO, MATE_R]),
      { id: HERO, name: "H" },
      { lookup: () => REF },
    );
  const says =
    (mate: "ready" | "down" | "unknown"): Force =>
    (id, unitId) =>
      id === BARK
        ? "down"
        : id !== KICK_ID
          ? undefined
          : unitId === HERO
            ? "ready"
            : mate;
  const got = ruled(says("unknown"), read, combat);
  expect(got.accuse[0]!.facts.othersFeasible).toBe("none");
  expect(got.ready[0]!.facts.othersFeasible).toBe("Mate-R-US");
  expect(got.reports).toEqual([]);
  expect(got.drop[0]!.facts.othersFeasible).toBeUndefined();
  const shut = ruled(says("down"), read, combat);
  expect(shut.reports).toEqual([]);
  expect(shut.drop[0]!.facts.othersFeasible).toBe("none");
});

it("「某突进好了」所以不劝站远:突进不明就不点它的名", () => {
  const [CHARGE, LEAP, PUMMEL] = ["100", "6544", "6552"];
  const combat = eatenByWarrior({ charge: 10, leap: 45 });
  const read = ofType(combat, "kick-eaten");
  const says =
    (charge: "ready" | "down" | "unknown"): Force =>
    (id, unitId) =>
      unitId !== FOE
        ? undefined
        : id === CHARGE
          ? charge
          : id === LEAP
            ? "down"
            : id === PUMMEL
              ? "ready"
              : undefined;
  const got = ruled(says("unknown"), read, combat);
  expect(got.accuse[0]!.facts.outRangeable).toBe("withhold (Charge ready)");
  expect(got.down[0]!.facts.outRangeable).toMatch(/^yes/);
  expect(got.reports).toEqual([]);
  // (no word on it: the legend reads that as "do not coach out-ranging")
  expect(got.drop[0]!.facts.outRangeable).toBeUndefined();
  const shown = ruled(says("ready"), read, combat);
  expect(shown.reports).toEqual([]);
  expect(shown.drop[0]!.facts.outRangeable).toBe("withhold (Charge ready)");
});
