import { describe, expect, it } from "vitest";

import {
  companionRowOf,
  COPY_CAST_IDS,
  filterRealPresses,
  FORM_COOLDOWN_BUFF_PAIR_MS,
  isAutoEffectRow,
  isCompanionCastRow,
  isFormReshiftCast,
  isNoPressRow,
  isPressImpactRow,
  LATER_STAGE_COPY_IDS,
  looseImpactPress,
  pressImpactRow,
} from "./castPress";
import { isInstantCast } from "./spellMechanics";

const ev = (spellId: string, t: number) => ({
  spellId,
  logLine: { timestamp: t },
});

describe("filterRealPresses — one press, one record (#36(a))", () => {
  it("drops copy ids outright (Twin Flames set proc)", () => {
    const out = filterRealPresses([
      ev("356995", 1000), // Disintegrate-ish real press
      ev("1265980", 1000), // Twin Flames — 100% same-instant proc
    ]);
    expect(out.map((e) => e.spellId)).toEqual(["356995"]);
  });

  it("collapses the same-instant double record (Power Infusion form)", () => {
    const out = filterRealPresses([ev("10060", 5000), ev("10060", 5000)]);
    expect(out).toHaveLength(1);
  });

  it("collapses tick-spaced runs of one spellId to the first event", () => {
    // 1.00s spacing = channel ticks (Sanctified-Ground-style same-id repeats)
    const out = filterRealPresses([
      ev("289655", 1000),
      ev("289655", 2000),
      ev("289655", 3000),
    ]);
    expect(out).toHaveLength(1);
  });

  it("keeps real filler cadence: 1.4s apart are two presses — do not loosen", () => {
    const out = filterRealPresses([ev("2060", 1000), ev("2060", 2400)]);
    expect(out).toHaveLength(2);
  });

  it("keeps two genuine sub-second-ish presses of DIFFERENT spells", () => {
    const out = filterRealPresses([ev("774", 1000), ev("8936", 1200)]);
    expect(out).toHaveLength(2);
  });

  it("unsorted input still dedupes correctly and preserves original order", () => {
    // 0.6s apart = one press double-recorded slightly apart; the EARLIER event
    // survives regardless of input order.
    const a = ev("289655", 3000);
    const b = ev("289655", 2400);
    const out = filterRealPresses([a, b]);
    expect(out).toEqual([b]);
  });
});

