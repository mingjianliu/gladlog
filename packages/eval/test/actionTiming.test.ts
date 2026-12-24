import { ensureAnalysisData } from "@gladlog/analysis";
import { type AtomicArenaCombat, type CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent, makeSpellCastEvent, makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  buildActionTiming, castWorkMs, instantStepSource,
} from "../scripts/roundState/actionTiming";

const start = Date.UTC(2026, 11, 10);
const who = "Player-1";
const ms = (offset: number) => start + offset;
beforeAll(async () => {
  await ensureAnalysisData();
}, 60000);

function fixture(
  { started = [], casts = [], auras = [], haste }:
  { started?: [string, number][]; casts?: [string, number][];
    auras?: [string, number, boolean?][]; haste?: number } = {},
) {
  const cast = ([id, offset]: [string, number]) =>
    makeSpellCastEvent(id, ms(offset), "Player-2", "recipient", who);
  const statValues = haste === undefined
    ? undefined
    : Array.from({ length: 22 }, (_, i) => i === 15 ? haste : 0);
  const unit = makeUnit(who, {
    info: { statValues },
    castStartEvents: started.map((row) => {
      const event = cast(row);
      return { ...event, logLine: { ...event.logLine, event: LogEvent.SPELL_CAST_START } };
    }),
    spellCastEvents: casts.map(cast),
    auraEvents: auras.map(([id, offset, removed], lineIndex) => {
      const aura = makeAuraEvent(
      removed ? LogEvent.SPELL_AURA_REMOVED : LogEvent.SPELL_AURA_APPLIED,
      id, ms(offset), who, who, "BUFF",
      );
      return { ...aura, logLine: { ...aura.logLine, lineIndex } };
    }),
  });
  const combat = {
    startTime: start,
    endTime: ms(50000),
    units: { [who]: unit },
  } as unknown as AtomicArenaCombat;
  return buildActionTiming(combat, unit);
}

it("times a hasted bar and keeps a short unresolved deadline distinct from a proved missed start", () => {
  const timing = fixture({ haste: 440 });
  const query = ms(1000);
  const read = timing("8004", query, ms(2450));
  expect(read).toMatchObject({
    state: "supported", code: "modeled-completion-in-time",
    earliestFinishMs: null, latestFinishMs: ms(2364),
    refs: expect.arrayContaining(["opening-rating:" + who + "@" + start]),
  });
  expect(timing("8004", query, ms(2364)).state).toBe("unknown");
  expect(timing("8004", query, query)).toMatchObject({
    state: "restricted", code: "no-time-before-deadline",
  });
  expect(fixture()("8004", query, ms(2450)).state).toBe("unknown");
});

it("applies only the portion of a visible haste aura that can overlap the proposed bar", () => {
  expect(castWorkMs(1500, 1, 20, 500)).toBe(1400);
  const timing = fixture({ auras: [["10060", 1000]] });
  expect(timing("8004", ms(15500), ms(16950))).toMatchObject({
    state: "supported", latestFinishMs: ms(16900),
  });
  expect(timing("8004", ms(16000), ms(17450))).toMatchObject({
    state: "unknown", latestFinishMs: ms(17500),
  });
});

it("matches a proc's actual spell, excludes application at the query, and respects consumption", () => {
  const effects: [string, number, boolean?][] = [
    ["54149", 1000], ["54149", 4000, true],
  ];
  const t = fixture({ auras: effects });
  expect(t("19750", ms(1000), ms(1100)).state).toBe("unknown");
  expect(t("19750", ms(1050), ms(1100))).toMatchObject({
    state: "supported", code: "witnessed-instant-proc",
    earliestFinishMs: ms(1050), latestFinishMs: ms(1050),
  });
  expect(t("82326", ms(1050), ms(1100)).state).toBe("unknown");
  expect(t("19750", ms(4100), ms(4200)).state).toBe("unknown");
  const consumed = fixture({ auras: effects, casts: [["19750", 1100]] });
  expect(consumed("19750", ms(1200), ms(1300)).state).toBe("unknown");
});

it("荷枪实弹只支持本次瞄准射击瞬发，移除后与无关发射均不继承", () => {
  const before = fixture({ auras: [["194594", 1000], ["194594", 3000, true]] });
  const instant = before("19434", ms(1050), ms(1100));
  expect(instant).toMatchObject({
    state: "supported", code: "witnessed-instant-proc",
    earliestFinishMs: ms(1050), latestFinishMs: ms(1050),
  });
  expect(before("19434", ms(1000), ms(1100)).code).not.toBe("witnessed-instant-proc");
  expect(before("19434", ms(3001), ms(3100)).code).not.toBe("witnessed-instant-proc");
  expect(before("56641", ms(1050), ms(1100)).code).not.toBe("witnessed-instant-proc");
  const consumed = fixture({ auras: [["194594", 1000]], casts: [["19434", 1100]] });
  expect(consumed("19434", ms(1200), ms(1300)).code).not.toBe("witnessed-instant-proc");
});

it("does not infer future bars, free channel ticks or unobserved empower release", () => {
  const a = fixture({
    started: [["8936", 1000]], casts: [["8936", 2900]],
  });
  const b = fixture({
    started: [["8936", 1000], ["8936", 9000]],
    casts: [["8936", 2900], ["8936", 11500]],
  });
  expect(a("8936", ms(2500), ms(4150))).toMatchObject({
    state: "supported", latestFinishMs: ms(4000),
  });
  const observed = a("8936", ms(3000), ms(4850));
  expect(observed).toMatchObject({ state: "unknown", latestFinishMs: ms(4900) });
  expect(b("8936", ms(3000), ms(4850)).latestFinishMs).toBe(observed.latestFinishMs);
  expect(b("115175", ms(3000), ms(3250)).code).toBe("channel-effects");
  expect(b("355936", ms(3000), ms(3250)).code).toBe("empower-release");
  expect(b("774", ms(3000), ms(3250)).code).toBe("base-instant");
});

