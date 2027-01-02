import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { RESYNC_BATCH_SPAN_MS } from "@gladlog/analysis/src/utils/resyncBatch";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitSpec,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
  makeHealEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildVariableProbe } from "../scripts/roundState/actionVariable";

const actor = "Player-1",
  enemy = "Player-2";
const stamp = "11/30/2026 20:10:00.000-8";
const start = parseRawTimestamp(stamp)!;
const cast = (id: string, ms: number) =>
  makeSpellCastEvent(id, start + ms, actor, "player", actor);
function reading(id: string, ms: number) {
  return {
    id,
    name: id,
    kind: "other",
    state: "unknown",
    variableRecovery: true, basis: "冷却可能提前恢复",
    pressMs: start + ms,
    readyMs: null,
    returnWithinSlack: false,
    nextPressMs: null,
  } as const;
}
beforeAll(async () => {
  await ensureAnalysisData();
});
function cleanse(dispelMs?: number, since = 0, ms = 4000) {
  const id = "374251";
  const button = cast(id, 2000) as ISpellEvent;
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Evoker_Devastation,
    class: CombatUnitClass.Evoker,
    info: { talents: [{ id1: 93294, id2: 115602, count: 1 }], pvpTalents: [] },
    spellCastEvents: [button],
    actionOut:
      dispelMs === undefined
        ? []
        : [
            makeAuraEvent(
              LogEvent.SPELL_DISPEL,
              id,
              start + dispelMs,
              actor,
              actor,
            ),
          ],
  });
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [actor]: u },
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(
    id,
    start + ms,
    button,
    reading(id, 2000),
    start + since,
  );
}
function steed(
  team = "1",
  roster = true,
  granted = false,
  choice?: number,
  spiralAt?: number,
) {
  const id = "190784";
  const button = cast(id, 6000) as ISpellEvent;
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Paladin_Retribution,
    class: CombatUnitClass.Paladin,
    info: {
      teamId: "0",
      talents: [
        { id1: 81632, id2: 102625, count: 1 },
        { id1: 81605, id2: 102592, count: 1 },
      ],
      pvpTalents: [],
    },
    spellCastEvents: [cast(id, 2000), button],
    auraEvents: granted
      ? [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "375253",
            start + 39000,
            enemy,
            actor,
            "BUFF",
          ),
        ]
      : [],
  });
  const other = makeUnit(enemy, {
    spec: CombatUnitSpec.Evoker_Devastation,
    class: CombatUnitClass.Evoker,
    info: {
      teamId: team,
      talents: choice === undefined ? [] : [{ id1: 93351, id2: choice, count: 1 }],
      pvpTalents: [],
    },
    spellCastEvents: spiralAt === undefined
      ? []
      : [makeSpellCastEvent("374968", start + spiralAt, enemy, "other", enemy)],
  });
  const rawLines = [
    stamp + "  ARENA_MATCH_START,572,42,3v3,0",
    stamp + "  COMBATANT_INFO," + actor + ",0,0",
    ...(roster
      ? [stamp + "  COMBATANT_INFO," + enemy + "," + team + ",0"]
      : []),
  ];
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [actor]: u, [enemy]: other },
    rawLines,
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(
    id,
    start + 40000,
    button,
    reading(id, 6000),
    start,
  );
}
describe("variable cooldown prefix proofs", () => {
  it("an unreleased cleanse leaves the charge available after the event batch", () => {
    const free = cleanse();
    expect(free).toMatchObject({ state: "supported" });
    expect(cleanse(4001)?.code).toBe(free?.code);
    expect(cleanse(2049)?.state).not.toBe("supported");
    expect(cleanse(undefined, 0, 2025)).toBeUndefined();
    expect(cleanse(undefined, 1000)).toBeUndefined();
  });
  it("only eliminates an allied source with a witnessed mutually exclusive talent", () => {
    const choice = 125610;
    expect(steed("0", true, false, choice)).toMatchObject({
      state: "restricted",
      code: "variable-prefix-estimate",
      refs: expect.arrayContaining([
        "roster-relative-line:2",
        "spatial-paradox-relative-line:3:Player-2/406732",
      ]),
    });
    // (a Time Spiral of the ally's later in the round says they have it)
    expect(steed("0", true, false, choice, 40001)?.state ?? "unknown").toBe("unknown");
    expect(steed("0", true, false, choice, 39000)?.state ?? "unknown").toBe("unknown");
    expect(steed("0", true, true, choice)?.state ?? "unknown").toBe("unknown");
    expect(steed("0", false, false, choice)?.state ?? "unknown").toBe("unknown");
    expect(steed("0", true, false, 115666)?.state ?? "unknown").toBe("unknown");
    expect(steed("0", true, false, 0)?.state ?? "unknown").toBe("unknown");
    expect(steed("?", true, false, choice)?.state ?? "unknown").toBe("unknown");
  });
  it("requires witnessed opposing teams without a known alternate choice", () => {
    expect(steed()).toMatchObject({
      state: "restricted",
      code: "variable-prefix-estimate",
      refs: expect.arrayContaining([
        "roster-relative-line:2",
        "opponent-relative-line:3:Player-2",
      ]),
    });
    expect(steed("0")?.state ?? "unknown").toBe("unknown");
    expect(steed("1", false)?.state ?? "unknown").toBe("unknown");
    expect(steed("1", true, true)?.state ?? "unknown").toBe("unknown");
    expect(steed("?")?.state ?? "unknown").toBe("unknown");
  });
});