// mutationProbe.ts (2026-10-24): 7 of 18 mutants of castPress.ts survived
// every test in the repo — each case below kills one.
describe("castPress — the lines no test pinned", () => {
  const T = 100_000;
  const PAIR = FORM_COOLDOWN_BUFF_PAIR_MS;
  const treeOfLife = (auras: Array<[string, number]>) => ({
    id: "d1",
    auraEvents: auras.map(([event, at]) => ({
      spellId: "117679",
      destUnitId: "d1",
      logLine: { event, timestamp: at },
    })),
  });
  const cast = { spellId: "33891", logLine: { timestamp: T } };
  const APPLIED = "SPELL_AURA_APPLIED";
  const REMOVED = "SPELL_AURA_REMOVED";

  it("form re-shift: an aura applied exactly PAIR ms after the cast is this cast's own", () => {
    expect(
      isFormReshiftCast(
        treeOfLife([
          [APPLIED, T - 20_000],
          [APPLIED, T + PAIR],
        ]) as never,
        cast,
      ),
    ).toBe(false);
  });
  it("form re-shift: an aura applied exactly PAIR ms before the cast is this cast's own", () => {
    expect(
      isFormReshiftCast(treeOfLife([[APPLIED, T - PAIR]]) as never, cast),
    ).toBe(false);
  });
  it("form re-shift: a buff REMOVED before the cast is not up — the cast is a press", () => {
    expect(
      isFormReshiftCast(
        treeOfLife([
          [APPLIED, T - 20_000],
          [REMOVED, T - 10_000],
        ]) as never,
        cast,
      ),
    ).toBe(false);
    // and the positive case the shape is for
    expect(
      isFormReshiftCast(treeOfLife([[APPLIED, T - 20_000]]) as never, cast),
    ).toBe(true);
  });

  const row = (spellId: string, at: number, destUnitId = "t1") => ({
    spellId,
    destUnitId,
    logLine: { timestamp: at },
  });
  it("a companion row rides only a press at the SAME target", () => {
    const rejuv = row("774", T, "t1");
    expect(isCompanionCastRow(rejuv, [rejuv, row("155777", T, "t1")])).toBe(
      true,
    );
    expect(isCompanionCastRow(rejuv, [rejuv, row("155777", T, "t2")])).toBe(
      false,
    );
  });
  it("Evangelism's own Radiance row rides the Evangelism press; a lone Radiance is a press", () => {
    const radiance = row("194509", T - 1, "t1");
    expect(isNoPressRow(radiance, [radiance, row("472433", T, "t1")])).toBe(
      true,
    );
    expect(isNoPressRow(radiance, [radiance])).toBe(false);
    expect(
      isNoPressRow(radiance, [radiance, row("472433", T + 2_000, "t1")]),
    ).toBe(false);
    // a busy log writes it up to 63 ms ahead of the Evangelism row …
    expect(
      isNoPressRow(radiance, [radiance, row("472433", T + 63, "t1")]),
    ).toBe(true);
    // … never after it, and never at another target
    expect(
      isNoPressRow(radiance, [radiance, row("472433", T - 20, "t1")]),
    ).toBe(false);
    expect(isNoPressRow(radiance, [radiance, row("472433", T, "t2")])).toBe(
      false,
    );
  });
  it("a hard-cast Radiance completed just before Evangelism stays a press (codex r1)", () => {
    const hard = row("194509", T - 50, "t1");
    const own = row("194509", T - 1, "t1");
    const rows = [hard, own, row("472433", T, "t1")];
    expect(isNoPressRow(hard, rows)).toBe(false);
    expect(isNoPressRow(own, rows)).toBe(true);
    expect(filterRealPresses(rows)).toHaveLength(2);
  });
  it("two Radiance rows at one distance: one is the companion, one a press (codex r2)", () => {
    const a = row("194509", T - 1, "t1");
    const b = row("194509", T - 1, "t1");
    const rows = [a, b, row("472433", T, "t1")];
    expect([isNoPressRow(a, rows), isNoPressRow(b, rows)]).toEqual([
      true,
      false,
    ]);
  });
  it("Felblade's hit row rides its button up to 250 ms ahead (T288)", () => {
    const hit = row("213243", T - 199, "t1");
    const rows = [hit, row("232893", T, "t1")];
    expect(isNoPressRow(hit, rows)).toBe(true);
    expect(filterRealPresses(rows)).toHaveLength(1);
    // never after its button, never at another target, never alone
    expect(isNoPressRow(hit, [hit, row("232893", T - 220, "t1")])).toBe(false);
    expect(isNoPressRow(hit, [hit, row("232893", T, "t2")])).toBe(false);
    expect(isNoPressRow(hit, [hit])).toBe(false);
    expect(isNoPressRow(hit, [hit, row("232893", T + 100, "t1")])).toBe(false);
  });
  // Pipeline T436 (GH #244): one press, two rows in one millisecond under
  // two ids of one name — the id without a DB2 SpellCooldowns row rides on
  // the button.
  it("same-instant companions ride their DB2 button (T436)", () => {
    const pairs: ReadonlyArray<readonly [string, string]> = [
      ["188389", "470411"], // Flame Shock
      ["110960", "110959"], // Greater Invisibility
      ["147833", "3411"], // Intervene: the redirect aura's row
      ["316531", "3411"], // Intervene: the charge's row
      ["212743", "197835"], // Shuriken Storm
      ["93985", "106839"], // Skull Bash
      ["1245414", "1245412"], // Voidblade's hit
      ["1245414", "1245483"], // …and the hit of its form, Pierce the Veil
      ["452487", "456640"], // Consuming Fire
    ];
    for (const [companion, button] of pairs) {
      const c = row(companion, T, "t1");
      const press = row(button, T + 1, "t1");
      expect(isNoPressRow(c, [c, press])).toBe(true);
      expect(isNoPressRow(press, [c, press])).toBe(false);
      expect(filterRealPresses([c, press])).toEqual([press]);
      // up to 250 ms ahead of its button (`COMPANION_LEAD_MS`), never after
      const ahead = row(companion, T - 248, "t1");
      expect(isNoPressRow(ahead, [ahead, press])).toBe(true);
      const behind = row(companion, T + 60, "t1");
      expect(isNoPressRow(behind, [press, behind])).toBe(false);
      // alone, at another target, or a global cooldown away: what it was
      expect(isNoPressRow(c, [c])).toBe(false);
      expect(isNoPressRow(c, [c, row(button, T + 1, "t2")])).toBe(false);
      expect(isNoPressRow(c, [c, row(button, T + 900, "t1")])).toBe(false);
    }
    // one Intervene press carries both of its rows
    const rows = [
      row("3411", T, "t1"),
      row("147833", T, "t1"),
      row("316531", T, "t1"),
    ];
    expect(filterRealPresses(rows)).toEqual([rows[0]]);
  });
  // codex 85-tk-L3-T436-1 #5 (18703d63 r0 0:09.013): a Grounding Totem
  // takes the effect row, the button's row keeps the player
  it("a companion row redirected into a Grounding Totem still rides its button (T436)", () => {
    const totem = "Creature-0-3767-2167-27021-5925-00006B1F2A";
    const press = row("470411", T, "t1");
    const grounded = { ...row("188389", T, totem), destUnitName: "X" };
    expect(isNoPressRow(grounded, [press, grounded])).toBe(true);
    expect(isNoPressRow(press, [press, grounded])).toBe(false);
    expect(filterRealPresses([press, grounded])).toEqual([press]);
    expect(companionRowOf(press, [press, grounded])).toBe(grounded);
    // by name where the id says nothing
    const named = {
      ...row("188389", T, "t9"),
      destUnitName: "Grounding Totem",
    };
    expect(isNoPressRow(named, [press, named])).toBe(true);
    // another creature at another target is no totem
    const other = {
      ...row("188389", T, "t9"),
      destUnitName: "Earth Elemental",
    };
    expect(isNoPressRow(other, [press, other])).toBe(false);
    // the row at the button's own target is the nearer companion; a second
    // one in the totem is then its own row
    const same = row("188389", T, "t1");
    expect(isNoPressRow(same, [press, same])).toBe(true);
  });
  it("a button's hit and swing rows are never presses (T436)", () => {
    // Throw Glaive's glaives (on the bounce targets too), Odyn's Fury's
    // swings 100–400 ms after the button, Whirlwind's hit
    for (const id of [
      "337819",
      "393035",
      "385060",
      "385061",
      "385062",
      "199658",
      // …and Shattered Souls' fragments, which no button makes
      "228537",
      "209693",
    ]) {
      const r = row(id, T + 300, "t2");
      expect(isNoPressRow(r, [r])).toBe(true);
    }
    const press = row("185123", T, "t1");
    const rows = [
      press,
      row("337819", T, "t1"),
      row("337819", T + 180, "t2"),
      row("393035", T + 300, "t1"),
    ];
    expect(filterRealPresses(rows)).toEqual([press]);
  });
  it("companionRowOf: a press finds the hit riding on it, the nearest one (T288 codex #2)", () => {
    const hit = row("213243", T - 30, "t1");
    const press = row("232893", T, "t1");
    expect(companionRowOf(press, [hit, press])).toBe(hit);
    // a second press 953 ms later keeps its own hit
    const hit2 = row("213243", T + 952, "t1");
    const press2 = row("232893", T + 953, "t1");
    const rows = [hit, press, hit2, press2];
    expect(companionRowOf(press, rows)).toBe(hit);
    expect(companionRowOf(press2, rows)).toBe(hit2);
    // none at another target, none for a press with no companion id
    expect(companionRowOf(row("232893", T, "t2"), [hit])).toBeUndefined();
    expect(companionRowOf(row("2061", T), [row("2061", T)])).toBeUndefined();
  });
  it("Germination's companion keeps its own 5 ms both ways", () => {
    const rejuv = row("774", T, "t1");
    expect(isCompanionCastRow(rejuv, [rejuv, row("155777", T + 5, "t1")])).toBe(
      true,
    );
    expect(
      isCompanionCastRow(rejuv, [rejuv, row("155777", T + 20, "t1")]),
    ).toBe(false);
    expect(isCompanionCastRow(rejuv, [rejuv, row("155777", T - 5, "t1")])).toBe(
      true,
    );
  });
  // GH #244 / pipeline T534
  const success = (
    spellId: string,
    at: number,
    destUnitId = "t1",
    lineIndex?: number,
  ) => ({
    spellId,
    destUnitId,
    logLine: { timestamp: at, event: "SPELL_CAST_SUCCESS", lineIndex },
  });
  it("isAutoEffectRow: a swing / hit / tick row is the game's; a button's later stage is the player's", () => {
    for (const id of ["385060", "385061", "385062", "199658", "27576"]) {
      const r = success(id, T);
      expect(isAutoEffectRow(r, [r])).toBe(true);
    }
    const again = success("1271980", T);
    expect(isNoPressRow(again, [again])).toBe(true);
    expect(isAutoEffectRow(again, [again])).toBe(false);
    // every later stage is a copy id (the set only subtracts from the table)
    for (const id of LATER_STAGE_COPY_IDS)
      expect(COPY_CAST_IDS.has(id)).toBe(true);
    const ordinary = success("2061", T);
    expect(isAutoEffectRow(ordinary, [ordinary])).toBe(false);
  });
  it("神圣之锤的首跳、后续独立跳和末跳均非按键，保留同刻圣洁鸣钟与相邻自由祝福", () => {
    const toll = success("375576", T, "enemy", 1606);
    const first = success("198137", T, "0000000000000000", 1608);
    const later = success("198137", T + 2012, "0000000000000000", 1942);
    const freedom = success("1044", T + 2019, "ally", 1948);
    const last = success("198137", T + 8017, "0000000000000000", 2600);
    const rows = [toll, first, later, freedom, last];
    expect(filterRealPresses(rows)).toEqual([toll, freedom]);
    for (const tick of [first, later, last]) {
      expect(isNoPressRow(tick, rows)).toBe(true);
      expect(isAutoEffectRow(tick, [tick])).toBe(true);
    }
    expect(isNoPressRow(success("198034", T), rows)).toBe(false);
  });
  it("毁灭之风的后台脉冲不是重复按键，升腾期间无主动施法也一样", () => {
    const self = "0000000000000000";
    const manual = success("384352", T, self);
    const pulse = success("469270", T + 1011, self);
    const ascendance = success("114051", T + 30000, self);
    const automatic = success("469270", T + 31015, self);
    const rows = [manual, pulse, ascendance, automatic];
    expect(filterRealPresses(rows)).toEqual([manual, ascendance]);
    expect(isNoPressRow(pulse, rows)).toBe(true);
    expect(isAutoEffectRow(automatic, [automatic])).toBe(true);
    expect(isAutoEffectRow(manual, rows)).toBe(false);
  });
  it("灰烬觉醒触发的复仇之怒保留原行，不多算按键，也不吞主动翅膀", () => {
    const wake = success("255937", T, "enemy");
    const proc = success("454351", T, "self");
    const manual = success("31884", T + 30000, "self");
    const rows = [wake, proc, manual];
    expect(filterRealPresses(rows)).toEqual([wake, manual]);
    expect(isAutoEffectRow(proc, [proc])).toBe(true);
    expect(isNoPressRow(manual, rows)).toBe(false);
    expect(rows).toEqual([wake, proc, manual]);
  });
  it("破灭的两段交付和自动触发的硬币、苍穹之锤均不增加按键", () => {
    const obliterate = success("49020", T, "enemy");
    const light = success("427453", T + 1600, "enemy");
    const spender = success("196819", T + 3200, "enemy");
    const effects = [
      success("441424", T + 160, "enemy"),
      success("441426", T + 676, "0000000000000000"),
      success("431398", T + 2310, "another"),
      success("452538", T + 3200, "enemy"),
    ];
    const rows = [obliterate, light, spender, ...effects];
    expect(filterRealPresses(rows)).toEqual([obliterate, light, spender]);
    for (const effect of effects) {
      expect(isNoPressRow(effect, rows)).toBe(true);
      expect(isAutoEffectRow(effect, [effect])).toBe(true);
    }
    expect(rows).toHaveLength(7);
  });
  it("影分身的复制攻击不增加按键，同刻真实攻击与独立施放均保留", () => {
    const spender = success("280719", T, "enemy");
    const first = success("282449", T + 607, "0000000000000000");
    const second = success("282449", T + 1298, "0000000000000000");
    const next = success("196819", T + 1298, "enemy");
    const rows = [spender, first, second, next];
    expect(filterRealPresses(rows)).toEqual([spender, next]);
    expect(isNoPressRow(first, rows)).toBe(true);
    expect(isAutoEffectRow(second, [second])).toBe(true);
    expect(isAutoEffectRow(spender, rows)).toBe(false);
    expect(isNoPressRow(success("26573", T, "0000000000000000"), [])).toBe(false);
  });
  it("The Hunt's impact logged 1 ms ahead of its press row is that press", () => {
    const impact = success("370966", T - 1, "t1", 10);
    const press = success("370965", T, "t1", 11);
    const rows = [impact, press];
    // the strict rule (after the press) does not take it
    expect(pressImpactRow(press, rows)).toBeUndefined();
    expect(looseImpactPress(impact, rows)).toBe(press);
    expect(isPressImpactRow(impact, rows)).toBe(true);
    expect(isNoPressRow(impact, rows)).toBe(true);
    expect(isNoPressRow(press, rows)).toBe(false);
    expect(filterRealPresses(rows)).toEqual([press]);
  });
  it("The Hunt's impact landing on another unit is that press; the strict reading keeps none", () => {
    const press = success("370965", T, "t1", 10);
    const impact = success("370966", T + 875, "warrior", 30);
    const rows = [press, impact];
    expect(pressImpactRow(press, rows)).toBeUndefined();
    expect(looseImpactPress(impact, rows)).toBe(press);
    expect(isNoPressRow(impact, rows)).toBe(true);
    expect(filterRealPresses(rows)).toEqual([press]);
  });
  it("a loose impact whose press the tick collapse dropped stays as that press's record", () => {
    // codex 85-tk-L13-T534-1 #2: two presses 0.9 s apart, the first's
    // impact strict, the second's redirected to another unit
    const p1 = success("370965", T, "t1", 10);
    const i1 = success("370966", T + 100, "t1", 11);
    const p2 = success("370965", T + 900, "t1", 20);
    const i2 = success("370966", T + 1100, "warrior", 21);
    expect(filterRealPresses([p1, i1, p2, i2])).toEqual([p1, i2]);
  });
  it("an impact logged a line ahead of its press in the same millisecond is one action", () => {
    // codex 85-tk-L13-T534-2 #2
    const impact = success("370966", T, "t1", 19);
    const press = success("370965", T, "t1", 20);
    expect(filterRealPresses([impact, press])).toEqual([press]);
    // …and it stays as the record of a press the tick collapse drops
    const first = success("370965", T - 900, "t1", 5);
    const hit = success("370966", T - 800, "t1", 6);
    expect(filterRealPresses([first, hit, impact, press])).toEqual([
      first,
      impact,
    ]);
  });
  it("the loose window includes both of its ends", () => {
    const press = success("370965", T, "t1", 10);
    const at = (d: number) => success("370966", T + d, "warrior", 30);
    const edge = at(2500);
    expect(looseImpactPress(edge, [press, edge])).toBe(press);
    const past = at(2501);
    expect(looseImpactPress(past, [press, past])).toBeUndefined();
  });
  it("the loose rule takes nothing a strict pairing owns, and one row per press", () => {
    // an ordinary press and its impact: strict, not loose
    const press = success("370965", T, "t1", 10);
    const impact = success("370966", T + 400, "t1", 20);
    expect(looseImpactPress(impact, [press, impact])).toBeUndefined();
    expect(isPressImpactRow(impact, [press, impact])).toBe(true);
    // a second impact row elsewhere beside a strictly paired press stays
    // what it was: the press already has its impact
    const stray = success("370966", T + 900, "t2", 30);
    expect(isNoPressRow(stray, [press, impact, stray])).toBe(false);
    // two unpaired rows after one press: only the nearer is its impact
    const near = success("370966", T + 300, "t2", 20);
    const far = success("370966", T + 900, "t3", 30);
    expect(isNoPressRow(near, [press, near, far])).toBe(true);
    expect(isNoPressRow(far, [press, near, far])).toBe(false);
    // no press in reach, or one more than 5 ms after the row: no pairing
    const lone = success("370966", T);
    expect(isNoPressRow(lone, [lone])).toBe(false);
    const early = success("370966", T - 6, "t1", 1);
    expect(isNoPressRow(early, [early, press])).toBe(false);
    const late = success("370966", T + 2_501, "t2", 40);
    expect(isNoPressRow(late, [press, late])).toBe(false);
    // only the ids seen in that shape: the Devourer variant's impact and
    // Charge's arrival at another target stay rows of their own
    const devourer = success("1246169", T + 300, "t2", 20);
    expect(
      isNoPressRow(devourer, [success("1246167", T, "t1", 10), devourer]),
    ).toBe(false);
    const arrival = success("126664", T + 300, "t2", 20);
    expect(isNoPressRow(arrival, [success("100", T, "t1", 10), arrival])).toBe(
      false,
    );
  });
  it("isNoPressRow: an ordinary cast is a press; a copy id is not", () => {
    const ordinary = row("2061", T);
    expect(isNoPressRow(ordinary, [ordinary])).toBe(false);
    const copy = row("1271980", T);
    expect(isNoPressRow(copy, [copy])).toBe(true);
  });
  // fact7 r1, 59978653 r1 0:30: 450215 sat in the table as a channel tick for
  // its 1 s spacing, and its four casts into Pain Suppression left ABILITIES
  // INTO. Chained hard casts under haste space like ticks; a tick has no bar.
  it("Void Blast is a press: a hard cast chained at tick spacing is no tick", () => {
    const voidBlast = row("450215", T);
    expect(isNoPressRow(voidBlast, [voidBlast])).toBe(false);
  });
  it("no not-a-press row carries a cast time of its own (DB2)", () => {
    expect(
      [...COPY_CAST_IDS.keys()].filter((id) => !isInstantCast(id)),
    ).toEqual([]);
  });
  it("two casts of one spell exactly 1.05 s apart are two presses", () => {
    expect(filterRealPresses([ev("1", 0), ev("1", 1050)])).toHaveLength(2);
  });
});
