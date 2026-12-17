/**
 * GH #159 family 5 (pipeline T368): the PvP trinket and the break racials
 * keep their own readiness readers (docs/predicate-index.md, "Not yet
 * unified", T368) — the shared model holds no Adaptation proc and no
 * aura-only racial press, so moving them would only widen. The one press
 * the model held and they did not — a Medallion pressed while unseen — they
 * now read through the ledger's own `hiddenPressMs`. This pins: the
 * cooldown, in hand / out where both see a cast row, the aura-first
 * boundary, the presses only the own readers see, and the unseen press.
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { BREAK_RACIAL_SPELL_IDS } from "../src/data/racialAbilities";
import { effectiveCooldownSeconds } from "../src/data/spellEffectData";
import { pvpTrinketReadyAtSecond } from "../src/utils/ccTargetState";
import {
  analyzePlayerCCAndTrinket,
  breakAbilityPresses,
  hiddenTrinketPressRemainingSeconds,
  pvpTrinketRemainingSecondsAt,
  pvpTrinketStateAt,
  readyTrinketRacialNameAt,
  trinketRacialReadyMs,
} from "../src/utils/ccTrinketAnalysis";
import {
  CD_INSTANT_SLACK_S,
  cdAvailableAt,
  unitCooldownEntry,
} from "../src/utils/cooldowns";
import {
  formatKillAttemptsForContext,
  lockedTierTrinketHold,
} from "../src/utils/killAttempts";
import {
  medallionHiddenPressLeadMs,
  medallionHiddenPressMs,
  pvpTrinketUses,
  trinketUseRemainingSeconds,
} from "../src/utils/pvpTrinketUses";
import { RESYNC_BATCH_MIN_APPLIED } from "../src/utils/resyncBatch";
import {
  DPS_TRINKET_CD_S,
  HEALER_TRINKET_CD_S,
} from "../src/utils/trinketCooldown";
import { makeUnit } from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const MEDALLION = "336126";
const row = (spellId: string, s: number, src: string) => ({
  spellId,
  spellName: "x",
  srcUnitId: src,
  timestamp: T0 + s * 1000,
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: T0 + s * 1000,
    parameters: [],
  },
});
const combatOf = (u: unknown) =>
  ({
    startTime: T0,
    endTime: T0 + 400_000,
    units: { [(u as { id: string }).id]: u },
  }) as unknown as AtomicArenaCombat;
/** the model's in-hand reading at the instant, a press at the instant
 * spent (as both own readers count it) */
const modelInHand = (
  u: Parameters<typeof unitCooldownEntry>[0],
  c: AtomicArenaCombat,
  id: string,
  atS: number,
) => {
  const e = unitCooldownEntry(u, c, id)!;
  const view = { ...e, casts: e.casts.filter((x) => x.timeSeconds <= atS) };
  return cdAvailableAt(view, atS - CD_INSTANT_SLACK_S);
};
const SAMPLES = [5, 10, 10.5, 60, 99.9, 100.1, 130, 130.5, 150, 250, 300];

describe("the PvP trinket: own reader and shared model agree (T368)", () => {
  for (const [label, spec, cls, cd] of [
    [
      "healer",
      CombatUnitSpec.Priest_Discipline,
      CombatUnitClass.Priest,
      HEALER_TRINKET_CD_S,
    ],
    [
      "dps",
      CombatUnitSpec.Warrior_Arms,
      CombatUnitClass.Warrior,
      DPS_TRINKET_CD_S,
    ],
  ] as const)
    it(`${label}: cooldown ${cd} s, and in hand at the same instants`, () => {
      const u = makeUnit("U", {
        class: cls,
        spec,
        spellCastEvents: [
          row(MEDALLION, 10, "U"),
          row(MEDALLION, 130, "U"),
        ] as never,
      });
      const c = combatOf(u);
      expect(unitCooldownEntry(u, c, MEDALLION)!.cooldownSeconds).toBe(cd);
      const uses = pvpTrinketUses(u).map((x) => ({
        atSeconds: (x.atMs - T0) / 1000,
      }));
      for (const s of SAMPLES)
        expect([s, modelInHand(u, c, MEDALLION, s)]).toEqual([
          s,
          trinketUseRemainingSeconds(uses, cd, s, false) <= 0,
        ]);
    });
});

