/**
 * fact5 D16 class (F18; user ruling 2026-10-25 「通用规则」): an enemy
 * offensive cooldown's own aura with no press of it is a `(no press)`
 * occurrence, weight 0 — and codex 20-F18-02 #2 / #3: only for a cooldown the
 * enemy-CD window test admits, and ended at a later press of it.
 */
import { CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { auraOnlyActivations } from "../src/utils/auraOnlyActivations";
import { offensiveReadBounds } from "../src/utils/auraSurelyUp";
import {
  friendlyOffensiveCdActiveAt,
  hasOffensiveSpellActive,
} from "../src/utils/cooldowns";
import { auraOffensiveOccurrences } from "../src/utils/offensiveAuraOccurrences";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const bounds = { startTime: T0, endTime: at(120) };
const unitWith = (auraId: string, casts: number[] = []) =>
  makeUnit("e1", {
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        auraId,
        at(10),
        "e1",
        "e1",
        "BUFF",
      ),
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        auraId,
        at(26),
        "e1",
        "e1",
        "BUFF",
      ),
    ],
    spellCastEvents: casts.map((t) =>
      makeSpellCastEvent(auraId, at(t), "e1", "E", "e1", "E"),
    ),
  }) as never;

describe("auraOffensiveOccurrences — a cast-less offensive aura (D16)", () => {
  it("Recklessness with no press: one (no press) occurrence, weight 0, the aura's span", () => {
    const [o, ...rest] = auraOffensiveOccurrences(
      unitWith("1719"),
      bounds,
    ).occurrences;
    expect(rest).toEqual([]);
    expect(o!.spellName).toBe("Recklessness (no press)");
    expect(o!.dangerWeight).toBe(0);
    expect([o!.startMs, o!.endMs]).toEqual([at(10), at(26)]);
  });
  it("a press at the aura's start is that press — no occurrence", () => {
    expect(
      auraOffensiveOccurrences(unitWith("1719", [10]), bounds).occurrences,
    ).toEqual([]);
  });
  it("a later press inside it ends the proc there (#3)", () => {
    const [o] = auraOffensiveOccurrences(
      unitWith("1719", [18]),
      bounds,
    ).occurrences;
    expect(o!.endMs).toBe(at(18));
  });
  it("a press of a DB2 override variant is the press of its own buff (fact7 D68)", () => {
    // Predator's Wake 1259431 on The Hunt's button; the caster died before
    // the The Hunt row that would have paired it
    expect(
      auraOffensiveOccurrences(unitWith("1259431", [10]), bounds).occurrences,
    ).toEqual([]);
  });
  it("an id with no enemy-CD cooldown is none (#2: Archangel 81700)", () => {
    expect(
      auraOffensiveOccurrences(unitWith("81700"), bounds).occurrences,
    ).toEqual([]);
  });
});

