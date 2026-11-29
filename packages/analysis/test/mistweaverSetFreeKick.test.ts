/**
 * Pipeline T360 (GH #231): the Mistweaver 12.1 class set 4pc proc 1296687 —
 * aura 411 / 500 on charge category 1518 — makes the next Rising Sun Kick /
 * Rushing Wind Kick ignore the cooldown: a free press, neither spending the
 * charge nor restarting the recharge (`TIME_SPIRAL_FREE_PRESSES`). The press
 * is the cast row the aura's REMOVED follows within `TIME_SPIRAL_PAIR_MS`
 * (1215: 678 of 681 REMOVED rows 0–50 ms after one, median 14 ms).
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import {
  cdAvailableAt,
  CD_INSTANT_SLACK_S,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import { makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const AURA = "1296687";
const cast = (spellId: string, s: number) => ({
  spellId,
  spellName: "x",
  srcUnitId: "M",
  timestamp: T0 + s * 1000,
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: T0 + s * 1000,
    parameters: [],
  },
});
const aura = (event: LogEvent, s: number) => ({
  spellId: AURA,
  spellName: "Rising Sun Kick",
  srcUnitId: "M",
  destUnitId: "M",
  timestamp: T0 + s * 1000,
  logLine: { event, timestamp: T0 + s * 1000, parameters: [] },
});
const combatOf = (u: unknown) =>
  ({
    startTime: T0,
    endTime: T0 + 300_000,
    units: { [(u as { id: string }).id]: u },
  }) as unknown as AtomicArenaCombat;

describe("the Mistweaver 4pc proc's kick is a free press (T360)", () => {
  for (const id of ["107428", "467307"])
    it(`${id}: a press the proc paid does not restart the recharge`, () => {
      const probe = makeUnit("M", {
        class: CombatUnitClass.Monk,
        spec: CombatUnitSpec.Monk_Mistweaver,
        spellCastEvents: [cast(id, 10)] as never,
      });
      const cd = unitCooldownEntry(probe, combatOf(probe), id)!
        .cooldownSeconds;
      expect(cd).toBeGreaterThan(2);
      const q = 10 + cd + 0.5; // after the paid press's return, before 12.5 + cd
      const build = (withProc: boolean) =>
        makeUnit("M", {
          class: CombatUnitClass.Monk,
          spec: CombatUnitSpec.Monk_Mistweaver,
          spellCastEvents: [cast(id, 10), cast(id, 12.5), cast(id, q)] as never,
          auraEvents: withProc
            ? ([
                aura(LogEvent.SPELL_AURA_APPLIED, 11),
                aura(LogEvent.SPELL_AURA_REMOVED, 12.514),
              ] as never)
            : [],
        });
      const readyAtQ = (withProc: boolean) => {
        const u = build(withProc);
        const e = unitCooldownEntry(u, combatOf(u), id)!;
        const view = { ...e, casts: e.casts.filter((c) => c.timeSeconds < q) };
        return cdAvailableAt(view, q - CD_INSTANT_SLACK_S);
      };
      expect(readyAtQ(true)).toBe(true);
      // without the proc the 12.5 s press is a paid one and restarts it: not
      // back at q
      expect(readyAtQ(false)).toBe(false);
    });
});
