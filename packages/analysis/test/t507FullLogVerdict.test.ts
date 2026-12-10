/**
 * Pipeline T507, user rulings R148 / R152 / R154 / R157 (2026-12-04): a
 * `[RES]` row before the analysed round's end prints what the full log's row
 * prints. The cut round's enemy timeline copies, for every press up to the
 * end with an exact twin in the logged round's timeline, the twin's own
 * fields — never a value the row derives from them. Checked here as the
 * corpus gate checks it (scan5/t507 `resEnemyPartVsFullLog`): the row's
 * `enemy:` part rendered from both timelines, every second up to the end.
 */
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { resEnemyActiveParts } from "../src/context/resourceSnapshot";
import { ensureAnalysisData } from "../src/data/ensure";
import { combatUpToRoundOver, unitInRound } from "../src/utils/arenaLeave";
import { reconstructEnemyCDTimeline } from "../src/utils/enemyCDs";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const { SPELL_AURA_APPLIED: ON, SPELL_AURA_REMOVED: OFF } = LogEvent;

const AVATAR = "107574";
const DEATHMARK = "360194";
const RAY_OF_FROST = "205021";
const WRATH = "454351";
const WAKE = "255937";

type Unit = ReturnType<typeof makeUnit>;
const player = (id: string, reaction: number, extra: object = {}): Unit =>
  makeUnit(id, {
    name: id,
    reaction,
    info: { talents: [], pvpTalents: [] },
    ...extra,
  } as unknown as Parameters<typeof makeUnit>[1]);
const died = (s: number) => ({ deathRecords: [{ timestamp: at(s) }] });
const aura = (
  event: LogEvent,
  spellId: string,
  s: number,
  src: string,
  dest: string,
) => ({
  ...makeAuraEvent(event, spellId, at(s), src, dest, "BUFF"),
  srcUnitName: src,
});
const press = (spellId: string, s: number, src: string, dest = src) =>
  makeSpellCastEvent(spellId, at(s), dest, dest, src, src);

function wrathOverlap({
  wakeAt = [24.495],
  divineWrathRank = 2,
  deathTeam = "1",
  observedEnd,
  retDiesAt,
}: {
  wakeAt?: readonly number[];
  divineWrathRank?: number;
  deathTeam?: string;
  observedEnd?: number;
  retDiesAt?: number;
} = {}) {
  const ret = player("ret", 2, {
    spec: "70",
    info: {
      teamId: "1",
      talents: [
        { id1: 81549, id2: 102525, count: 1 },
        { id1: 93160, id2: 115439, count: divineWrathRank },
      ],
      pvpTalents: [],
    },
    auraEvents: [
      aura(ON, WRATH, 20, "ret", "ret"),
      ...(observedEnd === undefined
        ? []
        : [aura(OFF, WRATH, observedEnd, "ret", "ret")]),
    ],
    spellCastEvents: wakeAt.map((t) => press(WAKE, t, "ret")),
    ...(retDiesAt === undefined ? {} : died(retDiesAt)),
  });
  const dead = player("dead", deathTeam === "1" ? 2 : 1, {
    info: { teamId: deathTeam, talents: [], pvpTalents: [] },
    ...died(20.011),
  });
  return [ret, dead, player("mate", 1)];
}

/** the row's `enemy:` part from the cut round's timeline and the logged
 * round's, second by second up to the end; the enemy side is reaction 2 */
function rows(units: Unit[], endS: number, loggedEndS = 60) {
  const logged = {
    startTime: T0,
    endTime: at(loggedEndS),
    startInfo: { bracket: "3v3" },
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  };
  const cut = combatUpToRoundOver(logged as never) as typeof logged;
  expect(cut.endTime).toBe(at(endS));
  const enemies = units.filter(
    (u) => (u as { reaction?: number }).reaction === 2,
  );
  const all = reconstructEnemyCDTimeline(enemies, logged as never);
  // the full log's presses up to the end only, as the corpus gate reads it
  const upTo = <T extends { castTimeSeconds: number }>(cds?: readonly T[]) =>
    cds?.filter((c) => c.castTimeSeconds <= endS);
  const tlFull = {
    ...all,
    players: all.players.map((p) => ({
      ...p,
      offensiveCDs: upTo(p.offensiveCDs) ?? [],
      offensiveFacts: upTo(p.offensiveFacts),
    })),
  };
  const tlCut = reconstructEnemyCDTimeline(
    enemies.map((u) => unitInRound(cut as never, u)),
    cut as never,
  );
  const out: { t: number; cut: string; full: string }[] = [];
  for (let t = 0; t <= Math.floor(endS); t++)
    out.push({
      t,
      cut: resEnemyActiveParts(tlCut, t, T0, undefined).join(","),
      full: resEnemyActiveParts(tlFull, t, T0, undefined).join(","),
    });
  return { out, tlCut, tlFull };
}
const differing = (r: ReturnType<typeof rows>) =>
  r.out.filter((x) => x.cut !== x.full);

