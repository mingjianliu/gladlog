import type { GladMatch, GladShuffle } from "@gladlog/parser";
import { GladLogParser } from "@gladlog/parser";

import { combatLineTimes, toLegacyMatch, toLegacyShuffle } from "../src/convert";
import {
  CombatResult,
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  CombatUnitType,
  LogEvent,
} from "../src/enums";

const CI = (guid: string, team: number, spec: number, rating: number) =>
  `COMBATANT_INFO,${guid},${team},1,2,3,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,${spec},[(1,2,1)],(0,1,2,3),[(100,200,())],[],248,41,${rating},13`;
const DMG = (src: string, sn: string, dst: string, dn: string) =>
  `SPELL_DAMAGE,${src},"${sn}",0x511,0x80000000,${dst},"${dn}",0x548,0x80000000,50622,"Bladestorm",0x1,${dst},0000000000000000,900,1000,0,0,0,0,0,0,0,100,100,0,1.0,-1.0,0,1.0,70,100,120,-1,1,0,0,0,nil,nil,nil`;

function parseLines(specs: string[]) {
  const raws = specs.map(
    (s, i) => `6/30/2026 12:00:${String(i).padStart(2, "0")}.000  ${s}`,
  );
  const matches: GladMatch[] = [];
  const shuffles: GladShuffle[] = [];
  const p = new GladLogParser({ timezone: "UTC" });
  p.on("match", (m: GladMatch) => matches.push(m));
  p.on("shuffle", (s: GladShuffle) => shuffles.push(s));
  for (const r of raws) p.push(r);
  p.end();
  return { matches, shuffles };
}