describe("auraOffensiveOccurrences — a press's own effect under another id (T255 / R108)", () => {
  // Kingsbane 385627: its own buff on the rogue for 14 s, and the stacking
  // buff 394095 with the first poison application after the press
  const aura = (ev: LogEvent, id: string, s: number) =>
    makeAuraEvent(ev, id, at(s), "e1", "e1", "BUFF");
  const rogue = (o: {
    press?: number;
    ownFrom?: number;
    ownTo?: number;
    stacks: number;
  }) =>
    makeUnit("e1", {
      spec: CombatUnitSpec.Rogue_Assassination,
      auraEvents: [
        ...(o.ownFrom !== undefined
          ? [
              aura(LogEvent.SPELL_AURA_APPLIED, "385627", o.ownFrom),
              aura(
                LogEvent.SPELL_AURA_REMOVED,
                "385627",
                o.ownTo ?? o.ownFrom + 14,
              ),
            ]
          : []),
        aura(LogEvent.SPELL_AURA_APPLIED, "394095", o.stacks),
        aura(LogEvent.SPELL_AURA_REMOVED, "394095", o.stacks + 14),
      ].sort((a, b) => a.timestamp - b.timestamp),
      spellCastEvents:
        o.press !== undefined
          ? [makeSpellCastEvent("385627", at(o.press), "e1", "E", "e2", "X")]
          : [],
    }) as never;

  it("the stacking buff 5.8 s after the press, the press's own aura running: the press's, no occurrence", () => {
    const r = auraOffensiveOccurrences(
      rogue({ press: 40.2, ownFrom: 40.2, stacks: 46 }),
      bounds,
    );
    expect(r.occurrences).toEqual([]);
    expect(r.pressOwnEffects).toEqual([
      {
        cooldownId: "385627",
        auraId: "394095",
        startMs: at(46),
        pressMs: at(40.2),
      },
    ]);
  });
  it("T308's run-on is the press's life for the ownership too (sol 80-WSL-BW57-6 #1)", () => {
    // pressed at 10 s, its 385627 never REMOVED (official end 24 s), a
    // Kingsbane tick at 28 s runs it on; the stacking buff at 26 s goes up
    // in the run-on — the press's, not a `(no press)` beside it
    const u = makeUnit("e1", {
      spec: CombatUnitSpec.Rogue_Assassination,
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "385627", 10),
        aura(LogEvent.SPELL_AURA_APPLIED, "394095", 26),
        aura(LogEvent.SPELL_AURA_REMOVED, "394095", 40),
      ],
      spellCastEvents: [
        makeSpellCastEvent("385627", at(10), "e1", "E", "e2", "X"),
      ],
    });
    (u as { damageOut: object[] }).damageOut = [
      {
        srcUnitId: "e1",
        destUnitId: "e2",
        spellId: "385627",
        spellName: "Kingsbane",
        logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: at(28) },
      },
    ];
    const r = auraOffensiveOccurrences(
      u as never,
      offensiveReadBounds(T0, at(120), [u as never], "3v3"),
    );
    expect(r.occurrences.map((o) => o.spellName)).not.toContain(
      "Kingsbane (no press)",
    );
    expect(r.pressOwnEffects).toEqual([
      {
        cooldownId: "385627",
        auraId: "394095",
        startMs: at(26),
        pressMs: at(10),
      },
    ]);
  });
  it("the friendly renderer reads the same run-on: no `Kingsbane (no press)` activation (sol 80-WSL-BW57-7 #1)", () => {
    const u = makeUnit("f1", {
      spec: CombatUnitSpec.Rogue_Assassination,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "385627",
          at(10),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "394095",
          at(26),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "394095",
          at(40),
          "f1",
          "f1",
          "BUFF",
        ),
      ],
      spellCastEvents: [
        makeSpellCastEvent("385627", at(10), "f1", "F", "e2", "X"),
      ],
    });
    (u as { damageOut: object[] }).damageOut = [
      {
        srcUnitId: "f1",
        destUnitId: "e2",
        spellId: "385627",
        spellName: "Kingsbane",
        logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: at(28) },
      },
    ];
    const names = (b?: { startTime: number; endTime: number }) =>
      auraOnlyActivations(
        u as never,
        [u as never],
        T0,
        at(120),
        at(120),
        b,
      ).map((a) => `${a.family}:${a.spellName}`);
    // on the timeline's own bounds the 394095 at 26 s is the press's
    expect(
      names(offensiveReadBounds(T0, at(120), [u as never], "3v3")),
    ).toEqual([]);
    // (unit-less bounds still read the official 24 s end: the line the fix removes)
    expect(names()).toEqual(["offensive:Kingsbane"]);
  });
  it("after the press's own aura ended it is no longer that press's", () => {
    const r = auraOffensiveOccurrences(
      rogue({ press: 40.2, ownFrom: 40.2, ownTo: 45, stacks: 46 }),
      bounds,
    );
    expect(r.occurrences.map((o) => o.spellName)).toEqual([
      "Kingsbane (no press)",
    ]);
    expect(r.pressOwnEffects).toEqual([]);
  });
  it("the cast's aura up with no press of it logged: not a press's", () => {
    const r = auraOffensiveOccurrences(
      rogue({ ownFrom: 40.2, stacks: 46 }),
      bounds,
    );
    expect(r.occurrences.map((o) => o.spellName)).toContain(
      "Kingsbane (no press)",
    );
    expect(r.pressOwnEffects).toEqual([]);
  });
  it("no aura of the cast at all: the cast-less occurrence it was", () => {
    const r = auraOffensiveOccurrences(rogue({ stacks: 46 }), bounds);
    expect(r.occurrences.map((o) => o.spellName)).toEqual([
      "Kingsbane (no press)",
    ]);
  });
});

