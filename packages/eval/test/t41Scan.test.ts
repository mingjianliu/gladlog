/* eslint-disable @typescript-eslint/no-explicit-any -- fake legacy parse objects, the check reads them untyped */
/**
 * scan5/t41 `resEnemyLeftPastLogEnd`: a `[RES]` `enemy:` entry's time left
 * against the holder's aura rows, read past the slice's end. The shapes:
 * 52a97230 r0 (REMOVED logged after the slice's end, `3s left` printed), the
 * same with no REMOVED at all, and the rows that are no violation — the
 * effect's own time left printed, and an aura removed inside the slice.
 */
import { ensureAnalysisData } from "@gladlog/analysis/src/data/ensure";
import { buffFullDurationForCaster } from "@gladlog/analysis/src/utils/buffDuration";
import {
  CombatUnitClass,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  applicationAnchorMs,
  aurasUpAtLogEnd,
  castMsOfAnchor,
  run,
} from "../scripts/scan5/t41";

const START = 1_700_000_000_000;
const at = (s: number) => START + Math.round(s * 1000);
const END_S = 35.744;

beforeAll(async () => {
  await ensureAnalysisData();
});

const DEMONIC = { id1: 90922, id2: 112831, count: 1 };
const SHATTERED_DESTINY = { id1: 91031, id2: 112954, count: 1 };
const dh = (removedS?: number, talents: any[] = [DEMONIC]): any =>
  makeUnit("Player-4", {
    name: "Dh",
    class: CombatUnitClass.DemonHunter,
    spec: CombatUnitSpec.DemonHunter_Havoc,
    // Demonic, no Shattered Destiny: a form with a fixed end (T337)
    info: { talents, pvpTalents: [] } as never,
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "162264",
        at(32.885),
        "Player-4",
        "Player-4",
        "BUFF",
      ),
      ...(removedS === undefined
        ? []
        : [
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "162264",
              at(removedS),
              "Player-4",
              "Player-4",
              "BUFF",
            ),
          ]),
    ],
  });

function scan(
  u: any,
  left: number | string,
  entry = "Metamorphosis",
  endS = END_S,
): { checked: number; seen: string[] } {
  const seen: string[] = [];
  let checked = 0;
  const text = [
    `  <unit id="4" name="Dh" spec="Havoc Demon Hunter" role="enemy">`,
    `0:33  [STATE]   friends 3(MHunter):86 / enemies 4(HDHunter):98`,
    `      [RES] rdy:Δ -3:Intimidation  cd:3:Intimidation(40s)  enemy:${entry}/Havoc Demon Hunter(${left}s left)  focus:3`,
  ].join("\n");
  run({
    text,
    units: [u],
    unitOfPid: (pid: string | undefined) => (pid === "4" ? u : undefined),
    start: START,
    end: at(endS),
    violate: (_c: string, kind: string, _t: number, _f: string, d: string) =>
      seen.push(`${kind}: ${d}`),
    bump: () => {
      checked++;
    },
  } as any);
  return { checked, seen };
}

describe("scan5/t41 resFloorExactLeft (T337)", () => {
  const holder = (removedS?: number) =>
    dh(removedS, [DEMONIC, SHATTERED_DESTINY]);
  const floor = (r: { seen: string[] }) =>
    r.seen.filter((x) => /no fixed end|fixed end$/.test(x));

  it("a Shattered Destiny holder's form up at the slice's end owes `≥`", () => {
    const exact = scan(holder(39.48), 20);
    expect(floor(exact)).toHaveLength(1);
    expect(floor(exact)[0]).toMatch(
      /^Metamorphosis: Metamorphosis: no fixed end/,
    );
    expect(floor(scan(holder(39.48), "≥20"))).toEqual([]);
    expect(floor(scan(holder(), "≥20"))).toEqual([]);
  });

  it("a form removed inside the slice is not counted; nor is a holder's with a fixed end, whose `≥` is a violation", () => {
    expect(scan(holder(35), 2).checked).toBe(0);
    expect(floor(scan(dh(39.48), 20))).toEqual([]);
    const wrong = scan(dh(39.48), "≥20");
    expect(floor(wrong)).toHaveLength(1);
    expect(floor(wrong)[0]).toMatch(/^bounded with a fixed end/);
  });
});