describe("Obsidian Scales stock", () => {
  const id = "363916";
  function stock(at: number, opts: {
    rate?: string;
    source?: string;
    roster?: string;
    selection?: string;
    gap?: boolean;
    missing?: boolean;
    refresh?: boolean;
    duplicate?: boolean;
    timeSkip?: boolean;
    noLine?: boolean;
    offset?: number;
    actorSpec?: CombatUnitSpec;
    flow?: number;
    hero?: number;
    early?: boolean;
  } = {}) {
    const times = opts.early ? [3000, 31000, 92000] : [3000, 31000];
    const buttons = times.map((t) => cast(id, t) as ISpellEvent);
    if (opts.noLine) delete buttons[0]!.logLine.lineIndex;
    const marker = (t: number) => makeAuraEvent(
      opts.refresh ? LogEvent.SPELL_AURA_REFRESH : LogEvent.SPELL_AURA_APPLIED, id,
      start + t + (opts.offset ?? 0), opts.source ?? actor, actor, "BUFF",
    );
    const spec = opts.actorSpec ?? CombatUnitSpec.Evoker_Devastation;
    const talents = [
      { id1: 93289, id2: 115597, count: 1 },
      ...(opts.flow ? [{ id1: 93256, id2: 115560, count: opts.flow }] : []),
      ...(opts.hero ? [{ id1: 99826, id2: opts.hero, count: 1 }] : []),
    ];
    const selection = talents.map(t => "(" + [t.id1, t.id2, t.count].join(",") + ")").join(",");
    const unit = makeUnit(actor, {
      spec, class: CombatUnitClass.Evoker,
      info: { teamId: "0", talents, pvpTalents: [] },
      spellCastEvents: [...buttons, ...(opts.timeSkip ? [cast("404977", 35000)] : [])],
      auraEvents: [
        ...(opts.missing ? [] : [marker(3000)]),
        ...(opts.duplicate ? [marker(3001)] : []),
        ...times.slice(1).map(marker),
        ...(opts.rate ? [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, opts.rate,
          start + 36000, actor, actor, "BUFF")] : []),
      ],
    });
    const roster = stamp + "  COMBATANT_INFO," + actor + ",0," + "0,".repeat(22)
      + spec + ",[" + (opts.selection ?? selection) + "],(),[],[" + (opts.roster ?? "Player-2,465,1") + "],0,0";
    const combat = {
      startTime: start, endTime: start + 200000, units: { [actor]: unit },
      rawLines: [stamp + "  ARENA_MATCH_START,572,42,3v3,0", roster], startInfo: { bracket: "3v3" },
    } as unknown as AtomicArenaCombat;
    return buildVariableProbe(combat, unit)(
      id, start + at, buttons.at(-1), reading(id, times.at(-1)!), start + (opts.gap ? 1 : 0),
    );
  }
  it("requires two direct spends and shortens each recharge before checking the boundary", () => {
    expect(stock(90499)).toMatchObject({
      state: "restricted", code: "variable-prefix-estimate",
      refs: expect.arrayContaining(["DB2:SpellEffect/1001807", "roster-relative-line:2"]),
    });
    expect(stock(90500)?.code).not.toBe("variable-prefix-estimate");
    expect(stock(93001)?.state).toBe("supported");
    expect(stock(90000, { offset: 100 })?.state).toBe("restricted");
  });
  it("credits full Flow State even outside witnessed uptime and retains the faster corpus floor", () => {
    const flow = { actorSpec: CombatUnitSpec.Evoker_Preservation, flow: 2, hero: 123332 };
    // First charge at 3 s + (84.4 - 2) / 1.1, allowing another 500 ms.
    for (const rate of [undefined, "390148"]) {
      expect(stock(77409, { ...flow, rate })).toMatchObject({
        state: "restricted", code: "variable-prefix-estimate",
        refs: expect.arrayContaining(["max-rate:390148/1.1", "floor:84.4s"]),
      });
      expect(stock(77410, { ...flow, rate })?.code).not.toBe("variable-prefix-estimate");
    }
    for (const bad of [
      { hero: 0 }, { hero: 123335 }, { flow: 0 }, { flow: 1 }, { rate: "431698" },
      { timeSkip: true }, { missing: true }, { selection: "(93289,115597,1)" },
      { roster: actor + ",431698,1" }, { gap: true }, { duplicate: true },
    ]) expect(stock(77409, { ...flow, ...bad })?.code).not.toBe("variable-prefix-estimate");
  });
  it("does not extrapolate across loss of evidence, contradictory spends or rate changes", () => {
    for (const opts of [
      { selection: "" }, { selection: "(93289,0,1)" }, { gap: true }, { roster: "" }, { missing: true }, { duplicate: true }, { refresh: true },
      { source: enemy }, { offset: 101 }, { noLine: true }, { timeSkip: true },
      { actorSpec: CombatUnitSpec.Evoker_Preservation },
      { actorSpec: CombatUnitSpec.Evoker_Augmentation },
    ]) expect(stock(90000, opts)?.code).not.toBe("variable-prefix-estimate");
    for (const rate of ["404977", "390148", "431698"]) {
      expect(stock(90000, { rate })?.code).not.toBe("variable-prefix-estimate");
      expect(stock(90000, { roster: actor + "," + rate + ",1" })?.code)
        .not.toBe("variable-prefix-estimate");
    }
    expect(stock(165000, { early: true })?.code).not.toBe("variable-prefix-estimate");
  });
});