it("budgets an entire nominal healing period, separately from channel completion", () => {
  const read = fixture();
  for (const [spell, period] of [["115175", 1000], ["370960", 1000], ["212640", 1000]] as const) {
    expect(read(spell, ms(2000), ms(2000 + period)).state).toBe("unknown");
    expect(read(spell, ms(2000), ms(2001 + period))).toMatchObject({
      state: "supported", code: "channel-first-period", modeledFirstPulseMs: ms(2000 + period),
      earliestFinishMs: null, latestFinishMs: null,
    });
  }
  expect(read("15407", ms(2000), ms(7000)).state).toBe("unknown");
});

it("requires an explicit application flag and a matching route for initial pulses", () => {
  const read = fixture();
  for (const spell of ["740", "64843"]) {
    expect(read(spell, ms(2000), ms(2100)).state).toBe("unknown");
    expect(read(spell, ms(2000), ms(2101))).toMatchObject({
      code: "channel-initial-period", state: "supported", modeledFirstPulseMs: ms(2000),
      earliestFinishMs: null, latestFinishMs: null,
    });
  }
  for (const spell of ["370960", "115175"])
    expect(read(spell, ms(2000), ms(2101)).state).toBe("unknown");
});

it("keeps an initial caster pulse separate from a possible ally spillover", () => {
  const read = fixture();
  expect(read("370960", ms(2000), ms(2100), who).state).toBe("unknown");
  expect(read("370960", ms(2000), ms(2101), who)).toMatchObject({
    state: "supported", code: "channel-initial-period", modeledFirstPulseMs: ms(2000),
    refs: expect.arrayContaining(["pulse:370960/self"]),
  });
  expect(read("370960", ms(2000), ms(6000), "Player-2").state).toBe("unknown");
});

it("scopes proc rechecks to the affected spell, after the event and before the deadline", () => {
  const t = fixture({ auras: [
    ["54149", 1000], ["54149", 1001, true], ["54149", 1100], ["54149", 1100],
  ] });
  expect(t.hasPriorOpening("19750", ms(1000))).toBe(false);
  expect(t.hasPriorOpening("19750", ms(1001))).toBe(true);
  expect(t.procTimes("19750", ms(1001), ms(1101))).toEqual([ms(1001)]);
  expect(t.procTimes("19750", ms(1002), ms(1102))).toEqual([ms(1101)]);
  expect(t.procTimes("82326", start, ms(2000))).toEqual([]);
  expect(t("19750", ms(1001), ms(1050)).refs).toContain("L0");
  expect(t("19750", ms(1002), ms(1050)).state).toEqual("unknown");
  const spent = fixture({ auras: [["54149", 1000], ["54149", 1000, true]] });
  expect(spent("19750", ms(1001), ms(1050)).state).toEqual("unknown");
});

it("prices direct cast-time modifiers only for a resolved matching loadout", () => {
  const read = (spec: string, id: string, node: number, entry: number, observed = false) => {
    const talents = node ? [{ id1: node, id2: entry, count: 1 }] : [];
    const u = makeUnit(who, {
      spec: spec as CombatUnitSpec, info: { talents, pvpTalents: [] },
      castStartEvents: observed ? [makeSpellCastEvent(id, ms(1000), who, "self", who)] : [],
      spellCastEvents: observed ? [makeSpellCastEvent(id, ms(2950), who, "self", who)] : [],
    });
    if (observed) u.castStartEvents![0]!.logLine.event = LogEvent.SPELL_CAST_START;
    const combat = {
      startTime: start, endTime: ms(20000), units: { [who]: u },
    } as unknown as AtomicArenaCombat;
    return buildActionTiming(combat, u)(id, ms(5000), ms(6751));
  };
  // Merely sharing a class mask does not grant Grim Deliverance.
  expect(read("256", "2061", 82593, 103722)).toMatchObject({
    state: "supported", latestFinishMs: ms(6500),
    refs: expect.arrayContaining(["DB2:SpellEffect/1322570", "talent-absent:1298779"]),
  });
  for (const [node, entry] of [[110648, 137463], [0, 0], [999999, 0]])
    expect(read("256", "186263", node, entry).latestFinishMs).toBe(ms(6800));
  expect(read("256", "194509", 82591, 103719)).toMatchObject({
    state: "supported", latestFinishMs: ms(6400),
    refs: expect.arrayContaining(["DB2:SpellEffect/1073099", "talent:390685"]),
  });
  for (const entry of [103720, 0, 123456])
    expect(read("256", "194509", 82591, entry).latestFinishMs).toBe(ms(7000));
  expect(read("65", "82326", 81570, 102551).latestFinishMs).toBe(ms(6700));
  expect(read("65", "82326", 81570, 102551, true).latestFinishMs).toBe(ms(6950));
  expect(read("264", "77472", 109731, 135989).latestFinishMs).toBe(ms(6800));
});

it("uses the same specialization adjustment for the Solar Grace cast clock", () => {
  const read = (spec: string, entry = 136008) => {
    const unit = makeUnit(who, {
      spec: spec as CombatUnitSpec,
      info: {
        talents: [{ id1: 109750, id2: entry, count: 1 }],
        statValues: Array.from({ length: 22 }, (_, i) => i === 15 ? 880 : 0),
      },
    });
    const combat = {
      startTime: start, endTime: ms(20000), units: { [who]: unit },
    } as unknown as AtomicArenaCombat;
    return buildActionTiming(combat, unit)("19750", ms(1000), ms(3000));
  };
  expect(read("65").latestFinishMs).toBe(ms(2191));
  expect(read("70")).toMatchObject({
    latestFinishMs: ms(2226),
    refs: expect.arrayContaining(["DB2:SpellEffect/1119163", "DB2:SpellEffect/1300726"]),
  });
  expect(read("70", 0).latestFinishMs).toBe(ms(2250));
});