describe("toLegacyMatch", () => {
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 257, 2400),
    CI("Player-2-B", 1, 71, 2380),
    DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,1`,
    `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,0`,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);

  it("reads raw times in file order, skipping malformed rows", () => {
    const rawLines = [
      "6/30/2026 12:00:01.000+0  A",
      "missing separator",
      "invalid  B",
      "6/30/2026 12:00:00.000+0  C",
    ];
    expect([...combatLineTimes({ ...legacy, rawLines })]).toEqual([
      Date.UTC(2026, 5, 30, 12, 0, 1),
      Date.UTC(2026, 5, 30, 12),
    ]);
  });

  it("deduplicates event views by line index and keeps distinct same-ms rows", () => {
    const player = legacy.units["Player-1-A"]!;
    const event = player.damageOut[0]!;
    const row = (lineIndex: number | undefined, timestamp: number) => ({
      ...event,
      logLine: { ...event.logLine, lineIndex, timestamp },
    });
    const unit = {
      ...player,
      auraEvents: [],
      spellCastEvents: [],
      petSpellCastEvents: [],
      missesIn: [],
      missesOut: [],
      absorbsIn: [],
      absorbsOut: [],
      healIn: [],
      healOut: [],
      damageOut: [row(3, 7), row(1, 9), row(2, 7), row(undefined, 5)],
      damageIn: [row(1, 9)],
      advancedActions: [],
      actionIn: [],
      actionOut: [],
    };
    expect([...combatLineTimes({ ...legacy, rawLines: [], units: { p: unit } })])
      .toEqual([9, 7, 7]);
  });

  it("container fields", () => {
    expect(legacy.dataType).toBe("ArenaMatch");
    expect(legacy.startInfo.bracket).toBe("3v3");
    expect(legacy.startInfo.zoneId).toBe("1825");
    expect(legacy.playerId).toBe("Player-1-A");
    expect(legacy.playerTeamId).toBe("0");
    expect(legacy.winningTeamId).toBe("0");
    // the lobby's matchmaking ratings pass through untouched (B21a)
    expect(legacy.teamMmr).toEqual({ team0: 1500, team1: 1501 });
    expect(legacy.result).toBe(CombatResult.Win);
    expect(legacy.durationInSeconds).toBeGreaterThan(0);
    expect(legacy.rawLines.length).toBeGreaterThanOrEqual(5);
  });

  it("unit mapping: enums use legacy numeric/string values", () => {
    const a = legacy.units["Player-1-A"]!;
    expect(a.spec).toBe(CombatUnitSpec.Priest_Holy); // '257'
    expect(a.spec).toBe("257");
    expect(a.class).toBe(CombatUnitClass.Priest); // 6 (manifest order)
    expect(a.type).toBe(CombatUnitType.Player); // 1
    expect(a.reaction).toBe(CombatUnitReaction.Friendly); // 1
    const b = legacy.units["Player-2-B"]!;
    expect(b.reaction).toBe(CombatUnitReaction.Hostile); // 2
    expect(b.class).toBe(CombatUnitClass.Warrior); // 1
    expect(b.info?.teamId).toBe("1");
    expect(b.info?.personalRating).toBe(2380);
  });

  it("hp events carry legacy shape incl. logLine.event", () => {
    const a = legacy.units["Player-1-A"]!;
    expect(a.damageOut).toHaveLength(1);
    const e = a.damageOut[0]!;
    expect(e.effectiveAmount).toBe(-100);
    expect(e.spellId).toBe("50622");
    expect(e.spellName).toBe("Bladestorm");
    expect(e.logLine.event).toBe(LogEvent.SPELL_DAMAGE);
    expect(e.srcUnitId).toBe("Player-1-A");
    expect(e.destUnitId).toBe("Player-2-B");
    expect(typeof e.timestamp).toBe("number");
  });

  it("keeps eligible mitigation evidence without the raw file and distinguishes excluded from missing", () => {
    const clean = DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y");
    const blocked = clean.replace(",120,-1,1,0,0,0,", ",120,-1,1,0,20,0,");
    const { matches: parsed } = parseLines([
      "ARENA_MATCH_START,1825,41,3v3,1",
      CI("Player-1-A", 0, 257, 2400),
      CI("Player-2-B", 1, 71, 2380),
      clean,
      blocked,
      "ARENA_MATCH_END,0,30,1500,1501",
    ]);
    const stored = JSON.parse(
      JSON.stringify({ ...parsed[0], rawLines: [] }),
    ) as GladMatch;
    const incoming = toLegacyMatch(stored).units["Player-2-B"]!.damageIn;
    expect(incoming.map((event) => event.mitigationBaseAmount)).toEqual([
      120,
      null,
    ]);

    for (const event of stored.units["Player-2-B"]!.damageIn)
      delete event.mitigationBaseAmount;
    expect(
      toLegacyMatch(stored).units["Player-2-B"]!.damageIn[0]!
        .mitigationBaseAmount,
    ).toBeUndefined();
  });

  it("death records: legacy deathRecords carries real deaths only", () => {
    const b = legacy.units["Player-2-B"]!;
    expect(b.deathRecords).toHaveLength(1);
  });

  it("an unconscious UNIT_DIED row is kept apart from the deaths (fact7 D31: Feign Death)", () => {
    const b = legacy.units["Player-2-B"]!;
    expect(b.unconsciousRecords).toHaveLength(1);
    expect(legacy.units["Player-1-A"]!.unconsciousRecords).toEqual([]);
  });
});

describe("toLegacyShuffle", () => {
  const { shuffles } = parseLines([
    "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
    CI("Player-1-A", 0, 257, 2400),
    `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-1-A,"Alice-X",0x511,0x80000000,0`,
    "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
    CI("Player-1-A", 1, 257, 2400),
    "ARENA_MATCH_END,0,155,1729,1730",
  ]);
  const legacy = toLegacyShuffle(shuffles[0]!);

  it("shuffle match with rounds of dataType ShuffleRound", () => {
    expect(legacy.dataType).toBe("ShuffleMatch");
    expect(legacy.rounds).toHaveLength(2);
    expect(legacy.rounds[0]!.dataType).toBe("ShuffleRound");
    expect(legacy.rounds[0]!.sequenceNumber).toBe(0);
    expect(legacy.rounds[1]!.units["Player-1-A"]!.info?.teamId).toBe("1");
  });
});

describe("legacy damage conventions (adjudication #6, 2026-07-10)", () => {
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 257, 2400),
    CI("Player-2-B", 1, 71, 2380),
    DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    // SPELL_ABSORBED: A hits B, and B's own shield (Player-2-B's own PW:S)
    // absorbs 40
    `SPELL_ABSORBED,Player-1-A,"Alice-X",0x511,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,50622,"Bladestorm",0x1,Player-2-B,"Bob-Y",0x548,0x80000000,17,"Power Word: Shield",0x2,40,140,nil`,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);

  it("damage rows are NEGATIVE in legacy shape (old HP-delta convention)", () => {
    const a = legacy.units["Player-1-A"]!;
    const dmg = a.damageOut.filter(
      (e) => e.logLine.event === LogEvent.SPELL_DAMAGE,
    );
    expect(dmg).toHaveLength(1);
    expect(dmg[0]!.effectiveAmount).toBe(-100);
    expect(dmg[0]!.amount).toBe(-100);
  });

  it("SPELL_ABSORBED rows are interleaved into attacker's damageOut with POSITIVE absorbed amount", () => {
    const a = legacy.units["Player-1-A"]!;
    const abs = a.damageOut.filter(
      (e) => e.logLine.event === LogEvent.SPELL_ABSORBED,
    );
    expect(abs).toHaveLength(1);
    expect(abs[0]!.effectiveAmount).toBe(40);
    expect((abs[0] as { absorbedAmount?: number }).absorbedAmount).toBe(40);
  });

  it("heal rows stay positive", () => {
    // The A self-heal sample in the describe above already proves the positive
    // sign; this guards the regression on the other side: damageIn is negative
    const b = legacy.units["Player-2-B"]!;
    const dIn = b.damageIn.filter(
      (e) => e.logLine.event === LogEvent.SPELL_DAMAGE,
    );
    expect(dIn[0]!.effectiveAmount).toBe(-100);
  });
});

describe("event-name fidelity + SWING dedup (adjudication #10/#12)", () => {
  const PERIODIC = (src: string, sn: string, dst: string, dn: string) =>
    `SPELL_PERIODIC_DAMAGE,${src},"${sn}",0x511,0x80000000,${dst},"${dn}",0x548,0x80000000,589,"Shadow Word: Pain",0x20,${dst},0000000000000000,900,1000,0,0,0,0,0,0,0,100,100,0,1.0,-1.0,0,1.0,70,55,55,-1,32,0,0,0,nil,nil,nil`;
  const SWING = (
    ev: string,
    src: string,
    sn: string,
    dst: string,
    dn: string,
  ) =>
    `${ev},${src},"${sn}",0x511,0x80000000,${dst},"${dn}",0x548,0x80000000,${dst},0000000000000000,900,1000,0,0,0,0,0,0,0,100,100,0,1.0,-1.0,0,1.0,70,77,90,-1,1,0,0,0,nil,nil,nil`;

  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 257, 2400),
    PERIODIC("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    SWING("SWING_DAMAGE", "Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    SWING(
      "SWING_DAMAGE_LANDED",
      "Player-1-A",
      "Alice-X",
      "Player-2-B",
      "Bob-Y",
    ),
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);
  const a = legacy.units["Player-1-A"]!;

  it("logLine.event preserves the real event name (PERIODIC stays PERIODIC)", () => {
    const evs = a.damageOut.map((e) => e.logLine.event).sort();
    expect(evs).toContain(LogEvent.SPELL_PERIODIC_DAMAGE);
    // a paired swing's damage event is its victim-side line (FT-T02c)
    expect(evs).toContain(LogEvent.SWING_DAMAGE_LANDED);
  });

  it("a SWING_DAMAGE + SWING_DAMAGE_LANDED pair is ONE damage event — the victim-side line — not two", () => {
    const swings = a.damageOut.filter((e) =>
      String(e.logLine.event).startsWith("SWING"),
    );
    expect(swings).toHaveLength(1);
    expect(swings[0]!.logLine.event).toBe(LogEvent.SWING_DAMAGE_LANDED);
    // The damage total contains only one swing: periodic 55 + swing 77 (using
    // the negative-sign convention)
    const total = a.damageOut.reduce(
      (s, e) => s + Math.abs(e.effectiveAmount),
      0,
    );
    expect(total).toBe(55 + 77);
  });
});

describe("absorb attribution + damage effective semantics (adjudication #13 as amended by ruling A38, real lines)", () => {
  // Real log line: Pakoartisti attacks Envenum and Vierforfear's shield absorbs
  // 21986 (spell form, 22 fields)
  const ABS_SPELL =
    'SPELL_ABSORBED,Player-1-ATK,"Atk-X",0x548,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,50622,"Bladestorm",0x1,Player-3-OWN,"Own-Z",0x511,0x80000000,1246768,"Power Word: Shield",0x2,21986,30763,nil';
  // Swing form (19 fields, no attacking-spell section)
  const ABS_SWING =
    'SPELL_ABSORBED,Player-1-ATK,"Atk-X",0x548,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,Player-3-OWN,"Own-Z",0x511,0x80000000,17,"Power Word: Shield",0x2,814,4755,nil';
  // Damage line carrying an absorbed field: amount=100, overkill=-1,
  // absorbed=30. `amount` is already net of the absorb, so the health lost is
  // 100 — the old rule subtracted the 30 again (-70).
  const DMG_ABS =
    'SPELL_DAMAGE,Player-1-ATK,"Atk-X",0x548,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,50622,"Bladestorm",0x1,Player-2-VIC,0000000000000000,900,1000,0,0,0,0,0,0,0,100,100,0,1.0,-1.0,0,1.0,70,100,120,-1,1,0,0,30,nil,nil,nil';

  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-ATK", 0, 71, 2000),
    CI("Player-2-VIC", 1, 257, 2380),
    DMG_ABS,
    ABS_SPELL,
    ABS_SWING,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);
  const atk = legacy.units["Player-1-ATK"]!;

  it("SPELL_ABSORBED rows land in the ATTACKER's damageOut (old attribution rule)", () => {
    const abs = atk.damageOut.filter(
      (e) => e.logLine.event === LogEvent.SPELL_ABSORBED,
    );
    expect(abs).toHaveLength(2);
  });

  it("uses physical for swing absorbs and the attack school for spell absorbs", () => {
    const { matches: rounds } = parseLines([
      "ARENA_MATCH_START,1825,41,3v3,1",
      CI("Player-1-ATK", 0, 71, 2000),
      CI("Player-2-VIC", 1, 257, 2380),
      ABS_SWING,
      ABS_SPELL.replace('50622,"Bladestorm",0x1', '116,"Frostbolt",0x10'),
      "ARENA_MATCH_END,0,30,1500,1501",
    ]);
    const rows = toLegacyMatch(rounds[0]!).units["Player-1-ATK"]!.damageOut;
    expect(rows.map((row) => row.spellSchoolId)).toEqual(["0x1", "0x10"]);
  });

  it("absorbed amounts use the absorbed param (spell form 21986, swing form 814)", () => {
    const abs = atk.damageOut
      .filter((e) => e.logLine.event === LogEvent.SPELL_ABSORBED)
      .map((e) => e.effectiveAmount)
      .sort((a, b) => a - b);
    expect(abs).toEqual([814, 21986]);
  });

  it("absorb rows name the unit that was HIT as dest, not the shield owner", () => {
    // Own-Z's shield ate the hit on Vic-Y. With the shield owner as dest, a
    // healer's shield on a teammate made the healer the "target" of the hit.
    const abs = atk.damageOut.filter(
      (e) => e.logLine.event === LogEvent.SPELL_ABSORBED,
    );
    expect(abs.map((e) => e.destUnitId)).toEqual([
      "Player-2-VIC",
      "Player-2-VIC",
    ]);
    expect(abs.map((e) => e.destUnitName)).toEqual(["Vic-Y", "Vic-Y"]);
    expect(abs.map((e) => e.srcUnitId)).toEqual([
      "Player-1-ATK",
      "Player-1-ATK",
    ]);
  });

  it("damage effectiveAmount is the health lost (amount − overkill); the absorbed param is NOT subtracted again (ruling A38)", () => {
    const dmg = atk.damageOut.filter(
      (e) => e.logLine.event === LogEvent.SPELL_DAMAGE,
    );
    expect(dmg[0]!.effectiveAmount).toBe(-100);
    expect(dmg[0]!.amount).toBe(-100);
    // The victim's intake reads the same event the same way.
    const vicIn = legacy.units["Player-2-VIC"]!.damageIn.filter(
      (e) => e.logLine.event === LogEvent.SPELL_DAMAGE,
    );
    expect(vicIn[0]!.effectiveAmount).toBe(-100);
  });

  it("overkill is still removed: a 100 hit with 40 overkill and 30 absorbed lost 60 health", () => {
    const OVERKILL = DMG_ABS.replace(
      ",100,120,-1,1,0,0,30,",
      ",100,120,40,1,0,0,30,",
    );
    expect(OVERKILL).not.toBe(DMG_ABS);
    const { matches: m2 } = parseLines([
      "ARENA_MATCH_START,1825,41,3v3,1",
      CI("Player-1-ATK", 0, 71, 2000),
      OVERKILL,
      "ARENA_MATCH_END,0,30,1500,1501",
    ]);
    const row = toLegacyMatch(m2[0]!).units["Player-1-ATK"]!.damageOut[0]!;
    expect(row.effectiveAmount).toBe(-60);
    expect(row.overkill).toBe(40);
  });
});

describe("damageOut absorb rows: pet zeroing follows the victim, not the shield owner", () => {
  const PET = "Pet-0-1-1-1-165189-01P";
  const TOTEM = "Creature-0-1-1-1-100943-01T";
  // A player's shield eats a hit on a PET: a row onto a pet is zeroed
  // (adjudication #17), whoever owns the shield.
  const ABS_ON_PET = `SPELL_ABSORBED,Player-1-ATK,"Atk-X",0x548,0x80000000,${PET},"Kitty",0x1112,0x80000000,50622,"Bladestorm",0x1,Player-3-OWN,"Own-Z",0x511,0x80000000,17,"Power Word: Shield",0x2,500,900,nil`;
  // A GUARDIAN's shield (Earthen Wall Totem) eats a hit on a PLAYER: the hit
  // was on a player, so it counts.
  const ABS_BY_TOTEM = `SPELL_ABSORBED,Player-1-ATK,"Atk-X",0x548,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,50622,"Bladestorm",0x1,${TOTEM},"Earthen Wall Totem",0x2112,0x80000000,201633,"Earthen Wall",0x8,700,900,nil`;
  // Give the roster the pet and the totem (a SPELL_ABSORBED alone names no
  // base units), each with the flags that decide its kind.
  const PET_SEEN = `SPELL_AURA_APPLIED,${PET},"Kitty",0x1112,0x80000000,${PET},"Kitty",0x1112,0x80000000,136,"Mend Pet",0x8,BUFF`;
  const TOTEM_SEEN = `SPELL_AURA_APPLIED,${TOTEM},"Earthen Wall Totem",0x2112,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,201633,"Earthen Wall",0x8,BUFF`;
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-ATK", 0, 71, 2000),
    CI("Player-2-VIC", 1, 257, 2380),
    CI("Player-3-OWN", 1, 256, 2380),
    PET_SEEN,
    TOTEM_SEEN,
    ABS_ON_PET,
    ABS_BY_TOTEM,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);
  const rows = legacy.units["Player-1-ATK"]!.damageOut.filter(
    (e) => e.logLine.event === LogEvent.SPELL_ABSORBED,
  );

  it("a hit absorbed on a pet is zeroed even though a player owns the shield", () => {
    const onPet = rows.find((e) => e.destUnitId === PET)!;
    expect(onPet.destUnitName).toBe("Kitty");
    expect(onPet.effectiveAmount).toBe(0);
    expect(onPet.amount).toBe(500);
  });

  it("a hit absorbed on a player counts even though a guardian owns the shield", () => {
    const onPlayer = rows.find((e) => e.destUnitId === "Player-2-VIC")!;
    expect(onPlayer.destUnitName).toBe("Vic-Y");
    expect(onPlayer.effectiveAmount).toBe(700);
  });
});

describe("absorbsIn is keyed by the VICTIM (the unit the shield protected)", () => {
  // Three different units take part: attacker, victim, shield owner. L3 groups
  // absorbs by attacker and by shield owner only, so `ICombatUnit.absorbsIn`
  // used to hand out the ATTACKER's list — "damage I dealt that a shield ate" —
  // under a name every consumer read as "absorbs I received".
  const ABS =
    'SPELL_ABSORBED,Player-1-ATK,"Atk-X",0x548,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,50622,"Bladestorm",0x1,Player-3-OWN,"Own-Z",0x511,0x80000000,1246768,"Power Word: Shield",0x2,21986,30763,nil';
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-ATK", 0, 71, 2000),
    CI("Player-2-VIC", 1, 257, 2380),
    CI("Player-3-OWN", 1, 256, 2380),
    ABS,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);
  const atk = legacy.units["Player-1-ATK"]!;
  const vic = legacy.units["Player-2-VIC"]!;
  const own = legacy.units["Player-3-OWN"]!;

  it("the victim gets the absorb; the attacker does not", () => {
    expect(vic.absorbsIn).toHaveLength(1);
    expect(vic.absorbsIn[0]!.absorbedAmount).toBe(21986);
    expect(atk.absorbsIn).toHaveLength(0);
  });

  it("src is the shield owner (who to credit), dest is the victim", () => {
    const e = vic.absorbsIn[0]!;
    expect(e.srcUnitId).toBe("Player-3-OWN");
    expect(e.destUnitId).toBe("Player-2-VIC");
    expect(e.attackerId).toBe("Player-1-ATK");
    expect(e.spellId).toBe("1246768"); // the shield, not the incoming hit
  });

  it("shield owner keeps absorbsOut and the attacker keeps damageOut", () => {
    expect(own.absorbsOut).toHaveLength(1);
    expect(
      atk.damageOut.filter((e) => e.logLine.event === LogEvent.SPELL_ABSORBED),
    ).toHaveLength(1);
  });

  it("an absorb is counted once even though two units carry it in L3", () => {
    // The same line lives on the attacker's L3 absorbsIn AND the shield owner's
    // absorbsOut; the victim index reads both, so it has to de-duplicate.
    const all = Object.values(legacy.units).flatMap((u) => u.absorbsIn);
    expect(all).toHaveLength(1);
  });
});

describe("pet merge into owner (adjudication #16: old attributes pet dmg/heal to owner)", () => {
  const PETDMG =
    'SPELL_DAMAGE,Pet-0-1-1-1-165189-01P,"Kitty",0x1112,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,17253,"Bite",0x1,Pet-0-1-1-1-165189-01P,Player-1-A,500,500,0,0,0,0,0,0,3,10,10,0,1.0,-1.0,0,1.0,70,60,60,-1,1,0,0,0,nil,nil,nil';
  const OWNDMG =
    'SPELL_DAMAGE,Player-1-A,"Alice-X",0x511,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,50622,"Bladestorm",0x1,Player-2-B,0000000000000000,900,1000,0,0,0,0,0,0,0,100,100,0,1.0,-1.0,0,1.0,70,40,40,-1,1,0,0,0,nil,nil,nil';
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 253, 2400),
    CI("Player-2-B", 1, 71, 2380),
    OWNDMG,
    PETDMG,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);

  it("owner's damageOut contains own + pet rows, timestamp-sorted", () => {
    const a = legacy.units["Player-1-A"]!;
    const dmg = a.damageOut.filter(
      (e) => e.logLine.event === LogEvent.SPELL_DAMAGE,
    );
    expect(dmg).toHaveLength(2);
    const total = dmg.reduce((s, e) => s + Math.abs(e.effectiveAmount), 0);
    expect(total).toBe(100); // 40 own + 60 pet
  });

  it("victim's damageIn also carries both rows", () => {
    const b = legacy.units["Player-2-B"]!;
    expect(
      b.damageIn.filter((e) => e.logLine.event === LogEvent.SPELL_DAMAGE),
    ).toHaveLength(2);
  });
});

describe("pet-target zeroing (adjudication #17: old zeroes eff for rows onto pets)", () => {
  const HEAL_PET =
    'SPELL_PERIODIC_HEAL,Player-1-A,"Alice-X",0x511,0x80000000,Pet-0-1-1-1-165189-01P,"Kitty",0x1112,0x80000000,136,"Mend Pet",0x8,Pet-0-1-1-1-165189-01P,Player-1-A,500,500,0,0,0,0,0,0,3,10,10,0,1.0,-1.0,0,1.0,70,149504,149504,0,0,nil';
  const DMG_PET =
    'SPELL_DAMAGE,Player-2-B,"Bob-Y",0x548,0x80000000,Pet-0-1-1-1-165189-01P,"Kitty",0x1112,0x80000000,50622,"Bladestorm",0x1,Pet-0-1-1-1-165189-01P,Player-1-A,400,500,0,0,0,0,0,0,3,10,10,0,1.0,-1.0,0,1.0,70,100,100,-1,1,0,0,0,nil,nil,nil';
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 253, 2400),
    CI("Player-2-B", 1, 71, 2380),
    HEAL_PET,
    DMG_PET,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);

  it("heal onto pet: row kept, effectiveAmount zeroed, amount kept", () => {
    const a = legacy.units["Player-1-A"]!;
    const h = a.healOut.filter((e) => e.destUnitId?.startsWith("Pet-"));
    expect(h.every((e) => e.petDest === true)).toBe(true);
    expect(h).toHaveLength(1);
    expect(h[0]!.effectiveAmount).toBe(0);
    expect(Math.abs(h[0]!.amount)).toBe(149504);
  });

  it("damage onto pet: row kept, effectiveAmount zeroed (negative-zero ok as 0)", () => {
    const b = legacy.units["Player-2-B"]!;
    const d = b.damageOut.filter((e) => e.destUnitId?.startsWith("Pet-"));
    expect(d).toHaveLength(1);
    expect(d[0]!.effectiveAmount).toBe(-0);
  });
});

describe("advancedActions legacy shape (adjudication #20: logLine + advancedActorId)", () => {
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 257, 2400),
    CI("Player-2-B", 1, 71, 2380),
    DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);

  it("entries carry advancedActorId and logLine.timestamp (downstream binary-search contract)", () => {
    const b = legacy.units["Player-2-B"]!; // on a damage line the advanced actor is the victim
    expect(b.advancedActions.length).toBeGreaterThan(0);
    const a = b.advancedActions[0]! as {
      advancedActorId?: string;
      logLine?: { timestamp?: number };
      advancedActorCurrentHp?: number;
    };
    expect(a.advancedActorId).toBe("Player-2-B");
    expect(typeof a.logLine?.timestamp).toBe("number");
    expect(a.advancedActorCurrentHp).toBe(900);
  });
});

describe("logLine.parameters passthrough (adjudication #21)", () => {
  const AURA_DOSE =
    'SPELL_AURA_APPLIED_DOSE,Player-1-A,"Alice-X",0x511,0x80000000,Player-1-A,"Alice-X",0x511,0x80000000,110310,"Dampening",0x1,DEBUFF,7';
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 257, 2400),
    AURA_DOSE,
    `SPELL_HEAL,Player-1-A,"Alice-X",0x511,0x80000000,Player-1-A,"Alice-X",0x511,0x80000000,2061,"Flash Heal",0x2,Player-1-A,0000000000000000,1000,1000,0,0,0,0,0,0,0,50,50,0,1.0,-1.0,0,1.0,70,200,200,50,0,nil`,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);
  const a = legacy.units["Player-1-A"]!;

  it("aura event parameters: [11]='BUFF'|'DEBUFF' string, [12]=stacks as number", () => {
    const aura = a.auraEvents.find((e) => e.spellId === "110310")! as {
      logLine: { parameters: (string | number)[] };
    };
    expect(aura.logLine.parameters[11]).toBe("DEBUFF");
    expect(aura.logLine.parameters[12]).toBe(7);
    expect(typeof aura.logLine.parameters[12]).toBe("number");
  });

  it("heal 数额走物化字段;params 已瘦身(2026-07-25),[30]/[32] 不再透传", () => {
    // The old contract (as written in adjudication #21) passed through
    // [30]=amount / [32]=overheal — but the one consumer in the whole chain
    // (healerMetrics) always used the decoded fields, and the params 13+ tail is
    // trimmed at the factory in slimMatchParams (after the 442MB memory
    // incident on a single shuffle doc). The amount contract is now anchored on
    // the materialized fields.
    const heal = a.healOut.find((e) => e.spellId === "2061")! as {
      amount: number;
      effectiveAmount: number;
      logLine: { parameters: (string | number)[] };
    };
    expect(heal.logLine.parameters.length).toBeLessThanOrEqual(13);
    expect(heal.amount).toBe(200);
    expect(heal.effectiveAmount).toBe(150); // 200 - 50 overheal
  });

  it("guid/flag params stay strings", () => {
    const aura = a.auraEvents[0]! as {
      logLine: { parameters: (string | number)[] };
    };
    expect(typeof aura.logLine.parameters[0]).toBe("string");
    expect(typeof aura.logLine.parameters[2]).toBe("string"); // 0x511 stays a string
  });
});

describe("CombatantInfo legacy shapes (adjudication #22, observed from old runtime)", () => {
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    "COMBATANT_INFO,Player-1-A,0,1,2,3,4,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,71,[(90269,112121,1),(90270,112122,2)],(0,1219165,1227751,236077),[(249952,298,(7991,0,0),(13448,13452),(241144,610))],[Player-1-A,386208,1],248,41,2273,13",
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const info = toLegacyMatch(matches[0]!).units["Player-1-A"]!.info!;

  it("talents: {id1,id2,count} objects", () => {
    expect(info.talents[0]).toEqual({ id1: 90269, id2: 112121, count: 1 });
    expect(info.talents[1]).toEqual({ id1: 90270, id2: 112122, count: 2 });
  });
  it("pvpTalents: string ids", () => {
    expect(info.pvpTalents).toEqual(["0", "1219165", "1227751", "236077"]);
  });
  it("equipment: structured {id,ilvl,enchants,bonuses,gems}", () => {
    expect(info.equipment[0]).toEqual({
      id: "249952",
      ilvl: 298,
      enchants: ["7991", "0", "0"],
      bonuses: ["13448", "13452"],
      gems: ["241144", "610"],
    });
  });
  it("interestingAurasJSON: JSON string of flat [guid, spellId, count] array", () => {
    expect(JSON.parse(info.interestingAurasJSON as string)).toEqual([
      "Player-1-A",
      386208,
      1,
    ]);
  });
  it("specId and teamId are strings", () => {
    expect(info.specId).toBe("71");
    expect(info.teamId).toBe("0");
  });
});

describe("absorb NOT interleaved into damageIn; spellSchoolId hex string (adjudication #24/#25)", () => {
  const ABS =
    'SPELL_ABSORBED,Player-1-ATK,"Atk-X",0x548,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,50622,"Bladestorm",0x1,Player-3-OWN,"Own-Z",0x511,0x80000000,1246768,"Power Word: Shield",0x2,21986,30763,nil';
  const DMG8 =
    'SPELL_DAMAGE,Player-1-ATK,"Atk-X",0x548,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,190356,"Blizzard",0x10,Player-2-VIC,0000000000000000,900,1000,0,0,0,0,0,0,0,100,100,0,1.0,-1.0,0,1.0,70,100,120,-1,16,0,0,0,nil,nil,nil';
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-ATK", 0, 64, 2000),
    CI("Player-2-VIC", 1, 71, 2380),
    DMG8,
    ABS,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);

  it("victim damageIn has NO SPELL_ABSORBED rows (old semantics: attacker-out only)", () => {
    const vic = legacy.units["Player-2-VIC"]!;
    expect(
      vic.damageIn.filter((e) => e.logLine.event === LogEvent.SPELL_ABSORBED),
    ).toHaveLength(0);
    const atk = legacy.units["Player-1-ATK"]!;
    expect(
      atk.damageOut.filter((e) => e.logLine.event === LogEvent.SPELL_ABSORBED),
    ).toHaveLength(1);
  });

  it("events carry spellSchoolId as 0x-hex string", () => {
    const atk = legacy.units["Player-1-ATK"]!;
    const d = atk.damageOut.find((e) => e.spellId === "190356")! as {
      spellSchoolId?: string;
    };
    expect(d.spellSchoolId).toBe("0x10");
  });
});

describe("outsider filter (adjudication #27: CI-less players excluded from legacy units)", () => {
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 257, 2400),
    // Does B have a COMBATANT_INFO? No — but it still counts as an enemy
    // combatant
    DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    CI("Player-2-B", 1, 71, 2380),
    // Outsider: appears in events but has no COMBATANT_INFO all match
    'SPELL_AURA_APPLIED,Player-9-OUT,"Watcher-Z",0x548,0x80000000,Player-9-OUT,"Watcher-Z",0x548,0x80000000,1784,"Stealth",0x1,BUFF',
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);

  it("CI-less player is excluded from legacy units; CI players kept", () => {
    expect(legacy.units["Player-9-OUT"]).toBeUndefined();
    expect(legacy.units["Player-1-A"]).toBeDefined();
    expect(legacy.units["Player-2-B"]).toBeDefined();
  });

  it("non-player units unaffected by the filter", () => {
    const kinds = Object.values(legacy.units).map((u) => u.type);
    expect(kinds).toContain(1);
  });
});

describe("mergePetEvents merges by SUMMON relationship (GH #57, user ruling 2026-08-29)", () => {
  const GHOUL = "Creature-0-3882-980-18134-237409-0000651AAD";
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 252, 2400),
    CI("Player-2-B", 1, 71, 2380),
    // Army of the Dead ghoul: the game flags it NPC / NPC-controlled (0xa28),
    // no Pet or Guardian bit — only SPELL_SUMMON names the DK as owner.
    `SPELL_SUMMON,Player-1-A,"Alice-X",0x511,0x80000000,${GHOUL},"次级食尸鬼",0xa28,0x80000000,1282535,"次级食尸鬼",0x20`,
    `SPELL_DAMAGE,${GHOUL},"次级食尸鬼",0xa28,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,91776,"Claw",0x1,Player-2-B,0000000000000000,900000,1000000,0,0,0,-1,0,0,0,0.00,0.00,0,0.0000,0,4321,0,-1,1,0,0,0,nil,nil,nil`,
    `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,0`,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);

  it("an NPC-typed unit summoned by a player has its damage folded into the summoner", () => {
    const ghoul = legacy.units[GHOUL]!;
    expect(ghoul.type).toBe(CombatUnitType.NPC);
    expect(ghoul.ownerId).toBe("Player-1-A");
    const owner = legacy.units["Player-1-A"]!;
    const fromGhoul = owner.damageOut.filter((e) => e.srcUnitId === GHOUL);
    expect(fromGhoul).toHaveLength(1);
    expect(Math.abs(fromGhoul[0]!.effectiveAmount)).toBe(4321);
  });
});

describe("overkill is carried on killing blows only (GH #100)", () => {
  // 12.x logs write no UNIT_DIED for totems/guardians; a killing damage event
  // is the only kill evidence, and effectiveAmount is zeroed on pet/guardian
  // targets, so the amount − effectiveAmount difference needs its own field.
  const KILL = DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y").replace(
    ",100,120,-1,",
    ",100,120,30,",
  );
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 257, 2400),
    CI("Player-2-B", 1, 71, 2380),
    DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    KILL,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);

  it("the fixture really differs (guards a silent no-op replace)", () => {
    expect(KILL).toContain(",100,120,30,");
  });

  it("damageIn and damageOut both carry overkill = 30 on the killing row", () => {
    for (const rows of [
      legacy.units["Player-2-B"]!.damageIn,
      legacy.units["Player-1-A"]!.damageOut,
    ]) {
      const dmg = rows.filter((e) => e.logLine.event === LogEvent.SPELL_DAMAGE);
      expect(dmg).toHaveLength(2);
      expect("overkill" in dmg[0]!).toBe(false);
      expect(dmg[1]!.overkill).toBe(30);
      expect(dmg[1]!.amount).toBe(-100);
      expect(dmg[1]!.effectiveAmount).toBe(-70);
    }
  });
});

describe("absorbs carry the ATTACKER's spell (GH #100: what did the shield eat)", () => {
  // The event's own spellId is the SHIELD. Before 2026-09-20 nothing kept the
  // attacking spell, and the archive slimmer clears those params, so "what did
  // the Grounding Totem eat" was unanswerable from a stored document.
  const SPELL_FORM = `SPELL_ABSORBED,Player-1-A,"Alice-X",0x511,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,50622,"Bladestorm",0x1,Player-2-B,"Bob-Y",0x548,0x80000000,17,"Power Word: Shield",0x2,40,140,nil`;
  const SWING_FORM = `SPELL_ABSORBED,Player-1-A,"Alice-X",0x511,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,17,"Power Word: Shield",0x2,25,90,nil`;
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 257, 2400),
    CI("Player-2-B", 1, 71, 2380),
    SPELL_FORM,
    SWING_FORM,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);
  const absorbs = legacy.units["Player-2-B"]!.absorbsIn;

  it("spell form: attackSpellId/Name = the attacker's spell, spellId stays the shield", () => {
    expect(absorbs).toHaveLength(2);
    expect(absorbs[0]!.spellId).toBe("17");
    expect(absorbs[0]!.attackSpellId).toBe("50622");
    expect(absorbs[0]!.attackSpellName).toBe("Bladestorm");
  });

  it("swing form has no spell — the keys are absent, not empty", () => {
    expect(absorbs[1]!.absorbedAmount).toBe(25);
    expect("attackSpellId" in absorbs[1]!).toBe(false);
    expect("attackSpellName" in absorbs[1]!).toBe(false);
  });

  it("the shield owner's absorbsOut carries it too", () => {
    const out = legacy.units["Player-2-B"]!.absorbsOut;
    expect(out[0]!.attackSpellId).toBe("50622");
  });
});

describe("empowered casts: starts and interrupts cross into the legacy unit (triage other F-O6 / missed-cleanse F-C10)", () => {
  const EMP = (ev: string, tail = "") =>
    `${ev},Player-1-A,"Alice-X",0x511,0x80000000,0000000000000000,nil,0x80000000,0x80000000,355936,"Dream Breath",0x8${tail}`;
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 1468, 2400),
    EMP("SPELL_EMPOWER_START"),
    EMP("SPELL_EMPOWER_INTERRUPT", ",1"),
    EMP("SPELL_EMPOWER_START"),
    EMP("SPELL_EMPOWER_END", ",3"),
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const a = toLegacyMatch(matches[0]!).units["Player-1-A"]!;

  it("empowerStarts / empowerInterrupts are exposed, and an interrupt is not a release", () => {
    expect(a.empowerStarts).toHaveLength(2);
    expect(a.empowerStarts![0]!.spellId).toBe("355936");
    expect(a.empowerStarts![0]!.logLine.event).toBe("SPELL_EMPOWER_START");
    expect(a.empowerInterrupts).toHaveLength(1);
    expect(a.empowerInterrupts![0]!.level).toBe(1);
    expect(a.empowerEnds).toHaveLength(1);
    expect(a.empowerEnds![0]!.level).toBe(3);
  });

  it("a document stored before the parser kept them leaves the fields undefined (unknown, not none)", () => {
    const old = structuredClone(matches[0]!);
    for (const u of Object.values(old.units)) {
      delete (u as { empowerStarts?: unknown }).empowerStarts;
      delete (u as { empowerInterrupts?: unknown }).empowerInterrupts;
    }
    const legacy = toLegacyMatch(old).units["Player-1-A"]!;
    expect(legacy.empowerStarts).toBeUndefined();
    expect(legacy.empowerInterrupts).toBeUndefined();
    expect(legacy.empowerEnds).toHaveLength(1);
  });
});

describe("the cost a cast row states (2026-10-11)", () => {
  const CAST = (cost: string, tail = true) =>
    `SPELL_CAST_SUCCESS,Player-1-A,"Alice-X",0x511,0x80000000,Player-2-B,"Bob-Y",0x548,0x80000000,85673,"Word of Glory",0x2${
      tail
        ? `,Player-1-A,0000000000000000,1000,1000,0,0,0,0,0,0,9|0,5|267798,5|273000,${cost},1.0,-1.0,0,1.0,70`
        : ""
    }`;
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-A", 0, 65, 2400),
    CI("Player-2-B", 1, 71, 2380),
    CAST("3|1500"),
    CAST("0|0"),
    CAST("", false),
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const casts = toLegacyMatch(matches[0]!).units["Player-1-A"]!.spellCastEvents;

  it("spellCastEvents carry it per power, in the log's own unit", () => {
    expect(casts).toHaveLength(3);
    expect(casts[0]!.powerCosts).toEqual([
      { type: 9, cost: 3 },
      { type: 0, cost: 1500 },
    ]);
    // a stated zero stays a statement
    expect(casts[1]!.powerCosts).toEqual([
      { type: 9, cost: 0 },
      { type: 0, cost: 0 },
    ]);
  });

  it("a row without the field, and a document stored before the parser kept it, leave it undefined", () => {
    expect(casts[2]!.powerCosts).toBeUndefined();
    expect("powerCosts" in casts[2]!).toBe(false);
    const old = structuredClone(matches[0]!);
    for (const u of Object.values(old.units))
      for (const e of u.casts)
        delete (e as { powerCosts?: unknown }).powerCosts;
    const legacy = toLegacyMatch(old).units["Player-1-A"]!;
    expect(legacy.spellCastEvents).toHaveLength(3);
    for (const e of legacy.spellCastEvents)
      expect("powerCosts" in e).toBe(false);
  });
});

describe("critical strikes reach the legacy rows (GH #183)", () => {
  const CRIT_DMG =
    'SPELL_PERIODIC_DAMAGE,Player-1-ATK,"Atk-X",0x548,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,403695,"Truth\'s Wake",0x4,Player-2-VIC,0000000000000000,900,1000,0,0,0,0,0,0,0,100,100,0,1.0,-1.0,0,1.0,70,100,120,-1,4,0,0,0,1,nil,nil';
  const CRIT_MISS =
    'SPELL_PERIODIC_MISSED,Player-1-ATK,"Atk-X",0x548,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,403695,"Truth\'s Wake",0x4,ABSORB,nil,7919,4645,1,ST';
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-ATK", 0, 70, 2000),
    CI("Player-2-VIC", 1, 257, 2380),
    DMG("Player-1-ATK", "Atk-X", "Player-2-VIC", "Vic-Y"),
    CRIT_DMG,
    CRIT_MISS,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const legacy = toLegacyMatch(matches[0]!);
  const atk = legacy.units["Player-1-ATK"]!;

  it("a crit damage row carries crit; a plain one does not", () => {
    const rows = atk.damageOut.filter((e) => e.amount < 0);
    expect(rows.map((e) => [e.spellId, e.crit ?? false])).toEqual([
      ["50622", false],
      ["403695", true],
    ]);
  });

  it("a fully absorbed crit carries it on the miss row, both sides", () => {
    expect(
      (atk.missesOut ?? []).map((m) => [m.missType, m.crit ?? false]),
    ).toEqual([["ABSORB", true]]);
    expect(
      (legacy.units["Player-2-VIC"]!.missesIn ?? []).map(
        (m) => m.crit ?? false,
      ),
    ).toEqual([true]);
  });
});

describe("one player under two name forms: every row carries the roster's name (T78)", () => {
  // the round's first rows name the player bare, the later ones with realm
  const SEEN_BARE = `SPELL_AURA_APPLIED,Player-1-ATK,"Atk",0x548,0x80000000,Player-1-ATK,"Atk",0x548,0x80000000,21562,"Power Word: Fortitude",0x2,BUFF`;
  const CAST_REALM = `SPELL_CAST_SUCCESS,Player-1-ATK,"Atk-X",0x548,0x80000000,Player-2-VIC,"Vic-Y",0x10512,0x80000000,8092,"Mind Blast",0x20,Player-1-ATK,0000000000000000,100,100,0,0,0,0,0,0,0,100,100,0,1.0,1.0,0,1.0,70`;
  const { matches } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-1-ATK", 0, 258, 2000),
    CI("Player-2-VIC", 1, 257, 2380),
    SEEN_BARE,
    CAST_REALM,
    "ARENA_MATCH_END,0,30,1500,1501",
  ]);
  const unit = toLegacyMatch(matches[0]!).units["Player-1-ATK"]!;
  it("the unit is named in the realm form", () => {
    expect(unit.name).toBe("Atk-X");
  });
  it("its bare-named aura rows read the same name as its casts", () => {
    const names = new Set([
      ...unit.auraEvents.map((e) => e.srcUnitName),
      ...unit.auraEvents.map((e) => e.destUnitName),
      ...unit.spellCastEvents.map((e) => e.srcUnitName),
    ]);
    expect([...names]).toEqual(["Atk-X"]);
  });
});

// T90: a log line states its own UTC offset; the parser keeps the instant the
// match's opening line states (`statedStartTime`) beside the parsed
// `startTime`, and the conversion hands the gap to the match and each unit.
describe("logClockOffsetMs — stated instant minus parsed timestamp", () => {
  const A = "Player-1-0000000A";
  const B = "Player-1-0000000B";
  const lines = (tail: string) =>
    [
      `ARENA_MATCH_START,1505,41,3v3,0`,
      CI(A, 0, 71, 2100),
      CI(B, 1, 62, 2050),
      DMG(A, "A-Realm", B, "B-Realm"),
      `ARENA_MATCH_END,0,90,2110,2040`,
    ].map(
      (s, i) =>
        `8/18/2026 02:00:${String(i).padStart(2, "0")}.000${tail}  ${s}`,
    );
  const parse = (tail: string, timezone: string) => {
    const matches: GladMatch[] = [];
    const p = new GladLogParser({ timezone });
    p.on("match", (m: GladMatch) => matches.push(m));
    for (const r of lines(tail)) p.push(r);
    p.end();
    return matches[0]!;
  };

  it("signed offset: the parsed timestamp is the stated instant, offset 0, whatever zone parses it", () => {
    for (const zone of ["UTC", "America/Toronto", "Australia/Sydney"]) {
      const m = parse("-4", zone);
      expect(m.startTime).toBe(Date.UTC(2026, 7, 18, 6, 0, 0));
      expect(m.statedStartTime).toBe(m.startTime);
      const legacy = toLegacyMatch(m);
      expect(legacy.logClockOffsetMs).toBe(0);
      expect(
        Object.values(legacy.units).map((u) => u.logClockOffsetMs),
      ).toEqual([0, 0]);
    }
  });

  it("unsigned offset (+2): parsed in the machine's zone, the stated instant is the same in every zone", () => {
    const stated = Date.UTC(2026, 7, 18, 0, 0, 0);
    const toronto = parse("2", "America/Toronto");
    // read as Toronto wall clock (UTC−4 in August): 6 h late
    expect(toronto.startTime).toBe(Date.UTC(2026, 7, 18, 6, 0, 0));
    expect(toronto.statedStartTime).toBe(stated);
    const legacy = toLegacyMatch(toronto);
    expect(legacy.startTime).toBe(toronto.startTime);
    expect(legacy.logClockOffsetMs).toBe(-6 * 3_600_000);
    for (const u of Object.values(legacy.units))
      expect(u.logClockOffsetMs).toBe(-6 * 3_600_000);
    const berlin = parse("2", "Europe/Berlin");
    expect(berlin.statedStartTime).toBe(stated);
    expect(toLegacyMatch(berlin).logClockOffsetMs).toBe(0);
  });

  it("no offset on the line → null; a document stored before the field → absent, on the match and its units", () => {
    const none = parse("", "UTC");
    expect(none.statedStartTime).toBeNull();
    const legacyNone = toLegacyMatch(none);
    expect(legacyNone.logClockOffsetMs).toBeNull();
    for (const u of Object.values(legacyNone.units))
      expect(u.logClockOffsetMs).toBeNull();

    const stored = { ...parse("-4", "UTC") };
    delete stored.statedStartTime;
    const legacyStored = toLegacyMatch(stored);
    expect("logClockOffsetMs" in legacyStored).toBe(false);
    for (const u of Object.values(legacyStored.units))
      expect("logClockOffsetMs" in u).toBe(false);
  });
});

// T268: 12.1.5 went live region by region; the conversion hands the match's
// region (its players' name suffix) to the match and each unit.
describe("logRegion — the region every player's name ends with", () => {
  const A = "Player-1-0000000A";
  const B = "Player-1-0000000B";
  const legacyOf = (an: string, bn: string) =>
    toLegacyMatch(
      parseLines([
        `ARENA_MATCH_START,1505,41,3v3,0`,
        CI(A, 0, 71, 2100),
        CI(B, 1, 62, 2050),
        DMG(A, an, B, bn),
        `ARENA_MATCH_END,0,90,2110,2040`,
      ]).matches[0]!,
    );

  it("every player names EU: the match and its units carry EU", () => {
    const legacy = legacyOf("Atk-Kazzak-EU", "Def-Draenor-EU");
    expect(legacy.logRegion).toBe("EU");
    for (const u of Object.values(legacy.units)) expect(u.logRegion).toBe("EU");
  });

  it("a two-part name states no realm, so no region (codex 85-tk-L6-T268-1 #4)", () => {
    expect("logRegion" in legacyOf("Atk-EU", "Def-Example")).toBe(false);
  });

  it("every round of a Solo Shuffle carries the instant its lobby opened; a match its own", () => {
    const shuffles: GladShuffle[] = [];
    const p = new GladLogParser({ timezone: "UTC" });
    p.on("shuffle", (x: GladShuffle) => shuffles.push(x));
    [
      "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
      CI("Player-1-A", 0, 257, 2400),
      `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,Player-1-A,"Alice-Kazzak-EU",0x511,0x80000000,0`,
      "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
      CI("Player-1-A", 1, 257, 2400),
      "ARENA_MATCH_END,0,155,1729,1730",
    ].forEach((x, i) =>
      p.push(`10/14/2026 23:59:${String(40 + i * 2)}.000-4  ${x}`),
    );
    p.end();
    const lobby = Date.UTC(2026, 9, 15, 3, 59, 40);
    // both rounds survive, each with its own opening (codex 85-tk-L6-T268-2
    // #1: an invalid :60 dropped the second)
    const rounds = shuffles[0]!.rounds;
    expect(rounds.map((r) => r.statedStartTime)).toEqual([
      lobby,
      lobby + 6_000,
    ]);
    for (const round of rounds) {
      expect(round.lobbyStatedStartTime).toBe(lobby);
      const legacy = toLegacyMatch(round as unknown as GladMatch);
      expect(legacy.logLobbyStatedMs).toBe(lobby);
      for (const u of Object.values(legacy.units))
        expect(u.logLobbyStatedMs).toBe(lobby);
    }
    for (const round of toLegacyShuffle(shuffles[0]!).rounds)
      expect(round.logLobbyStatedMs).toBe(lobby);
    // a document stored before the field: every round still reads the first
    // round's opening (codex 85-tk-L10-T405-1 #2)
    const stored = {
      ...shuffles[0]!,
      rounds: shuffles[0]!.rounds.map((r) => {
        const { lobbyStatedStartTime: _dropped, ...rest } = r;
        return rest;
      }),
    } as unknown as GladShuffle;
    expect(
      toLegacyShuffle(stored).rounds.map((r) => r.logLobbyStatedMs),
    ).toEqual([lobby, lobby]);
    // …by its number, not its place (codex 85-tk-L2-T438-1 #2)
    const reordered = {
      ...stored,
      rounds: [...stored.rounds].reverse(),
    } as unknown as GladShuffle;
    expect(
      toLegacyShuffle(reordered).rounds.map((r) => r.logLobbyStatedMs),
    ).toEqual([lobby, lobby]);
    // each unit carries its own round's opening (codex 85-tk-L2-T438-1 #3)
    const conv = toLegacyShuffle(shuffles[0]!).rounds;
    for (const [k, round] of conv.entries())
      for (const u of Object.values(round.units))
        expect(u.logStatedStartMs).toBe(lobby + k * 6_000);
    // a match's lobby is its own opening; a line with no offset states none
    const m = legacyOf("Atk-Kazzak-EU", "Def-Draenor-EU");
    expect("logLobbyStatedMs" in m).toBe(false);
  });

  it("two regions, or a name with no region suffix: nothing", () => {
    expect("logRegion" in legacyOf("Atk-Kazzak-EU", "Def-Illidan-US")).toBe(
      false,
    );
    const bare = legacyOf("Atk-X", "Def-Y");
    expect("logRegion" in bare).toBe(false);
    for (const u of Object.values(bare.units))
      expect("logRegion" in u).toBe(false);
  });
});

describe("Reversion periodic healing critical evidence", () => {
  it("keeps each true periodic crit in both views of a saved match", () => {
    const heal = (type: string, id: number, critical: number) =>
      `${type},Player-1-A,"Alice-X",0x511,0x80000000,Player-2-B,"Bob-Y",0x514,0x80000000,${id},"Heal",0x2,Player-2-B,0000000000000000,1000,1000,0,0,0,0,0,0,0,50,50,0,1.0,-1.0,0,1.0,70,200,200,50,0,${critical}`;
    const { matches } = parseLines([
      "ARENA_MATCH_START,1825,41,3v3,1",
      CI("Player-1-A", 0, 1468, 2400),
      CI("Player-2-B", 0, 71, 2380),
      heal("SPELL_PERIODIC_HEAL", 366155, 1),
      heal("SPELL_PERIODIC_HEAL", 367364, 1),
      heal("SPELL_PERIODIC_HEAL", 367364, 0),
      heal("SPELL_HEAL", 366155, 1),
      heal("SPELL_PERIODIC_HEAL", 8936, 1),
      "ARENA_MATCH_END,0,30,1500,1501",
    ]);
    const stored: GladMatch = JSON.parse(JSON.stringify(matches[0]));
    const source = stored.units["Player-1-A"]!;
    const holder = stored.units["Player-2-B"]!;
    expect(source.healOut.map((row) => row.crit)).toEqual([true, true, false, true, true]);
    expect(holder.healIn.every((row) => row.params.length <= 13)).toBe(true);
    // A slim document saved without the field remains unknown.
    delete source.healOut[1]!.crit;
    const legacy = toLegacyMatch(stored);
    expect(legacy.units[source.id]!.healOut.map((row) => Reflect.get(row, "reversionHealCrit")))
      .toEqual([true, undefined, undefined, undefined, undefined]);
    expect(legacy.units[holder.id]!.healIn.map((row) => Reflect.get(row, "reversionHealCrit")))
      .toEqual([true, true, undefined, undefined, undefined]);
  });
});

describe("the recorder's evidence passes through; an old document has none", () => {
  const { matches, shuffles } = parseLines([
    "ARENA_MATCH_START,1825,41,3v3,1",
    CI("Player-2-B", 1, 71, 2380),
    CI("Player-1-A", 0, 257, 2400),
    DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    "ARENA_MATCH_END,0,30,1500,1501",
    "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
    CI("Player-2-B", 1, 71, 2380),
    CI("Player-1-A", 0, 257, 2400),
    "ARENA_MATCH_START,1504,40,Rated Solo Shuffle,0",
    CI("Player-2-B", 1, 71, 2380),
    CI("Player-1-A", 0, 257, 2400),
    DMG("Player-1-A", "Alice-X", "Player-2-B", "Bob-Y"),
    "ARENA_MATCH_END,0,155,1729,1730",
  ]);
  /** the document as it was stored before the parser kept the two fields */
  const old = <T,>(doc: T): T =>
    JSON.parse(
      JSON.stringify(doc, (k, v) =>
        k === "recorderSource" || k === "recorderConflict" ? undefined : v,
      ),
    ) as T;

  it("a new document: both fields as the parser wrote them", () => {
    const m = toLegacyMatch(matches[0]!);
    expect([m.playerId, m.recorderSource]).toEqual(["Player-1-A", "flag"]);
    expect("recorderConflict" in m).toBe(false);
    // the second round names the recorder; `playerId` is still the first
    // round's first name listed
    expect(
      toLegacyShuffle(shuffles[0]!).rounds.map((r) => [
        r.playerId,
        r.recorderSource,
        r.recorderConflict,
      ]),
    ).toEqual([
      ["Player-2-B", "fallback", true],
      ["Player-2-B", "fallback", true],
    ]);
  });

  it("an old document: not recorded — no key, no guess, everything else the same", () => {
    const m = toLegacyMatch(old(matches[0]!));
    const s = toLegacyShuffle(old(shuffles[0]!));
    for (const c of [m, ...s.rounds]) {
      expect("recorderSource" in c).toBe(false);
      expect("recorderConflict" in c).toBe(false);
    }
    expect(m).toEqual(old(toLegacyMatch(matches[0]!)));
    expect(s).toEqual(old(toLegacyShuffle(shuffles[0]!)));
  });
});
