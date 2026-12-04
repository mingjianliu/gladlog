/**
 * Gap-closer state at an instant (`gapCloserStateAt`) — kick-eaten's
 * out-range gate, triage 2026-09-29 F-K6b, user rulings A12 = B and U2.
 */
import {
  type AtomicArenaCombat,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import observed from "../src/data/observedSpellIdsGenerated.json";
import { effectiveCooldownSeconds } from "../src/data/spellEffectData";
import { unitCooldownEntry } from "../src/utils/cooldowns";
import {
  GAP_CLOSER_BUTTONS,
  GAP_CLOSER_COOLDOWN_UNKNOWN_IDS,
  GAP_CLOSER_SPELL_IDS,
  gapCloserButtonAt,
  gapCloserPressesOf,
  gapCloserStateAt,
  gapCloserStateOver,
} from "../src/utils/gapClosers";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const CHARGE = "100";
const SHADOWSTEP = "36554";
const DEATH_GRIP = "49576";

/** A kicker who cast `[spellId, seconds]` this round. Talents known (an
 * empty blob) unless `talents` is false — a pet, or a player whose
 * COMBATANT_INFO carried none. */
function kicker(
  casts: Array<[string, number]>,
  spec = CombatUnitSpec.Warrior_Arms,
  talents = true,
) {
  return makeUnit("e1", {
    name: "Kicker",
    spec,
    reaction: CombatUnitReaction.Hostile,
    ...(talents ? { info: { talents: [], pvpTalents: [] } as never } : {}),
    spellCastEvents: casts.map(([id, s]) =>
      makeSpellCastEvent(
        id,
        T0 + s * 1000,
        "e1",
        "Kicker",
        "p1",
        "Owner",
        0,
        id,
      ),
    ),
  });
}
/** the round the shared cooldown model reads the kicker in */
const combatOf = (u: ReturnType<typeof kicker>) =>
  ({
    startTime: T0,
    endTime: T0 + 600_000,
    units: { [u.id]: u },
  }) as unknown as AtomicArenaCombat;
const at = (u: ReturnType<typeof kicker>, s: number) =>
  gapCloserStateAt(u, T0 + s * 1000, combatOf(u));

describe("GAP_CLOSER_SPELL_IDS", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("every id is alive in the corpus", () => {
    const seen = new Set((observed as number[]).map(String));
    expect([...GAP_CLOSER_SPELL_IDS].filter((id) => !seen.has(id))).toEqual([]);
  });

  it("every button resolves to a DB2 cooldown through one of its ids, except the pinned unknowns", () => {
    const missing = GAP_CLOSER_BUTTONS.filter((ids) =>
      ids.every((id) => effectiveCooldownSeconds(id) === undefined),
    ).flat();
    expect(missing.sort()).toEqual([...GAP_CLOSER_COOLDOWN_UNKNOWN_IDS].sort());
  });

  it("carries the ids the log writes for a cast: Heroic Leap 52174 and Metamorphosis 200166 sit in the buttons of 6544 / 191427 (605-file scan: 6544 x0 and 191427 x0 as a cast)", () => {
    const buttonOf = (id: string) =>
      GAP_CLOSER_BUTTONS.find((ids) => ids.includes(id));
    expect(buttonOf("52174")).toEqual(buttonOf("6544"));
    expect(buttonOf("200166")).toEqual(buttonOf("191427"));
    expect(GAP_CLOSER_SPELL_IDS.has("3411")).toBe(true); // Intervene
  });

  it("holds no pull (ruling U2: Death Grip moves the target, not the caster)", () => {
    expect(GAP_CLOSER_SPELL_IDS.has(DEATH_GRIP)).toBe(false);
    expect(GAP_CLOSER_SPELL_IDS.has("108199")).toBe(false); // Gorefiend's Grasp
  });
});

