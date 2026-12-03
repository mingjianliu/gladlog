/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * fact6 F20 — the immunity class ("is the target immune at this instant"):
 *  - D8: the Spirit of Redemption forms are an immunity form for the control
 *    sampler (`auraIsImmunityForm` → `ccSamplerFor` blockers), as for the
 *    interrupt test;
 *  - D14: one "was this press refused as IMMUNE" reading
 *    (`pressImmuneMissRows` / `pressRefusedImmuneOn`);
 *  - D17 (ruling 3): Peaceweaver is an immunity-kind save with its DB2 mask
 *    (126) — an `[ENEMY DEF]` event per carrier, `immune to magic`, holding
 *    while up and cutting the carrier's defenseless spans;
 *  - Q4: a ≤ 1 s triggered immunity is not its parent's standing mask
 *    (Cloak of Shadows, Metamorphosis).
 */
import { CombatUnitClass, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { emitEnemyDefEntries } from "../src/context/timelineSections/enemyDef";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  ENEMY_IMMUNITY_SAVE_AURAS,
  ENEMY_IMMUNITY_TEAM_PROC_AURAS,
} from "../src/data/spellIdLists";
import { immunitySchoolMask } from "../src/data/spellSchools";
import {
  pressImmuneMissRows,
  pressImmuneRowsLandedAgain,
  pressRefusedImmuneOn,
} from "../src/utils/castMissRows";
import {
  ccSamplerFor,
  ccTargetBlockerIntervals,
} from "../src/utils/ccTargetState";
import {
  auraBlocksInterrupt,
  auraIsImmunityForm,
} from "../src/utils/combatStates";
import {
  enemyDefensiveEvents,
  immunityLastsItsAura,
  immunitySchoolWords,
  isImmunitySaveAura,
  limitedImmunitySchoolMask,
  ownSaveSpanS,
  schoolLimitedImmunityNames,
} from "../src/utils/enemyDefensives";

const T0 = Date.UTC(2026, 9, 25);
const ms = (s: number) => T0 + s * 1000;

beforeAll(async () => {
  await ensureAnalysisData();
});

function unit(id: string, over: Record<string, unknown> = {}): any {
  return {
    id,
    name: id,
    type: 1,
    spec: "270",
    reaction: 2,
    info: {},
    spellCastEvents: [],
    auraEvents: [],
    damageOut: [],
    damageIn: [],
    healIn: [],
    deathRecords: [],
    advancedActions: [],
    actionIn: [],
    actionOut: [],
    ...over,
  };
}
const auraRow = (
  event: LogEvent,
  spellId: string,
  src: string,
  dest: string,
  atS: number,
): any => ({
  spellId,
  spellName: `S${spellId}`,
  srcUnitId: src,
  srcUnitName: src,
  destUnitId: dest,
  destUnitName: dest,
  timestamp: ms(atS),
  logLine: { event, timestamp: ms(atS), parameters: [] },
  auraType: "BUFF",
});
const castRow = (spellId: string, dest: string, atS: number): any => ({
  spellId,
  spellName: `S${spellId}`,
  destUnitId: dest,
  destUnitName: dest,
  timestamp: ms(atS),
  logLine: {
    event: LogEvent.SPELL_CAST_SUCCESS,
    timestamp: ms(atS),
    parameters: [],
  },
});
const missRow = (
  spellId: string,
  dest: string,
  atS: number,
  event = LogEvent.SPELL_MISSED,
  missType = "IMMUNE",
) => ({
  spellId,
  missType,
  destUnitId: dest,
  timestamp: ms(atS),
  logLine: { event, timestamp: ms(atS) },
});