describe("a cut round's [RES] rows up to the end print the full log's (T507, R157)", () => {
  beforeAll(async () => {
    await ensureAnalysisData();
  });

  it("a press running past the end counts to the full log's own end (R148)", () => {
    const war = player("war", 2, {
      spec: "71",
      spellCastEvents: [press(AVATAR, 20, "war")],
      auraEvents: [
        aura(ON, AVATAR, 20, "war", "war"),
        aura(OFF, AVATAR, 30, "war", "war"),
      ],
    });
    const r = rows([war, player("mate", 1, died(25))], 25);
    expect(differing(r)).toEqual([]);
    expect(r.out.find((x) => x.t === 24)?.full).toContain("Avatar");
  });

  it("death-triggered wings count the later Wake in RES without extending the cut span (GH #224)", () => {
    const r = rows(wrathOverlap(), 20.011, 36.089);
    expect(differing(r)).toEqual([]);
    expect(r.out.at(-1)?.cut).toContain("(≤21s left)");
    const wings = r.tlCut.players[0]!.offensiveCDs.filter((c) => c.spellId === WRATH);
    expect(wings).toHaveLength(1);
    expect(wings[0]?.castTimeSeconds).toBe(20);
    expect(wings[0]?.buffEndSeconds).toBeCloseTo(20.011, 3);
  });

  it("a removal the paladin's own death stripped keeps the Wake-extended countdown (codex 85-tk-L2-T544-1 #1, 5376e795)", () => {
    const r = rows(wrathOverlap({ observedEnd: 30.83, retDiesAt: 30.847 }), 20.011, 36.089);
    expect(differing(r)).toEqual([]);
    expect(r.out.at(-1)?.cut).toContain("21s left)");
  });

  it.each([
    ["an observed removal", { observedEnd: 35 }, "(15s left)"],
    ["an opponent's death", { deathTeam: "0" }, "(12s left)"],
    ["Wake before the aura", { wakeAt: [19.5] }, "(12s left)"],
    ["Wake after the first nine seconds", { wakeAt: [29] }, "(12s left)"],
    ["more than one Wake", { wakeAt: [24.495, 30] }, "(12s left)"],
    ["a different Divine Wrath rank", { divineWrathRank: 1 }, "(10s left)"],
  ] as const)("keeps the log or existing duration with %s (GH #224)", (_name, options, expected) => {
    const r = rows(wrathOverlap(options), 20.011, 36.089);
    expect(differing(r)).toEqual([]);
    expect(r.out.at(-1)?.cut).toContain(expected);
  });

  // branch review 85-tk-L3-T507-7 #3: the cut lies at 25.010 s, the holder
  // died at 25.020 s — after the end's instant, in its rendered second
  it("a holder's death after the end's instant, in its second, ends the entry there too", () => {
    const war = player("war", 2, {
      spec: "71",
      spellCastEvents: [press(AVATAR, 20, "war")],
      auraEvents: [
        aura(ON, AVATAR, 20, "war", "war"),
        aura(OFF, AVATAR, 24.99, "war", "war"),
      ],
      ...died(25.02),
    });
    const r = rows(
      [war, player("pal", 2, died(25.01)), player("mate", 1)],
      25.01,
    );
    expect(differing(r)).toEqual([]);
  });

  // branch review 85-tk-L3-T507-7 #1: the target's death gives the press an
  // official end of 36 s and no death cut; its own end is the observed
  // removal at 23.05 s, and that is what the row's window reads
  it("an official end without a death cut is not the own end (-7 #1)", () => {
    const rog = player("rog", 2, {
      spec: "259",
      spellCastEvents: [press(DEATHMARK, 20, "rog", "mate")],
    });
    const mate = player("mate", 1, {
      auraEvents: [
        aura(ON, DEATHMARK, 20, "rog", "mate"),
        aura(OFF, DEATHMARK, 23.05, "rog", "mate"),
      ],
      ...died(23),
    });
    const r = rows(
      [rog, mate, player("x", 2, died(24)), player("mate3", 1, died(30))],
      30,
    );
    expect(differing(r)).toEqual([]);
    expect(r.out.find((x) => x.t === 28)?.cut ?? "").not.toContain("Deathmark");
  });

  // branch review 85-tk-L3-T507-7 #2: the game refused the press 1 ms after
  // the end (IMMUNE): the full log lists nothing, so neither does the cut
  it("a press refused after the end is refused before it too (-7 #2)", () => {
    const rog = player("rog", 2, {
      spec: "259",
      spellCastEvents: [press(DEATHMARK, 24.99, "rog", "mate")],
    });
    (rog as { missesOut?: unknown[] }).missesOut = [
      {
        srcUnitId: "rog",
        destUnitId: "mate",
        spellId: DEATHMARK,
        timestamp: at(25.001),
        missType: "IMMUNE",
        amount: 0,
        logLine: { event: LogEvent.SPELL_MISSED, timestamp: at(25.001) },
      },
    ];
    const r = rows([rog, player("mate", 1), player("mate2", 1, died(25))], 25);
    const full = r.tlFull.players[0]!.offensiveCDs[0]!;
    const cut = r.tlCut.players[0]!.offensiveCDs[0]!;
    expect(full.refusedAtPress).toBe(true);
    expect(cut.refusedAtPress).toBe(true);
    expect(differing(r)).toEqual([]);
  });

  // branch review 85-tk-L3-T507-7 #4: an exact own end at the press instant
  // (a channel refused 11 ms after the end) is a known end — the burst span
  // ends there as in the full log
  it("an exact own end at the press instant bounds the burst span (-7 #4)", () => {
    const mage = player("mage", 2, {
      spec: "64",
      spellCastEvents: [press(RAY_OF_FROST, 24.99, "mage", "mate")],
    });
    (mage as { missesOut?: unknown[] }).missesOut = [
      {
        srcUnitId: "mage",
        destUnitId: "mate",
        spellId: RAY_OF_FROST,
        timestamp: at(25.001),
        missType: "ABSORB",
        amount: 0,
        logLine: { event: LogEvent.SPELL_MISSED, timestamp: at(25.001) },
      },
    ];
    const r = rows([mage, player("mate", 1), player("mate2", 1, died(25))], 25);
    const full = r.tlFull.players[0]!.offensiveCDs[0]!;
    const cut = r.tlCut.players[0]!.offensiveCDs[0]!;
    expect(cut.buffEndSeconds).toBe(full.buffEndSeconds);
    expect(differing(r)).toEqual([]);
  });

  // R152: whether a death ends an effect is read off the rows after it —
  // here the pet's copy outlives its hunter; the cut round has no such row
  it("a death cut the full log does not make is not made (R152)", () => {
    const BESTIAL_WRATH = "19574";
    const hunter = player("hunter", 2, {
      spec: "253",
      spellCastEvents: [press(BESTIAL_WRATH, 24.5, "hunter")],
      auraEvents: [aura(ON, BESTIAL_WRATH, 24.5, "hunter", "hunter")],
      ...died(25),
    });
    const pet = makeUnit("pet", {
      name: "pet",
      reaction: 2,
      ownerId: "hunter",
      auraEvents: [
        aura(ON, BESTIAL_WRATH, 24.5, "hunter", "pet"),
        aura(OFF, BESTIAL_WRATH, 39.5, "hunter", "pet"),
      ],
    } as unknown as Parameters<typeof makeUnit>[1]);
    const r = rows([hunter, pet, player("mate", 1)], 25);
    expect(differing(r)).toEqual([]);
  });
});