// pipeline T265: scan5 t265 asks the reader's own per-button reading just
// before each press — the same answer `gapCloserStateAt` folds
describe("gapCloserButtonAt (the scan's view of the reader)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const CHARGE_BUTTON = GAP_CLOSER_BUTTONS.find((ids) => ids.includes(CHARGE))!;

  it("down at the instant: seen, not ready, not unknown — the fold's null", () => {
    const u = kicker([[CHARGE, 50]]);
    const t = T0 + 60_000;
    expect(gapCloserButtonAt(u, combatOf(u), CHARGE_BUTTON, t)).toEqual({
      ready: false,
      unknown: false,
      spellId: CHARGE,
    });
    expect(at(u, 60)).toBeNull();
  });

  it("up: ready, as the fold says; never pressed: null", () => {
    const u = kicker([[CHARGE, 5]]);
    const t = T0 + 60_000;
    expect(gapCloserButtonAt(u, combatOf(u), CHARGE_BUTTON, t)).toMatchObject({
      ready: true,
      spellId: CHARGE,
    });
    expect(at(u, 60)).toMatchObject({ state: "ready", spellId: CHARGE });
    const shadowstep = GAP_CLOSER_BUTTONS.find((ids) =>
      ids.includes(SHADOWSTEP),
    )!;
    expect(gapCloserButtonAt(u, combatOf(u), shadowstep, t)).toBeNull();
  });

  it("down with the talents unknown: unknown, as the fold says", () => {
    const u = kicker([[CHARGE, 50]], CombatUnitSpec.Warrior_Arms, false);
    expect(
      gapCloserButtonAt(u, combatOf(u), CHARGE_BUTTON, T0 + 60_000),
    ).toMatchObject({ ready: false, unknown: true });
    expect(at(u, 60)).toMatchObject({ state: "unknown" });
  });

  it("the presses are the listed rows, each at its own instant", () => {
    const u = kicker([
      [CHARGE, 5],
      [CHARGE, 40],
    ]);
    expect(
      gapCloserPressesOf(u, combatOf(u)).map((p) => [p.spellId, p.atMs]),
    ).toEqual([
      [CHARGE, T0 + 5_000],
      [CHARGE, T0 + 40_000],
    ]);
  });
});