describe("D8 — the Spirit of Redemption forms are an immunity form", () => {
  it("both forms, and nothing DB2 already encodes or no ruling covers", () => {
    expect(auraIsImmunityForm("215769")).toBe(true); // pressed
    expect(auraIsImmunityForm("27827")).toBe(true); // on death
    expect(auraIsImmunityForm("409293")).toBe(false); // Burrow
    expect(auraIsImmunityForm("11327")).toBe(false); // Vanish
    expect(auraIsImmunityForm("642")).toBe(false); // Divine Shield: DB2
    // the interrupt test reads the same predicate
    expect(auraBlocksInterrupt("27827")).toBe(true);
    expect(auraBlocksInterrupt("215769")).toBe(true);
  });

  it("c992ce75 0:47–0:55: the control sampler reads a priest in the form as immune", () => {
    const owner = unit("o", {
      reaction: 1,
      class: CombatUnitClass.Paladin,
      spec: "70",
    });
    const priest = unit("p", {
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, "215769", "p", "p", 45.6),
        auraRow(LogEvent.SPELL_AURA_REMOVED, "215769", "p", "p", 54.7),
      ],
    });
    const combat: any = {
      startTime: T0,
      endTime: ms(120),
      startInfo: { zoneId: "1505" },
      units: { o: owner, p: priest },
    };
    const sampler = ccSamplerFor({
      combat,
      owner,
      cd: {
        spellId: "853", // Hammer of Justice
        spellName: "Hammer of Justice",
        tag: "CC",
        cooldownSeconds: 45,
        maxChargesDetected: 1,
        casts: [],
        availableWindows: [],
        neverUsed: true,
      },
      enemyIds: new Set(["p"]),
    });
    expect(sampler).not.toBeNull();
    // every second the form overlaps, the boundary seconds included
    for (const s of [45, 47, 50, 54])
      expect(sampler!.stateAt(priest, s), String(s)).toMatchObject({
        ok: false,
        reason: "target-immune",
      });
    // control: after the form the target is no longer "immune" (it fails on
    // the next condition — no positions in this fixture)
    expect(sampler!.stateAt(priest, 56)).not.toMatchObject({
      reason: "target-immune",
    });
  });
});