describe("the break racials: own reader and shared model agree (T368)", () => {
  for (const id of BREAK_RACIAL_SPELL_IDS)
    it(`${id}: the model's cooldown is the DB2 one trinketRacialReadyMs reads, and in hand at the same instants`, () => {
      const u = makeUnit("U", {
        class: CombatUnitClass.Warrior,
        spec: CombatUnitSpec.Warrior_Arms,
        spellCastEvents: [row(id, 10, "U")] as never,
      });
      const c = combatOf(u);
      const entry = unitCooldownEntry(u, c, id);
      expect(entry?.cooldownSeconds).toBe(effectiveCooldownSeconds(id));
      for (const s of SAMPLES) {
        const own =
          trinketRacialReadyMs(
            id,
            [{ ts: T0 + 10_000, spellId: id }],
            [],
            false,
            T0 + s * 1000,
          ) <=
          T0 + s * 1000;
        expect([s, modelInHand(u, c, id, s)]).toEqual([s, own]);
      }
    });
});

const aura = (spellId: string, s: number, u = "U") => ({
  spellId,
  spellName: "x",
  srcUnitId: u,
  destUnitId: u,
  timestamp: T0 + s * 1000,
  logLine: {
    event: LogEvent.SPELL_AURA_APPLIED,
    timestamp: T0 + s * 1000,
    parameters: [],
  },
});