it("does not grant Crusade haste for Holy Avenging Wrath, retaining independent buffs", () => {
  const timing = (auraIds: string[]) => {
    const unit = makeUnit(who, {
      spec: "65" as CombatUnitSpec,
      info: {
        talents: [{ id1: 81570, id2: 102551, count: 1 },
          { id1: 109750, id2: 136008, count: 1 }],
        statValues: Array.from({ length: 22 }, (_, i) => i === 15 ? 290 : 0),
      },
      auraEvents: auraIds.map((id, lineIndex) => {
        const aura = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, ms(500), who, who, "BUFF");
        return { ...aura, logLine: { ...aura.logLine, lineIndex } };
      }),
    });
    const combat = {
      startTime: start, endTime: ms(20000), units: { [who]: unit },
    } as unknown as AtomicArenaCombat;
    return buildActionTiming(combat, unit);
  };
  const base = timing([]);
  const wings = timing(["31884"]);
  const pi = timing(["10060"]);
  const both = timing(["10060", "31884"]);
  for (const spell of ["82326", "19750", "2812"]) {
    const read = (clock: typeof base) => clock(spell, ms(1000), ms(2500));
    expect(read(wings)).toEqual(read(base));
    expect(read(both)).toEqual(read(pi));
  }
  const exact = ms(1000 + Math.ceil(1700 / (1 + 290 / 4400) / 1.05));
  expect(wings("82326", ms(1000), ms(2500))).toMatchObject({
    state: "unknown", latestFinishMs: exact,
  });
  expect(wings("82326", ms(1000), exact).state).toBe("unknown");
  expect(wings("82326", ms(1000), exact + 1).state).toBe("supported");
  expect(both("82326", ms(1000), ms(2500)).state).toBe("supported");
});

it("removes only a bar with matching opening spell and talent choices", () => {
  const stamp = "12/09/2026 16:00:00.000-8";
  const read = (spec: string, talents: string, pvp: string, duplicates: number[] = [], rowSpec = spec, ended = false, prior?: [string, number], interrupted = false) => {
    const cast = (id: string, offset: number) =>
      makeSpellCastEvent(id, ms(offset), "Player-2", "recipient", who);
    const began = prior && cast(prior[0], 100);
    const unit = makeUnit(who, {
      spec: spec as CombatUnitSpec,
      castStartEvents: began ? [{ ...began, logLine: { ...began.logLine, event: LogEvent.SPELL_CAST_START } }] : [],
      spellCastEvents: prior && prior[1] >= 0
        ? Array.from({ length: prior[1] === 0 ? 2 : 1 }, () => cast(prior[0], 100 + prior[1])) : [],
      actionIn: interrupted && prior ? [{
        ...cast("2139", 140), srcUnitId: "Player-2", destUnitId: who, extraSpellId: prior[0],
        logLine: { ...cast("2139", 140).logLine, event: LogEvent.SPELL_INTERRUPT },
      }] : [],
      info: { teamId: "0", talents: [] },
    });
    const row = stamp + "  COMBATANT_INFO," + who + ",0," + Array(22).fill(0).join(",") +
      "," + rowSpec + ",[" + talents + "],(" + pvp + "),[],[],0,0";
    const combat = {
      startTime: start, endTime: ms(20000), units: { [who]: unit },
      rawLines: [stamp + "  ARENA_MATCH_START,572,42,3v3,0", row, ...duplicates.map((delta) =>
        row.replace(".000", ".00" + delta)),
        ...(ended ? [stamp + "  ARENA_MATCH_END,0,0,0,0"] : []),
      ],
    } as unknown as AtomicArenaCombat;
    return buildActionTiming(combat, unit);
  };
  const druid = "(82205,103283,1)";
  const monk = "(101120,124904,1),(101118,128344,1)";
  for (const [spec, id, nodes, pvp] of [
    ["105", "48438", druid, "203624"],
    ["270", "399491", monk, ""],
  ] as const) {
    const clock = read(spec, nodes, pvp);
    const instant = clock(id, ms(1000), ms(1001));
    expect(instant).toMatchObject({
      state: "supported", code: "opening-selected-instant",
      earliestFinishMs: ms(1000), latestFinishMs: ms(1000),
    });
    expect(instant.refs).toContain("roster-relative-line:2");
    expect(clock.canCheckMedallionStep(id, ms(1000))).toBe(true);
    expect(instantStepSource(id, who, ms(1000), instant.code, instant.refs)).toBe("talent");
    expect(clock(id, start, ms(1)).state).toBe("unknown");
    expect(clock(id, ms(1000), ms(1000)).state).toBe("restricted");
    expect(clock("116670", ms(1000), ms(1001)).code).not.toBe("opening-selected-instant");
    const previous = (elapsed: number) => read(spec, nodes, pvp, [], spec, false, [id, elapsed]);
    const full = previous(1500);
    expect(full(id, ms(101), ms(102)).code).toBe("opening-selected-instant");
    expect(full(id, ms(102), ms(103)).state).toBe("unknown");
    expect(full(id, ms(1600), ms(1601)).state).toBe("unknown");
    expect(previous(-1)(id, ms(500), ms(501)).state).toBe("unknown");
    expect(previous(0)(id, ms(500), ms(501)).state).toBe("unknown");
    const cut = read(spec, nodes, pvp, [], spec, false, [id, 1], true);
    expect(cut(id, ms(140), ms(141)).code).toBe("opening-selected-instant");
    expect(cut(id, ms(141), ms(142)).state).toBe("unknown");
    expect(full(id, ms(1601), ms(1602)).state).toBe("unknown");
    expect(previous(1)(id, ms(500), ms(501)).code).toBe("opening-selected-instant");
    expect(previous(2)(id, ms(500), ms(501)).state).toBe("unknown");
    expect(read(spec, nodes, pvp, [3])(id, ms(500), ms(501)).code).toBe("opening-selected-instant");
    const later = read(spec, nodes, pvp, [2]);
    expect(later(id, ms(1), ms(2)).code).toBe("opening-selected-instant");
    expect(later(id, ms(2), ms(3)).code).toBe("opening-selected-instant");
    expect(later(id, ms(3), ms(4)).state).toBe("unknown");
    expect(read(spec, nodes, pvp, [2, 0])(id, ms(1), ms(2)).state).toBe("unknown");
    for (const other of [
      read(spec, nodes, pvp, [0]),
      read(spec, nodes, pvp, [], "256"),
      read(spec, nodes, pvp, [], spec, true),
      read(spec, nodes + "," + nodes, pvp),
      read(spec, nodes.replace(",1)", ",0)"), pvp),
      read("256", nodes, pvp),
    ]) expect(other(id, ms(1000), ms(1001)).state).toBe("unknown");
  }
  for (const pvp of ["", "203625", "203624,203624"])
    expect(read("105", druid, pvp)("48438", ms(1000), ms(1001)).state).toBe("unknown");
  for (const nodes of ["(101120,124904,1)", "(101118,128344,1)", "(101120,124904,1),(101118,128345,1)"])
    expect(read("270", nodes, "")("399491", ms(1000), ms(1001)).state).toBe("unknown");
});

