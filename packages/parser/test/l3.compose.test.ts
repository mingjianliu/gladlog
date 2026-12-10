import { parseLine } from "../src/l1/parseLine";
import { Segmenter } from "../src/l2/segmenter";
import type { Segment, ShuffleClose } from "../src/l2/types";
import { buildMatch, buildShuffle, sidesFromTeams } from "../src/l3/compose";
import type { MatchResult } from "../src/l3/model";
import type { GladMatch, GladShuffle } from "../src/l3/model";
import { shuffleResult } from "../src/l3/outcome";

const TZ = { timezone: "UTC" } as const;

function collect(specs: string[]) {
  const raws = specs.map(
    (s, i) => `6/30/2026 12:00:${String(i).padStart(2, "0")}.000  ${s}`,
  );
  const matches: { seg: Segment; end: ReturnType<typeof parseLine> }[] = [];
  const shuffles: ShuffleClose[] = [];
  const seg = new Segmenter();
  seg.onMatch((s, end) => matches.push({ seg: s, end }));
  seg.onShuffle((s) => shuffles.push(s));
  for (const raw of raws) {
    const p = parseLine(raw, TZ);
    if (p) seg.push(p, raw);
  }
  seg.end();
  return { matches, shuffles };
}

// Minimal CI line: playerGuid + teamId + 22 attribute placeholders (aligned
// with the real line), then specId, talents, pvp, equip, auras, honor, season,
// rating, tier
const CI = (guid: string, team: number, spec: number, rating: number) =>
  `COMBATANT_INFO,${guid},${team},1,2,3,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,${spec},[(1,2,1)],(0,1,2,3),[(100,200,())],[],248,41,${rating},13`;

const DMG = (
  src: string,
  sn: string,
  dst: string,
  dn: string,
  dstFlags = "0x548",
) =>
  `SPELL_DAMAGE,${src},"${sn}",0x511,0x80000000,${dst},"${dn}",${dstFlags},0x80000000,50622,"Bladestorm",0x1,${dst},0000000000000000,900,1000,0,0,0,0,0,0,0,100,100,0,1.0,-1.0,0,1.0,70,100,120,-1,1,0,0,0,nil,nil,nil`;

const DIE = (guid: string, name: string, unconscious: 0 | 1, flags = "0x548") =>
  `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,${guid},"${name}",${flags},0x80000000,${unconscious}`;

describe("hasAdvancedLogging — read from rows that carry a position, and the header (T581 review)", () => {
  const BASIC_DMG =
    'SPELL_DAMAGE,Player-1-A,"Alice-X",0x511,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,50622,"Bladestorm",0x1,23419,30536,-1,1,0,0,0,nil,nil,nil';
  const BASIC_CAST =
    'SPELL_CAST_SUCCESS,Player-1-A,"Alice-X",0x511,0x80000000,0000000000000000,nil,0x80000000,0x80000000,1,"X",0x1';
  const match = (rows: string[], header?: 0 | 1) => {
    const { matches } = collect([
      ...(header === undefined
        ? []
        : [`COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,${header},BUILD_VERSION,12.1.7,PROJECT_ID,1`]),
      "ARENA_MATCH_START,1825,41,3v3,1",
      CI("Player-1-A", 0, 257, 2400),
      CI("Player-2-B", 1, 71, 2380),
      ...rows,
      "ARENA_MATCH_END,0,30,1500,1501",
    ]);
    return buildMatch(matches[0]!.seg, matches[0]!.end!).hasAdvancedLogging;
  };
  it("basic rows (a cast, a damage row whose amounts decode as actor and HP) → false", () => {
    expect(match([BASIC_CAST, BASIC_DMG])).toBe(false);
    expect(match([BASIC_CAST, BASIC_DMG], 0)).toBe(false);
  });
  it("a row with a position → true; the header saying 0 wins", () => {
    const adv = DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y");
    expect(match([adv])).toBe(true);
    expect(match([adv], 1)).toBe(true);
    expect(match([adv], 0)).toBe(false);
  });
});