function afterSpiral({
  team = "0", source = enemy, endMs = 7504, since = 0, duration = 47500,
  next = 60000, secondTeam = "1", paid = 27155, choice = 115666,
  reversed = false,
} = {}) {
  const id = "190784";
  const trigger = (ms: number) => makeSpellCastEvent("374968", start + ms, enemy, "evoker", enemy);
  const spiral = trigger(7300);
  const grant = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "375253", start + 7301, enemy, actor, "BUFF");
  const free = cast(id, 7500);
  const end = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "375253", start + endMs, source, actor, "BUFF");
  if (reversed) end.logLine.lineIndex = free.logLine.lineIndex - 1;
  const first = cast(id, paid);
  const last = cast(id, 34268) as ISpellEvent;
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Paladin_Retribution,
    class: CombatUnitClass.Paladin,
    info: {
      teamId: "0",
      talents: [
        { id1: 81632, id2: 102625, count: 1 },
        { id1: 81605, id2: 102592, count: 1 },
      ],
      pvpTalents: [],
    },
    spellCastEvents: [free, first, last],
    auraEvents: [grant, end],
  });
  const other = makeUnit(enemy, {
    spec: CombatUnitSpec.Evoker_Devastation,
    class: CombatUnitClass.Evoker,
    info: { teamId: team, talents: [{ id1: 93351, id2: choice, count: 1 }], pvpTalents: [] },
    spellCastEvents: [spiral, trigger(next)],
  });
  const third = "Player-3";
  const rival = makeUnit(third, {
    spec: CombatUnitSpec.Evoker_Preservation,
    class: CombatUnitClass.Evoker,
    info: { teamId: secondTeam, talents: [], pvpTalents: [] },
  });
  const combat = {
    startTime: start,
    endTime: start + 120000,
    units: { [actor]: u, [enemy]: other, [third]: rival },
    rawLines: [
      stamp + "  ARENA_MATCH_START,572,42,3v3,0",
      stamp + "  COMBATANT_INFO," + actor + ",0,0",
      stamp + "  COMBATANT_INFO," + enemy + "," + team + ",0",
      stamp + "  COMBATANT_INFO," + third + "," + secondTeam + ",0",
    ],
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(id, start + duration, last, reading(id, 34268), start + since);
}

it("starts with full Steed stock after a witnessed free press and requires the ally's timer too", () => {
  expect(afterSpiral()).toMatchObject({
    state: "restricted",
    code: "variable-prefix-floor",
    refs: expect.arrayContaining(["fullStockFrom:" + (start + 8004),
      "spiral-source:" + enemy, "spiral-relative-line:3:" + enemy, "opponent-relative-line:4:Player-3"]),
  });
  expect(afterSpiral({ next: 47501 })?.state).toBe("restricted");
  for (const args of [
    { team: "1" }, { secondTeam: "0" }, { secondTeam: "?" }, { source: actor },
    { choice: 125610 }, { since: 1 }, { endMs: 7551 }, { reversed: true },
    { next: 47500 }, { next: 47000 }, { paid: 8004 }, { duration: 75000 },
  ]) expect(afterSpiral(args)?.state, JSON.stringify(args)).not.toBe("restricted");
});

// 8a8c9ea9 r1: a Steed paid after a Time Spiral one printed no "back" for the
// rest of the round; 45 s after the first paid press a charge is back
it("一次免费再按不让之后付费的按键没有价", () => {
  for (const duration of [34269, 70000])
    expect(afterSpiral({ duration }), String(duration)).toMatchObject({
      state: "unknown",
      code: duration === 34269 ? "variable-just-pressed" : "variable-priced",
      readyMs: start + 27155 + 45000,
    });
});