it("keeps the actual Vivacious Vivification witness ahead of the opening instant", () => {
  const stamp = "12/09/2026 16:00:00.000-8";
  const row = stamp + "  COMBATANT_INFO," + who + ",0," + Array(22).fill(0).join(",") +
    ",270,[(101120,124904,1),(101118,128344,1)],(),[],[],0,0";
  const gain = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "392883", ms(250), who, who, "BUFF");
  const unit = makeUnit(who, {
    spec: "270" as CombatUnitSpec, info: { teamId: "0", talents: [] },
    auraEvents: [{ ...gain, logLine: { ...gain.logLine, lineIndex: 2 } }],
    spellCastEvents: [makeSpellCastEvent("399491", ms(900), "Player-2", "target", who)],
  });
  const combat = {
    startTime: start, endTime: ms(20000), units: { [who]: unit },
    rawLines: [stamp + "  ARENA_MATCH_START,572,42,3v3,0", row],
  } as unknown as AtomicArenaCombat;
  const timing = buildActionTiming(combat, unit);
  const code = (t: number) => timing("399491", ms(t), ms(t + 1));
  expect(code(250).code).toBe("opening-selected-instant");
  expect(code(251)).toMatchObject({
    code: "witnessed-instant-proc", refs: expect.arrayContaining(["L2"]),
    earliestFinishMs: ms(251), latestFinishMs: ms(251),
  });
  expect(code(900).code).toBe("witnessed-instant-proc");
  expect(code(901).code).toBe("opening-selected-instant");
});