describe("where only one side sees the press (T368, codex 85-tk-L10-T368-1)", () => {
  it("the Medallion's aura before its cast row: the own reader spends it from the aura, the model from the row (#3, 0284fcd9 r0: 14.925 / 14.928 s)", () => {
    const u = makeUnit("U", {
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Discipline,
      spellCastEvents: [row(MEDALLION, 14.928, "U")] as never,
      auraEvents: [aura(MEDALLION, 14.925)] as never,
    });
    const c = combatOf(u);
    const uses = pvpTrinketUses(u).map((x) => ({
      atSeconds: (x.atMs - T0) / 1000,
    }));
    const own = (s: number) =>
      trinketUseRemainingSeconds(uses, HEALER_TRINKET_CD_S, s, false) <= 0;
    // the 3 ms between: own out, model still in hand
    expect([own(14.926), modelInHand(u, c, MEDALLION, 14.926)]).toEqual([
      false,
      true,
    ]);
    // from the row on both out; back 90 s after each one's own instant
    for (const s of [14.928, 60, 104.92])
      expect([s, own(s), modelInHand(u, c, MEDALLION, s)]).toEqual([
        s,
        false,
        false,
      ]);
    expect(own(104.926)).toBe(true);
  });

  it("an aura-only Fireblood: the own reader spends it, the model has no press (#2, 0284fcd9 r0: 273104 at 42.936 s)", () => {
    const FIREBLOOD = "265221";
    const u = makeUnit("U", {
      class: CombatUnitClass.Warrior,
      spec: CombatUnitSpec.Warrior_Arms,
      auraEvents: [aura("273104", 42.936)] as never,
    });
    const presses = breakAbilityPresses(u);
    expect(presses.map((p) => p.spellId)).toContain(FIREBLOOD);
    const atMs = T0 + 60_000;
    expect(
      trinketRacialReadyMs(FIREBLOOD, presses, [], false, atMs),
    ).toBeGreaterThan(atMs);
    const e = unitCooldownEntry(u, combatOf(u), FIREBLOOD);
    expect(e?.casts.length ?? 0).toBe(0);
  });

  it("a Medallion pressed unseen spends the trinket (#1, ccada8e6 r0: aura at 13.745 s in the re-stating batch, no cast row)", () => {
    const batch = Array.from({ length: RESYNC_BATCH_MIN_APPLIED }, (_, k) =>
      aura(String(900_000 + k), 13.745),
    );
    const u = makeUnit("U", {
      class: CombatUnitClass.Rogue,
      spec: CombatUnitSpec.Rogue_Subtlety,
      auraEvents: [aura(MEDALLION, 13.745), ...batch] as never,
    });
    const c = combatOf(u);
    expect(pvpTrinketUses(u)).toEqual([]);
    expect(medallionHiddenPressMs(u, T0, Infinity)).toEqual([T0 + 13_745]);
    // the model holds the same press, timed at the latest it can have been
    const e = unitCooldownEntry(u, c, MEDALLION)!;
    expect(e.casts.map((x) => [x.timeSeconds, x.timedAtLatest])).toEqual([
      [13.745, true],
    ]);
    const summary = {
      trinketType: "Gladiator" as const,
      trinketUseTimes: [],
      trinketCooldownSeconds: DPS_TRINKET_CD_S,
      trinketHiddenPressTimes: medallionHiddenPressMs(u, T0, Infinity).map(
        (ms) => (ms - T0) / 1000,
      ),
    };
    // the press lies in [13.745 − lead, 13.745] (lead 1.1 s): spent from
    // the batch instant, back from the earliest (codex -1b #2) — where the
    // model (timed at the latest) still holds it, this reading is ready
    expect(medallionHiddenPressLeadMs()).toBe(1100);
    for (const s of [13, 13.745, 38.042, 132.6]) {
      const remaining = pvpTrinketRemainingSecondsAt(summary, s)!;
      expect([s, remaining <= 0]).toEqual([s, modelInHand(u, c, MEDALLION, s)]);
    }
    // the out claim is 0 at 132.7 s, but a press at 13.700 s fits the batch
    // and holds it to 133.700 s: a ready claim reads it held, and a reader
    // printing either state prints neither (codex -1c #1)
    expect(pvpTrinketRemainingSecondsAt(summary, 132.7)).toBe(0);
    expect(modelInHand(u, c, MEDALLION, 132.7)).toBe(false);
    expect(
      pvpTrinketRemainingSecondsAt(summary, 132.7, { hiddenClaim: "ready" }),
    ).toBeCloseTo(1.045, 6);
    expect(pvpTrinketStateAt(summary, 132.7)).toEqual({ state: "uncertain" });
    expect(pvpTrinketStateAt(summary, 132.6)?.state).toBe("out");
    expect(pvpTrinketStateAt(summary, 133.745)).toEqual({ state: "ready" });
    // before the batch: the out claim has no press yet, the ready claim does
    expect(pvpTrinketStateAt(summary, 13)).toEqual({ state: "uncertain" });
    expect(pvpTrinketStateAt(summary, 12.6)).toEqual({ state: "ready" });
    // PEEL / BOOKMARK on the render grid: on cooldown, then neither, then ready
    expect(pvpTrinketReadyAtSecond(summary, 132)).toBe(false);
    expect(pvpTrinketReadyAtSecond(summary, 133)).toBeNull();
    expect(pvpTrinketReadyAtSecond(summary, 134)).toBe(true);
    // without it the trinket read ready at Scatter Shot (the bug)
    expect(
      pvpTrinketRemainingSecondsAt(
        { ...summary, trinketHiddenPressTimes: [] },
        38.042,
      ),
    ).toBe(0);
  });
});