function singleSteed({
  query = 47500, next = 80000, extra = "", marker = true, reversed = false,
  rival = false, later = false, secondGrant = false, incomplete = false,
  spec = CombatUnitSpec.Paladin_Retribution, rate = "", rawExtra = "", compressed = false,
} = {}) {
  const id = "190784";
  const trigger = (ms: number) => makeSpellCastEvent("374968", start + ms, enemy, "evoker", enemy);
  const source = trigger(7300);
  const aura = (spell: string, at: number, from = actor) =>
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, spell, start + at, from, actor, "BUFF");
  const grant = aura("375253", 7301, enemy);
  const freeReceipt = aura("221883", 7500);
  const free = cast(id, 7500);
  const end = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "375253", start + 7500, enemy, actor, "BUFF");
  const receipt = aura("221883", 34268);
  const paid = cast(id, 34268) as ISpellEvent;
  if (reversed) receipt.logLine.lineIndex = paid.logLine.lineIndex! + 1;
  const u = makeUnit(actor, {
    spec, class: CombatUnitClass.Paladin,
    info: { teamId: "0", talents: [{ id1: 81632, id2: 102625, count: 1 }], pvpTalents: [] },
    spellCastEvents: [free, paid, ...(later ? [cast(id, query)] : [])],
    auraEvents: [grant, freeReceipt, end, ...(marker ? [receipt] : []),
      ...(secondGrant ? [aura("375253", query, enemy)] : []),
      ...(rate ? [aura(rate, 40000, enemy)] : [])],
  });
  const giver = makeUnit(enemy, {
    spec: CombatUnitSpec.Evoker_Devastation, class: CombatUnitClass.Evoker,
    info: { teamId: "0", talents: [{ id1: 93351, id2: 115666, count: 1 }], pvpTalents: [] },
    spellCastEvents: [source, trigger(next)],
  });
  const units = [u, giver, ...Array.from({ length: 4 }, (_, i) => {
    const role = i === (rival ? 1 : 0) ? extra : "";
    return makeUnit("Player-" + (i + 3), {
      class: role === "steed" ? CombatUnitClass.Paladin : role === "spiral" ? CombatUnitClass.Evoker : CombatUnitClass.Priest,
      spec: role === "steed" ? CombatUnitSpec.Paladin_Holy : role === "spiral" ? CombatUnitSpec.Evoker_Preservation : CombatUnitSpec.Priest_Holy,
      info: { teamId: i === 0 ? "0" : "1" },
    });
  })];
  const combat = {
    startTime: start, endTime: start + 120000,
    units: Object.fromEntries(units.map(v => [v.id, v])),
    startInfo: { bracket: "3v3" },
    rawLines: [stamp + "  ARENA_MATCH_START,572,42,3v3,0", ...units.slice(0, incomplete ? 5 : 6).map(v =>
      stamp + "  COMBATANT_INFO," + v.id + "," + v.info!.teamId + "," + "0,".repeat(22) + v.spec + ",[" +
      (v === u ? "(81632,102625,1)" + rawExtra : v === giver ? "(93351,115666,1)" : "") + "],(),[],[],0,0")],
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u, () => compressed)(id, start + query, paid, reading(id, 34268), start);
}

it("prices one paid Retribution Steed after an independently consumed Spiral", () => {
  expect(singleSteed()).toMatchObject({
    state: "restricted", code: "variable-prefix-floor",
    refs: expect.arrayContaining(["spiral-relative-line:3:" + enemy, "teammate-relative-line:4:Player-3"]),
  });
  for (const extra of ["spiral", "steed"])
    expect(singleSteed({ extra, rival: true })?.state).toBe("restricted");
  for (const args of [
    { extra: "steed" }, { extra: "spiral" }, { incomplete: true },
    { rawExtra: ",(81605,102592,1)" }, { rawExtra: ",(103857,128253,1)" },
    { marker: false }, { reversed: true }, { next: 47500 }, { secondGrant: true },
    { later: true }, { compressed: true }, { rate: "328622" }, { spec: CombatUnitSpec.Paladin_Holy },
    { query: 70268 }, { query: 66000, rate: "381752" },
  ]) expect(singleSteed(args)?.state, JSON.stringify(args)).not.toBe("restricted");
  expect(singleSteed({ query: 66000 })?.state).toBe("restricted");
});

