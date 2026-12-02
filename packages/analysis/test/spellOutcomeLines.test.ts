/**
 * Reliability leftovers batch 13 (user ruling 2026-09-26): Grounding /
 * reflect / Sanctuary outcomes and the owner's rejected-press runs.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  groundedControls,
  ownerRejectRuns,
  reflectCount,
  reflectedSpells,
  sanctuaryRemovals,
} from "../src/context/spellOutcomeLines";
import { ensureAnalysisData } from "../src/data/ensure";
import { sanctuaryRemovesControl } from "../src/utils/sanctuaryRemovals";

beforeAll(async () => {
  await ensureAnalysisData();
});

const T0 = 1_000_000;
const cast = (spellId: string, tS: number, destUnitId: string) => ({
  spellId,
  spellName: "x",
  destUnitId,
  logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: T0 + tS * 1000 },
});
const unit = (id: string, over: Record<string, unknown> = {}): any => ({
  id,
  name: `${id}-R-US`,
  spellCastEvents: [],
  auraEvents: [],
  missesOut: [],
  damageIn: [],
  absorbsIn: [],
  advancedActions: [],
  ...over,
});

describe("groundedControls (7d1f)", () => {
  const TOTEM = "Creature-0-4222-1911-5458-5925-0000050C82";
  it("a Polymorph into a Grounding Totem is stated; a damage spell and the owner's own cast are not", () => {
    // the totem's outcome line (SPELL_MISSED IMMUNE, as in 7d1f) — required
    // since the codex review of batch 13
    const immune = (spellId: string, s: number) => ({
      spellId,
      destUnitId: TOTEM,
      missType: "IMMUNE",
      logLine: { timestamp: T0 + s * 1000 },
    });
    const mage = unit("Player-M", {
      spellCastEvents: [cast("118", 6.4, TOTEM), cast("108853", 7.8, TOTEM)],
      missesOut: [immune("118", 6.4), immune("108853", 7.8)],
    });
    const owner = unit("Player-O", {
      spellCastEvents: [cast("33786", 9, TOTEM)],
    });
    const out = groundedControls([mage, owner], T0, new Set(["Player-O"]));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ casterId: "Player-M", spellId: "118" });
  });

  it("F-E27: a trap eaten by the totem (IMMUNE miss, no cast aimed at it) is stated — the owner's too", () => {
    // c2058ed4 L5985: Freezing Trap cast 187650 has no destination; the only
    // trace is `SPELL_MISSED … Grounding Totem … 3355 IMMUNE`.
    const trapMiss = (s: number) => ({
      spellId: "3355",
      spellName: "冰冻陷阱",
      destUnitId: TOTEM,
      missType: "IMMUNE",
      logLine: { timestamp: T0 + s * 1000 },
    });
    const hunter = unit("Player-H", {
      spellCastEvents: [cast("187650", 53.9, "")],
      missesOut: [trapMiss(54.407), trapMiss(115.204)],
    });
    const out = groundedControls([hunter], T0, new Set(["Player-H"]));
    expect(out.map((g) => [g.spellId, g.spellName, g.atSeconds])).toEqual([
      ["3355", "Freezing Trap", 54.407],
      ["3355", "Freezing Trap", 115.204],
    ]);
  });

  it("F-E27: a miss following the caster's own cast into that totem is the same redirect", () => {
    const mage = unit("Player-M", {
      spellCastEvents: [cast("118", 6.4, TOTEM)],
      missesOut: [
        {
          spellId: "118",
          destUnitId: TOTEM,
          missType: "IMMUNE",
          logLine: { timestamp: T0 + 7_000 },
        },
      ],
    });
    expect(groundedControls([mage], T0, new Set())).toHaveLength(1);
  });

  it("F-E27 (codex review): a cast and its miss logged under another id of the same spell are one redirect", () => {
    // Fear: cast 5782 into the totem, the IMMUNE miss on the aura id 118699
    const lock = unit("Player-W", {
      spellCastEvents: [cast("5782", 10, TOTEM)],
      missesOut: [
        {
          spellId: "118699",
          destUnitId: TOTEM,
          missType: "IMMUNE",
          logLine: { timestamp: T0 + 10_100 },
        },
      ],
    });
    const out = groundedControls([lock], T0, new Set());
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ spellId: "5782" });
  });
});

describe("reflectedSpells — a pet command is the pet's (fact6 D30)", () => {
  // the warlock's Command Demon Seduction (119909) and the Sayaad's own
  // Seduction (6358) reflected by one Spell Reflection: one reflect, the pet's
  const PET = "Pet-0-1-1-1-1-0000000001";
  const reflect = (spellId: string, tS: number) => ({
    spellId,
    spellName: "Seduction",
    missType: "REFLECT",
    destUnitId: "Player-W",
    logLine: { timestamp: T0 + tS * 1000 },
  });
  const warlock = (over: Record<string, unknown>) =>
    unit("Player-P", { info: {}, ...over });
  const sayaad = (over: Record<string, unknown>) =>
    unit(PET, { name: "Sayaad", ownerId: "Player-P", ...over });

  it("the owner's command row beside the pet's own reflect is not a second reflect", () => {
    const out = reflectedSpells(
      [
        warlock({
          spellCastEvents: [cast("119909", 5, "Player-W")],
          missesOut: [reflect("119909", 5)],
        }),
        sayaad({
          spellCastEvents: [cast("6358", 5.001, "Player-W")],
          missesOut: [reflect("6358", 5.2)],
        }),
        unit("Player-W"),
      ],
      T0,
    );
    expect(out.map((r) => r.casterId)).toEqual([PET]);
  });

  it("a command no summon row carried out is reflected once, as the pet's", () => {
    const out = reflectedSpells(
      [
        warlock({
          spellCastEvents: [
            cast("119909", 2, "Player-X"),
            cast("119909", 5, "Player-W"),
          ],
          missesOut: [reflect("119909", 5)],
        }),
        sayaad({ spellCastEvents: [cast("6358", 2.001, "Player-X")] }),
        unit("Player-W"),
      ],
      T0,
    );
    expect(out.map((r) => r.casterId)).toEqual([PET]);
  });
});

describe("reflectedSpells (0051f0c9)", () => {
  const advanced = (maxHp: number) =>
    [0, 10_000, 20_000].map((ms) => ({
      advancedActorId: "Player-P",
      advancedActorMaxHp: maxHp,
      advancedActorCurrentHp: maxHp,
      logLine: { timestamp: T0 + ms },
    }));
  const miss = (spellId: string) => ({
    spellId,
    spellName: "x",
    missType: "REFLECT",
    destUnitId: "Player-W",
    logLine: { timestamp: T0 + 5_000 },
  });
  it("a reflected control is stated whatever it did back", () => {
    const caster = unit("Player-P", {
      missesOut: [miss("118")],
      advancedActions: advanced(500_000),
    });
    const out = reflectedSpells([caster, unit("Player-W")], T0);
    expect(out).toHaveLength(1);
    expect(out[0]!.isControl).toBe(true);
  });
  it("a reflected damage spell only when it came back for ≥ 5 % of the caster's max HP", () => {
    const hitBack = (amt: number) => ({
      spellId: "686",
      srcUnitId: "Player-W",
      effectiveAmount: -amt,
      logLine: { timestamp: T0 + 5_100 },
    });
    const small = unit("Player-P", {
      missesOut: [miss("686")],
      damageIn: [hitBack(4_000)],
      advancedActions: advanced(500_000),
    });
    const big = unit("Player-P", {
      missesOut: [miss("686")],
      damageIn: [hitBack(300_000)],
      advancedActions: advanced(500_000),
    });
    expect(reflectedSpells([small, unit("Player-W")], T0)).toHaveLength(0);
    // T406: a scan reads the chain the floor drops by passing no floor
    const unfloored = reflectedSpells([small, unit("Player-W")], T0, 0);
    expect(unfloored).toHaveLength(1);
    expect(unfloored[0]!.damageBack).toBe(4_000);
    const out = reflectedSpells([big, unit("Player-W")], T0);
    expect(out).toHaveLength(1);
    expect(out[0]!.damageBack).toBe(300_000);
  });
  it("corpusFactScan reflectReturn: the return under the spell's damage id (Frostfire Bolt 431044 → 468655), logged just before the REFLECT row", () => {
    const caster = unit("Player-P", {
      missesOut: [miss("431044")],
      damageIn: [
        {
          spellId: "468655",
          srcUnitId: "Player-W",
          effectiveAmount: -112_000,
          logLine: { timestamp: T0 + 4_990 },
        },
      ],
      advancedActions: advanced(500_000),
    });
    const [r] = reflectedSpells([caster, unit("Player-W")], T0);
    expect(r!.damageBack).toBe(112_000);
  });
  it("T285: a Spell Reflection return whose millisecond names the reflected spell (BROKEN_SPELL breaker) goes to that spell's reflect, not the nearest", () => {
    // 41243fd2 r5 3:17.914 / 3:18.033: Fireball and Pyroblast reflected;
    // returns under 23920 at 3:18.338 (it broke Earthgrab "by Fireball")
    // and 3:18.560 — both went to the nearer Pyroblast row
    const at = (ms: number) => ({ timestamp: T0 + ms });
    const reflect = (spellId: string, ms: number) => ({
      spellId,
      spellName: "x",
      missType: "REFLECT",
      destUnitId: "Player-W",
      logLine: at(ms),
    });
    const back = (amt: number, ms: number) => ({
      spellId: "23920",
      srcUnitId: "Player-W",
      effectiveAmount: -amt,
      logLine: at(ms),
    });
    const broken = (breaker: string, ms: number) => ({
      spellId: "64695",
      srcUnitId: "Player-P",
      destUnitId: "Player-P",
      logLine: {
        event: LogEvent.SPELL_AURA_BROKEN_SPELL,
        ...at(ms),
        parameters: ["", "", "", "", "", "", "", "", "", "", "", breaker, "x"],
      },
    });
    const caster = (named: boolean) =>
      unit("Player-P", {
        missesOut: [reflect("133", 4_914), reflect("11366", 5_033)],
        damageIn: [back(178_109, 5_338), back(178_533, 5_560)],
        auraEvents: named ? [broken("133", 5_338)] : [],
        advancedActions: advanced(900_000),
      });
    const by = (out: ReturnType<typeof reflectedSpells>) =>
      Object.fromEntries(out.map((r) => [r.spellId, r.damageBack]));
    expect(by(reflectedSpells([caster(true), unit("Player-W")], T0))).toEqual({
      "133": 178_109,
      "11366": 178_533,
    });
    // no naming: the nearest row gives both to Pyroblast and leaves the
    // Fireball with nothing — the log does not split them, so one line
    // states the two together (T441, GH #225 E5, user ruling 2026-12-02)
    const unsplit = reflectedSpells([caster(false), unit("Player-W")], T0);
    expect(
      unsplit.map((r) => [r.spellName, r.damageBack, r.unsplit, r.rowsMs]),
    ).toEqual([
      ["Fireball and Pyroblast", 356_642, true, [T0 + 4_914, T0 + 5_033]],
    ]);
    // two returns landing in one millisecond are two (352b7bd2 r1 0:35;
    // codex 85-tk-L3-T441-1b #4)
    const twoInOneMs = unit("Player-P", {
      missesOut: [reflect("133", 5_000), reflect("11366", 5_000)],
      damageIn: [back(78_553, 5_000), back(11_863, 5_000)],
      advancedActions: advanced(900_000),
    });
    expect(
      reflectedSpells([twoInOneMs, unit("Player-W")], T0).map((r) => [
        r.spellName,
        r.damageBack,
        r.unsplit,
      ]),
    ).toEqual([["Fireball and Pyroblast", 90_416, true]]);
    // one unnamed return among two spells is not that: nearest, per spell
    const single = unit("Player-P", {
      missesOut: [reflect("133", 4_914), reflect("11366", 5_033)],
      damageIn: [back(178_109, 5_338)],
      advancedActions: advanced(900_000),
    });
    expect(by(reflectedSpells([single, unit("Player-W")], T0))).toEqual({
      "11366": 178_109,
    });
    // two returns, each spell left with its own damage: per-spell lines
    const each = unit("Player-P", {
      missesOut: [reflect("133", 4_914), reflect("11366", 6_500)],
      damageIn: [back(178_109, 4_920), back(178_533, 6_510)],
      advancedActions: advanced(900_000),
    });
    expect(
      reflectedSpells([each, unit("Player-W")], T0).map((r) => [
        r.spellName,
        r.damageBack,
        r.unsplit,
      ]),
    ).toEqual([
      ["Fireball", 178_109, undefined],
      ["Pyroblast", 178_533, undefined],
    ]);
    // codex -1 #1: a breaker another hit of that spell explains (a second
    // mage's Frostbolt in that ms) names nothing — nearest again
    const frost = unit("Player-P", {
      missesOut: [reflect("116", 4_900), reflect("11366", 5_033)],
      damageIn: [
        back(178_109, 5_338),
        {
          spellId: "116",
          srcUnitId: "Player-M2",
          effectiveAmount: -30_000,
          logLine: at(5_330),
        },
      ],
      auraEvents: [broken("116", 5_338)],
      advancedActions: advanced(900_000),
    });
    expect(by(reflectedSpells([frost, unit("Player-W")], T0))).toEqual({
      "11366": 178_109,
    });
    // codex -2: the same hit in the row's own millisecond with no line
    // order, and a break sourced to the second mage with no hit row at all
    const sameMs = unit("Player-P", {
      missesOut: [reflect("116", 4_900), reflect("11366", 5_033)],
      damageIn: [
        back(178_109, 5_338),
        {
          spellId: "116",
          srcUnitId: "Player-M2",
          effectiveAmount: -30_000,
          logLine: at(5_338),
        },
      ],
      auraEvents: [broken("116", 5_338)],
      advancedActions: advanced(900_000),
    });
    expect(by(reflectedSpells([sameMs, unit("Player-W")], T0))).toEqual({
      "11366": 178_109,
    });
    const thirdParty = unit("Player-P", {
      missesOut: [reflect("116", 4_900), reflect("11366", 5_033)],
      damageIn: [back(178_109, 5_338)],
      auraEvents: [{ ...broken("116", 5_338), srcUnitId: "Player-M2" }],
      advancedActions: advanced(900_000),
    });
    expect(by(reflectedSpells([thirdParty, unit("Player-W")], T0))).toEqual({
      "11366": 178_109,
    });
    // codex -1 #2: a named chain past the direct-return window (its last
    // REFLECT row 3,050 ms before the row) is not preferred — the gate does
    // not see it
    const old = unit("Player-P", {
      missesOut: [reflect("133", 2_288), reflect("11366", 2_407)],
      damageIn: [back(178_109, 5_338)],
      auraEvents: [broken("133", 5_338)],
      advancedActions: advanced(900_000),
    });
    expect(by(reflectedSpells([old, unit("Player-W")], T0))).toEqual({
      "11366": 178_109,
    });
  });
  it("a scripted damage spell the profile misses (Fel Lance) owns the reflector's own-id return when its caster's hits of it are in the round", () => {
    const FEL_LANCE = "206966";
    const caster = unit("Player-P", {
      missesOut: [miss(FEL_LANCE)],
      damageIn: [
        {
          spellId: "23920",
          srcUnitId: "Player-W",
          effectiveAmount: -133_000,
          logLine: { timestamp: T0 + 6_200 },
        },
      ],
      advancedActions: advanced(500_000),
    });
    const mate = unit("Player-M", {
      damageIn: [
        {
          spellId: FEL_LANCE,
          srcUnitId: "Player-P",
          effectiveAmount: -40_000,
          logLine: { timestamp: T0 + 2_000 },
        },
      ],
    });
    const [r] = reflectedSpells([caster, unit("Player-W"), mate], T0);
    expect(r!.damageBack).toBe(133_000);
  });
  it("a dispel backlash of the reflected spell's name (Unstable Affliction 196364) is not the return", () => {
    const UA = "1259790";
    const caster = unit("Player-P", {
      missesOut: [miss(UA)],
      damageIn: [
        {
          spellId: UA,
          srcUnitId: "Player-P",
          effectiveAmount: -61_500,
          logLine: { timestamp: T0 + 6_000 },
        },
        {
          spellId: "196364",
          srcUnitId: "Player-P",
          effectiveAmount: -127_700,
          logLine: { timestamp: T0 + 9_000 },
        },
      ],
      advancedActions: advanced(500_000),
    });
    const [r] = reflectedSpells([caster, unit("Player-W")], T0);
    expect(r!.damageBack).toBe(61_500);
  });
  it("fact3 D15 / D40: the reflector's own copy of the DoT on the caster is not the return; the copy ticking caster → caster is", () => {
    const AGONY = "980";
    const tick = (src: string, amt: number, ms: number) => ({
      spellId: AGONY,
      srcUnitId: src,
      effectiveAmount: -amt,
      logLine: { event: LogEvent.SPELL_PERIODIC_DAMAGE, timestamp: T0 + ms },
    });
    const ownAgony = {
      spellId: AGONY,
      srcUnitId: "Player-W",
      destUnitId: "Player-P",
      logLine: { event: LogEvent.SPELL_AURA_APPLIED, timestamp: T0 + 1_000 },
    };
    const caster = unit("Player-P", {
      missesOut: [miss(AGONY)],
      auraEvents: [ownAgony],
      damageIn: [
        tick("Player-P", 40_000, 7_000), // the reflected copy
        tick("Player-W", 60_000, 8_000), // the reflector's own Agony
      ],
      advancedActions: advanced(500_000),
    });
    const [r] = reflectedSpells([caster, unit("Player-W")], T0);
    expect(r!.damageBack).toBe(40_000);
  });
  it("a copy the reflect itself applied, logged reflector → caster (Wither 445474 147 ms after the row), is the return, not the reflector's own", () => {
    const WITHER = "445474";
    const tick = (amt: number, ms: number) => ({
      spellId: WITHER,
      srcUnitId: "Player-W",
      effectiveAmount: -amt,
      logLine: { event: LogEvent.SPELL_PERIODIC_DAMAGE, timestamp: T0 + ms },
    });
    const aura = (event: LogEvent, ms: number) => ({
      spellId: WITHER,
      srcUnitId: "Player-W",
      destUnitId: "Player-P",
      logLine: { event, timestamp: T0 + ms },
    });
    const caster = unit("Player-P", {
      missesOut: [miss(WITHER)],
      auraEvents: [
        // the reflector's own Wither, gone 2 s before the reflect
        aura(LogEvent.SPELL_AURA_APPLIED, 0),
        aura(LogEvent.SPELL_AURA_REMOVED, 3_000),
        // the reflected copy
        aura(LogEvent.SPELL_AURA_APPLIED, 5_147),
      ],
      damageIn: [tick(30_000, 2_000), tick(6_000, 7_500), tick(6_000, 8_700)],
      advancedActions: advanced(200_000),
    });
    const [r] = reflectedSpells([caster, unit("Player-W")], T0);
    expect(r!.damageBack).toBe(12_000);
  });
  it("a hit of the spell the reflector sends after the projectile's flight, outside a copy the reflect put up, is its own (Shadow of Nathreza mirror)", () => {
    const SON = "1262710";
    const hit = (amt: number, ms: number) => ({
      spellId: SON,
      srcUnitId: "Player-W",
      effectiveAmount: -amt,
      logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: T0 + ms },
    });
    const caster = unit("Player-P", {
      missesOut: [miss(SON)],
      damageIn: [
        hit(5_553, 5_000), // the return, in the REFLECT row's ms
        hit(5_925, 9_000), // the reflector's own pulses
        hit(5_925, 10_000),
      ],
      advancedActions: advanced(100_000),
    });
    const [r] = reflectedSpells([caster, unit("Player-W")], T0);
    expect(r!.damageBack).toBe(5_553);
  });
  it("an own-id return goes to the chain whose nearest REFLECT row is closest, not the chain's first row (two Wicked Reapings, a Demonbolt between)", () => {
    const WR = "449826";
    const DB = "264178";
    const reflect = (spellId: string, ms: number) => ({
      ...miss(spellId),
      logLine: { timestamp: T0 + ms },
    });
    const nw = (amt: number, ms: number) => ({
      spellId: "212295",
      srcUnitId: "Player-W",
      effectiveAmount: -amt,
      logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: T0 + ms },
    });
    const caster = unit("Player-P", {
      // 50-1 2:17's timings: WR 44.788 / 45.874, Demonbolt 45.539 / 46.643;
      // Nether Ward rows 44.789, 45.874, 46.289
      missesOut: [
        reflect(WR, 5_000),
        reflect(DB, 5_751),
        reflect(WR, 6_086),
        reflect(DB, 6_855),
      ],
      damageIn: [nw(59_508, 5_001), nw(59_508, 6_086), nw(60_696, 6_501)],
      advancedActions: advanced(300_000),
    });
    const out = reflectedSpells([caster, unit("Player-W")], T0);
    const back = (id: string) => out.find((x) => x.spellId === id)!.damageBack;
    expect(back(WR)).toBe(119_016);
    expect(back(DB)).toBe(60_696);
  });
});

describe("sanctuaryRemovals (0035285c)", () => {
  it("a Kidney Shot removed at the Sanctuary's millisecond; an unrelated removal a second later is not", () => {
    const pal = unit("Player-Pal", {
      spellCastEvents: [cast("210256", 10, "Player-H")],
    });
    const aura = (spellId: string, tS: number) => ({
      spellId,
      spellName: "x",
      srcUnitName: "Rogue-R-US",
      logLine: {
        event: LogEvent.SPELL_AURA_REMOVED,
        timestamp: T0 + tS * 1000,
      },
    });
    const hunter = unit("Player-H", {
      auraEvents: [aura("408", 10), aura("408", 11)],
    });
    const out = sanctuaryRemovals([pal, hunter], T0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      ccSpellId: "408",
      ccSourceName: "Rogue-R-US",
    });
  });
});

describe("sanctuaryRemovals — the mechanics Blessing of Sanctuary removes (fact4 D40)", () => {
  it("a silence (Strangulate) is removed; an incapacitate (Polymorph) or a root (Earthbind) at the same ms is not", () => {
    const pal = unit("Player-Pal", {
      spellCastEvents: [cast("210256", 10, "Player-H")],
    });
    const aura = (spellId: string) => ({
      spellId,
      spellName: "x",
      srcUnitName: "Enemy-R-US",
      logLine: { event: LogEvent.SPELL_AURA_REMOVED, timestamp: T0 + 10_000 },
    });
    const holder = unit("Player-H", {
      auraEvents: [aura("47476"), aura("118"), aura("116947")],
    });
    expect(
      sanctuaryRemovals([pal, holder], T0).map((r) => r.ccSpellId),
    ).toEqual(["47476"]);
    expect(sanctuaryRemovesControl("853")).toBe(true); // Hammer of Justice, stun
    expect(sanctuaryRemovesControl("8122")).toBe(true); // Psychic Scream, fear
    expect(sanctuaryRemovesControl("6789")).toBe(true); // Mortal Coil, horror
    expect(sanctuaryRemovesControl("2094")).toBe(false); // Blind, disorient
  });
});

describe("ownerRejectRuns (f4eb)", () => {
  const f = (t: number, reason: string, spellId = 6789) => ({
    tSeconds: t,
    unitGuid: "Player-O",
    spellId,
    spellName: "Mortal Coil",
    reason,
  });
  it("12 'Out of range' presses 2:39.9–2:42.3 are one run; two presses are not stated; GCD 'not ready' is never a run", () => {
    const hits = Array.from({ length: 12 }, (_, i) =>
      f(159.9 + i * 0.2, "Out of range"),
    );
    const runs = ownerRejectRuns(
      [
        ...hits,
        f(170, "Can't do that while moving", 111771),
        f(170.5, "Can't do that while moving", 111771),
        f(180, "Not yet recovered"),
        f(180.2, "Not yet recovered"),
        f(180.4, "Not yet recovered"),
      ],
      "Player-O",
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ count: 12, kind: "out of range" });
  });
  it("every locale's text is recognised", () => {
    const runs = ownerRejectRuns(
      [
        f(1, "超出范围"),
        f(1.5, "목표가 사정거리를 벗어났습니다."),
        f(2, "Fora de alcance"),
      ],
      "Player-O",
    );
    expect(runs).toHaveLength(1);
  });
});

describe("reflectCount (codex 20-G3 #2)", () => {
  const ms = (s: number) => T0 + s * 1000;
  it("rows belong to the caster's cast before them: two casts 0.9 s apart are two, one press's rows over 3.3 s are one", () => {
    const priest = unit("Player-P", {
      spellCastEvents: [
        cast("8092", 32.734, "Player-W"),
        cast("8092", 33.641, "Player-W"),
      ],
    });
    expect(reflectCount(priest, "8092", [ms(32.734), ms(33.641)])).toBe(2);
    const monk = unit("Player-K", {
      spellCastEvents: [cast("8092", 14.568, "Player-W")],
    });
    expect(
      reflectCount(monk, "8092", [ms(14.6), ms(15.9), ms(16.8), ms(17.889)]),
    ).toBe(1);
  });
  it("a cast between two rows splits them, a projectile's flight included; a row logged 1 ms before its own cast does not", () => {
    // Starsurge-like flight (0.43 s on 3da28605): casts 0 / 0.8, rows 0.5 / 1.3
    const mage = unit("Player-M", {
      spellCastEvents: [
        cast("8092", 10, "Player-W"),
        cast("8092", 10.8, "Player-W"),
      ],
    });
    expect(reflectCount(mage, "8092", [ms(10.5), ms(11.3)])).toBe(2);
    // 47867c33: Chastise's 200200 REFLECT 1 ms before 88625's SUCCESS, then 88625's own
    const priest = unit("Player-P", {
      spellCastEvents: [cast("8092", 20.835, "Player-W")],
    });
    expect(reflectCount(priest, "8092", [ms(20.834), ms(20.835)])).toBe(1);
  });
  it("a row no cast covers is a proc of its own (Astral Smolder, codex 20-G5); one logged twice within 100 ms is one", () => {
    const caster = unit("Player-P");
    expect(
      reflectCount(caster, "8092", [
        ms(91.639),
        ms(91.894),
        ms(92.463),
        ms(93.28),
        ms(93.711),
      ]),
    ).toBe(5);
    expect(reflectCount(caster, "8092", [ms(10), ms(10.001)])).toBe(1);
  });
  it("a channel's bolts 5.8 s after its cast are still that cast's (Ultimate Penitence)", () => {
    const priest = unit("Player-P", {
      spellCastEvents: [cast("8092", 17.686, "Player-W")],
    });
    expect(
      reflectCount(priest, "8092", [ms(21.017), ms(21.632), ms(22.06)]),
    ).toBe(1);
  });
});

describe("reflectedSpells — one press and its own companion damage (T406, user ruling B1)", () => {
  const advanced = (maxHp: number) =>
    [0, 10_000, 20_000].map((ms) => ({
      advancedActorId: "Player-P",
      advancedActorMaxHp: maxHp,
      advancedActorCurrentHp: maxHp,
      logLine: { timestamp: T0 + ms },
    }));
  const reflect = (spellId: string, tS: number) => ({
    spellId,
    spellName: "x",
    missType: "REFLECT",
    destUnitId: "Player-W",
    srcUnitId: "Player-P",
    logLine: { timestamp: T0 + tS * 1000 },
  });
  const hitBack = (spellId: string, tS: number, amt: number) => ({
    spellId,
    srcUnitId: "Player-W",
    effectiveAmount: -amt,
    logLine: { timestamp: T0 + tS * 1000 },
  });
  const hitOut = (spellId: string, tS: number) => ({
    spellId,
    srcUnitId: "Player-P",
    destUnitId: "Player-X",
    effectiveAmount: 10_000,
    logLine: { timestamp: T0 + tS * 1000 },
  });
  /** the round's own evidence that Wicked Reaping fires with Demonbolt:
   * three earlier Demonbolts, each with its Wicked Reaping row */
  const reapingHistory = {
    casts: [30, 40, 50].map((t) => cast("264178", t, "Player-X")),
    rows: [30, 40, 50].map((t) => hitOut("449826", t + 0.004)),
  };
  const run = (over: Record<string, any>) =>
    reflectedSpells(
      [
        unit("Player-P", {
          advancedActions: advanced(500_000),
          ...over,
          spellCastEvents: [
            ...(over.spellCastEvents ?? []),
            ...(over.history ? reapingHistory.casts : []),
          ],
          damageOut: over.history ? reapingHistory.rows : [],
        }),
        unit("Player-W"),
      ],
      T0,
    );

  it("无施法行的触发(Wicked Reaping)和它那次 Demonbolt 合成一行,同毫秒读完条的 Tyrant 不算", () => {
    const out = run({
      history: true,
      spellCastEvents: [
        cast("265187", 4.995, ""),
        cast("264178", 5.004, "Player-W"),
      ],
      missesOut: [reflect("449826", 4.995), reflect("264178", 5.6)],
      damageIn: [
        hitBack("449826", 5.0, 20_000),
        hitBack("264178", 5.7, 15_000),
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.spellName).toBe("Wicked Reaping and Demonbolt");
    expect(out[0]!.damageBack).toBe(35_000);
    expect(out[0]!.rowSpellNames).toEqual(["Wicked Reaping", "Demonbolt"]);
    expect(out[0]!.atSeconds).toBeCloseTo(4.995);
  });

  it("回合里没有它和该按键同出的证据,无施法行的触发不挂上去(codex #2:Blackened Soul 挨着 Conflagrate)", () => {
    const out = run({
      spellCastEvents: [cast("264178", 5.004, "Player-W")],
      missesOut: [reflect("449826", 4.995), reflect("264178", 5.6)],
      damageIn: [
        hitBack("449826", 5.0, 20_000),
        hitBack("264178", 5.7, 15_000),
      ],
    });
    expect(out).toHaveLength(0);
  });

  it("副本施法行(Twin Flame)跟随同毫秒的 Living Flame 按键", () => {
    const out = run({
      spellCastEvents: [
        cast("361469", 5, "Player-W"),
        cast("1265980", 5, "Player-W"),
      ],
      missesOut: [reflect("361469", 5.4), reflect("1265980", 5.45)],
      damageIn: [
        hitBack("361469", 5.5, 15_000),
        hitBack("1265980", 5.5, 15_000),
      ],
    });
    expect(out.map((r) => [r.spellName, r.damageBack])).toEqual([
      ["Living Flame and Twin Flame", 30_000],
    ]);
  });

  it("施法打向一个敌人、跳到另一个敌人身上被反射,照样是这次按键(bdd3f01c r3 1:05)", () => {
    const out = run({
      spellCastEvents: [
        cast("361469", 5, "Player-X"),
        cast("1265980", 5, "Player-X"),
        cast("356995", 5.001, "Player-X"),
      ],
      missesOut: [reflect("361500", 5.12), reflect("1265980", 5.52)],
      damageIn: [
        hitBack("361500", 5.2, 20_000),
        hitBack("1265980", 5.6, 9_000),
      ],
    });
    expect(out.map((r) => [r.spellName, r.damageBack])).toEqual([
      ["Living Flame and Twin Flame", 29_000],
    ]);
  });

  it("两次各自的按键从不相加", () => {
    const out = run({
      spellCastEvents: [
        cast("980", 5, "Player-W"),
        cast("172", 5.8, "Player-W"),
      ],
      missesOut: [reflect("980", 5), reflect("172", 5.8)],
      damageIn: [hitBack("980", 5.1, 15_000), hitBack("172", 5.9, 15_000)],
    });
    expect(out).toHaveLength(0);
  });

  it("同一法术两次被反射(×2)的链不和伴随相加(codex #1)", () => {
    const out = run({
      history: true,
      spellCastEvents: [
        cast("264178", 5.004, "Player-W"),
        cast("264178", 6.1, "Player-W"),
      ],
      missesOut: [
        reflect("449826", 4.995),
        reflect("264178", 5.6),
        reflect("264178", 6.7),
      ],
      damageIn: [
        hitBack("449826", 5.0, 10_000),
        hitBack("264178", 5.7, 9_000),
        hitBack("264178", 6.8, 9_000),
      ],
    });
    expect(out).toHaveLength(0);
  });

  it("0.9 秒后又一次同名施法(打向别人):分不清是哪次,两条各自单读(codex 1b #3,保守)", () => {
    const out = run({
      history: true,
      spellCastEvents: [
        cast("264178", 5.004, "Player-W"),
        cast("264178", 5.9, "Player-X"),
      ],
      missesOut: [reflect("449826", 4.995), reflect("264178", 5.92)],
      damageIn: [
        hitBack("449826", 5.0, 15_000),
        hitBack("264178", 6.0, 15_000),
      ],
    });
    expect(out).toHaveLength(0);
  });

  it("无施法行的触发一条链跨过宿主的下一次施法,就不挂到第一次上(codex 1b)", () => {
    const out = run({
      history: true,
      spellCastEvents: [
        cast("264178", 5.004, "Player-W"),
        cast("264178", 6.1, "Player-W"),
      ],
      missesOut: [
        reflect("449826", 4.995),
        reflect("264178", 5.6),
        reflect("449826", 6.095),
      ],
      damageIn: [
        hitBack("449826", 5.0, 9_000),
        hitBack("449826", 6.1, 9_000),
        hitBack("264178", 5.7, 10_000),
      ],
    });
    expect(out).toHaveLength(0);
  });

  it("两次按键(第二次打向别人、跳到同一反射者)不合成一行(codex 1c #1)", () => {
    const out = run({
      spellCastEvents: [
        cast("361469", 5, "Player-W"),
        cast("1265980", 5, "Player-W"),
        cast("361469", 6, "Player-X"),
      ],
      missesOut: [
        reflect("361469", 5.1),
        reflect("1265980", 5.5),
        reflect("361469", 6.1),
      ],
      damageIn: [
        hitBack("361469", 5.2, 9_000),
        hitBack("1265980", 5.6, 10_000),
        hitBack("361469", 6.2, 9_000),
      ],
    });
    expect(out).toHaveLength(0);
  });

  it("反射行早于选中的施法行、前面还有一次施法:两次按键,不合成(codex 1d)", () => {
    const out = run({
      spellCastEvents: [
        cast("361469", 5, "Player-W"),
        cast("361469", 6, "Player-X"),
        cast("1265980", 6, "Player-X"),
      ],
      missesOut: [
        reflect("361469", 5.96),
        reflect("361469", 6.1),
        reflect("1265980", 6.5),
      ],
      damageIn: [
        hitBack("361469", 5.98, 9_000),
        hitBack("361469", 6.2, 9_000),
        hitBack("1265980", 6.6, 10_000),
      ],
    });
    expect(out).toHaveLength(0);
  });

  it("最近的宿主不能带伴随时,伴随不改挂到更远的按键上(codex 1e)", () => {
    const out = run({
      spellCastEvents: [
        cast("361469", 5, "Player-W"),
        cast("361469", 6, "Player-X"),
        cast("1265980", 6, "Player-X"),
        cast("362969", 6.03, "Player-W"),
      ],
      missesOut: [
        reflect("361469", 5.96),
        reflect("361469", 6.1),
        reflect("1265980", 6.5),
        reflect("362969", 6.05),
      ],
      damageIn: [
        hitBack("361469", 5.98, 6_000),
        hitBack("361469", 6.2, 6_000),
        hitBack("1265980", 6.6, 10_000),
        hitBack("362969", 6.1, 16_000),
      ],
    });
    expect(out).toHaveLength(0);
  });

  // T441 (GH #254 B283 F1): ruling B1 holds when a member passes alone too
  it("有一个单独过线时,伴随的伤害也并进同一行", () => {
    const out = run({
      history: true,
      spellCastEvents: [cast("264178", 5.004, "Player-W")],
      missesOut: [reflect("449826", 4.995), reflect("264178", 5.6)],
      damageIn: [
        hitBack("449826", 5.0, 10_000),
        hitBack("264178", 5.7, 30_000),
      ],
    });
    expect(out.map((r) => [r.spellName, r.damageBack])).toEqual([
      ["Wicked Reaping and Demonbolt", 40_000],
    ]);
    expect(out[0]!.rowSpellNames).toEqual(["Wicked Reaping", "Demonbolt"]);
  });

  it("两个都单独过线:一次按键仍然只有一行;没有返还伤害的成员不点名", () => {
    const both = run({
      history: true,
      spellCastEvents: [cast("264178", 5.004, "Player-W")],
      missesOut: [reflect("449826", 4.995), reflect("264178", 5.6)],
      damageIn: [
        hitBack("449826", 5.0, 40_000),
        hitBack("264178", 5.7, 30_000),
      ],
    });
    expect(both.map((r) => [r.spellName, r.damageBack])).toEqual([
      ["Wicked Reaping and Demonbolt", 70_000],
    ]);
    const one = run({
      history: true,
      spellCastEvents: [cast("264178", 5.004, "Player-W")],
      missesOut: [reflect("449826", 4.995), reflect("264178", 5.6)],
      damageIn: [hitBack("264178", 5.7, 30_000)],
    });
    expect(one.map((r) => [r.spellName, r.damageBack])).toEqual([
      ["Demonbolt", 30_000],
    ]);
  });

  it("触发离按键超过 PRESS_EFFECT_LEAD_MS 就不挂上去", () => {
    const out = run({
      history: true,
      spellCastEvents: [cast("264178", 5.2, "Player-W")],
      missesOut: [reflect("449826", 4.995), reflect("264178", 5.6)],
      damageIn: [
        hitBack("449826", 5.0, 20_000),
        hitBack("264178", 5.7, 15_000),
      ],
    });
    expect(out).toHaveLength(0);
  });
});
