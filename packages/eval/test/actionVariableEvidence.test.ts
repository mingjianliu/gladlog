import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitSpec,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  makeAuraEvent,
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
    basis: "recovery can vary; exact time unobserved",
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
    expect(steed("0", true, false, choice, 40001)?.state).toBe("restricted");
    expect(steed("0", true, false, choice, 39000)).toBeUndefined();
    expect(steed("0", true, true, choice)).toBeUndefined();
    expect(steed("0", false, false, choice)).toBeUndefined();
    expect(steed("0", true, false, 115666)).toBeUndefined();
    expect(steed("0", true, false, 0)).toBeUndefined();
    expect(steed("?", true, false, choice)).toBeUndefined();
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
    expect(steed("0")).toBeUndefined();
    expect(steed("1", false)).toBeUndefined();
    expect(steed("1", true, true)).toBeUndefined();
    expect(steed("?")).toBeUndefined();
  });
});

describe("Devastation Scales stock", () => {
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
    const unit = makeUnit(actor, {
      spec, class: CombatUnitClass.Evoker,
      info: { teamId: "0", talents: [{ id1: 93289, id2: 115597, count: 1 }], pvpTalents: [] },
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
      + spec + ",[" + (opts.selection ?? "(93289,115597,1)") + "],(),[],[" + (opts.roster ?? "Player-2,465,1") + "],0,0";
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
      "spiral-source:" + enemy, "opponent-relative-line:4:Player-3"]),
  });
  expect(afterSpiral({ next: 47501 })?.state).toBe("restricted");
  for (const args of [
    { team: "1" }, { secondTeam: "0" }, { secondTeam: "?" }, { source: actor },
    { choice: 125610 }, { since: 1 }, { endMs: 7551 }, { reversed: true },
    { next: 47500 }, { next: 47000 }, { paid: 8004 }, { duration: 75000 },
  ]) expect(afterSpiral(args)?.state, JSON.stringify(args)).not.toBe("restricted");
});

function barrier({
  ms = 34781, since = 0, missing = false, refresh = false, snap = false,
  rank = true, foreign = false, late = false, duplicate = false, resetAt = 25000,
  channel = 0, tick = false, next = 0, receipt = 50,
} = {}) {
  const id = "11426";
  const first = cast(id, 17658);
  const aura = (at: number, kind: LogEvent, source = actor) =>
    makeAuraEvent(kind, id, start + at, source, actor, "BUFF");
  const a = aura(17658, LogEvent.SPELL_AURA_APPLIED);
  const end = aura(21657, LogEvent.SPELL_AURA_REMOVED);
  const b = aura(22775, refresh ? LogEvent.SPELL_AURA_REFRESH : LogEvent.SPELL_AURA_APPLIED);
  const last = cast(id, 22776) as ISpellEvent;
  const off = aura(late ? ms - 500 : 24323, LogEvent.SPELL_AURA_REMOVED, foreign ? enemy : actor);
  if (duplicate) off.logLine.lineIndex = last.logLine.lineIndex;
  const reduction = channel ? [cast("382440", channel)] : [];
  const later = next ? [cast(id, next)] : [];
  const arrivals = next ? [aura(next + receipt, LogEvent.SPELL_AURA_APPLIED)] : [];
  const pulse = tick ? [makeSpellCastEvent("382445", start + 26000, enemy, "target", actor)] : [];
  if (pulse[0]) pulse[0].logLine.event = LogEvent.SPELL_DAMAGE;
  const u = makeUnit(actor, {
    spec: CombatUnitSpec.Mage_Frost, class: CombatUnitClass.Mage,
    info: {
      teamId: "0",
      talents: [
        { id1: 62117, id2: 80176, count: 1 },
        { id1: 108655, id2: 134185, count: 1 },
        ...(rank ? [{ id1: 62091, id2: 80147, count: 1 }] : []),
      ],
      pvpTalents: [],
    },
    spellCastEvents: [first, last, ...reduction, ...(snap ? [cast("235219", resetAt)] : []), ...later],
    auraEvents: [a, end, b, ...(missing ? [] : [off]), ...arrivals],
    actionOut: [first, a, end, b, last, ...(missing ? [] : [off]), ...reduction, ...pulse, ...later, ...arrivals],
  });
  const combat = {
    startTime: start,
    endTime: start + 60000,
    units: { [actor]: u },
    rawLines: [],
  } as unknown as AtomicArenaCombat;
  return buildVariableProbe(combat, u)(id, start + ms, last, reading(id, 22776), start + since);
}

it("credits every paired Barrier Diffusion refund before checking both charges", () => {
  expect(barrier()).toMatchObject({
    state: "restricted", code: "variable-prefix-estimate",
    refs: expect.arrayContaining(["passive:455428", "refundSeconds:2.5", "capacity:2"]),
  });
  expect(barrier({ snap: true, resetAt: 34782 })?.refs).toContain("passive:455428");
  expect(barrier({ ms: 40157 })?.refs).toContain("passive:455428");
  for (const args of [
    { ms: 40158 }, { since: 10 }, { snap: true }, { snap: true, resetAt: 34781 }, { rank: false },
    { refresh: true }, { missing: true }, { foreign: true }, { late: true }, { duplicate: true },
  ]) expect(barrier(args)?.refs ?? [], JSON.stringify(args)).not.toContain("passive:455428");
});

it("withholds a Barrier estimate after an unpriced channel regardless of receipt lag", () => {
  const next = 34781;
  const credited = (args: Parameters<typeof barrier>[0]) =>
    barrier(args)?.refs.includes("passive:455428") ?? false;
  expect(credited({ channel: next + 1 })).toBe(true);
  expect(credited({ tick: true })).toBe(false);
  for (const receipt of [0, 50]) {
    for (const ms of [next - 200, next - 1, next]) {
      expect(credited({ ms, channel: 25000, next, receipt })).toBe(false);
    }
  }
  // Rows at or after the query cannot erase an earlier estimate.
  expect(credited({ next, receipt: 0 })).toBe(true);
  expect(credited({ next, receipt: 50 })).toBe(true);
});