function unaidedSteed({
  query = 47499, times = [5000, 23000], single = false, ally = "", rival = false,
  missing = false, duplicate = false, reverse = false, lag = 0, incomplete = false, refresh = false,
  rawExtra = "", carrier = "", opening = "", compressed = false, gap = false, later = false,
} = {}) {
  const id = "190784";
  const talents = [{ id1: 81632, id2: 102625, count: 1 }];
  if (!single) talents.push({ id1: 81605, id2: 102592, count: 1 });
  const receipt = (t: number) => makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED, "221883", start + t, actor, actor, "BUFF",
  );
  const pairs = times.map(t => ({ aura: receipt(t - lag), press: cast(id, t) as ISpellEvent }));
  if (refresh) pairs[0]!.aura.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  if (reverse) pairs[0]!.aura.logLine.lineIndex = pairs[0]!.press.logLine.lineIndex! + 1;
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Paladin_Retribution, class: CombatUnitClass.Paladin,
    info: { teamId: "0", talents, pvpTalents: [] },
    spellCastEvents: [...pairs.map(v => v.press), ...(later ? [cast(id, query)] : [])],
    auraEvents: [...pairs.slice(missing ? 1 : 0).map(v => v.aura),
      ...(duplicate ? [receipt(times[0]!)] : []),
      ...(carrier ? [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, carrier, start + query, enemy, actor, "BUFF")] : [])],
  });
  const units = [u, ...Array.from({ length: 5 }, (_, i) => {
    const role = i === (rival ? 2 : 0) ? ally : "";
    return makeUnit("Player-" + (i + 2), {
      class: role === "horse" ? CombatUnitClass.Paladin : role === "dragon" ? CombatUnitClass.Evoker : CombatUnitClass.Priest,
      spec: role === "horse" ? CombatUnitSpec.Paladin_Holy : role === "dragon" ? CombatUnitSpec.Evoker_Preservation : CombatUnitSpec.Priest_Holy,
      info: { teamId: i < 2 ? "0" : "1" },
    });
  })];
  const selection = talents.map(t => "(" + [t.id1, t.id2, t.count].join(",") + ")").join(",");
  const combat = {
    startTime: start, endTime: start + 160000,
    units: Object.fromEntries(units.map(v => [v.id, v])),
    startInfo: { bracket: "3v3" },
    rawLines: [stamp + "  ARENA_MATCH_START,572,42,3v3,0", ...units.slice(0, incomplete ? 5 : 6).map(v =>
      stamp + "  COMBATANT_INFO," + v.id + "," + v.info!.teamId + "," + "0,".repeat(22) + v.spec + ",[" +
      (v === u ? selection + rawExtra : "") + "],(),[],[" + (v === u ? opening : "") + "],0,0")],
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u, () => compressed)(
    id, start + query, pairs.at(-1)!.press, reading(id, times.at(-1)!), start + Number(gap),
  );
}

it("uses the first spent Steed as the recharge origin and admits an earlier adjacent mount", () => {
  const expected = { state: "restricted", code: "variable-prefix-estimate",
    refs: expect.arrayContaining(["roster-relative-line:2", "DB2:SpellCategory/1662", "capacity:2"]),
  };
  expect(unaidedSteed()).toMatchObject(expected);
  expect(unaidedSteed({ lag: 1, query: 47498 })).toMatchObject(expected);
  expect(unaidedSteed({ lag: 1 })?.state).not.toBe("restricted");
  expect(unaidedSteed({ query: 47500 })?.state).not.toBe("restricted");
  expect(unaidedSteed({ single: true, times: [5000] })).toMatchObject({
    state: "restricted", refs: expect.arrayContaining(["capacity:1"]),
  });
  for (const ally of ["horse", "dragon"])
    expect(unaidedSteed({ ally, rival: true })).toMatchObject(expected);
});

it("rejects outside Steed grants, broken receipts and unexplained charge re-anchors", () => {
  for (const args of [
    { ally: "horse" }, { ally: "dragon" }, { incomplete: true }, { missing: true },
    { duplicate: true }, { reverse: true }, { lag: 2 }, { compressed: true }, { gap: true },
    { refresh: true }, { times: [5000, 5749] },
    { rawExtra: ",(103857,128253,1)" }, { later: true },
    { times: [5000, 23000, 42000], query: 83500 },
  ]) expect(unaidedSteed(args)?.state, JSON.stringify(args)).not.toBe("restricted");
  for (const carrier of ["381752", "375253", "328622"]) {
    expect(unaidedSteed({ carrier })?.state).not.toBe("restricted");
    expect(unaidedSteed({ opening: enemy + "," + carrier + ",1" })?.state).not.toBe("restricted");
  }
});

// A pair of complete receipts does not calibrate recharge inside the
// existing error allowance. Keep the earlier candidate unresolved.
function frostBarrier() {
  const id = "11426";
  const casts = [17658, 22776].map((t) => cast(id, t));
  const auras = [
    [17658, 21657], [22775, 24323],
  ].flatMap(([on, off]) => [
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, start + on!, actor, actor, "BUFF"),
    makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, id, start + off!, actor, actor, "BUFF"),
  ]);
  const actionOut = [...casts, ...auras].sort((a, b) => a.timestamp - b.timestamp);
  actionOut.forEach((row, i) => { row.logLine.lineIndex = 10 + i; });
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Mage_Frost, class: CombatUnitClass.Mage,
    info: {
      teamId: "0",
      talents: [
        { id1: 62117, id2: 80176, count: 1 },
        { id1: 108655, id2: 134185, count: 1 },
        { id1: 62091, id2: 80147, count: 1 },
      ],
      pvpTalents: [],
    },
    spellCastEvents: casts,
    auraEvents: auras,
    actionOut,
  });
  const combat = {
    startTime: start, endTime: start + 60000,
    units: { [actor]: u }, rawLines: [],
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(id, start + 34781,
    casts.at(-1) as ISpellEvent, reading(id, 22776), start);
}

it("does not narrow the Ice Barrier allowance on paired removals alone", () => {
  // the ledger's price travels with the answer, which stays unknown
  expect(frostBarrier()).toMatchObject({ state: "unknown", code: "variable-priced", readyMs: expect.any(Number) });
});