describe("an unseen Medallion press through the readers (T368, codex -1b)", () => {
  const PARALYSIS = "115078";
  const WOTF = "7744";
  const ccOn = (fromS: number, toS: number) =>
    (["SPELL_AURA_APPLIED", "SPELL_AURA_REMOVED"] as const).map((ev, k) => ({
      spellId: PARALYSIS,
      spellName: "Paralysis",
      srcUnitId: "E",
      destUnitId: "U",
      timestamp: T0 + (k ? toS : fromS) * 1000,
      logLine: {
        event: LogEvent[ev],
        timestamp: T0 + (k ? toS : fromS) * 1000,
        parameters: [],
      },
    }));
  const unseen = (atS: number, extra: object = {}) =>
    makeUnit("U", {
      class: CombatUnitClass.Rogue,
      spec: CombatUnitSpec.Rogue_Subtlety,
      auraEvents: [
        aura(MEDALLION, atS),
        ...Array.from({ length: RESYNC_BATCH_MIN_APPLIED }, (_, k) =>
          aura(String(900_000 + k), atS),
        ),
        ...ccOn(38.042, 41),
      ] as never,
      ...extra,
    });
  const enemy = makeUnit("E", {
    class: CombatUnitClass.Monk,
    spec: CombatUnitSpec.Monk_Windwalker,
  });
  const combat = {
    startTime: T0,
    endTime: T0 + 300_000,
    startInfo: { zoneId: "1672" },
  };

  it("-1c #1: a CC inside the uncertain return is neither available_unused nor on_cooldown", () => {
    const at = (ccS: number) =>
      analyzePlayerCCAndTrinket(
        makeUnit("U", {
          class: CombatUnitClass.Rogue,
          spec: CombatUnitSpec.Rogue_Subtlety,
          auraEvents: [
            aura(MEDALLION, 13.745),
            ...Array.from({ length: RESYNC_BATCH_MIN_APPLIED }, (_, k) =>
              aura(String(900_000 + k), 13.745),
            ),
            ...ccOn(ccS, ccS + 3),
          ] as never,
        }),
        [enemy],
        combat,
      ).ccInstances[0]?.trinketState;
    expect(at(132.6)).toBe("on_cooldown");
    expect(at(132.7)).toBe("uncertain");
    expect(at(133.8)).toBe("available_unused");
  });

  it("-1d #1: a control the unseen press may have broken is no unused trinket", () => {
    const at = (fromS: number, toS: number) =>
      analyzePlayerCCAndTrinket(
        makeUnit("U", {
          class: CombatUnitClass.Rogue,
          spec: CombatUnitSpec.Rogue_Subtlety,
          auraEvents: [
            ...ccOn(fromS, toS),
            aura(MEDALLION, 13.745),
            ...Array.from({ length: RESYNC_BATCH_MIN_APPLIED }, (_, k) =>
              aura(String(900_000 + k), 13.745),
            ),
          ] as never,
        }),
        [enemy],
        combat,
      ).ccInstances[0]?.trinketState;
    // Kidney Shot 10.000–13.700 s: a press at 13.700 s fits the batch
    expect(at(10, 13.7)).toBe("uncertain");
    // one that ended before the earliest press (12.645 s) stays unused
    expect(at(8, 12.6)).toBe("available_unused");
  });

  it("-1d #4: inside the uncertain return a locked attempt names the press, no return, never `trinket up`", () => {
    const summary = {
      trinketType: "Gladiator" as const,
      trinketUseTimes: [],
      trinketCooldownSeconds: DPS_TRINKET_CD_S,
      trinketHiddenPressTimes: [13.745],
    };
    expect(lockedTierTrinketHold(summary, 133)).toEqual({
      trinketHiddenPressUncertain: true,
    });
    expect(lockedTierTrinketHold(summary, 134)).toEqual({});
    const lines = formatKillAttemptsForContext([
      {
        targetUnitId: "e1",
        targetName: "Priest-H",
        anchor: "stun",
        anchorSpellName: "Kidney Shot",
        openingDrLevel: "full",
        fromSeconds: 133,
        toSeconds: 138,
        stuns: [{}],
        opportunity: { tier: "locked", wallsInHand: [] },
        teamDamageToTarget: 1_000_000,
        teamDamageToTargetInBracket: 1_000_000,
        teamDamageTotal: 1_500_000,
        teamOnTargetPct: 66,
        killed: true,
        trinketHiddenPressUncertain: true,
      } as never,
    ]);
    const line = lines.find((l) => l.includes("Priest-H"))!;
    expect(line).toContain("trinket pressed unseen (");
    expect(line).not.toContain("trinket pressed unseen (back");
    expect(line).not.toContain("trinket up");
    expect(lines.some((l) => l.includes("without `back`"))).toBe(true);
  });

  it("-1d #6: a batch before the round's start is no press of it", () => {
    const u = unseen(-3);
    expect(medallionHiddenPressMs(u, T0, Infinity)).toEqual([]);
    const r = analyzePlayerCCAndTrinket(u, [enemy], combat);
    expect(r.trinketHiddenPressTimes).toEqual([]);
  });

  it("-1d #8: the earliest press sits on the log's millisecond grid", () => {
    const summary = {
      trinketCooldownSeconds: DPS_TRINKET_CD_S,
      trinketHiddenPressTimes: [5.001],
    };
    expect(
      hiddenTrinketPressRemainingSeconds(summary, 3.901, "ready"),
    ).toBeGreaterThan(0);
    expect(hiddenTrinketPressRemainingSeconds(summary, 3.9, "ready")).toBe(0);
  });

  it("-1c #2: a racial lock that ends first does not name the hold", () => {
    const u = unseen(13.745, {
      spellCastEvents: [row(WOTF, 45, "U")] as never,
    });
    const r = analyzePlayerCCAndTrinket(u, [enemy], combat);
    expect(r.racialTrinketLocks?.length).toBe(1);
    // 63.983 s: the racial lock ends at 75 s, the unseen press at 132.645 s
    const hold = lockedTierTrinketHold(r, 63.983);
    expect(hold.trinketRacialLockUntilSeconds).toBeUndefined();
    expect(hold.trinketHiddenPressBackSeconds).toBeCloseTo(132.645, 6);
    // a racial lock that outlasts it names it
    const late = analyzePlayerCCAndTrinket(
      unseen(13.745, { spellCastEvents: [row(WOTF, 120, "U")] as never }),
      [enemy],
      combat,
    );
    expect(lockedTierTrinketHold(late, 125)).toEqual({
      trinketRacialLockUntilSeconds: 150,
    });
  });

  it("-1c #3: the racial readers read the unseen press under a stale slot list (None)", () => {
    const u = unseen(13.745, {
      spellCastEvents: [row(WOTF, 80, "U")] as never,
      info: {
        equipment: Array.from({ length: 14 }, (_, i) => ({
          id: String(1 + i),
        })),
      },
    });
    const r = analyzePlayerCCAndTrinket(u, [enemy], combat);
    expect(r.trinketType).toBe("None");
    expect(
      readyTrinketRacialNameAt(u, T0 + 38_042, T0, Infinity),
    ).toBeUndefined();
    expect(r.ccInstances[0]?.breakRacialOnCd?.secondsLeft).toBe(5);
  });

  it("#6: the summary carries it and the control reads the trinket spent", () => {
    const r = analyzePlayerCCAndTrinket(unseen(13.745), [enemy], combat);
    expect(r.trinketHiddenPressTimes).toEqual([13.745]);
    expect(r.ccInstances[0]?.trinketState).toBe("on_cooldown");
  });

  it("M8 #6: the countdown an unseen press leaves open is its later bound (ccada8e6 r0 0:38.042: 95 or 96 s)", () => {
    // pressed somewhere in [12.645, 13.745] s: back 132.645–133.745 s
    const cc = analyzePlayerCCAndTrinket(unseen(13.745), [enemy], combat)
      .ccInstances[0];
    expect(cc?.trinketCDSecondsLeft).toBe(96);
    expect(cc?.trinketCDLeftIsUpperBound).toBe(true);
  });

  it("#2 / #3: spent from the batch instant (never floored), back from the earliest press", () => {
    const summary = {
      trinketType: "Gladiator" as const,
      trinketUseTimes: [],
      trinketCooldownSeconds: DPS_TRINKET_CD_S,
      trinketHiddenPressTimes: [11.025],
    };
    // back at 11.025 − 1.1 + cd at the earliest
    const back = 11.025 - 1.1 + DPS_TRINKET_CD_S;
    expect(hiddenTrinketPressRemainingSeconds(summary, back - 0.5)).toBeCloseTo(
      0.5,
      6,
    );
    expect(hiddenTrinketPressRemainingSeconds(summary, back)).toBe(0);
    // no rendered line to align with: second 11 is before the batch
    expect(
      pvpTrinketRemainingSecondsAt(summary, 11, { renderGrid: true }),
    ).toBe(0);
    expect(
      pvpTrinketRemainingSecondsAt(summary, 12, { renderGrid: true }),
    ).toBeGreaterThan(0);
  });

  it("#4: the racial the unseen press locks — not ready (claim from the latest), locked (claim from the earliest)", () => {
    const withWotf = () =>
      unseen(13.745, { spellCastEvents: [row(WOTF, 80, "U")] as never });
    const u = withWotf();
    // ready claim: held to 13.745 + 30 s
    expect(
      readyTrinketRacialNameAt(u, T0 + 38_042, T0, Infinity),
    ).toBeUndefined();
    expect(
      readyTrinketRacialNameAt(u, T0 + 43_700, T0, Infinity),
    ).toBeUndefined();
    expect(
      readyTrinketRacialNameAt(u, T0 + 43_800, T0, Infinity),
    ).toBeDefined();
    // the control at 38.042 s: locked to 12.645 + 30 = 42.645 s → 5 s left
    const r = analyzePlayerCCAndTrinket(withWotf(), [enemy], combat);
    expect(r.ccInstances[0]?.breakRacialOnCd?.secondsLeft).toBe(5);
  });

  it("T423 (GH #242): a cast logged after the round's end refuses no unseen press inside it", () => {
    // the batch at 10 s beside another press, the aura gone 1 s later, the
    // Medallion pressed again 21.3 s in — after a round that ended at 20 s
    const u = unseen(10, {
      spellCastEvents: [
        { ...row("1856", 10, "U"), destUnitId: "U" },
        { ...row(MEDALLION, 21.3, "U"), destUnitId: "U" },
      ],
    });
    (u.auraEvents as unknown[]).push({
      ...aura(MEDALLION, 11),
      logLine: {
        event: LogEvent.SPELL_AURA_REMOVED,
        timestamp: T0 + 11_000,
        parameters: [],
      },
    });
    (u.auraEvents as { logLine: { timestamp: number } }[]).sort(
      (a, b) => a.logLine.timestamp - b.logLine.timestamp,
    );
    // read to the log's end, the later cast leaves the batch without a charge
    expect(medallionHiddenPressMs(u, T0, Infinity)).toEqual([]);
    // read to the round's end (the ledger's window), the press stands — and
    // the two readings are memoised apart
    expect(medallionHiddenPressMs(u, T0, T0 + 20_000)).toEqual([T0 + 10_000]);
    expect(medallionHiddenPressMs(u, T0, Infinity)).toEqual([]);
  });

  it("excludes observed out-of-round uses from readiness and keeps an aura whose cast row trails the round", () => {
    const round = { ...combat, endTime: T0 + 20_000 };
    const afterEnd = makeUnit("U", {
      spellCastEvents: [
        row(MEDALLION, -0.01, "U"),
        row(MEDALLION, 20.021, "U"),
      ],
    });
    const summary = analyzePlayerCCAndTrinket(afterEnd, [enemy], round);
    expect(summary.trinketUseTimes).toEqual([]);
    expect(
      pvpTrinketRemainingSecondsAt(summary, 20, { renderGrid: true }),
    ).toBe(0);

    const atEnd = makeUnit("U", {
      spellCastEvents: [row(MEDALLION, 20.021, "U")],
      auraEvents: [aura(MEDALLION, 20)],
    });
    expect(
      analyzePlayerCCAndTrinket(atEnd, [enemy], round).trinketUseTimes,
    ).toEqual([20]);
  });

  it("#1: a locked tier whose trinket an unseen press holds does not print `trinket up`", () => {
    const attempt = (hiddenBack?: number): never =>
      ({
        targetUnitId: "e1",
        targetName: "Priest-H",
        anchor: "stun",
        anchorSpellName: "Kidney Shot",
        openingDrLevel: "full",
        fromSeconds: 63.983,
        toSeconds: 70,
        stuns: [{}],
        opportunity: { tier: "locked", wallsInHand: [] },
        teamDamageToTarget: 1_000_000,
        teamDamageToTargetInBracket: 1_000_000,
        teamDamageTotal: 1_500_000,
        teamOnTargetPct: 66,
        killed: true,
        ...(hiddenBack === undefined
          ? {}
          : { trinketHiddenPressBackSeconds: hiddenBack }),
      }) as never;
    const lines = formatKillAttemptsForContext([attempt(132.645)]);
    const line = lines.find((l) => l.includes("Priest-H"))!;
    expect(line).toContain("trinket pressed unseen (back 2:12; ");
    expect(line).not.toContain("trinket up");
    expect(
      lines.some((l) => l.includes("`trinket pressed unseen (back m:ss")),
    ).toBe(true);
    expect(
      formatKillAttemptsForContext([attempt()]).find((l) =>
        l.includes("Priest-H"),
      ),
    ).toContain("trinket up (");
  });
});