describe("Tree of Life cast timing", () => {
  const opening = "12/09/2026 16:00:00.000-8";
  const shape = ["33891", 501] as const;
  const incarnation = ["117679", 502] as const;
  const proof = "witnessed-tree-form-instant";

  function timing(
    markers: readonly (readonly [string, number, LogEvent?, string?])[],
    consumed?: number,
    roster = true,
    deathAt?: number,
  ) {
    const row = opening + "  COMBATANT_INFO," + who + ",0," + Array(22).fill(0).join(",") +
      ",105,[(103120,108125,1)],(),[],[],0,0";
    const unit = makeUnit(who, {
      spec: "105" as CombatUnitSpec,
      info: { teamId: "0", talents: [] },
      deathRecords: deathAt === undefined ? [] : [{ timestamp: ms(deathAt), event: LogEvent.UNIT_DIED }],
      auraEvents: markers.map(([id, at, event = LogEvent.SPELL_AURA_APPLIED, src = who], i) => {
        const row = makeAuraEvent(event, id, ms(at), src, who, "BUFF");
        return { ...row, logLine: { ...row.logLine, lineIndex: i + 2 } };
      }),
      spellCastEvents: consumed === undefined ? [] : [
        makeSpellCastEvent("8936", ms(consumed), "Player-2", "target", who),
      ],
    });
    const combat = {
      startTime: start, endTime: ms(30000), units: { [who]: unit },
      rawLines: [opening + "  ARENA_MATCH_START,572,42,3v3,0", ...(roster ? [row] : [])],
    } as unknown as AtomicArenaCombat;
    return buildActionTiming(combat, unit);
  }

  it("requires both strictly earlier raw self markers and an opening Restoration roster", () => {
    const live = timing([shape, incarnation]);
    expect(live.canCheckMedallionStep("8936", ms(502))).toBe(false);
    expect(live.canCheckMedallionStep("8936", ms(508))).toBe(true);
    const instant = live("8936", ms(508), ms(509));
    expect(instantStepSource("8936", who, ms(508), instant.code, instant.refs)).toBe("form");
    expect(live("8936", ms(502), ms(503)).state).toBe("unknown");
    expect(live("8936", ms(508), ms(509))).toMatchObject({
      code: proof, refs: expect.arrayContaining(["L2", "L3", "DB2:Spell/8936"]),
      earliestFinishMs: ms(508), latestFinishMs: ms(508),
    });
    for (const read of [
      timing([shape]),
      timing([incarnation]),
      timing([shape, ["117679", 502, LogEvent.SPELL_AURA_APPLIED, "Player-2"]]),
      timing([shape, incarnation], undefined, false),
    ]) expect(read("8936", ms(508), ms(509)).state).toBe("unknown");
    expect(live("5185", ms(508), ms(509)).code).not.toBe(proof);
  });

  it("keeps an independent one-use instant ahead of the tree fallback", () => {
    const ns = ["132158", 700] as const;
    const dream = ["372152", 650] as const;
    const both = timing([shape, incarnation, ns]);
    expect(both("8936", ms(700), ms(701)).code).toBe(proof);
    expect(both("8936", ms(701), ms(702)).code).toBe("witnessed-instant-proc");
    expect(both("8936", ms(702), ms(703)).code).toBe(proof);
    const charges = timing([shape, incarnation, dream, ns], 900);
    expect(charges("8936", ms(701), ms(702)).code).toBe("witnessed-instant-proc");
    expect(charges("8936", ms(901), ms(902)).code).toBe(proof);
  });

  it("honors same-millisecond form exit and caps the paired snapshot", () => {
    const open = timing([shape, incarnation]);
    const exit = timing([shape, incarnation, ["33891", 550, LogEvent.SPELL_AURA_REMOVED]]);
    expect(exit("8936", ms(549), ms(550))).toEqual(open("8936", ms(549), ms(550)));
    expect(exit("8936", ms(550), ms(551)).state).toBe("unknown");
    const ambiguous = timing([shape, incarnation, ["33891", 550, LogEvent.SPELL_AURA_REMOVED], ["33891", 550]]);
    expect(ambiguous("8936", ms(551), ms(552)).state).toBe("unknown");
    expect(open("8936", ms(8500), ms(8501)).code).toBe(proof);
    expect(open("8936", ms(8501), ms(8502)).state).toBe("unknown");
    expect(open("8936", ms(800), ms(800)).code).toBe("no-time-before-deadline");
  });
  it("withdraws on a paired same-tick removal and reapplication until a new uncontested pair", () => {
    const recast = timing([
      shape, incarnation,
      ["33891", 550, LogEvent.SPELL_AURA_REMOVED],
      ["117679", 550, LogEvent.SPELL_AURA_REMOVED],
      ["33891", 550], ["117679", 550],
    ]);
    expect(recast("8936", ms(549), ms(550)).code).toBe(proof);
    expect(recast("8936", ms(550), ms(551)).state).toBe("unknown");
    expect(recast("8936", ms(551), ms(552)).state).toBe("unknown");
    const clean = timing([
      shape, incarnation,
      ["33891", 550, LogEvent.SPELL_AURA_REMOVED],
      ["117679", 550, LogEvent.SPELL_AURA_REMOVED],
      ["33891", 551], ["117679", 552],
    ]);
    expect(clean("8936", ms(558), ms(559)).code).toBe(proof);
  });

  it("withdraws on the proxy's own removal or refresh and on death at the read", () => {
    const proxyRemoved = timing([shape, incarnation, ["117679", 550, LogEvent.SPELL_AURA_REMOVED]]);
    const refresh = timing([shape, incarnation, ["117679", 550, LogEvent.SPELL_AURA_REFRESH]]);
    const death = timing([shape, incarnation], undefined, true, 550);
    const oldDeath = timing([shape, incarnation], undefined, true, 500);
    for (const read of [proxyRemoved, refresh, death]) {
      expect(read("8936", ms(549), ms(550)).code).toBe(proof);
      expect(read("8936", ms(550), ms(551)).state).toBe("unknown");
      expect(read("8936", ms(551), ms(552)).state).toBe("unknown");
    }
    expect(oldDeath("8936", ms(550), ms(551)).code).toBe(proof);
  });


  it("rejects simultaneous markers in a single restatement or on its trailing edge", () => {
    const same = timing([["33891", 700], ["117679", 700],
      ...Array.from({ length: 4 }, (_, i) => [String(9000 + i), 700] as const)]);
    const straddled = timing([...Array.from({ length: 10 }, (_, i) => [String(9000 + i), 500] as const),
      ["33891", 502], ["117679", 502]]);
    const atFinish = timing([...Array.from({ length: 4 }, (_, i) => [String(9000 + i), 492] as const),
      ["9004", 497], ["33891", 500], ["117679", 501]]);
    expect(atFinish("8936", ms(507), ms(508)).state).toBe("unknown");
    expect(same("8936", ms(706), ms(707)).state).toBe("unknown");
    expect(straddled("8936", ms(508), ms(509)).state).toBe("unknown");
    expect(timing([["33891", 700], ["117679", 700]])("8936", ms(706), ms(707)).code).toBe(proof);
  });

  it("withdraws after an intervening restatement even when it omits both markers", () => {
    const batch = Array.from({ length: 6 }, (_, i) => [String(9000 + i), 700] as const);
    const read = timing([shape, incarnation, ...batch]);
    expect(read("8936", ms(699), ms(700)).code).toBe(proof);
    expect(read("8936", ms(701), ms(702)).state).toBe("unknown");
    const fresh = timing([shape, incarnation, ...batch, ["33891", 800], ["117679", 801]]);
    expect(fresh("8936", ms(807), ms(808)).code).toBe(proof);
  });

  it("waits for the opening batch and never consults a later sixth application", () => {
    const rows = Array.from({ length: 5 }, (_, i) => [String(9000 + i), 700] as const);
    const read = timing([shape, incarnation, ...rows, ["9005", 705]]);
    expect(read("8936", ms(507), ms(508)).state).toBe("unknown");
    expect(read("8936", ms(508), ms(509)).code).toBe(proof);
    expect(read("8936", ms(704), ms(705)).code).toBe(proof);
    expect(read("8936", ms(705), ms(706)).state).toBe("unknown");
    expect(read("8936", ms(706), ms(707)).state).toBe("unknown");
    const restated = timing([shape, incarnation, ...rows.slice(0, 4).map(([id]) => [id, 502] as const)]);
    expect(restated("8936", ms(508), ms(509)).state).toBe("unknown");
  });
});