describe("D14 — the one 'was this press refused as IMMUNE' reading", () => {
  const casts = [ms(30)];
  it("a non-periodic IMMUNE row of the cast or its effect, in the cast's window, on that unit", () => {
    // Storm Bolt 107570: its IMMUNE is logged under the stun 132169
    const rows = [missRow("132169", "e", 30.01)];
    expect(pressImmuneMissRows(rows, "107570", casts, ms(30))).toHaveLength(1);
    expect(pressRefusedImmuneOn(rows, "107570", casts, ms(30), "e")).toBe(true);
    expect(pressRefusedImmuneOn(rows, "107570", casts, ms(30), "x")).toBe(
      false,
    );
  });
  it("not a DoT tick, not another miss type, not outside the window", () => {
    const at = (r: ReturnType<typeof missRow>) =>
      pressRefusedImmuneOn([r], "360194", casts, ms(30), "e");
    expect(at(missRow("360194", "e", 30.0))).toBe(true);
    expect(at(missRow("360194", "e", 31, LogEvent.SPELL_PERIODIC_MISSED))).toBe(
      false,
    );
    expect(at(missRow("360194", "e", 30, LogEvent.SPELL_MISSED, "MISS"))).toBe(
      false,
    );
    expect(at(missRow("360194", "e", 33))).toBe(false);
  });
  it("F20 wide residual (0373256a r1 2:14): The Hunt's impact row 1246169 at the press's target is the press's — its IMMUNE counts", () => {
    const castRow = (id: string, dest: string, atS: number) => ({
      spellId: id,
      spellName: "The Hunt",
      destUnitId: dest,
      timestamp: ms(atS),
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms(atS) },
    });
    const hunts = [ms(30)];
    const rows = [
      missRow("1246168", "totem", 30.34), // the Grounding Totem's
      missRow("1246169", "pal", 30.393), // the impact's, on the paladin
    ];
    const pressCasts = [
      castRow("1246167", "pal", 30),
      castRow("1246169", "pal", 30.393),
    ];
    // without the caster's rows: only its own ids
    expect(pressRefusedImmuneOn(rows, "1246167", hunts, ms(30), "pal")).toBe(
      false,
    );
    expect(
      pressRefusedImmuneOn(rows, "1246167", hunts, ms(30), "pal", pressCasts),
    ).toBe(true);
    // an impact row at another unit, or past the window, is not the press's
    expect(
      pressRefusedImmuneOn(rows, "1246167", hunts, ms(30), "pal", [
        castRow("1246169", "x", 30.393),
      ]),
    ).toBe(false);
    expect(
      pressRefusedImmuneOn(
        [missRow("1246169", "pal", 33)],
        "1246167",
        hunts,
        ms(30),
        "pal",
        [castRow("1246169", "pal", 33)],
      ),
    ).toBe(false);
    // codex 20-F20-33: the other The Hunt, 370965 → 370966 (DB2 charge
    // trigger; 457 of 477 presses followed on the 605)
    expect(
      pressRefusedImmuneOn(
        [missRow("370966", "pal", 30.393)],
        "370965",
        hunts,
        ms(30),
        "pal",
        [castRow("370965", "pal", 30), castRow("370966", "pal", 30.393)],
      ),
    ).toBe(true);
  });
  it("codex 20-F20-28 #2: a same-name cast of another id is no follow-up — only a DB2-triggered id is", () => {
    const castRow = (id: string, name: string, dest: string, atS: number) => ({
      spellId: id,
      spellName: name,
      destUnitId: dest,
      timestamp: ms(atS),
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: ms(atS) },
    });
    // Moonfire 8921 lands; Cat Form; Lunar Inspiration's Moonfire 155625 is
    // pressed at the same target and refused
    const casts = [
      castRow("8921", "Moonfire", "e", 30),
      castRow("768", "Cat Form", "druid", 31.15),
      castRow("155625", "Moonfire", "e", 32.3),
    ];
    const misses = [missRow("155625", "e", 32.3)];
    expect(
      pressRefusedImmuneOn(misses, "8921", [ms(30)], ms(30), "e", casts),
    ).toBe(false);
    // the second press is refused on its own reading
    expect(
      pressRefusedImmuneOn(misses, "155625", [ms(32.3)], ms(32.3), "e", casts),
    ).toBe(true);
    // The Hunt: a second press of a press that triggers the same id, between
    // the press and the impact row, owns the row
    const hunt = [
      castRow("1246167", "The Hunt", "pal", 30),
      castRow("1259431", "Predator's Wake", "pal", 30.2),
      castRow("1246169", "The Hunt", "pal", 30.393),
    ];
    const huntMiss = [missRow("1246169", "pal", 30.393)];
    expect(
      pressRefusedImmuneOn(huntMiss, "1246167", [ms(30)], ms(30), "pal", hunt),
    ).toBe(false);
    expect(
      pressRefusedImmuneOn(
        huntMiss,
        "1259431",
        [ms(30.2)],
        ms(30.2),
        "pal",
        hunt,
      ),
    ).toBe(true);
  });
});

