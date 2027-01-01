import { GladLogParser } from "../src/api";
import type { GladMatch, GladMatchBase, GladShuffle } from "../src/l3/model";

/** Four players; `me` recorded the log unless a row says otherwise. */
const ME = "Player-1-A";
const MATE = "Player-1-B";
const FOE = "Player-2-C";
const CI = (guid: string, team: number, spec: number) =>
  `COMBATANT_INFO,${guid},${team},1,2,3,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,${spec},[(1,2,1)],(0,1,2,3),[(100,200,())],[],248,41,2400,13`;
const CAST = (guid: string, flags: string) =>
  `SPELL_CAST_SUCCESS,${guid},"N${guid.slice(-1)}-Realm-US",${flags},0x80000000,0000000000000000,nil,0x80000000,0x80000000,1,"X",0x1`;
const MINE = "0x511";
const PARTY = "0x512";
const HOSTILE = "0x548";
/** Mine + the pet type: a player under the recorder's Mind Control. */
const CHARMED = "0x1111";

// the mate is listed first, so a fallback never lands on `ME` by luck
const ROSTER = [CI(MATE, 0, 257), CI(ME, 0, 71), CI(FOE, 1, 71)];
const OTHERS = [CAST(MATE, PARTY), CAST(FOE, HOSTILE)];

function parse(rows: string[]): GladMatchBase[] {
  const out: GladMatchBase[] = [];
  const p = new GladLogParser({ timezone: "UTC" });
  p.on("match", (m: GladMatch) => out.push(m));
  p.on("shuffle", (s: GladShuffle) => out.push(...s.rounds));
  rows.forEach((r, i) => {
    const mm = String(Math.floor(i / 60)).padStart(2, "0");
    const ss = String(i % 60).padStart(2, "0");
    p.push(`6/30/2026 12:${mm}:${ss}.000  ${r}`);
  });
  p.end();
  return out;
}
const lobby = (...rounds: string[][]) =>
  parse([
    ...rounds.flatMap((rows) => [
      "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
      ...ROSTER,
      ...rows,
    ]),
    "ARENA_MATCH_END,0,155,1729,1730",
  ]);
const match = (roster: string[], rows: string[]) =>
  parse([
    "ARENA_MATCH_START,1825,41,3v3,1",
    ...roster,
    ...rows,
    "ARENA_MATCH_END,0,30,1500,1501",
  ])[0]!;
const said = (m: GladMatchBase) => [
  m.playerId,
  m.recorderSource,
  m.recorderConflict,
];
const SIX = [0, 1, 2, 3, 4, 5];