describe("Spiritfont cast timing", () => {
  const opening = "12/09/2026 16:00:00.000-8";
  const spell = "124682";
  const spirit = "1260565";
  const effect = "DB2:SpellEffect/1313044";
  const applied = LogEvent.SPELL_AURA_APPLIED;
  const remaining = LogEvent.SPELL_AURA_REMOVED_DOSE;
  const refresh = LogEvent.SPELL_AURA_REFRESH;

  type Marker = readonly [LogEvent, number, number?, string?];
  type Options = {
    paid?: readonly number[];
    start?: number;
    cost?: number;
    death?: number;
    resync?: number | readonly number[];
    paidLine?: number;
    roster?: "duplicate" | "mismatch";
    haste?: number;
    prior?: readonly [number, number];
    tea?: number;
  };

  function fixture(markers: readonly Marker[], options: Options = {}) {
    const rosterSpec = options.roster === "mismatch" ? 105 : 270;
    const row = opening + "  COMBATANT_INFO," + who + ",0," + Array(22).fill(0).join(",") +
      "," + rosterSpec + ",[],(),[],[],0,0";
    function cast(at: number, event: LogEvent, lineIndex: number) {
      const x = makeSpellCastEvent(spell, ms(at), "Player-2", "target", who);
      return { ...x, powerCosts: [{ type: 0, cost: options.cost ?? 9000 }],
        logLine: { ...x.logLine, event, lineIndex } };
    }
    const auras: ReturnType<typeof makeAuraEvent>[] = markers.map(([event, at, amount, source = who], i) => {
      const x = makeAuraEvent(event, spirit, ms(at), source, who, "BUFF");
      return { ...x, amount, logLine: { ...x.logLine, lineIndex: i === 0 ? 2 : i + 10 } };
    });
    if (options.resync !== undefined) {
      const batch = typeof options.resync === "number"
        ? Array<number>(6).fill(options.resync) : options.resync;
      batch.forEach((at, i) =>
        auras.push(makeAuraEvent(applied, String(90000 + i), ms(at), who, who, "BUFF")));
    }
    if (options.tea !== undefined)
      auras.push(makeAuraEvent(applied, "116680", ms(options.tea), who, who, "BUFF"));
    const took = (options.paid ?? []).map((at, index) =>
      cast(at, LogEvent.SPELL_CAST_SUCCESS, (options.paidLine ?? 5) + index));
    const began = options.start === undefined ? [] : [cast(options.start, LogEvent.SPELL_CAST_START, 4)];
    if (options.prior) {
      began.unshift(cast(options.prior[0], LogEvent.SPELL_CAST_START, 0));
      took.unshift(cast(options.prior[1], LogEvent.SPELL_CAST_SUCCESS, 1));
    }
    const unit = makeUnit(who, {
      spec: "270" as CombatUnitSpec,
      info: {
        teamId: "0",
        talents: [],
        statValues: options.haste === undefined ? undefined
          : Array.from({ length: 22 }, (_, i) => i === 15 ? options.haste! : 0),
      },
      auraEvents: auras,
      spellCastEvents: took,
      castStartEvents: began,
      deathRecords: options.death === undefined ? []
        : [{ timestamp: ms(options.death), event: LogEvent.UNIT_DIED }],
    });
    const combat = {
      startTime: start, endTime: ms(40000), units: { [who]: unit },
      rawLines: [opening + "  ARENA_MATCH_START,572,42,3v3,0", row,
        ...(options.roster === "duplicate" ? [row] : [])],
    } as unknown as AtomicArenaCombat;
    return buildActionTiming(combat, unit);
  }
  const read = (t: ReturnType<typeof fixture>) => t(spell, ms(1000), ms(2001));
  const unpriced = (t: ReturnType<typeof fixture>) =>
    expect(read(t)).toMatchObject({ state: "unknown", latestFinishMs: ms(3000) });

  it("halves only the witnessed bar, cites the roster, and keeps its strict deadline", () => {
    const at = ms(1000);
    const live = fixture([[applied, 500]]);
    expect(live(spell, at, at + 1001)).toMatchObject({
      state: "supported", latestFinishMs: at + 1000,
      refs: expect.arrayContaining([effect, "L2", "roster-relative-line:2"]),
    });
    expect(live(spell, at, at + 1000).state).toBe("unknown");
    expect(live("116670", at, at + 1001).refs).not.toContain(effect);
    expect(live(spell, ms(505), ms(1506)).refs).not.toContain(effect);
    expect(live(spell, ms(506), ms(1507)).refs).toContain(effect);
    expect(live(spell, ms(30500), ms(31501)).refs).not.toContain(effect);
  });

  it("withdraws on conflicting inputs, visible death, resync, or a doubtful roster", () => {
    for (const f of [
      fixture([[applied, 500]], { paid: [900] }),
      fixture([[applied, 500]], { start: 900 }),
      fixture([[applied, 500, undefined, "Player-2"]]),
      fixture([[applied, 500], [LogEvent.SPELL_AURA_REMOVED, 1000]]),
      fixture([[applied, 500]], { death: 1000 }),
      fixture([[applied, 500]], { resync: 500 }),
      fixture([[applied, 500]], { roster: "mismatch" }),
      fixture([[applied, 500]], { roster: "duplicate" }),
    ]) unpriced(f);
  });

  it("requires one prior paid use and a recorded positive residual to reopen a refreshed aura", () => {
    const used = [[applied, 500], [remaining, 901, 1], [refresh, 901]] as const;
    const positive = read(fixture(used, { paid: [900] }));
    expect(positive).toMatchObject({
      state: "supported", refs: expect.arrayContaining([effect, "L2", "L11", "L12", "L5"]),
    });
    for (const f of [
      fixture(used, { paid: [900], cost: 0 }),
      fixture(used, { paid: [900], death: 700 }),
      fixture(used, { paid: [899, 900] }),
      fixture(used, { paid: [902] }),
      fixture([[applied, 500], [refresh, 901]], { paid: [900] }),
      fixture([[applied, 500], [remaining, 901, 0], [refresh, 901]], { paid: [900] }),
      fixture([[applied, 500], [LogEvent.SPELL_AURA_BROKEN, 850], [remaining, 901, 1], [refresh, 901]],
        { paid: [900] }),
      fixture([[applied, 500], [LogEvent.SPELL_AURA_BROKEN_SPELL, 901], [remaining, 901, 1], [refresh, 901]],
        { paid: [900] }),
    ]) unpriced(f);
  });

  it("prices a verified second layer within the original expiry without resetting it", () => {
    const layer = fixture([[applied, 500], [LogEvent.SPELL_AURA_APPLIED_DOSE, 900, 2]]);
    expect(read(layer).refs).toEqual(expect.arrayContaining([effect, "L2", "L11"]));
    expect(layer(spell, ms(30499), ms(31500)).refs).toContain(effect);
    expect(layer(spell, ms(30500), ms(31501)).refs).not.toContain(effect);
    unpriced(fixture([[LogEvent.SPELL_AURA_APPLIED_DOSE, 900, 2]]));
    unpriced(fixture([[applied, 500], [LogEvent.SPELL_AURA_APPLIED_DOSE, 900, 1]]));
  });

  it("retains rating haste, the existing slower observed bar, and an independent instant proc", () => {
    const hastened = read(fixture([[applied, 500]], { haste: 440 }));
    expect(hastened.latestFinishMs).toBeLessThan(ms(2000));
    expect(hastened.refs).toContain(effect);
    const history = fixture([[applied, 2000]], { prior: [100, 1750] });
    expect(history(spell, ms(2500), ms(3700))).toMatchObject({
      state: "unknown",latestFinishMs:ms(4150),
    });
    const proc = fixture([[applied, 500]], { tea: 800 });
    expect(read(proc)).toMatchObject({ code: "witnessed-instant-proc",latestFinishMs:ms(1000) });
    expect(read(proc).refs).not.toContain(effect);
  });

  it("withdraws on a same-ms completion before a delayed dose row but not the proposed start", () => {
    const markers = [[applied, 500], [remaining, 1001, 1], [refresh, 1001]] as const;
    const used = fixture(markers, { paid: [1000] });
    const began = fixture([[applied, 500]], { start: 1000 });
    expect(used(spell, ms(999), ms(2000)).refs).toContain(effect);
    expect(used(spell, ms(1000), ms(2001)).refs).not.toContain(effect);
    expect(began(spell, ms(1000), ms(2001)).refs).toContain(effect);
    expect(began(spell, ms(1001), ms(2002)).refs).not.toContain(effect);
  });

  it("withdraws an earlier application after a resync whether or not the batch includes Spiritfont", () => {
    const absent = fixture([[applied, 500]], { resync: 2000 });
    const present = fixture([[applied, 500], [applied, 2000]], { resync: 2000 });
    for (const value of [absent, present])
      expect(value(spell, ms(2500), ms(3501))).toMatchObject({
        state: "unknown", latestFinishMs: ms(4500),
      });
    const resumed = fixture([[applied, 500], [applied, 2100]], { resync: 2000 });
    expect(resumed(spell, ms(2500), ms(3501)).refs).toContain(effect);
  });

  it("withdraws a batch only once the last required raw row is in the prefix", () => {
    const markers = [[applied, 500]] as const;
    const partial = [1995, 1996, 1997, 1998, 1999];
    const previous = fixture(markers, { resync: partial });
    const complete = fixture(markers, { resync: [...partial, 2000] });
    const prior = previous(spell, ms(1999), ms(3000));
    expect(prior.refs).toContain(effect);
    expect(complete(spell, ms(1999), ms(3000))).toEqual(prior);
    expect(complete(spell, ms(2000), ms(3001)).refs).not.toContain(effect);
    expect(previous(spell, ms(2000), ms(3001)).refs).toContain(effect);
    expect(complete(spell, ms(2001), ms(3002)).refs).not.toContain(effect);
    expect(previous(spell, ms(2001), ms(3002)).refs).toContain(effect);
  });

  it("finds a restatement between the original application and a later refresh or layer gain", () => {
    const batch = [2000, 2000, 2000, 2000, 2000, 2000];
    const layer = fixture([[applied, 500], [LogEvent.SPELL_AURA_APPLIED_DOSE, 2200, 2]], { resync: batch });
    const residual = fixture([[applied, 500], [remaining, 2200, 1], [refresh, 2200]],
      { resync: batch, paid: [2199] });
    for (const value of [layer, residual])
      expect(value(spell, ms(2500), ms(3501)).refs).not.toContain(effect);
  });

  it("uses original expiry, breaks the charge walk on loss, and orders a same-tick use by raw line", () => {
    const ended = fixture([[applied, 500], [LogEvent.SPELL_AURA_BROKEN, 600],
      [LogEvent.SPELL_AURA_APPLIED_DOSE, 900, 2]]);
    unpriced(ended);
    const paidFirst = fixture([[applied, 500]], { paid: [500], paidLine: 1 });
    const paidLater = fixture([[applied, 500]], { paid: [500], paidLine: 3 });
    expect(read(paidFirst).refs).toContain(effect);
    unpriced(paidLater);
    const residual = fixture([[applied, 500], [remaining, 901, 1], [refresh, 901]], { paid: [900] });
    expect(residual(spell, ms(30499), ms(31500)).refs).toContain(effect);
    expect(residual(spell, ms(30500), ms(31501)).refs).not.toContain(effect);
    const restatedAnchor = fixture([[applied, 500], [remaining, 901, 1], [refresh, 901]],
      { paid: [900], resync: 500 });
    unpriced(restatedAnchor);
  });

});

