/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pipeline T625 (GH #268 E2, user ruling R177): an enemy roster area control
 * that put its aura on nobody, logged no miss and did no damage prints as
 * `[PRESS] … (hit nobody)` (7792ca1a-r2: a Blinding Sleet that reached no
 * one was on no line — roster ids have no `[PRESS]`, every control family
 * reads landings).
 */
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { emitOffListPressEntries } from "../src/context/timelineSections/offListPress";
import { ensureAnalysisData } from "../src/data/ensure";
import {
  areaControlPressHitNobody,
  extractHitNobodyControlPresses,
  extractOffListPresses,
} from "../src/utils/offListPress";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 3_000_000;
const SLEET = "207167";
const DK = "dk-1";
const AT = T0 + 40_000;

const dk = (over: { damageOut?: any[] } = {}) =>
  makeUnit(DK, {
    name: "Dk",
    class: CombatUnitClass.DeathKnight,
    spec: CombatUnitSpec.DeathKnight_Frost,
    reaction: CombatUnitReaction.Hostile,
    info: { talents: [], pvpTalents: [] },
    spellCastEvents: [makeSpellCastEvent(SLEET, AT, "", "nil", DK, "Dk")],
    ...over,
  } as any);
const victim = (auraEvents: any[] = []) =>
  makeUnit("p-1", { name: "Owner", auraEvents } as any);
const combatOf = (...units: any[]) =>
  ({
    startTime: T0,
    endTime: T0 + 300_000,
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  }) as unknown as AtomicArenaCombat;

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("T625: an enemy area control that hit nobody", () => {
  it("no aura, miss or damage of its ids: hit nobody, and one press of it", () => {
    const u = dk();
    const v = victim();
    expect(areaControlPressHitNobody(u, u.spellCastEvents[0]!, [u, v])).toBe(
      true,
    );
    const presses = extractHitNobodyControlPresses(
      [u],
      combatOf(u, v),
      T0 + 300_000,
    );
    expect(presses.map((p) => [p.spellId, p.timeSeconds, p.hitNobody])).toEqual(
      [[SLEET, 40, true]],
    );
    // the presses no roster names are unchanged: a roster id is none of them
    expect(extractOffListPresses([u], combatOf(u, v), T0 + 300_000)).toEqual(
      [],
    );
  });

  it("Blinding Light is an area control too (codex 85-tk-L2-T625-1 #1, 9af1eba3 r3)", () => {
    const pal = makeUnit("pal-1", {
      name: "Pal",
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Holy,
      reaction: CombatUnitReaction.Hostile,
      info: { talents: [], pvpTalents: [] },
      spellCastEvents: [
        makeSpellCastEvent("115750", AT, "", "nil", "pal-1", "Pal"),
      ],
    } as any);
    const v = victim();
    expect(
      areaControlPressHitNobody(pal, pal.spellCastEvents[0]!, [pal, v]),
    ).toBe(true);
    const hit = victim([
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "105421",
        AT + 5,
        "pal-1",
        "p-1",
      ),
    ]);
    expect(
      areaControlPressHitNobody(pal, pal.spellCastEvents[0]!, [pal, hit]),
    ).toBe(false);
  });

  it("its disorient on anyone (a pet too), a miss row or a damage row: it hit someone", () => {
    const u = dk();
    const landed = victim([
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, SLEET, AT + 300, DK, "p-1"),
    ]);
    expect(
      areaControlPressHitNobody(u, u.spellCastEvents[0]!, [u, landed]),
    ).toBe(false);
    const missed = dk();
    (missed as any).missesOut = [
      {
        spellId: SLEET,
        srcUnitId: DK,
        destUnitId: "p-1",
        missType: "IMMUNE",
        timestamp: AT + 50,
        logLine: { event: LogEvent.SPELL_MISSED, timestamp: AT + 50 },
      },
    ];
    expect(
      areaControlPressHitNobody(missed, missed.spellCastEvents[0]!, [
        missed,
        victim(),
      ]),
    ).toBe(false);
    const hit = dk({
      damageOut: [{ spellId: SLEET, timestamp: AT + 100, destUnitId: "p-1" }],
    });
    expect(
      areaControlPressHitNobody(hit, hit.spellCastEvents[0]!, [hit, victim()]),
    ).toBe(false);
    // an aura of it 3 s later is not this press's landing
    const late = victim([
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, SLEET, AT + 3_000, DK, "p-1"),
    ]);
    expect(areaControlPressHitNobody(u, u.spellCastEvents[0]!, [u, late])).toBe(
      true,
    );
  });

  it("the line: `[PRESS] … Blinding Sleet (…) (hit nobody)`", () => {
    const u = dk();
    const lines: string[] = [];
    const owner = victim();
    emitOffListPressEntries({
      owner,
      friends: [owner],
      pid: () => "1(HPaladin)",
      enemyPid: () => "4(FDKnight)",
      addEntry: (_t, ...l) => {
        lines.push(l[0] as string);
        return true;
      },
      entries: [],
      presses: extractHitNobodyControlPresses(
        [u],
        combatOf(u, owner),
        T0 + 300_000,
      ),
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^0:40 {2}\[PRESS\] {3}4\(FDKnight\) \(Frost Death Knight\): Blinding Sleet( \([^)]*\))? \(hit nobody\)$/,
    );
  });
});