function hoverAfterSpiral({
  allyGrant = false, grantAt = 7300, endAt = 7504, gap = 0, triggerLine = 11, receipt = true,
  team = "1", resetAt = 0, query = 41000, another = 0, rate = false,
  spec = CombatUnitSpec.Evoker_Devastation,
} = {}) {
  const id = "358267";
  const source = allyGrant ? enemy : actor;
  const grant = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "375234", start + grantAt, source, actor, "BUFF");
  const trigger = makeSpellCastEvent("374968", start + 7300, source, "evoker", source);
  const free = cast(id, 7500);
  const end = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "375234", start + endAt, source, actor, "BUFF");
  const on = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, start + 27155, actor, actor, "BUFF");
  const first = cast(id, 27155);
  const refresh = makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, id, start + 34268, actor, actor, "BUFF");
  const last = cast(id, 34268);
  [grant, trigger, free, end, on, first, refresh, last].forEach((e, i) => { e.logLine.lineIndex = 10 + i; });
  trigger.logLine.lineIndex = triggerLine;
  const u = makeUnit(actor, {
    spec, class: CombatUnitClass.Evoker,
    info: {
      teamId: "0",
      talents: [
        { id1: 93351, id2: 115666, count: 1 },
        { id1: 93352, id2: 115667, count: 1 },
      ],
      pvpTalents: [],
    },
    spellCastEvents: [...(allyGrant ? [] : [trigger]), free, first, last, ...(resetAt ? [cast("357210", resetAt)] : []),
      ...(another ? [cast("374968", another)] : [])],
    auraEvents: [grant, end, on, ...(receipt ? [refresh] : []),
      ...(rate ? [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "404977", start + 36000, actor, actor, "BUFF")] : [])],
  });
  const teammate = allyGrant ? makeUnit(enemy, {
    spec: CombatUnitSpec.Evoker_Preservation, class: CombatUnitClass.Evoker,
    info: { teamId: team, talents: [{ id1: 93351, id2: 115666, count: 1 }], pvpTalents: [] },
    spellCastEvents: [trigger],
  }) : makeUnit(enemy, {
    spec: CombatUnitSpec.Paladin_Holy, class: CombatUnitClass.Paladin,
    info: { teamId: team, talents: [], pvpTalents: [] },
  });
  const combat = {
    startTime: start, endTime: start + 120000,
    units: { [actor]: u, [enemy]: teammate },
    rawLines: [
      stamp + "  ARENA_MATCH_START,572,42,3v3,0",
      stamp + "  COMBATANT_INFO," + actor + ",0,0",
      stamp + "  COMBATANT_INFO," + enemy + "," + team + ",0",
    ],
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(id, start + query, last as ISpellEvent, reading(id, 34268), start + gap);
}

it("bounds two paid Hover casts after a consumed self grant, allowing stacked acceleration", () => {
  expect(hoverAfterSpiral()).toMatchObject({
    state: "restricted", code: "variable-prefix-floor",
    refs: expect.arrayContaining(["L10", "L11", "L12", "L13", "L14", "L15", "L16", "L17",
      "fullStockFrom:" + (start + 27155), "spiral-source:" + actor]),
  });
  for (const args of [
    { allyGrant: true, team: "0" }, { grantAt: 7299 }, { triggerLine: 12 }, { gap: 1 }, { endAt: 7551 }, { receipt: false },
    { team: "0" }, { team: "?" }, { query: 48000 }, { resetAt: 41000 }, { resetAt: 30000 },
    { another: 41000 }, { rate: true }, { spec: CombatUnitSpec.Evoker_Augmentation },
  ]) expect(hoverAfterSpiral(args)?.state, JSON.stringify(args)).not.toBe("restricted");
  expect(hoverAfterSpiral({ resetAt: 41001 })?.state).toBe("restricted");
  expect(hoverAfterSpiral({ query: 45468 })?.state).toBe("restricted");
  expect(hoverAfterSpiral({ query: 45469 })?.state).not.toBe("restricted");
});

function closePair({
  hover = false, at = 8000, delta = 750, gap = 0, receiver = actor,
  source = actor, aura = "", query = 11000, grant = false,
  second = true, offset = 0, receiptLine = 20,
} = {}) {
  const id = hover ? "358267" : "190784";
  const effect = hover ? id : "221883";
  const first = cast(id, at) as ISpellEvent;
  const again = cast(id, at + delta) as ISpellEvent;
  const applied = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED, effect, start + at - 1, actor, actor, "BUFF",
  );
  const refresh = makeAuraEvent(
    LogEvent.SPELL_AURA_REFRESH, aura || effect, start + at + delta + offset,
    source, receiver, "BUFF",
  );
  const free = makeAuraEvent(
    LogEvent.SPELL_AURA_APPLIED, hover ? "375234" : "375253",
    start + at + 200, enemy, actor, "BUFF",
  );
  applied.logLine.lineIndex = 10;
  first.logLine.lineIndex = 11;
  refresh.logLine.lineIndex = receiptLine;
  again.logLine.lineIndex = 21;
  const u = makeUnit(actor, {
    spec: hover ? CombatUnitSpec.Evoker_Devastation : CombatUnitSpec.Paladin_Retribution,
    class: hover ? CombatUnitClass.Evoker : CombatUnitClass.Paladin,
    info: {
      teamId: "0",
      talents: hover ? [
        { id1: 93351, id2: 115666, count: 1 },
        { id1: 93352, id2: 115667, count: 1 },
      ] : [
        { id1: 81632, id2: 102625, count: 1 },
        { id1: 81605, id2: 102592, count: 1 },
      ],
      pvpTalents: [],
    },
    spellCastEvents: second ? [first, again] : [first],
    auraEvents: grant ? [applied, free, refresh] : [applied, refresh],
  });
  const combat = {
    startTime: start, endTime: start + 90000,
    units: { [actor]: u }, startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(
    id, start + query, first, reading(id, at + delta), start + gap,
  );
}