function shamanSwift(
  rows: [number, string, string?][],
  { spec = "262", talents = "[(94894,117491,1),(103620,127899,1)]",
    actor = who, clock = () => start as number | null } = {},
) {
  const rawPrefix = "12/9/2026 19:00:";
  const roster = `COMBATANT_INFO,${who},0,${"0,".repeat(26)}${spec},${talents},(),[],[],2500,0`;
  const stamp = (off: number) =>
    rawPrefix + String(Math.floor(off / 1000)).padStart(2, "0") + "." + String(off % 1000).padStart(3, "0") + "-5  ";
  const rawLines = [
    stamp(0) + "ARENA_MATCH_START,572,42,3v3,0",
    stamp(0) + roster,
    ...rows.map(([time, kind, id = "443454"]) => {
      if (kind === "ARENA_MATCH_END" || kind === "PLAYER_REGEN_ENABLED") return stamp(time) + kind;
      const main = kind === "SPELL_DISPEL" ? "Player-4" : kind === "SPELL_CAST_SUCCESS_OTHER" ? "Player-3" : actor;
      const event = kind === "SPELL_CAST_SUCCESS_OTHER" ? "SPELL_CAST_SUCCESS" : kind;
      const unitFields = `${main},nil,0x511,0x0,${actor},nil,0x511,0x0`;
      const fields = kind === "SPELL_DISPEL" ? "370,Purge,8,443454,Swiftness,8,BUFF" : id + ",Spell,8,BUFF";
      return stamp(time) + event + "," + unitFields + "," + fields;
    }),
  ];
  const auraEvents = rows.flatMap(([time, kind, id = "443454"], index) => {
    if (kind !== "SPELL_AURA_APPLIED" || id !== "443454") return [];
    const aura = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, ms(time), actor, actor, "BUFF");
    aura.logLine.lineIndex = index + 2;
    return [aura];
  });
  const unit = makeUnit(who, { spec: spec as CombatUnitSpec, info: { teamId: "0" }, auraEvents });
  const combat = { startTime: start, endTime: ms(59000), rawLines, units: { [who]: unit } } as unknown as AtomicArenaCombat;
  return buildActionTiming(combat, unit, clock);
}