describe("gapCloserStateAt", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("a gap-closer cast in the last second is 'used' (dfcccbf2 @79.3: Charge 0.33 s before the cast start)", () => {
    const s = at(kicker([[CHARGE, 77.788]]), 78.116);
    expect(s).toMatchObject({ state: "used", spellName: "Charge" });
    expect(s?.state === "used" ? s.agoS : NaN).toBeCloseTo(0.328, 3);
  });

  it("condition 3 alone: seen earlier, off cooldown, not used in the window → 'ready'", () => {
    expect(at(kicker([[CHARGE, 5]]), 60)).toMatchObject({
      state: "ready",
      spellName: "Charge",
    });
  });

  it("on cooldown at the instant → null", () => {
    expect(at(kicker([[CHARGE, 50]]), 60)).toBeNull();
  });

  it("recharge boundary: back within the model's CD_INSTANT_SLACK_S of the instant → 'ready' (no reaction-window look-back)", () => {
    // Charge: 20 s recharge, 1 charge. Cast at 1.0 s → back at 21.0 s; the
    // shared model reads 0.5 s ahead (T359: the reader's own exact instant
    // was replaced by the model's tolerance)
    const u = kicker([[CHARGE, 1.0]]);
    expect(at(u, 21.5)).toMatchObject({ state: "ready" });
    expect(at(u, 20.5)).toMatchObject({ state: "ready" });
    expect(at(u, 20.4)).toBeNull();
  });

  it("a gap-closer seen from the unit with no DB2 cooldown is 'unknown' — and unknown closes", () => {
    expect(
      at(kicker([[SHADOWSTEP, 5]], CombatUnitSpec.Rogue_Subtlety), 60),
    ).toMatchObject({ state: "unknown", spellName: "Shadowstep" });
  });

  it("a gap-closer the unit never cast this round is not counted", () => {
    expect(at(kicker([]), 60)).toBeNull();
    expect(at(kicker([["6552", 30]]), 60)).toBeNull(); // only Pummel
  });

  it("a pull is not a gap-closer (U2)", () => {
    expect(
      at(kicker([[DEATH_GRIP, 59.8]], CombatUnitSpec.DeathKnight_Frost), 60),
    ).toBeNull();
  });

  it("Wild Charge's forms are one cooldown (138e632d @138: cat-form cast 3.4 s earlier, bear-form id cast later)", () => {
    const feral = kicker(
      [
        ["49376", 134.634],
        ["16979", 172.574],
      ],
      CombatUnitSpec.Druid_Feral,
    );
    expect(at(feral, 138.0)).toBeNull(); // 15 s cooldown still running
    expect(at(feral, 150.0)).toMatchObject({ state: "ready" });
  });

  it("Heroic Leap is seen through its logged cast id and priced by 6544's cooldown (49643222 @154.9)", () => {
    const warrior = kicker([["52174", 100]]);
    expect(at(warrior, 100.5)).toMatchObject({
      state: "used",
      spellName: "Heroic Leap",
    });
    expect(at(warrior, 105)).toBeNull(); // 45 s cooldown running
    expect(at(warrior, 160)).toMatchObject({ state: "ready" });
  });

  it("T359: the shared model reads the button — a Wild Charge pressed in travel form (102417, off the button list) spends the cat-form one (605: 4d147ebf, a Feral's 102417 at 108.6 s)", () => {
    const feral = kicker(
      [
        ["49376", 50],
        ["102417", 100],
      ],
      CombatUnitSpec.Druid_Feral,
    );
    // the static reader saw only 49376 at 50 s and called it ready at 105 s
    expect(at(feral, 105)).toBeNull();
    expect(at(feral, 116)).toMatchObject({ state: "ready" });
  });

  it("T359: Heroic Leap's logged 52174 is a 6544 press in the shared model itself (HAND_CANONICAL_IDS)", () => {
    const warrior = kicker([["52174", 100]]);
    const entry = unitCooldownEntry(warrior, combatOf(warrior), "6544");
    expect(entry?.casts.map((c) => c.timeSeconds)).toEqual([100]);
  });

  it("T359: a travel-form Wild Charge is a press of the button — just used right after it, used inside a span (codex 85-tk-L10-T359-1 #1)", () => {
    const feral = kicker(
      [
        ["49376", 28.7],
        ["102417", 108.6],
      ],
      CombatUnitSpec.Druid_Feral,
    );
    // the parent read the span right after the leap (108.684–109.484 s) as
    // ready: the 49376 at 28.7 s was its only press
    expect(at(feral, 108.684)).toMatchObject({ state: "used" });
    expect(at(feral, 109.484)).toMatchObject({ state: "used" });
    expect(at(feral, 110)).toBeNull();
  });

  it("T510 (codex -1 #2): a Time Spiral free Heroic Leap is just used from its press, the aura's REMOVED, through the flight to its landing row", () => {
    // d90bd21f r3: pressed 16.768 s, landed (the 52174 row) 17.389 s
    const war = kicker([
      ["100", 2],
      ["52174", 17.389],
    ]);
    (war as { auraEvents: unknown[] }).auraEvents = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "375258",
        T0 + 15_000,
        "ev1",
        "e1",
        "BUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "375258",
        T0 + 16_768,
        "ev1",
        "e1",
        "BUFF",
      ),
    ];
    const mid = at(war, 17.078);
    expect(mid).toMatchObject({ state: "used", spellId: "52174" });
    expect((mid as { agoS: number }).agoS).toBeCloseTo(0.31, 2);
    expect(gapCloserPressesOf(war, combatOf(war))[1]).toMatchObject({
      atMs: T0 + 16_768,
      landedMs: T0 + 17_389,
    });
  });

  it("T359: a Metamorphosis press dated at its aura is just used before the 200166 landing row (codex 85-tk-L10-T359-1 #2)", () => {
    const dh = kicker([["200166", 33.809]], CombatUnitSpec.DemonHunter_Havoc);
    (dh as { auraEvents: unknown[] }).auraEvents = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "162264",
        T0 + 32_885,
        "e1",
        "e1",
        "BUFF",
      ),
    ];
    const entry = unitCooldownEntry(dh, combatOf(dh), "191427")!;
    const pressS = entry.casts[0]!.timeSeconds;
    expect(pressS).toBeLessThan(33.809);
    // no instant of the leap reads as neither used nor up
    expect(at(dh, pressS + 0.5)).toMatchObject({ state: "used" });
    expect(
      gapCloserStateOver(
        dh,
        T0 + (pressS - 0.2) * 1000,
        T0 + 33_700,
        combatOf(dh),
      ),
    ).not.toBeNull();
  });

  it("T359: a Metamorphosis is one press from its aura to its landing — used through the whole flight, timed from the press (codex -1b #1 / #5)", () => {
    const dh = kicker([["200166", 31.4]], CombatUnitSpec.DemonHunter_Havoc);
    (dh as { auraEvents: unknown[] }).auraEvents = [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "162264",
        T0 + 30_000,
        "e1",
        "e1",
        "BUFF",
      ),
    ];
    const pressS = unitCooldownEntry(dh, combatOf(dh), "191427")!.casts[0]!
      .timeSeconds;
    for (const t of [31.05, 31.3, 32.3])
      expect(at(dh, t)).toMatchObject({ state: "used" });
    // the clock runs from the press, never restarted by the landing row
    expect(at(dh, 32.3)).toMatchObject({
      agoS: expect.closeTo(32.3 - pressS, 3),
    });
    expect(at(dh, 32.5)).toBeNull();
  });

  it("T359: a Moonkin's backward leap spends Wild Charge but is no gap-closer use (codex -1b #4: 1d9b0cbe r1)", () => {
    const druid = kicker(
      [
        ["16979", 37.2],
        ["102383", 122.4],
      ],
      CombatUnitSpec.Druid_Balance,
    );
    expect(at(druid, 122.5)).toBeNull();
  });

  it("T359: a span in which the button came back and was spent on an unlisted press is ready-during (codex -1c #1: 1d9b0cbe r5)", () => {
    const druid = kicker(
      [
        ["102401", 86.405],
        ["102383", 101.558],
      ],
      CombatUnitSpec.Druid_Balance,
    );
    const c = combatOf(druid);
    expect(
      gapCloserStateOver(druid, T0 + 100_800, T0 + 101_700, c),
    ).toMatchObject({ state: "ready-during" });
  });

  it("T359: Interpose is Intervene's button (codex -1c #3: 2202981c r1)", () => {
    const warrior = kicker([["1244088", 45.254]]);
    expect(at(warrior, 45.354)).toMatchObject({
      state: "used",
      spellId: "1244088",
    });
  });

  it("T359: two cooldowns on one button are asked apart — a Wake pressed first does not spend an older log's The Hunt; one up and one down is unknown (codex 85-tk-L10-T359-1 #3, -1d)", () => {
    // T0 is long before 12.1.5: Predator's Wake 1259431 was its own cooldown
    const dh = kicker(
      [
        ["1259431", 20],
        ["1246167", 122.9],
      ],
      CombatUnitSpec.DemonHunter_Havoc,
    );
    const c = combatOf(dh);
    expect(unitCooldownEntry(dh, c, "1259431")).not.toBe(
      unitCooldownEntry(dh, c, "1246167"),
    );
    // The Hunt up, Wake down, the form not read: unknown, which closes the
    // advice like ready without naming a button the unit may not have
    // (codex -1d: a70ff89c r2)
    expect(at(dh, 60)).toMatchObject({
      state: "unknown",
      spellId: "1246167",
    });
    expect(at(dh, 250)).toMatchObject({ state: "ready" });
  });

  it("T359: the 52174 alias is asked as its canonical 6544 entry, not a second one from its own row (codex 85-tk-L10-T359-1 #4)", () => {
    const warrior = kicker([
      ["52174", 100],
      ["52174", 139.69],
    ]);
    const c = combatOf(warrior);
    expect(unitCooldownEntry(warrior, c, "52174")).toBe(
      unitCooldownEntry(warrior, c, "6544"),
    );
  });

  it("T359: a Shimmer press is priced by Shimmer's own entry, not Blink's (the id the unit pressed)", () => {
    const mage = kicker([["212653", 100]], CombatUnitSpec.Mage_Frost);
    const own = unitCooldownEntry(mage, combatOf(mage), "212653")!;
    expect(own.casts.map((c) => c.timeSeconds)).toEqual([100]);
    // one press of a one-charge 30 s row: down at 120 s, back by 130 s
    expect(at(mage, 100 + own.cooldownSeconds - 1)).toBeNull();
    expect(at(mage, 100 + own.cooldownSeconds)).toMatchObject({
      state: "ready",
      spellName: "Shimmer",
    });
  });

  it("without the unit's talents the cooldown is only the base: not up by it is 'unknown', up by it is 'ready' (a Felguard's Pursuit)", () => {
    const pet = kicker([[CHARGE, 50]], CombatUnitSpec.Warrior_Arms, false);
    expect(at(pet, 60)).toMatchObject({
      state: "unknown",
      spellName: "Charge",
    });
    expect(at(pet, 80)).toMatchObject({ state: "ready" });
  });

  it("'used' wins over another gap-closer that is ready", () => {
    const s = at(
      kicker([
        ["6544", 5], // Heroic Leap, long since back
        [CHARGE, 59.7],
      ]),
      60,
    );
    expect(s).toMatchObject({ state: "used", spellName: "Charge" });
  });
});

