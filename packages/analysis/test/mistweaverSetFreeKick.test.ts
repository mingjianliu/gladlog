/**
 * Pipeline T360 (GH #231): the Mistweaver 12.1 class set 4pc proc 1296687 —
 * aura 411 / 500 on charge category 1518 — makes the next Rising Sun Kick /
 * Rushing Wind Kick ignore the cooldown: a free press, neither spending the
 * charge nor restarting the recharge (`TIME_SPIRAL_FREE_PRESSES`). The press
 * is the cast row the aura's REMOVED follows within the row's `pairMs`, 100 ms
 * (1215: 681 of 704 REMOVED rows 0–74 ms after one, median 14 ms; none at
 * 80–1000 ms). Codex T360-1: a press after the free one is its own (#1),
 * the kick is in hand while the aura is up (#2), 52 / 74 ms pairs (#3), the
 * pool-mate's free press spends no shared charge (#5).
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { TIME_SPIRAL_FREE_PRESSES } from "../src/data/talentScriptedCooldowns";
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
      const cd = unitCooldownEntry(probe, combatOf(probe), id)!.cooldownSeconds;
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

  const mw = (casts: unknown[], auras: unknown[]) =>
    makeUnit("M", {
      class: CombatUnitClass.Monk,
      spec: CombatUnitSpec.Monk_Mistweaver,
      spellCastEvents: casts as never,
      auraEvents: auras as never,
    });
  const RSK = "107428";
  const RWK = "467307";
  const entryOf = (u: ReturnType<typeof mw>, id = RSK) =>
    unitCooldownEntry(u, combatOf(u), id)!;
  const exact = (e: ReturnType<typeof entryOf>, s: number) =>
    cdAvailableAt(
      { ...e, casts: e.casts.filter((c) => c.timeSeconds <= s) },
      s - CD_INSTANT_SLACK_S,
    );

  it("#1: a paid press 1.5 s after a free one stays a press (a2541aff r1)", () => {
    const u = mw(
      [cast(RSK, 10), cast(RSK, 11.5)],
      [
        aura(LogEvent.SPELL_AURA_APPLIED, 5),
        aura(LogEvent.SPELL_AURA_REMOVED, 10.014),
      ],
    );
    const e = entryOf(u);
    expect(e.casts.map((c) => c.timeSeconds)).toEqual([10, 11.5]);
    expect(exact(e, 13)).toBe(false);
  });

  it("#2: the kick is in hand while the proc is up (1f7baf49 r1)", () => {
    const u = mw(
      [cast(RSK, 10), cast(RSK, 16)],
      [
        aura(LogEvent.SPELL_AURA_APPLIED, 12),
        aura(LogEvent.SPELL_AURA_REMOVED, 16.014),
      ],
    );
    const e = entryOf(u);
    expect(exact(e, 11)).toBe(false);
    expect(exact(e, 14)).toBe(true);
    expect(exact(e, 15.9)).toBe(true);
    // and spent again once the proc went
    expect(exact(e, 17)).toBe(false);
  });

  it("#3: a REMOVED 74 ms after the kick pairs (7ab0339e r2 / r6)", () => {
    const cd = entryOf(mw([cast(RSK, 10)], [])).cooldownSeconds;
    const u = mw(
      [cast(RSK, 10), cast(RSK, 12.5)],
      [
        aura(LogEvent.SPELL_AURA_APPLIED, 11),
        aura(LogEvent.SPELL_AURA_REMOVED, 12.574),
      ],
    );
    expect(exact(entryOf(u), 10 + cd + 0.5)).toBe(true);
  });

  it("#5: a pool-mate's free press spends no shared charge", () => {
    const u = mw(
      [cast(RWK, 20)],
      [
        aura(LogEvent.SPELL_AURA_APPLIED, 15),
        aura(LogEvent.SPELL_AURA_REMOVED, 20.014),
      ],
    );
    const e = entryOf(u, RSK);
    expect((e.sharedCasts ?? []).map((c) => c.timeSeconds)).not.toContain(20);
  });

  it("#4: the row is no movement ability", () => {
    expect(TIME_SPIRAL_FREE_PRESSES["1296687"]!.notMovement).toBe(true);
  });
});