const swift: [number, string, string?][] = [
  [1500, "SPELL_AURA_APPLIED"], [1501, "SPELL_CAST_SUCCESS"],
];

it("先祖迅捷只为已证专精的新起手提供零读条，引用本人激活和开场名册", () => {
  const read = shamanSwift(swift);
  expect(read("8004", ms(1510), ms(1511))).toMatchObject({
    code: "witnessed-instant-proc", earliestFinishMs: ms(1510), latestFinishMs: ms(1510),
    refs: expect.arrayContaining(["L2", "L3", "DB2:SpellEffect/1144546", "roster-relative-line:2"]),
  });
  expect(read.procTimes("8004", ms(1500), ms(1600))).toEqual([ms(1506)]);
  expect(read("8004", ms(1510), ms(1510)).code).toBe("no-time-before-deadline");
  expect(read("77472", ms(1510), ms(1511)).code).not.toBe("witnessed-instant-proc");
  const resto = shamanSwift(swift, { spec: "264" });
  expect(resto("77472", ms(1510), ms(1511)).code).toBe("witnessed-instant-proc");
  expect(resto("1064", ms(1510), ms(1511)).code).not.toBe("witnessed-instant-proc");
  expect(resto("8004", ms(1510), ms(1511)).code).not.toBe("witnessed-instant-proc");
});

it("先祖迅捷不越过断档、消费、先在读条、重报、撤销或同毫秒", () => {
  for (const rows of [
    [swift[0]],
    [[1499, "SPELL_CAST_SUCCESS_OTHER"], swift[0]],
    [[1480, "SPELL_CAST_START", "8004"], ...swift],
    [[1480, "SPELL_CAST_START", "188196"], ...swift],
    [...swift, [1510, "SPELL_CAST_START", "51514"]],
    [...swift, [1510, "SPELL_CAST_SUCCESS", "188443"]],
    [...swift, [1510, "SPELL_CAST_SUCCESS", "269352"]],
    [...swift, [1510, "SPELL_AURA_REFRESH"]],
    [...swift, [1510, "SPELL_AURA_REMOVED"]],
    [...swift, [1510, "SPELL_DISPEL"]],
    [...swift, [1510, "UNIT_DIED"]],
    [...swift, [1510, "PLAYER_REGEN_ENABLED"]],
    [...swift, [1510, "ARENA_MATCH_END"]],
    [...swift, ...[40, 41, 42, 43, 44, 45].map(id => [1510, "SPELL_AURA_APPLIED", String(id)])],
  ] as [number, string, string?][][]) {
    expect(shamanSwift(rows)("8004", ms(1510), ms(1511)).code, JSON.stringify(rows)).not.toBe("witnessed-instant-proc");
  }
  for (const opts of [
    { clock: () => null }, { clock: () => ms(1501) }, { spec: "263" },
    { talents: "[(103620,127899,1)]" }, { talents: "[(94894,117491,1),(94894,117491,1)]" },
  ]) expect(shamanSwift(swift, opts)("8004", ms(1510), ms(1511)).code).not.toBe("witnessed-instant-proc");
  expect(shamanSwift(swift)("8004", ms(1505), ms(1511)).code).not.toBe("witnessed-instant-proc");
  const past: [number, string, string?][] = [
    [1300, "SPELL_CAST_START", "8004"], [1450, "SPELL_CAST_SUCCESS", "8004"],
  ];
  expect(shamanSwift([...past, ...swift, [1511, "SPELL_AURA_REMOVED"]])("8004", ms(1510), ms(1511)).code)
    .toBe("witnessed-instant-proc");
});

it("先祖迅捷先记激活时，中间或同刻的消费及脱战可以撤回证明", () => {
  const activation: [number, string] = [1496, "SPELL_CAST_SUCCESS"];
  const applied: [number, string] = [1500, "SPELL_AURA_APPLIED"];
  const read = (rows: [number, string, string?][]) => shamanSwift(rows)("8004", ms(1510), ms(1511)).code;
  expect(read([activation, applied])).toBe("witnessed-instant-proc");
  expect(read([[1495, "SPELL_CAST_SUCCESS", "188443"], activation, applied])).toBe("witnessed-instant-proc");
  for (const rows of [
    [activation, [1497, "SPELL_CAST_SUCCESS", "188443"], applied],
    [[1496, "SPELL_CAST_SUCCESS", "188443"], activation, applied],
    [activation, [1498, "SPELL_CAST_START", "188443"], [1499, "SPELL_CAST_SUCCESS", "188443"], applied],
    [activation, [1497, "UNIT_DIED"], applied],
    [activation, [1497, "PLAYER_REGEN_ENABLED"], applied],
    [[1500, "SPELL_CAST_SUCCESS"], applied, [1500, "SPELL_CAST_SUCCESS", "188443"]],
  ] as [number, string, string?][][]) expect(read(rows), JSON.stringify(rows)).not.toBe("witnessed-instant-proc");
});

it("进行中的读条不读取未来完成，后到的撤销不倒填", () => {
  const prefix: [number, string, string?][] = [[1480, "SPELL_CAST_START", "99999"], ...swift];
  const full = shamanSwift([...prefix, [1520, "SPELL_CAST_SUCCESS", "99999"], [1530, "SPELL_AURA_REMOVED"]]);
  const cropped = shamanSwift(prefix);
  expect(full("8004", ms(1510), ms(1511))).toEqual(cropped("8004", ms(1510), ms(1511)));
  expect(full("8004", ms(1510), ms(1511)).code).not.toBe("witnessed-instant-proc");
  expect(full("8004", ms(1520), ms(1521)).code).not.toBe("witnessed-instant-proc");
  expect(full("8004", ms(1521), ms(1522)).code).toBe("witnessed-instant-proc");
  expect(full("8004", ms(1530), ms(1531)).code).not.toBe("witnessed-instant-proc");
  expect(shamanSwift([swift[0], [1506, "SPELL_CAST_SUCCESS"]])("8004", ms(1505), ms(1520)).code)
    .not.toBe("witnessed-instant-proc");
});