describe("recorderSource: where playerId came from (playerId itself is unchanged)", () => {
  it("every round has the recorder's own rows → flag, no conflict key", () => {
    const rounds = lobby(...SIX.map(() => [...OTHERS, CAST(ME, MINE)]));
    expect(rounds.map(said)).toEqual(SIX.map(() => [ME, "flag", undefined]));
    expect("recorderConflict" in rounds[0]!).toBe(false);
  });

  it("no such row in the whole lobby → fallback, the first name listed", () => {
    const rounds = lobby(...SIX.map(() => OTHERS));
    expect(rounds.map(said)).toEqual(
      SIX.map(() => [MATE, "fallback", undefined]),
    );
  });

  it("a charmed player's row first → playerId is still that player: fallback + conflict", () => {
    const rounds = lobby(
      ...SIX.map(() => [CAST(FOE, CHARMED), ...OTHERS, CAST(ME, MINE)]),
    );
    expect(rounds.map(said)).toEqual(SIX.map(() => [FOE, "fallback", true]));
  });

  it("only the last round names the recorder → playerId is still the fallback, with the conflict on every round", () => {
    const rounds = lobby(
      ...SIX.map((i) => (i === 5 ? [...OTHERS, CAST(ME, MINE)] : OTHERS)),
    );
    expect(rounds.map(said)).toEqual(SIX.map(() => [MATE, "fallback", true]));
  });

  it("the first round names someone else → flag there, carried after it, conflict on every round", () => {
    const rounds = lobby(
      ...SIX.map((i) => [CAST(i === 0 ? FOE : ME, MINE)]),
    );
    expect(rounds.map(said)).toEqual(
      SIX.map((i) => [FOE, i === 0 ? "flag" : "carried", true]),
    );
  });

  it("the first round names the recorder, the others nobody → carried without a conflict", () => {
    const rounds = lobby(
      ...SIX.map((i) => (i === 0 ? [CAST(ME, MINE)] : OTHERS)),
    );
    expect(rounds.map(said)).toEqual(
      SIX.map((i) => [ME, i === 0 ? "flag" : "carried", undefined]),
    );
  });

  // Rows the line parser gives no `base` (their units are read elsewhere or
  // not at all): the recorder's marks on them count, in every unit slot.
  const NIL_CASTER = "0000000000000000,nil,0x80000000,0x80000000";
  const U = (guid: string, flags: string) =>
    `${guid},"N${guid.slice(-1)}-Realm-US",${flags},0x80000000`;
  const SHIELD = `17,"Shield",0x2,2019,3389,nil`;
  it.each([
    [
      "SPELL_ABSORBED, the victim",
      `SPELL_ABSORBED,${U(FOE, HOSTILE)},${U(ME, MINE)},107570,"Storm Bolt",0x1,${U(MATE, PARTY)},${SHIELD}`,
    ],
    [
      "SPELL_ABSORBED, the attacker",
      `SPELL_ABSORBED,${U(ME, MINE)},${U(FOE, HOSTILE)},107570,"Storm Bolt",0x1,${U(FOE, HOSTILE)},${SHIELD}`,
    ],
    [
      "SPELL_ABSORBED, the shield's owner",
      `SPELL_ABSORBED,${U(FOE, HOSTILE)},${U(MATE, PARTY)},107570,"Storm Bolt",0x1,${U(ME, MINE)},${SHIELD}`,
    ],
    [
      "SPELL_ABSORBED of a swing, the shield's owner",
      `SPELL_ABSORBED,${U(FOE, HOSTILE)},${U(MATE, PARTY)},${U(ME, MINE)},${SHIELD}`,
    ],
    [
      "SPELL_HEAL_ABSORBED, the healer",
      `SPELL_HEAL_ABSORBED,${U(FOE, HOSTILE)},${U(MATE, PARTY)},1,"Necrotic",0x1,${U(ME, MINE)},2061,"Flash Heal",0x2,2019,3389`,
    ],
    [
      "SPELL_PERIODIC_ENERGIZE",
      `SPELL_PERIODIC_ENERGIZE,${U(ME, MINE)},${U(ME, MINE)},1,"Regen",0x1`,
    ],
  ])("only %s carries the recorder's flags → the mark counts, playerId and the units do not move", (_n, row) => {
    // someone else is listed first: a conflict; the recorder is: a flag
    const first = match(ROSTER, [row]);
    const own = match([ROSTER[1]!, ROSTER[0]!, ROSTER[2]!], [row]);
    expect(said(first)).toEqual([MATE, "fallback", true]);
    expect(said(own)).toEqual([ME, "flag", undefined]);
    // the same row without the mark: everything else is the same document
    const { recorderConflict: _c, id: _i, rawLines: _r, ...rest } = first;
    const { id: _i2, rawLines: _r2, ...plain } = match(ROSTER, [
      row.replaceAll(MINE, PARTY),
    ]);
    expect(JSON.stringify(rest).replaceAll(MINE, PARTY)).toBe(
      JSON.stringify(plain),
    );
  });

  it("a charmed player's mark (Mine + the pet type) on such a row is no recorder", () => {
    const row = `SPELL_ABSORBED,${NIL_CASTER},${U(FOE, CHARMED)},${U(MATE, PARTY)},${SHIELD}`;
    expect(said(match(ROSTER, [row]))).toEqual([MATE, "fallback", undefined]);
  });

  it("a match: flag, fallback, two recorders, and none without a roster", () => {
    expect(said(match(ROSTER, [CAST(ME, MINE)]))).toEqual([
      ME,
      "flag",
      undefined,
    ]);
    expect(said(match(ROSTER, OTHERS))).toEqual([MATE, "fallback", undefined]);
    expect(said(match(ROSTER, [CAST(ME, MINE), CAST(FOE, MINE)]))).toEqual([
      ME,
      "flag",
      true,
    ]);
    expect(said(match([], OTHERS))).toEqual(["", "none", undefined]);
  });
});