it("requires separate paid presses and matching receipts inside the tick filter", () => {
  expect(closePair()).toMatchObject({
    state: "restricted", code: "variable-prefix-floor",
    refs: expect.arrayContaining(["L10", "L11", "L20", "L21"]),
  });
  for (const option of [
    { source: enemy }, { receiver: enemy }, { aura: "276112" },
    { grant: true }, { gap: 1 }, { second: false }, { offset: 51 },
    { query: 8750 }, { query: 8800 + RESYNC_BATCH_SPAN_MS }, { delta: 1050 }, { delta: 100 },
    { at: 1000 }, { receiptLine: 10 }, { receiptLine: 21 }, { query: 65000 },
  ]) expect(closePair(option), JSON.stringify(option)).toBeUndefined();
});

it("keeps Hover's independent button recovery and the tick filter boundaries", () => {
  for (const delta of [400, 999, 1050])
    expect(closePair({ hover: true, delta })).toBeUndefined();
  for (const delta of [1000, 1049])
    expect(closePair({ hover: true, delta })?.code).toBe("variable-prefix-floor");
});

function pricedPair(id: string, {
  delta = 865, target = enemy, split = false, missing = false, wrongUnit = false,
  cost = 1, energy = false, amount = 1, before = false, other = false,
} = {}) {
  const ice = id === "11426";
  const heal = id === "2050";
  const dest = ice ? actor : target;
  const casts = [8000, 8000 + delta].map((ms, i) => {
    const row = makeSpellCastEvent(id, start + ms, i && split ? actor : dest, "player", actor);
    row.logLine.lineIndex = i ? 21 : 11;
    row.powerCosts = [{
      type: energy ? CombatUnitPowerType.Energy : CombatUnitPowerType.Mana, cost,
    }];
    return row;
  });
  const receipts = [8000, 8000 + delta].map((ms, i) => {
    const receiver = i && other ? "Player-3" : dest;
    const row = heal
      ? { ...makeHealEvent(start + ms, actor, amount), spellId: id, destUnitId: receiver }
      : makeAuraEvent(i ? LogEvent.SPELL_AURA_REFRESH : LogEvent.SPELL_AURA_APPLIED,
          id, start + ms, actor, receiver, "BUFF");
    row.logLine.lineIndex = (i ? 21 : 11) + (before ? -1 : 1);
    return row;
  });
  const talents = ice ? [
    { id1: 62117, id2: 80176, count: 1 },
    { id1: 108655, id2: 134185, count: 1 },
    { id1: 62091, id2: 80147, count: 1 },
  ] : [heal ? { id1: 82610, id2: 103743, count: 1 } : { id1: 82588, id2: 103714, count: 1 }];
  const u = makeUnit(actor, {
    class: ice ? CombatUnitClass.Mage : CombatUnitClass.Priest,
    spec: ice ? CombatUnitSpec.Mage_Frost :
      heal ? CombatUnitSpec.Priest_Holy : CombatUnitSpec.Priest_Discipline,
    info: { teamId: "0", talents, pvpTalents: [] },
    spellCastEvents: casts, healOut: heal ? receipts : [],
    auraEvents: ice || wrongUnit ? receipts : [],
  });
  const ally = makeUnit(target, { auraEvents: heal || wrongUnit ? [] : receipts });
  const combat = {
    startTime: start, endTime: start + 90000,
    units: { [actor]: u, ...(missing ? {} : { [target]: ally }) },
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(
    id, start + 11000, casts[0] as ISpellEvent, reading(id, 8000 + delta), start,
  );
}

it("vetoes short global pairs and checks the mana cost of each press", () => {
  for (const id of ["2050", "11426"]) {
    expect(pricedPair(id, { delta: 750 })?.code, id).toBe("variable-prefix-floor");
    expect(pricedPair(id, { delta: 749 })).toBeUndefined();
    expect(pricedPair(id, { cost: 0 })).toBeUndefined();
    expect(pricedPair(id, { energy: true })).toBeUndefined();
  }
});

it("binds both receipts to the actual ally and checks direct healing order", () => {
  for (const id of ["2050", "33206"]) {
    expect(pricedPair(id), id).toMatchObject({
      code: "variable-prefix-floor", refs: expect.arrayContaining(["L11", "L12", "L21", "L22"]),
    });
    for (const change of [
      { target: "Pet-1" }, { split: true }, { missing: true }, { other: true },
      { cost: 0 }, { energy: true },
    ]) expect(pricedPair(id, change), JSON.stringify(change)).toBeUndefined();
  }
  expect(pricedPair("2050", { before: true })).toBeUndefined();
  expect(pricedPair("2050", { amount: 0 })).toBeUndefined();
  expect(pricedPair("33206", { wrongUnit: true })).toBeUndefined();
});

function cocoonBatch({
  target = actor, source = actor, cost = 6000, query = 12000, timing = -1,
  prior = false, duplicate = false, wrong = false, hero = true, foreign = false,
  mixed = false, swapped = false, missing = false, compressed = false,
} = {}) {
  const id = "116849";
  const button = makeSpellCastEvent(id, start + 8000, target, "player", actor);
  button.logLine.lineIndex = 16;
  button.powerCosts = [{ type: CombatUnitPowerType.Mana, cost }];
  const rows = ["119611", "124682", wrong ? "17" : "388513", "451452", id, "451514"]
    .map((spell, i) => {
      const row = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, spell,
        start + 8000 + (i === 5 ? 0 : timing), i === 2 ? source : actor, actor, "BUFF");
      row.logLine.lineIndex = 11 + i + +(i === 5);
      return row;
    });
  if (swapped) rows[4]!.logLine.lineIndex = 18;
  if (missing) delete rows[2]!.logLine.lineIndex;
  if (foreign) rows[5]!.srcUnitId = enemy;
  if (prior) {
    const old = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "119611", start + 7000, actor, actor, "BUFF");
    old.logLine.lineIndex = 9;
    rows.unshift(old);
  }
  const u = makeUnit(actor, {
    class: CombatUnitClass.Monk,
    spec: CombatUnitSpec.Monk_Mistweaver,
    info: { teamId: "0", talents: [
      { id1: 101096, id2: 124875, count: 1 },
      { id1: 101098, id2: 124878, count: 1 },
      ...(hero ? [{ id1: 101223, id2: 125033, count: 1 }] : []),
      ...(mixed ? [{ id1: 110067, id2: 136562, count: 1 }] : []),
    ], pvpTalents: [] },
    spellCastEvents: duplicate ? [button, button] : [button],
    auraEvents: rows,
  });
  const combat = {
    startTime: start, endTime: start + 120000, units: { [actor]: u },
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u, () => compressed)(
    id, start + query, button as ISpellEvent, reading(id, 8000), start,
  );
}