describe("friendlyOffensiveCdActiveAt — [friendly offensive CD active] (fact7 D11 / D72 / D79)", () => {
  const round = { startTime: T0, endTime: at(120) };
  const friendly = (over: object) => makeUnit("f1", over) as never;
  const ask = (unit: never, s: number) =>
    friendlyOffensiveCdActiveAt([unit], [], new Set(["f1"]), at(s), round);

  it("a healing buff with no cooldown is no offensive cooldown (Archangel 81700)", () => {
    const unit = friendly({
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "81700",
          at(10),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "81700",
          at(28),
          "f1",
          "f1",
          "BUFF",
        ),
      ],
    });
    expect(ask(unit, 15)).toBe(false);
  });
  it("an offensive summon counts for its own length (Force of Nature 205636, 10 s)", () => {
    const unit = friendly({
      spellCastEvents: [
        makeSpellCastEvent("205636", at(10), "f1", "F", "f1", "F"),
      ],
    });
    expect([
      ask(unit, 9),
      ask(unit, 10),
      ask(unit, 19.9),
      ask(unit, 20.5),
    ]).toEqual([false, true, true, false]);
  });
  it("a cooldown's own aura still counts (Recklessness 1719)", () => {
    const unit = friendly({
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "1719",
          at(10),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "1719",
          at(22),
          "f1",
          "f1",
          "BUFF",
        ),
      ],
    });
    expect([ask(unit, 15), ask(unit, 23)]).toEqual([true, false]);
  });
  // B267 (user ruling 2026-11-28: T255 changes the timeline only): for the
  // tag every 394095 stack is an offensive aura of its own, as before T255 —
  // it reads on while the stacks run, past the 385627 aura's end. Ownership
  // comes to this reader with one life source (T340).
  it("Kingsbane: the tag reads the 394095 stacks as their own offensive aura, past the 385627 aura's end", () => {
    const unit = friendly({
      spec: CombatUnitSpec.Rogue_Assassination,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "385627",
          at(40),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "394095",
          at(46),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "385627",
          at(54),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "394095",
          at(60),
          "f1",
          "f1",
          "BUFF",
        ),
      ],
      spellCastEvents: [
        makeSpellCastEvent("385627", at(40), "f1", "F", "e1", "E"),
      ],
    });
    expect([
      ask(unit, 39),
      ask(unit, 47),
      ask(unit, 53.9),
      ask(unit, 57),
      ask(unit, 61),
    ]).toEqual([false, true, true, true, false]);
  });
  // codex 85-tk-L4-T255-1b #1 (1d9b0cbe r4): asked per application — an
  // own-id aura earlier in the round does not hide a later effect aura that
  // went up with none running
  it("an own-id aura that ended long before does not hide a later effect application", () => {
    const unit = friendly({
      spec: CombatUnitSpec.Rogue_Assassination,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "385627",
          at(10),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "385627",
          at(24),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "394095",
          at(80),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "394095",
          at(90),
          "f1",
          "f1",
          "BUFF",
        ),
      ],
    });
    expect([ask(unit, 30), ask(unit, 85), ask(unit, 91)]).toEqual([
      false,
      true,
      false,
    ]);
  });
  // 73296efc r4's rows: the log lists 394095 again after the 385627 aura
  // ended — the stacks are up until their own REMOVED (B267: as before T255)
  it("the stacking buff listed again after the own aura ended is still up until its own REMOVED", () => {
    const unit = friendly({
      spec: CombatUnitSpec.Rogue_Assassination,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "385627",
          at(25),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "394095",
          at(25.4),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "385627",
          at(36.2),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "394095",
          at(36.7),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "394095",
          at(42),
          "f1",
          "f1",
          "BUFF",
        ),
      ],
      spellCastEvents: [
        makeSpellCastEvent("385627", at(25), "f1", "F", "e1", "E"),
      ],
    });
    expect([
      ask(unit, 30),
      ask(unit, 37),
      ask(unit, 41),
      ask(unit, 43),
    ]).toEqual([true, true, true, false]);
  });
  // codex 85-tk-L4-T255-1c #2 (5443c00c r1): a reflected Execution Sentence
  // leaves the 343527 DEBUFF on the paladin beside his own 1234189 buff —
  // a debuff does not stand in for a buff
  it("a reflected own-id debuff does not hide the cast's self-buff", () => {
    const unit = friendly({
      spec: CombatUnitSpec.Paladin_Retribution,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "1234189",
          at(86.13),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "343527",
          at(86.131),
          "f1",
          "f1",
          "DEBUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "343527",
          at(96.13),
          "f1",
          "f1",
          "DEBUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "1234189",
          at(96.13),
          "f1",
          "f1",
          "BUFF",
        ),
      ],
      spellCastEvents: [
        makeSpellCastEvent("343527", at(86.1), "f1", "F", "e1", "E"),
      ],
    });
    // the any-source reader (enemy threat, panic press) drops debuffs
    const up = (sec: number) => hasOffensiveSpellActive(unit, at(sec), null);
    expect([up(85), up(90), up(97)]).toEqual([false, true, false]);
  });
  it("an own effect under another id with no same-id aura of the cast is still the span (Colossus Smash 208086)", () => {
    const unit = friendly({
      spec: CombatUnitSpec.Warrior_Arms,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "208086",
          at(10),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "208086",
          at(20),
          "f1",
          "f1",
          "BUFF",
        ),
      ],
    });
    expect([ask(unit, 15), ask(unit, 21)]).toEqual([true, false]);
  });
  // r13 P7 / user ruling A16 (2026-11-18): a healer's throughput major on
  // the offensive roster is no offensive cooldown in that healer's hands —
  // the enemy side's gate, `isHealerHeldOffensive`
  const selfBuff = (id: string, spec: CombatUnitSpec) =>
    friendly({
      spec,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          id,
          at(10),
          "f1",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          id,
          at(22),
          "f1",
          "f1",
          "BUFF",
        ),
      ],
      spellCastEvents: [makeSpellCastEvent(id, at(10), "f1", "F", "f1", "F")],
    });
  it("a Holy Paladin's Avenging Wrath alone sets no tag; a Retribution Paladin's does", () => {
    expect(ask(selfBuff("31884", CombatUnitSpec.Paladin_Holy), 15)).toBe(false);
    expect(ask(selfBuff("31884", CombatUnitSpec.Paladin_Retribution), 15)).toBe(
      true,
    );
  });
  it("a healer's Blood Fury alone sets no tag; a damage dealer's does", () => {
    expect(ask(selfBuff("33697", CombatUnitSpec.Shaman_Restoration), 15)).toBe(
      false,
    );
    expect(ask(selfBuff("33697", CombatUnitSpec.Shaman_Enhancement), 15)).toBe(
      true,
    );
  });
  it("Power Infusion a healer put on a teammate still counts", () => {
    const dps = makeUnit("f1", {
      spec: CombatUnitSpec.Mage_Fire,
      auraEvents: [
        makeAuraEvent(
          LogEvent.SPELL_AURA_APPLIED,
          "10060",
          at(10),
          "f2",
          "f1",
          "BUFF",
        ),
        makeAuraEvent(
          LogEvent.SPELL_AURA_REMOVED,
          "10060",
          at(25),
          "f2",
          "f1",
          "BUFF",
        ),
      ],
    }) as never;
    expect(
      friendlyOffensiveCdActiveAt(
        [dps],
        [],
        new Set(["f1", "f2"]),
        at(15),
        round,
      ),
    ).toBe(true);
  });
});