describe("gapCloserStateOver — from the cast's start to the kick", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });
  const over = (u: ReturnType<typeof kicker>, fromS: number, toS: number) =>
    gapCloserStateOver(u, T0 + fromS * 1000, T0 + toS * 1000, combatOf(u));

  it("the state at the start when there is one", () => {
    expect(over(kicker([[CHARGE, 5]]), 60, 61.5)).toMatchObject({
      state: "ready",
    });
    expect(over(kicker([[CHARGE, 59.6]]), 60, 61.5)).toMatchObject({
      state: "used",
    });
  });

  it("a gap-closer cast during the cast closes: Charge back 0.1 s after the start and pressed before the Pummel", () => {
    // Charge at -1.4 s, 20 s recharge -> back at 18.6 s; cast start 18.0 s
    // (not ready there even through the model's 0.5 s slack)
    const u = kicker([
      [CHARGE, -1.4],
      [CHARGE, 19.2],
    ]);
    expect(at(u, 18.0)).toBeNull();
    const s = over(u, 18.0, 20.0);
    expect(s).toMatchObject({ state: "used-during", spellName: "Charge" });
    expect(s?.state === "used-during" ? s.afterS : NaN).toBeCloseTo(1.2, 3);
  });

  it("one that came off cooldown during the cast and was not pressed is 'ready-during'", () => {
    const u = kicker([[CHARGE, -1.4]]);
    expect(over(u, 18.0, 20.0)).toMatchObject({ state: "ready-during" });
    // still down at the kick: nothing
    expect(over(u, 16.0, 18.0)).toBeNull();
  });
});
