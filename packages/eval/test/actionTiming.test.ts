import { ensureAnalysisData } from "@gladlog/analysis";
import { type AtomicArenaCombat, type CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeAuraEvent, makeSpellCastEvent, makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  buildActionTiming, castWorkMs,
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
  for (const [spell, period] of [["115175", 1000], ["370960", 1000]] as const) {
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