describe("D17 — Peaceweaver is an immunity-kind save with its DB2 mask (ruling 3)", () => {
  const PEACEWEAVER = "353319";
  const RESTORAL = "388615";

  it("the aura sets, the DB2 mask and the label", () => {
    expect(ENEMY_IMMUNITY_SAVE_AURAS[PEACEWEAVER]).toBe("Peaceweaver");
    expect(ENEMY_IMMUNITY_TEAM_PROC_AURAS.has(PEACEWEAVER)).toBe(true);
    expect(isImmunitySaveAura(PEACEWEAVER)).toBe(true);
    expect(immunitySchoolMask(PEACEWEAVER)).toBe(0x7e);
    expect(limitedImmunitySchoolMask(PEACEWEAVER)).toBe(0x7e);
    expect(immunitySchoolWords(0x7e)).toBe("magic");
    expect(schoolLimitedImmunityNames().has("Peaceweaver")).toBe(true);
    // a DB2 school immunity on the aura itself holds while it is up
    expect(immunityLastsItsAura(PEACEWEAVER)).toBe(true);
    // the all-school immunity-kind saves stay full (no limited mask)
    expect(limitedImmunitySchoolMask("378441")).toBeUndefined(); // Time Stop
    expect(limitedImmunitySchoolMask("409293")).toBeUndefined(); // Burrow
  });

  it("4caab013 1:38: one `immune` event per carrier, pressed by the monk's Restoral, cutting each carrier's span", () => {
    const peace = (dest: string, from: number, to: number) => [
      auraRow(LogEvent.SPELL_AURA_APPLIED, PEACEWEAVER, "monk", dest, from),
      auraRow(LogEvent.SPELL_AURA_REMOVED, PEACEWEAVER, "monk", dest, to),
    ];
    const monk = unit("monk", {
      spellCastEvents: [castRow(RESTORAL, "0000000000000000", 98.25)],
      auraEvents: peace("monk", 98.28, 100.3),
    });
    const ally = unit("ally", { auraEvents: peace("ally", 98.3, 100.32) });
    const enemies = [monk, ally];
    const combat = { startTime: T0, endTime: ms(180) };
    for (const [u, at] of [
      [monk, 98.28],
      [ally, 98.3],
    ] as const) {
      const evs = enemyDefensiveEvents(u, enemies, combat).filter(
        (e) => e.spellId === PEACEWEAVER,
      );
      expect(evs, u.id).toHaveLength(1);
      expect(evs[0]).toMatchObject({
        kind: "immune",
        spellName: "Peaceweaver",
        casterId: u.id,
        pressSeconds: 98.25,
      });
      expect(evs[0]!.atSeconds).toBeCloseTo(at, 5);
      expect(evs[0]!.observedSeconds).toBeCloseTo(2.02, 5);
      expect(evs[0]!.noPressLogged).toBeUndefined();
      expect(ownSaveSpanS(evs[0]!, false)).toBeDefined();
    }
  });

  it("fact7 D44 (ba5e59c6 2:02): on a carrier that did not press it, the event keeps whose press it was", () => {
    const peace = (dest: string, from: number, to: number) => [
      auraRow(LogEvent.SPELL_AURA_APPLIED, PEACEWEAVER, "monk", dest, from),
      auraRow(LogEvent.SPELL_AURA_REMOVED, PEACEWEAVER, "monk", dest, to),
    ];
    const monk = unit("monk", {
      spellCastEvents: [castRow(RESTORAL, "0000000000000000", 98.25)],
      auraEvents: peace("monk", 98.28, 100.3),
    });
    const ally = unit("ally", { auraEvents: peace("ally", 98.3, 100.32) });
    const enemies = [monk, ally];
    const combat = { startTime: T0, endTime: ms(180) };
    const event = (u: any) =>
      enemyDefensiveEvents(u, enemies, combat).find(
        (e) => e.spellId === PEACEWEAVER,
      )!;
    expect(event(ally).procSource).toEqual({
      unitName: "monk",
      spellName: "Restoral",
    });
    expect(event(monk).procSource).toBeUndefined();
    // T189: the press is named by its own cast and presser, for the HP reader
    expect(event(monk).pressSpellId).toBe(RESTORAL);
    expect(event(monk).pressSrcUnitId).toBeUndefined();
    expect(event(ally).pressSpellId).toBe(RESTORAL);
    expect(event(ally).pressSrcUnitId).toBe("monk");
    expect(event(monk).pressLineIndex).toBeUndefined();

    const lines: string[] = [];
    emitEnemyDefEntries({
      matchStartMs: T0,
      matchEndSeconds: 180,
      enemies,
      enemyPid: (n: string) => `E:${n}`,
      friends: [],
      roundBounds: undefined,
      pid: (n: string) => `F:${n}`,
      actorLabel: (n: string) => `E:${n}`,
      addEntry: (_t: number, line: string) => lines.push(line),
      _allUnits: enemies,
    } as never);
    // the ally's own line (fact11 D45: the monk's line now also names it,
    // `; also on E:ally`)
    expect(lines.find((l) => l.includes("E:ally ("))).toContain(
      "from E:monk's Restoral",
    );
    const monkLine = lines.find((l) => l.includes("E:monk ("));
    expect(monkLine).not.toContain(" from ");
    expect(monkLine).toContain("; also on E:ally)");
  });

  it("an aura the OTHER side put on the unit is not its save", () => {
    // the source "monk" is not on the unit's team
    const enemy = unit("e", {
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, PEACEWEAVER, "monk", "e", 10),
        auraRow(LogEvent.SPELL_AURA_REMOVED, PEACEWEAVER, "monk", "e", 12),
      ],
    });
    expect(
      enemyDefensiveEvents(enemy, [enemy], {
        startTime: T0,
        endTime: ms(60),
      }).filter((e) => e.spellId === PEACEWEAVER),
    ).toEqual([]);
  });
});