describe("scan5/t41 resEnemyLeftPastLogEnd", () => {
  it("52a97230 r0: REMOVED after the slice's end, `3s left` printed", () => {
    const r = scan(dh(39.48), 3);
    expect(r.checked).toBe(1);
    expect(r.seen).toHaveLength(1);
    expect(r.seen[0]).toMatch(/^removed after the log end: Metamorphosis/);
  });

  it("no REMOVED at all: the aura's own length is the bound", () => {
    const r = scan(dh(), 3);
    expect(r.checked).toBe(1);
    expect(r.seen).toHaveLength(1);
    expect(r.seen[0]).toMatch(/^never removed: Metamorphosis/);
  });

  it("the effect's own time left is no violation", () => {
    expect(scan(dh(39.48), 24).seen).toEqual([]);
    expect(scan(dh(), 24).seen).toEqual([]);
  });

  it("an aura removed inside the slice is not counted", () => {
    const r = scan(dh(35), 2);
    expect(r.checked).toBe(0);
    expect(r.seen).toEqual([]);
  });

  it("a REMOVED written with no source inside the slice closes the aura (codex 85-tk-G-T41-1 #3)", () => {
    const u = dh();
    u.auraEvents.push(
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "162264",
        at(35),
        "0000000000000000",
        "Player-4",
        "BUFF",
      ),
    );
    const r = scan(u, 2);
    expect(r.checked).toBe(0);
    expect(r.seen).toEqual([]);
    // another unit's REMOVED of the same aura id closes nothing
    const other = dh();
    other.auraEvents.push(
      makeAuraEvent(
        LogEvent.SPELL_AURA_REMOVED,
        "162264",
        at(35),
        "Player-9",
        "Player-4",
        "BUFF",
      ),
    );
    expect(scan(other, 3).seen).toHaveLength(1);
  });

  it("a source-less REMOVED closes the oldest open copy, not the holder's by default (codex 85-tk-G-T41-1b #3)", () => {
    // another caster's copy from 10 s, the holder's from 11 s; the first
    // leaves at 12 s with no source, the holder's at 17 s; slice over at 13 s
    const row = (event: LogEvent, s: number, src: string) =>
      makeAuraEvent(event, "162264", at(s), src, "Player-4", "BUFF");
    const u = makeUnit("Player-4", {
      name: "Dh",
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 10, "Player-9"),
        row(LogEvent.SPELL_AURA_APPLIED, 11, "Player-4"),
        row(LogEvent.SPELL_AURA_REMOVED, 12, "0000000000000000"),
        row(LogEvent.SPELL_AURA_REMOVED, 17, "Player-4"),
      ],
    });
    expect(aurasUpAtLogEnd([u], u, "Metamorphosis", at(13))).toEqual([
      {
        appliedMs: at(11),
        lastSeenMs: at(11),
        seenMs: [at(11)],
        removedMs: at(17),
        spellId: "162264",
        unitId: "Player-4",
      },
    ]);
  });

  it("an aura re-stated while open keeps its place: the source-less REMOVED is still the older copy's (codex 85-tk-G-T41-1c)", () => {
    // the holder's copy from 10 s, another caster's from 10.2 s; the log
    // re-states the holder's at 11.1 s; a source-less REMOVED at 12 s, the
    // other's at 17 s; slice over at 13 s — the holder's left at 12 s
    const row = (event: LogEvent, s: number, src: string) =>
      makeAuraEvent(event, "162264", at(s), src, "Player-4", "BUFF");
    const u = makeUnit("Player-4", {
      name: "Dh",
      auraEvents: [
        row(LogEvent.SPELL_AURA_APPLIED, 10, "Player-4"),
        row(LogEvent.SPELL_AURA_APPLIED, 10.2, "Player-9"),
        row(LogEvent.SPELL_AURA_APPLIED, 11.1, "Player-4"),
        row(LogEvent.SPELL_AURA_REMOVED, 12, "0000000000000000"),
        row(LogEvent.SPELL_AURA_REMOVED, 17, "Player-9"),
      ],
    });
    expect(aurasUpAtLogEnd([u], u, "Metamorphosis", at(13))).toEqual([]);
  });

  it("out of the total: a (no press) entry, and an aura past its own length", () => {
    const proc = scan(dh(39.48), 3, "Metamorphosis (no press)");
    // + T140's own check on the same entry: an exact time left
    expect(proc.seen).toHaveLength(2);
    expect(proc.seen[0]).toMatch(/^Metamorphosis: .*prints an exact 3s left/);
    expect(proc.seen[1]).toMatch(/^no press: /);
    // the bounded form `(≤Ns left)` is read, counted, and owes nothing
    const bounded = scan(dh(39.48), "≤24", "Metamorphosis (no press)");
    expect(bounded.checked).toBeGreaterThan(0);
    expect(bounded.seen.filter((x) => /prints an exact/.test(x))).toEqual([]);
    // still up 60 s after it went up, removed after a slice that ends there
    const outran = scan(dh(99), 3, "Metamorphosis", 92.9);
    expect(outran.seen).toHaveLength(1);
    expect(outran.seen[0]).toMatch(/^outran its length: /);
  });

  it("a proc beside an earlier press of the same name is still read (codex 85-tk-CD-T140-1 #3)", () => {
    // Avenging Wrath pressed at 5 s and gone at 25 s; a cast-less
    // application at 33 s, open when the slice ends
    const aw = (event: LogEvent, s: number) =>
      makeAuraEvent(event, "31884", at(s), "Player-4", "Player-4", "BUFF");
    const ret: any = makeUnit("Player-4", {
      name: "Ret",
      class: CombatUnitClass.Paladin,
      spec: CombatUnitSpec.Paladin_Retribution,
      info: {} as never,
      spellCastEvents: [makeSpellCastEvent("31884", at(5), "Player-4")],
      auraEvents: [
        aw(LogEvent.SPELL_AURA_APPLIED, 5),
        aw(LogEvent.SPELL_AURA_REMOVED, 25),
        aw(LogEvent.SPELL_AURA_APPLIED, 33),
      ],
    });
    const exact = scan(ret, 17, "Avenging Wrath (no press)");
    expect(exact.seen.filter((x) => /prints an exact/.test(x))).toHaveLength(1);
    const bounded = scan(ret, "≤17", "Avenging Wrath (no press)");
    expect(bounded.checked).toBe(1);
    expect(bounded.seen.filter((x) => /prints an exact/.test(x))).toEqual([]);
  });

  it("a proc a logged press of the name took over is not read: its `Ns left` is that press (99-archive run, Malevolence 80.0 s → pressed 83.2 s)", () => {
    const aw = (event: LogEvent, s: number) =>
      makeAuraEvent(event, "31884", at(s), "Player-4", "Player-4", "BUFF");
    const ret = (pressed: boolean): any =>
      makeUnit("Player-4", {
        name: "Ret",
        class: CombatUnitClass.Paladin,
        spec: CombatUnitSpec.Paladin_Retribution,
        info: {} as never,
        spellCastEvents: pressed
          ? [makeSpellCastEvent("31884", at(35), "Player-4")]
          : [],
        auraEvents: [
          aw(LogEvent.SPELL_AURA_APPLIED, 30),
          aw(LogEvent.SPELL_AURA_REFRESH, 35),
        ],
      });
    const exact = (r: { seen: string[] }) =>
      r.seen.filter((x) => /prints an exact/.test(x));
    expect(exact(scan(ret(true), 2, "Avenging Wrath (no press)"))).toEqual([]);
    // the same rows with no press at the REFRESH: still the proc's own run
    expect(
      exact(scan(ret(false), 2, "Avenging Wrath (no press)")),
    ).toHaveLength(1);
  });

  it("a REFRESH no press made does not restart the application: Avatar refreshed by the Thunder Blast that extends it (codex 85-tk-G-T76-1c)", () => {
    // a Capacitance holder: Avatar pressed and applied at 10 s, Thunder
    // Blast at 14 s and 22 s, a REFRESH at 14 s, no REMOVED, the slice over
    // at 35 s — the effect ends at 34 s and `6s left` at 28 s is right
    const aura = (event: LogEvent, s: number) =>
      makeAuraEvent(event, "107574", at(s), "Player-4", "Player-4", "BUFF");
    const warrior = (refreshS?: number): any =>
      makeUnit("Player-4", {
        name: "War",
        class: CombatUnitClass.Warrior,
        spec: CombatUnitSpec.Warrior_Fury,
        info: { talents: [], pvpTalents: [] } as never,
        spellCastEvents: [
          makeSpellCastEvent("1270724", at(1), "Player-4"),
          makeSpellCastEvent("107574", at(10), "Player-4"),
          makeSpellCastEvent("435222", at(14), "Player-4"),
          makeSpellCastEvent("435222", at(22), "Player-4"),
        ],
        auraEvents: [
          aura(LogEvent.SPELL_AURA_APPLIED, 10),
          ...(refreshS === undefined
            ? []
            : [aura(LogEvent.SPELL_AURA_REFRESH, refreshS)]),
        ],
      });
    const scanAvatar = (u: any, left: number) => {
      const seen: string[] = [];
      run({
        text: [
          `  <unit id="4" name="War" spec="Fury Warrior" role="enemy">`,
          `0:28  [STATE]   friends 3(MHunter):86 / enemies 4(FWarrior):98`,
          `      [RES] rdy:Δ  enemy:Avatar/Fury Warrior(${left}s left)  focus:3`,
        ].join("\n"),
        units: [u],
        unitOfPid: (pid: string | undefined) => (pid === "4" ? u : undefined),
        start: START,
        end: at(35),
        violate: (
          _c: string,
          kind: string,
          _t: number,
          _f: string,
          d: string,
        ) => seen.push(`${kind}: ${d}`),
        bump: () => undefined,
      } as any);
      return seen;
    };
    expect(scanAvatar(warrior(14), 6)).toEqual([]);
    expect(scanAvatar(warrior(), 6)).toEqual([]);
    // the anchor: the press's own sighting, not the later REFRESH; a
    // REFRESH a press made restarts it; no press of the name, the last one
    const o = {
      appliedMs: at(10),
      lastSeenMs: at(14),
      seenMs: [at(10), at(14)],
    };
    expect(applicationAnchorMs(o, [at(10)], at(28), START)).toBe(at(10));
    expect(applicationAnchorMs(o, [at(10), at(13.8)], at(28), START)).toBe(
      at(14),
    );
    expect(applicationAnchorMs(o, [], at(28), START)).toBe(at(14));
    // a press at exactly 13 s is not the 0:12 row's; one at 12.9 s is, as
    // the renderer counts it spent (`pressSpentBy`, codex 85-tk-G-T76-1e)
    const o13 = {
      appliedMs: at(10),
      lastSeenMs: at(13),
      seenMs: [at(10), at(13)],
    };
    expect(applicationAnchorMs(o13, [at(10), at(13)], at(12), START)).toBe(
      at(10),
    );
    const o129 = { ...o13, lastSeenMs: at(12.9), seenMs: [at(10), at(12.9)] };
    expect(applicationAnchorMs(o129, [at(10), at(12.9)], at(12), START)).toBe(
      at(12.9),
    );
    // a later press's refresh is not an earlier row's application (1d #1)
    expect(applicationAnchorMs(o, [at(10), at(13.8)], at(12), START)).toBe(
      at(10),
    );
  });

  const entryScan = (
    u: any,
    spec: string,
    entry: string,
    rowS: number,
    left: number,
    endS: number,
  ) => {
    const seen: string[] = [];
    let checked = 0;
    const mm = `${Math.floor(rowS / 60)}:${String(rowS % 60).padStart(2, "0")}`;
    run({
      text: [
        `  <unit id="4" name="U" spec="${spec}" role="enemy">`,
        `${mm}  [STATE]   friends 3(MHunter):86 / enemies 4(X):98`,
        `      [RES] rdy:Δ  enemy:${entry}/${spec}(${left}s left)  focus:3`,
      ].join("\n"),
      units: [u],
      unitOfPid: (pid: string | undefined) => (pid === "4" ? u : undefined),
      start: START,
      end: at(endS),
      violate: (_c: string, kind: string, _t: number, _f: string, d: string) =>
        seen.push(`${kind}: ${d}`),
      bump: () => {
        checked++;
      },
    } as any);
    return { checked, seen };
  };

  it("a later press and its REFRESH do not move an earlier row's application (codex 85-tk-G-T76-1d #1)", () => {
    // Metamorphosis' aura up at 10 s beside its press, pressed again with a
    // REFRESH at 14 s, no REMOVED; the 12 s row counts from 10 s
    const aura = (event: LogEvent, s: number) =>
      makeAuraEvent(event, "162264", at(s), "Player-4", "Player-4", "BUFF");
    const u: any = makeUnit("Player-4", {
      name: "U",
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: {} as never,
      spellCastEvents: [
        makeSpellCastEvent("191427", at(10), "Player-4"),
        makeSpellCastEvent("191427", at(14), "Player-4"),
      ],
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, 10),
        aura(LogEvent.SPELL_AURA_REFRESH, 14),
      ],
    });
    // the form's own length from its application (T337: both presses' 20 s)
    const full = buffFullDurationForCaster("162264", u, at(10))!;
    const endS = 10 + full + 1;
    // the first application's own time left at 12 s: right, whatever the
    // later press did
    const r = entryScan(
      u,
      "Havoc Demon Hunter",
      "Metamorphosis",
      12,
      Math.round(full - 2),
      endS,
    );
    expect(r.seen).toEqual([]);
  });

  it("a re-broadcast pair restarts nothing and keeps the run in the check (codex 85-tk-G-T76-1d #2)", () => {
    const aura = (event: LogEvent, s: number) =>
      makeAuraEvent(event, "107574", at(s), "Player-4", "Player-4", "BUFF");
    const warrior = (pairS: number): any =>
      makeUnit("Player-4", {
        name: "U",
        class: CombatUnitClass.Warrior,
        spec: CombatUnitSpec.Warrior_Fury,
        info: { talents: [], pvpTalents: [] } as never,
        spellCastEvents: [makeSpellCastEvent("107574", at(10.2), "Player-4")],
        auraEvents: [
          aura(LogEvent.SPELL_AURA_APPLIED, 10.2),
          aura(LogEvent.SPELL_AURA_REMOVED, pairS),
          aura(LogEvent.SPELL_AURA_APPLIED, pairS + 0.001),
        ],
      });
    // untalented Avatar from 10.2 s ends at 30.2 s: `2s left` at 28 s is
    // right with the pair at 11.699 s (the gate read 31.7 s)…
    const near = entryScan(
      warrior(11.699),
      "Fury Warrior",
      "Avatar",
      28,
      2,
      30,
    );
    expect(near.checked).toBe(1);
    expect(near.seen).toEqual([]);
    // …and a pair far from the press leaves the run checked (was 1 → 0)
    const far = entryScan(warrior(20), "Fury Warrior", "Avatar", 28, 0, 30);
    expect(far.checked).toBe(1);
    expect(far.seen).toHaveLength(1);
  });
});