describe("buildMatch (2v2/3v3)", () => {
  const { matches } = collect([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 257, 2400),
    CI("Player-2-B", 1, 71, 2380),
    DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    DIE("Player-2-B", "Bob-Y", 0),
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const m: GladMatch = buildMatch(matches[0]!.seg, matches[0]!.end!);

  it("kind/bracket/zone/times", () => {
    expect(m.kind).toBe("match");
    expect(m.bracket).toBe("3v3");
    expect(m.zoneId).toBe("1825");
    expect(m.endTime).toBeGreaterThan(m.startTime);
  });
  it("CI backfill: specId/classId/info/teamId", () => {
    const a = m.units["Player-1-A"]!;
    expect(a.specId).toBe(257);
    expect(a.classId).toBe(5);
    expect(a.info?.teamId).toBe(0);
    expect(a.info?.personalRating).toBe(2400);
  });
  it("owner + playerTeamId + result: owner team 0, END winner 0 → Win", () => {
    expect(m.playerId).toBe("Player-1-A");
    expect(m.playerTeamId).toBe(0);
    expect(m.winningTeamId).toBe(0);
    expect(m.result).toBe("Win");
  });
  it("rawLines and content hash id", () => {
    expect(m.rawLines.length).toBeGreaterThanOrEqual(5);
    expect(m.id).toMatch(/^[0-9a-f]{8,}$/);
  });
  it("teamMmr: ARENA_MATCH_END's two lobby ratings by team id — not personalRating", () => {
    expect(m.teamMmr).toEqual({ team0: 1500, team1: 1501 });
    expect(m.units["Player-1-A"]!.info?.personalRating).toBe(2400);
  });
});

describe("teamMmr: what the closing line does not say stays null", () => {
  const mmr = (end: string) => {
    const { matches } = collect([
      "ARENA_MATCH_START,1825,41,2v2,1",
      CI("Player-1-A", 0, 257, 2400),
      end,
    ]);
    return buildMatch(matches[0]!.seg, matches[0]!.end!).teamMmr;
  };
  it("an unrated lobby's zeros, and a missing field, are null — never 0", () => {
    expect(mmr("ARENA_MATCH_END,1,30,0,0")).toBeNull();
    expect(mmr("ARENA_MATCH_END,1,30,1500,0")).toBeNull();
    expect(mmr("ARENA_MATCH_END,1,30")).toBeNull();
    expect(mmr("ARENA_MATCH_END,1,30,1500,1501")).toEqual({
      team0: 1500,
      team1: 1501,
    });
  });
});

describe("buildMatch: losing and sentinel branches", () => {
  it("END winner 1, owner team 0 → Lose", () => {
    const { matches } = collect([
      "ARENA_MATCH_START,1825,41,2v2,1",
      CI("Player-1-A", 0, 257, 2400),
      "ARENA_MATCH_END,1,30,1500,1501",
    ]);
    expect(buildMatch(matches[0]!.seg, matches[0]!.end!).result).toBe("Lose");
  });
  it("END winner 255 → Unknown", () => {
    const { matches } = collect([
      "ARENA_MATCH_START,1825,41,2v2,1",
      CI("Player-1-A", 0, 257, 2400),
      "ARENA_MATCH_END,255,30,1500,1501",
    ]);
    expect(buildMatch(matches[0]!.seg, matches[0]!.end!).result).toBe(
      "Unknown",
    );
  });
});

describe("buildShuffle", () => {
  const { shuffles } = collect([
    "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
    CI("Player-1-A", 0, 257, 2400),
    CI("Player-2-B", 1, 71, 2380),
    DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    DIE("Player-2-B", "Bob-Y", 1), // feign death, decides nothing
    DIE("Player-2-B", "Bob-Y", 0), // real death, team1 loses → team0 wins
    "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
    CI("Player-1-A", 1, 257, 2400), // teamId reassigned!
    CI("Player-2-B", 0, 71, 2380),
    "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
    CI("Player-1-A", 0, 257, 2400),
    "ARENA_MATCH_END,0,155,1729,1730",
  ]);
  const s: GladShuffle = buildShuffle(shuffles[0]!);

  it("3 rounds with per-round teamIds", () => {
    expect(s.rounds).toHaveLength(3);
    expect(s.rounds[0]!.units["Player-1-A"]!.info?.teamId).toBe(0);
    expect(s.rounds[1]!.units["Player-1-A"]!.info?.teamId).toBe(1);
  });
  it("round outcome from first real death: round0 team0 wins (owner Win)", () => {
    expect(s.rounds[0]!.winningTeamId).toBe(0);
    expect(s.rounds[0]!.result).toBe("Win");
  });
  it("round without deaths → Unknown", () => {
    expect(s.rounds[1]!.result).toBe("Unknown");
    expect(s.rounds[1]!.winningTeamId).toBeNull();
  });
  it("every round carries the shuffle's closing lobby ratings", () => {
    expect(s.rounds.map((r) => r.teamMmr)).toEqual([
      { team0: 1729, team1: 1730 },
      { team0: 1729, team1: 1730 },
      { team0: 1729, team1: 1730 },
    ]);
  });
  it("sequence numbers and shuffle envelope", () => {
    expect(s.rounds.map((r) => r.sequenceNumber)).toEqual([0, 1, 2]);
    expect(s.kind).toBe("shuffle");
    expect(s.startTime).toBeLessThan(s.endTime);
  });
});

describe("sidesFromTeams — a player's side is its COMBATANT_INFO team (fact5 F18)", () => {
  it("overrides the flag vote for a player with a team; leaves a unit with none", () => {
    const units = new Map<string, { info?: { teamId: number }; reaction: string }>([
      ["owner", { info: { teamId: 0 }, reaction: "Friendly" }],
      // the flag vote read him Friendly; his team is the other one
      ["mage", { info: { teamId: 1 }, reaction: "Friendly" }],
      ["mate", { info: { teamId: 0 }, reaction: "Hostile" }],
      ["pet", { reaction: "Hostile" }],
    ]);
    sidesFromTeams(units, 0);
    expect([...units].map(([k, u]) => `${k}:${u.reaction}`)).toEqual([
      "owner:Friendly",
      "mage:Hostile",
      "mate:Friendly",
      "pet:Hostile",
    ]);
    // no owner team → nothing to read against
    const other = new Map([["x", { info: { teamId: 1 }, reaction: "Friendly" }]]);
    sidesFromTeams(other, null);
    expect(other.get("x")!.reaction).toBe("Friendly");
  });
});

describe("shuffleResult — a lobby's whole-match result (T619, ruling R172)", () => {
  const six = (w: number, l: number, u = 0): MatchResult[] => [
    ...Array<MatchResult>(w).fill("Win"),
    ...Array<MatchResult>(l).fill("Lose"),
    ...Array<MatchResult>(u).fill("Unknown"),
  ];
  it("no winner on the closing row: the recorder's rounds decide (3-3 Draw, 4-2 Win, 2-4 Lose)", () => {
    expect(shuffleResult(-1, 0, six(3, 3))).toBe("Draw");
    expect(shuffleResult(-1, 1, six(4, 2))).toBe("Win");
    expect(shuffleResult(-1, 0, six(2, 4))).toBe("Lose");
  });
  it("no winner and undecided rounds → Unknown", () => {
    expect(shuffleResult(-1, 0, six(2, 2, 2))).toBe("Unknown");
    expect(shuffleResult(-1, 0, [])).toBe("Unknown");
  });
  it("a fully decided 3-3 is a Draw whatever the closing row says", () => {
    expect(shuffleResult(0, 0, six(3, 3))).toBe("Draw");
    expect(shuffleResult(1, 0, six(3, 3))).toBe("Draw");
  });
  it("a closing row with a winner keeps the team comparison (as every decided lobby on the r2100 set)", () => {
    expect(shuffleResult(1, 1, six(4, 2))).toBe("Win");
    expect(shuffleResult(0, 1, six(2, 4))).toBe("Lose");
    expect(shuffleResult(0, 0, six(1, 0, 2))).toBe("Win");
    expect(shuffleResult(null, 0, six(4, 2))).toBe("Unknown");
  });
  it("only a full 3-3 is a Draw: an even tally cut short is not (review T619-1)", () => {
    // 1-1 at EOF: no closing row
    expect(shuffleResult(null, 0, six(1, 1))).toBe("Unknown");
    // 1-1 with a closing row naming the recorder's team / the other team
    expect(shuffleResult(0, 0, six(1, 1))).toBe("Win");
    expect(shuffleResult(1, 0, six(1, 1))).toBe("Lose");
    // 2-2 with no winner, or winner 255
    expect(shuffleResult(-1, 0, six(2, 2))).toBe("Unknown");
    expect(shuffleResult(255, 0, six(1, 1))).toBe("Unknown");
  });
});

describe("buildShuffle — a lobby that stops after two rounds is no Draw (review T619-1)", () => {
  // the recorder wins round 1, loses round 2, round 3 starts and the log ends
  const round = (ownerWins: boolean) => [
    "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
    CI("Player-1-A", 0, 257, 2400),
    CI("Player-2-B", 1, 71, 2380),
    ownerWins ? DIE("Player-2-B", "Bob-Y", 0) : DIE("Player-1-A", "Alice-X", 0),
  ];
  const lines = [
    ...round(true),
    ...round(false),
    "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
    CI("Player-1-A", 0, 257, 2400),
  ];
  it("EOF after 1-1: Unknown (it was Draw)", () => {
    const { shuffles } = collect(lines);
    expect(shuffles).toHaveLength(1);
    expect(buildShuffle(shuffles[0]!).result).toBe("Unknown");
  });
});

describe("buildShuffle — a 3-3 lobby with no winner is a Draw (T619)", () => {
  // six rounds, the recorder (Player-1-A) wins rounds 1, 3, 5 and loses 2, 4, 6
  const round = (ownerWins: boolean) => [
    "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
    CI("Player-1-A", 0, 257, 2400),
    CI("Player-2-B", 1, 71, 2380),
    ownerWins ? DIE("Player-2-B", "Bob-Y", 0) : DIE("Player-1-A", "Alice-X", 0),
  ];
  const lines = [0, 1, 2, 3, 4, 5].flatMap((i) => round(i % 2 === 0));
  const { shuffles } = collect([...lines, "ARENA_MATCH_END,-1,300,1729,1730"]);
  const s = buildShuffle(shuffles[0]!);
  it("rounds 3-3, lobby Draw (it was Lose)", () => {
    expect(s.rounds.map((r) => r.result)).toEqual([
      "Win",
      "Lose",
      "Win",
      "Lose",
      "Win",
      "Lose",
    ]);
    expect(s.result).toBe("Draw");
  });
});