describe("Q4 — a ≤ 1 s triggered immunity is not the parent's standing mask", () => {
  it("Cloak of Shadows, Metamorphosis and Void Metamorphosis lost the 127 their 1 s trigger gave them; the standing immunities keep theirs", () => {
    expect(immunitySchoolMask("31224")).toBeUndefined();
    expect(immunitySchoolMask("191427")).toBeUndefined();
    expect(immunitySchoolMask("1217605")).toBeUndefined();
    expect(immunitySchoolMask("642")).toBe(127); // Divine Shield
    expect(immunitySchoolMask("1022")).toBe(1); // Blessing of Protection
    expect(immunitySchoolMask("204018")).toBe(126); // Spellwarding
    // the signed table still says what Cloak stops
    expect(limitedImmunitySchoolMask("31224")).toBe(0x7e);
  });
});

describe("F20 residual — one target-immunity reading for the control sampler and the healer-offense lines", () => {
  const combatOf = (...us: any[]): any => ({
    startTime: T0,
    endTime: ms(300),
    startInfo: { zoneId: "1505" },
    units: Object.fromEntries(us.map((u) => [u.id, u])),
  });
  const blockedAt = (ivs: { fromS: number; toS: number }[], s: number) =>
    ivs.some((iv) => iv.fromS <= s && s < iv.toS);

  it("s0/76-1 0:32.6–0:37.6: Cloak of Shadows blocks Binding Shot's arcane stun by the signed school mask, never a physical stun", () => {
    const rogue = unit("r", {
      class: CombatUnitClass.Rogue,
      spec: "261",
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, "31224", "r", "r", 32.6),
        auraRow(LogEvent.SPELL_AURA_REMOVED, "31224", "r", "r", 37.6),
      ],
    });
    const combat = combatOf(rogue);
    const bs = ccTargetBlockerIntervals(
      rogue,
      combat,
      "109248",
      "Binding Shot",
    );
    expect(bs.map((iv) => iv.spellId)).toEqual(["31224"]);
    expect(blockedAt(bs, 34)).toBe(true);
    expect(blockedAt(bs, 38)).toBe(false);
    // Kidney Shot is physical: Cloak's 126 does not cover it
    expect(
      ccTargetBlockerIntervals(rogue, combat, "408", "Kidney Shot"),
    ).toEqual([]);
  });

  it("s0/72-1 3:01–3:05: a healer in Spirit of Redemption is not a control target for the healer-offense reading either", () => {
    const priest = unit("p", {
      auraEvents: [
        auraRow(LogEvent.SPELL_AURA_APPLIED, "27827", "p", "p", 181.2),
        auraRow(LogEvent.SPELL_AURA_REMOVED, "27827", "p", "p", 185.4),
      ],
    });
    const ivs = ccTargetBlockerIntervals(
      priest,
      combatOf(priest),
      "853",
      "Hammer of Justice",
    );
    expect(blockedAt(ivs, 183)).toBe(true);
    expect(blockedAt(ivs, 186)).toBe(false);
  });
});