describe("scan5/t41 — a re-sent APPLIED and a new application (T204)", () => {
  const row = (event: LogEvent, s: number) =>
    makeAuraEvent(event, "162264", at(s), "Player-4", "Player-4", "BUFF");
  const holder = (auraEvents: any[], pressS: number[]): any =>
    makeUnit("Player-4", {
      name: "Dh",
      class: CombatUnitClass.DemonHunter,
      spec: CombatUnitSpec.DemonHunter_Havoc,
      info: {} as never,
      auraEvents,
      spellCastEvents: pressS.map((s) =>
        makeSpellCastEvent("162264", at(s), "Player-4", "Player-4"),
      ),
    });

  it("an APPLIED of the open run with no press beside it, inside its length, is the same aura re-sent: the run keeps its start and its sightings", () => {
    const u = holder(
      [
        row(LogEvent.SPELL_AURA_APPLIED, 10),
        row(LogEvent.SPELL_AURA_APPLIED, 14),
        row(LogEvent.SPELL_AURA_REMOVED, 40),
      ],
      [10],
    );
    expect(aurasUpAtLogEnd([u], u, "Metamorphosis", at(30))).toEqual([
      {
        appliedMs: at(10),
        lastSeenMs: at(14),
        seenMs: [at(10), at(14)],
        removedMs: at(40),
        spellId: "162264",
        unitId: "Player-4",
      },
    ]);
  });

  it("an APPLIED its source pressed is a new application: the clock restarts there", () => {
    const u = holder(
      [
        row(LogEvent.SPELL_AURA_APPLIED, 10),
        row(LogEvent.SPELL_AURA_APPLIED, 14),
        row(LogEvent.SPELL_AURA_REMOVED, 40),
      ],
      [10, 14],
    );
    expect(aurasUpAtLogEnd([u], u, "Metamorphosis", at(30))).toEqual([
      {
        appliedMs: at(14),
        lastSeenMs: at(14),
        seenMs: [at(14)],
        removedMs: at(40),
        spellId: "162264",
        unitId: "Player-4",
      },
    ]);
  });

  it("…and so is one that came past the open copy's official length (its REMOVED was lost)", () => {
    const full = buffFullDurationForCaster("162264", holder([], []))!;
    const u = holder(
      [
        row(LogEvent.SPELL_AURA_APPLIED, 10),
        row(LogEvent.SPELL_AURA_APPLIED, 10 + full + 5),
      ],
      [10],
    );
    expect(
      aurasUpAtLogEnd([u], u, "Metamorphosis", at(10 + full + 8))[0]!.appliedMs,
    ).toBe(at(10 + full + 5));
  });
});