it("retains the paid self Cocoon cooldown when six fresh buffs arrive together", () => {
  const result = cocoonBatch();
  expect(result?.state).toBe("restricted");
  expect(result?.refs).toEqual(expect.arrayContaining(["L11", "L12", "L13", "L14", "L15", "L16", "L17"]));
  expect(cocoonBatch({ query: 8006 })?.state).toBe("restricted");
  expect(cocoonBatch({ query: 95999 })?.state).toBe("restricted");
});

it("does not authorize a charge or override ambiguous self-cast batches", () => {
  for (const opts of [
    { target: enemy }, { source: enemy }, { cost: 0 }, { foreign: true }, { prior: true },
    { mixed: true }, { swapped: true }, { missing: true }, { duplicate: true }, { hero: false },
    { wrong: true }, { timing: 1 }, { query: 8005 }, { query: 96000 }, { query: 98000 },
    { compressed: true },
  ]) expect(cocoonBatch(opts), JSON.stringify(opts)).toBeUndefined();
});

it("没有独立回执的瞄准射击只撤回急速射击的冷却否定", () => {
  function query(at: number, talent = true, failed = false) {
    const press = cast("257044", 5000) as ISpellEvent;
    const aimed = cast("19434", at);
    if (failed) aimed.logLine.event = LogEvent.SPELL_CAST_FAILED;
    const u = makeUnit(actor, {
      spec: CombatUnitSpec.Hunter_Marksmanship, class: CombatUnitClass.Hunter,
      info: { talents: [{ id1: 103979, id2: 128401, count: 1 },
        ...(talent ? [{ id1: 104130, id2: 128717, count: 1 }] : [])], pvpTalents: [] },
      spellCastEvents: [press, aimed],
    });
    const combat = { startTime: start, endTime: start + 60000, units: { [actor]: u },
      rawLines: [], startInfo: {} } as unknown as AtomicArenaCombat;
    return buildVariableProbe(combat, u)("257044", start + 9500, press, reading("257044", 5000), start);
  }
  expect(query(9500)?.state).toBe("restricted");
  expect(query(4000)?.state).toBe("restricted");
  expect(query(8000, true, true)?.state).toBe("restricted");
  expect(query(8000)).toBeUndefined();
  expect(query(8000, false)?.state).toBe("restricted");
});