describe("T216 — an IMMUNE row after the press's own aura went up is not the press refused", () => {
  // Prayer of Mending 33076 puts up 41635; pressed at 30 s
  const POM = "33076";
  const casts = [ms(30)];
  const aura = (atS: number, event = LogEvent.SPELL_AURA_APPLIED) => ({
    spellId: "41635",
    destUnitId: "e",
    logLine: { event, timestamp: ms(atS) },
  });
  const refused = (applied?: ReturnType<typeof aura>[]) =>
    pressImmuneMissRows(
      [missRow("41635", "e", 31.27)],
      POM,
      casts,
      ms(30),
      undefined,
      [],
      applied,
    ).length;

  it("the aura up 0.4 s before the IMMUNE row: a later bounce was refused, the press landed (fact14 D35)", () => {
    expect(refused([aura(30.875)])).toBe(0);
  });
  it("no application, or none handed in: the press was refused", () => {
    expect(refused([])).toBe(1);
    expect(refused()).toBe(1);
  });
  it("an application in the IMMUNE row's own instant, on another unit, or an aura's removal proves nothing", () => {
    expect(refused([aura(31.25)])).toBe(1);
    expect(refused([{ ...aura(30.875), destUnitId: "x" }])).toBe(1);
    expect(refused([aura(30.875, LogEvent.SPELL_AURA_REMOVED)])).toBe(1);
  });
  it("a control CAST keeps its refusal when its non-control aura went up first (codex 85-tk-KICK-T216-1 #1)", () => {
    // Binding Shot 109248: the tether 117405 goes up, the stun 117526 is
    // refused a second later
    expect(
      pressImmuneMissRows(
        [missRow("117526", "e", 31)],
        "109248",
        casts,
        ms(30),
        undefined,
        [],
        [{ ...aura(30.05), spellId: "117405" }],
      ),
    ).toHaveLength(1);
  });
  it("a control keeps its refusal when its damage landed and nothing of the stun went up", () => {
    // Storm Bolt 107570: the stun 132169 IMMUNE is the press refused
    expect(
      pressImmuneMissRows(
        [missRow("132169", "e", 31.27)],
        "107570",
        casts,
        ms(30),
        undefined,
        [{ spellId: "107570", destUnitId: "e", timestamp: ms(30.2) } as never],
        [],
      ),
    ).toHaveLength(1);
  });
});