describe("scan5/t41 — the producer's side-aura and haste-length readings (T204)", () => {
  const rowScan = (
    u: any,
    spec: string,
    entry: string,
    rowS: number,
    left: number,
    endS: number,
  ) => {
    const seen: string[] = [];
    const mm = `${Math.floor(rowS / 60)}:${String(rowS % 60).padStart(2, "0")}`;
    run({
      text: [
        `  <unit id="4" name="U" spec="${spec}" role="enemy">`,
        `${mm}  [STATE]   friends 3(MHunter):86 / enemies 4(X):98`,
        `      [RES] rdy:Δ  enemy:${entry}/${spec}(${left}s left)  focus:3`,
      ].join("\n"),
      units: [u],
      legacy: { startTime: START, endTime: at(endS), units: { [u.id]: u } },
      unitOfPid: (pid: string | undefined) => (pid === "4" ? u : undefined),
      start: START,
      end: at(endS),
      violate: (_c: string, kind: string, _t: number, _f: string, d: string) =>
        seen.push(`${kind}: ${d}`),
      bump: () => undefined,
    } as any);
    return seen;
  };
  const aura = (id: string, event: LogEvent, s: number) =>
    makeAuraEvent(event, id, at(s), "Player-4", "Player-4", "BUFF");

  it("Incarnation: Avatar of Ashamane — the same-named 252071 beside the cast's own 102543 is a side aura, not read at its id's 30 s", () => {
    const feral = (withCastAura: boolean): any =>
      makeUnit("Player-4", {
        name: "U",
        class: CombatUnitClass.Druid,
        spec: CombatUnitSpec.Druid_Feral,
        info: { talents: [], pvpTalents: [] } as never,
        spellCastEvents: [makeSpellCastEvent("102543", at(104.3), "Player-4")],
        auraEvents: [
          ...(withCastAura
            ? [aura("102543", LogEvent.SPELL_AURA_APPLIED, 104.3)]
            : []),
          aura("252071", LogEvent.SPELL_AURA_APPLIED, 104.3),
        ],
      });
    const own = buffFullDurationForCaster("102543", feral(true))!;
    const side = buffFullDurationForCaster("252071", feral(true))!;
    expect(side).toBeGreaterThan(own);
    const left = Math.round(104.3 + own - 108);
    // the line prints the cast's own length: right
    expect(
      rowScan(
        feral(true),
        "Feral Druid",
        "Incarnation: Avatar of Ashamane",
        108,
        left,
        118.3,
      ),
    ).toEqual([]);
    // negative control: with no aura of the cast's id up, the 252071 run is
    // read on its own length and the same line is short of it
    expect(
      rowScan(
        feral(false),
        "Feral Druid",
        "Incarnation: Avatar of Ashamane",
        108,
        left,
        118.3,
      )[0],
    ).toMatch(/^never removed: /);
  });

  it("Bladestorm — a haste-scaled length is the holder's own completed run, not the official 6 s", () => {
    const arms = (earlier: boolean): any =>
      makeUnit("Player-4", {
        name: "U",
        class: CombatUnitClass.Warrior,
        spec: CombatUnitSpec.Warrior_Arms,
        info: { talents: [], pvpTalents: [] } as never,
        spellCastEvents: [
          makeSpellCastEvent("446035", at(89.5), "Player-4"),
          makeSpellCastEvent("446035", at(121.5), "Player-4"),
        ],
        auraEvents: [
          ...(earlier
            ? [
                aura("446035", LogEvent.SPELL_AURA_APPLIED, 89.5),
                aura("446035", LogEvent.SPELL_AURA_REMOVED, 94.0),
              ]
            : []),
          aura("446035", LogEvent.SPELL_AURA_APPLIED, 121.5),
        ],
      });
    // 121.5 + 4.5 = 126.0: `4s left` at 122 is the run's own end
    expect(
      rowScan(arms(true), "Arms Warrior", "Bladestorm", 122, 4, 125.4),
    ).toEqual([]);
    // negative control: no completed run to read, the official length stands
    // (121.5 + 6 = 127.5, past 122 + 4 + the slack) — but a line printing 2 s
    // is short of both
    expect(
      rowScan(arms(false), "Arms Warrior", "Bladestorm", 122, 2, 125.4)[0],
    ).toMatch(/^never removed: /);
    expect(
      rowScan(arms(true), "Arms Warrior", "Bladestorm", 122, 1, 125.4)[0],
    ).toMatch(/^never removed: /);
  });
  it("…a side aura is one of the cast's own start window — a pressed-id aura from before it does not take the 252071 out (codex T204-1 #2)", () => {
    const feral: any = makeUnit("Player-4", {
      name: "U",
      class: CombatUnitClass.Druid,
      spec: CombatUnitSpec.Druid_Feral,
      info: { talents: [], pvpTalents: [] } as never,
      spellCastEvents: [makeSpellCastEvent("102543", at(100), "Player-4")],
      auraEvents: [
        aura("102543", LogEvent.SPELL_AURA_APPLIED, 98.8),
        aura("252071", LogEvent.SPELL_AURA_APPLIED, 100),
      ],
    });
    // 98.8 is outside [99.5, 102]: the 252071 run is read on its own 30 s,
    // and `9s left` at 110 is short of it
    expect(
      rowScan(
        feral,
        "Feral Druid",
        "Incarnation: Avatar of Ashamane",
        110,
        9,
        117,
      )[0],
    ).toMatch(/^never removed: /);
  });

  it("…the haste sample is read at the cast: a run that ended between the cast and its application is none (codex T204-1 #3)", () => {
    expect(castMsOfAnchor([at(100)], at(100.2))).toBe(at(100));
    expect(castMsOfAnchor([at(100)], at(104))).toBe(at(104));
    expect(castMsOfAnchor([], at(104))).toBe(at(104));
    const arms: any = makeUnit("Player-4", {
      name: "U",
      class: CombatUnitClass.Warrior,
      spec: CombatUnitSpec.Warrior_Arms,
      info: { talents: [], pvpTalents: [] } as never,
      spellCastEvents: [
        makeSpellCastEvent("446035", at(96), "Player-4"),
        makeSpellCastEvent("446035", at(100), "Player-4"),
      ],
      auraEvents: [
        aura("446035", LogEvent.SPELL_AURA_APPLIED, 96),
        aura("446035", LogEvent.SPELL_AURA_REMOVED, 100.1),
        aura("446035", LogEvent.SPELL_AURA_APPLIED, 100.2),
      ],
    });
    // at the cast (100 s) the 96–100.1 run is not over: the official 6 s
    // stands, and `3s left` at 101 is short of it
    expect(
      rowScan(arms, "Arms Warrior", "Bladestorm", 101, 3, 103.5)[0],
    ).toMatch(/^never removed: /);
  });
});
