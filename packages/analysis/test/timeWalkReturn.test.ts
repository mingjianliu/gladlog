import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CombatResult,
  CombatUnitClass,
  CombatUnitSpec,
  type IArenaMatch,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { chargesReadyCount } from "../src/context/resourceSnapshot";
import {
  EVENT_COOLDOWN_REDUCTIONS,
  eventTriggerTimesMs,
} from "../src/data/talentScriptedCooldowns";
import { cdAvailableAt, unitCooldownEntry } from "../src/utils/cooldowns";
import {
  makeAuraEvent,
  makeDispelAction,
  makeHealEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const START = 1_000_000;
const SELF = "player-1";
const ALTER = "342246";
const BLINK = "1953";
const SHIMMER = "212653";
const at = (s: number) => START + Math.round(s * 1000);
const apply = (s: number, id = ALTER) =>
  makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, at(s), SELF, SELF, "BUFF");
const remove = (s: number) =>
  makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, ALTER, at(s), SELF, SELF, "BUFF");
const cast = (id: string, s: number) => makeSpellCastEvent(id, at(s), SELF);
const heal = (s: number) => ({
  ...makeHealEvent(at(s), SELF, 100),
  spellId: "1219545",
});
const mage = (options: Parameters<typeof makeUnit>[1] = {}) =>
  makeUnit(SELF, {
    class: CombatUnitClass.Mage,
    spec: CombatUnitSpec.Mage_Arcane,
    info: {
      talents: [{ id1: 108654, id2: 134183, count: 1 }],
      pvpTalents: [],
    },
    ...options,
  });
const resets = (unit: ReturnType<typeof mage>, end?: number) =>
  eventTriggerTimesMs(unit, EVENT_COOLDOWN_REDUCTIONS["1244087"]!, end);

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("GH #248 — Time Walk requires an Alter Time return", () => {
  it("does not credit a paired early removal without return evidence, even on a duplicate row", () => {
    const rows = [apply(120.972), remove(129.759), remove(129.759)];
    expect(resets(mage({ actionOut: rows }))).toEqual([]);
  });

  it("early return is confirmed by its cast or its self heal", () => {
    const rows = [apply(27.513), remove(31.119)];
    expect(
      resets(
        mage({
          actionOut: rows,
          spellCastEvents: [cast("342247", 31.12)],
        }),
      ),
    ).toEqual([at(31.119)]);
    expect(resets(mage({ actionOut: [...rows, heal(31.118)] }))).toEqual([
      at(31.119),
    ]);
    expect(
      resets(
        mage({
          actionOut: [
            ...rows,
            { ...heal(31.118), destUnitId: "other" },
            heal(31.3),
          ],
        }),
      ),
    ).toEqual([]);
  });

  it("preserves natural expiry, a missing APPLIED, and inferred expiry with no end row", () => {
    expect(
      resets(
        mage({
          actionOut: [apply(10), remove(19.9), remove(40), apply(80)],
        }),
        at(100),
      ),
    ).toEqual([at(19.9), at(40), at(90)]);
  });

  it("a re-stated application does not restart the clock or establish an unknown opening", () => {
    const restated = [
      apply(28),
      ...["1459", "21562", "6673", "1784", "115191"].map((id) => apply(28, id)),
    ];
    const expires = [apply(20), ...restated, remove(30)];
    expect(resets(mage({ actionOut: expires, auraEvents: expires }))).toEqual([
      at(30),
    ]);
    const unknown = [...restated, remove(30)];
    expect(resets(mage({ actionOut: unknown, auraEvents: unknown }))).toEqual([
      at(30),
    ]);
  });

  it.each([LogEvent.SPELL_DISPEL, LogEvent.SPELL_STOLEN])(
    "%s still prevents a reset, including at an apparent expiry",
    (event) => {
      const taken = makeDispelAction(
        at(20.001),
        "enemy",
        SELF,
        "19801",
        ALTER,
        "Alter Time",
      );
      expect(
        resets(
          mage({
            actionOut: [apply(10), remove(20)],
            actionIn: [{ ...taken, logLine: { ...taken.logLine, event } }],
          }),
          at(100),
        ),
      ).toEqual([]);
    },
  );

  it.each([
    [BLINK, 1],
    [SHIMMER, 2],
  ] as const)(
    "keeps ledger and [RES] at zero for a cancellation of %s and restores all charges on return",
    (spellId, maxCharges) => {
      const rows = [apply(13), remove(17)];
      const query = (returns: boolean) => {
        const unit = mage({
          info: {
            talents: [
              { id1: 108654, id2: 134183, count: 1 },
              ...(maxCharges === 2
                ? [
                    { id1: 62105, id2: 80163, count: 1 }, // Shimmer
                    { id1: 62094, id2: 126060, count: 1 }, // Spatial Manipulation
                  ]
                : []),
            ],
            pvpTalents: [],
          },
          actionOut: rows,
          auraEvents: rows,
          spellCastEvents: [
            cast(spellId, 10),
            ...(maxCharges === 2 ? [cast(spellId, 11)] : []),
            ...(returns ? [cast("342247", 17.001)] : []),
          ],
        });
        const combat: IArenaMatch = {
          dataType: "ArenaMatch",
          startTime: START,
          endTime: at(60),
          units: { [SELF]: unit },
          startInfo: { bracket: "2v2", zoneId: "1505", isRanked: true },
          playerId: SELF,
          playerTeamId: "0",
          result: CombatResult.Unknown,
          winningTeamId: null,
          rawLines: [],
          durationInSeconds: 60,
          hasAdvancedLogging: false,
          timezone: "UTC",
          wowVersion: "retail",
        };
        const entry = unitCooldownEntry(unit, combat, spellId)!;
        expect(entry.charges).toBe(maxCharges);
        const available = cdAvailableAt(entry, 18);
        expect(available).toBe(returns);
        return maxCharges === 1
          ? Number(available)
          : chargesReadyCount(entry, 18);
      };
      expect(query(false)).toBe(0);
      expect(query(true)).toBe(maxCharges);
    },
  );
});