describe("T494 (ruling R129) — a control's own aura refused on a unit it had already landed on is not the press refused", () => {
  // Snowdrift 389794 pulses its control 389823; pressed at 30 s
  const SNOWDRIFT = "389794";
  const PULSE = "389823";
  const casts = [ms(30)];
  const up = (
    spellId: string,
    destUnitId: string,
    atS: number,
    event = LogEvent.SPELL_AURA_APPLIED,
  ) => ({ spellId, destUnitId, logLine: { event, timestamp: ms(atS) } });
  const rows = (
    misses: ReturnType<typeof missRow>[],
    applied?: ReturnType<typeof up>[],
    spellId = SNOWDRIFT,
  ) =>
    pressImmuneMissRows(
      misses,
      spellId,
      casts,
      ms(30),
      undefined,
      [],
      applied,
    ).map((m) => m.destUnitId);

  it("the pulse landed on the unit, a later pulse was refused there: no refusal of the press (ed0ed230 r0 0:43)", () => {
    expect(rows([missRow(PULSE, "e", 31.3)], [up(PULSE, "e", 30.3)])).toEqual(
      [],
    );
    // a REFRESH is the aura up as well
    expect(
      rows(
        [missRow(PULSE, "e", 31.3)],
        [up(PULSE, "e", 30.3, LogEvent.SPELL_AURA_REFRESH)],
      ),
    ).toEqual([]);
  });
  it("a first refusal on another unit stays the press's, beside the one that is dropped", () => {
    expect(
      rows(
        [missRow(PULSE, "e", 31.3), missRow(PULSE, "f", 30.4)],
        [up(PULSE, "e", 30.3)],
      ),
    ).toEqual(["f"]);
  });
  it("refused before it ever landed there, in the refusal's own instant, or with only a REMOVED before: still refused", () => {
    expect(rows([missRow(PULSE, "e", 30.3)], [up(PULSE, "e", 31)])).toEqual([
      "e",
    ]);
    expect(rows([missRow(PULSE, "e", 31.3)], [up(PULSE, "e", 31.28)])).toEqual([
      "e",
    ]);
    expect(
      rows(
        [missRow(PULSE, "e", 31.3)],
        [up(PULSE, "e", 30.3, LogEvent.SPELL_AURA_REMOVED)],
      ),
    ).toEqual(["e"]);
  });
  it("a DIFFERENT component of the press up on the unit proves nothing (T216's control exception, Binding Shot)", () => {
    expect(
      rows([missRow("117526", "e", 31)], [up("117405", "e", 30.05)], "109248"),
    ).toEqual(["e"]);
  });
  it("a hard control's own aura: landed, then refused again on that unit — not the press refused", () => {
    // Storm Bolt 107570 → 132169
    expect(
      rows(
        [missRow("132169", "e", 31.27)],
        [up("132169", "e", 30.5)],
        "107570",
      ),
    ).toEqual([]);
  });
  it("an application that belongs to the next press of the spell is not this press's", () => {
    expect(
      pressImmuneMissRows(
        [missRow(PULSE, "e", 31.3)],
        SNOWDRIFT,
        [ms(10), ms(30)],
        ms(30),
        undefined,
        [],
        [up(PULSE, "e", 12)],
      ),
    ).toHaveLength(1);
  });
  it("no applications handed in: the reading is unchanged", () => {
    expect(rows([missRow(PULSE, "e", 31.3)])).toEqual(["e"]);
  });
  it("another aura of the same press up on the unit is not the refused one (asked by the row's id, not the press's effect auras)", () => {
    // Snowdrift's slow stage 390171 is on; its control 389823 is refused
    expect(
      rows([missRow(PULSE, "e", 31.3)], [up("390171", "e", 30.3)]),
    ).toEqual(["e"]);
  });
  it("on and off again inside the same-instant span, then refused: it had landed (2e45d523 4:07)", () => {
    // on at +80 ms, off at +142 ms, refused again at +168 ms
    expect(
      rows(
        [missRow(PULSE, "e", 30.168)],
        [
          up(PULSE, "e", 30.08),
          up(PULSE, "e", 30.142, LogEvent.SPELL_AURA_REMOVED),
        ],
      ),
    ).toEqual([]);
    // without the removal between them the two rows are one instant
    expect(
      rows([missRow(PULSE, "e", 30.168)], [up(PULSE, "e", 30.08)]),
    ).toEqual(["e"]);
    // a removal BEFORE the application is not that application's
    expect(
      rows(
        [missRow(PULSE, "e", 30.168)],
        [
          up(PULSE, "e", 30.05, LogEvent.SPELL_AURA_REMOVED),
          up(PULSE, "e", 30.08),
        ],
      ),
    ).toEqual(["e"]);
  });
  it("pressImmuneRowsLandedAgain names exactly the rows the rule takes off a control press", () => {
    const misses = [missRow(PULSE, "e", 31.3), missRow(PULSE, "f", 30.4)];
    expect(
      pressImmuneRowsLandedAgain(misses, SNOWDRIFT, casts, ms(30), undefined, [
        up(PULSE, "e", 30.3),
      ]).map((m) => m.destUnitId),
    ).toEqual(["e"]);
    // a non-control press has none (T216 reads those)
    expect(
      pressImmuneRowsLandedAgain(
        [missRow("41635", "e", 31.27)],
        "33076",
        casts,
        ms(30),
        undefined,
        [up("41635", "e", 30.875)],
      ),
    ).toEqual([]);
  });
});
