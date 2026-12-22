import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { HEALER_TRINKET_CD_S } from "@gladlog/analysis/src/utils/trinketCooldown";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitReaction,
  CombatUnitSpec,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import items from "../../analysis/src/data/trinketItemIds.json";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  additionalTimerEvidence,
  buildActionCooldown,
  fixedReturnCandidate,
  gateRoster,
  historyClock,
  openingConflict,
  openingEvidence,
} from "../scripts/roundState/actionCooldown";
import { actionHistory } from "../scripts/roundState/alternatives";
import { collectRoundFacts } from "../scripts/roundState/factCapture";
import { compareSpend } from "../scripts/roundState/mechanismFacts";

const prefix = "11/30/2026 20:10:";
const stamp = (t: string) => prefix + t + "-8";
const start = parseRawTimestamp(stamp("00.000"))!;
function fixture(casts: string[] = [], aura = false) {
  const id = "Player-1";
  const u = makeUnit(id, {
    spec: CombatUnitSpec.Priest_Discipline,
    class: CombatUnitClass.Priest,
    info: {
      equipment: Array.from({ length: 14 }, (_, i) => ({
        id: i === 12 ? items.gladiatorItemIds[0] : 0,
      })),
    },
    spellCastEvents: casts.map((spell, i) =>
      makeSpellCastEvent(spell, start + 3000 + i * 8000, id, "player", id),
    ),
    auraEvents: aura
      ? [
          makeAuraEvent(
            LogEvent.SPELL_AURA_APPLIED,
            "336126",
            start + 60000,
            id,
            id,
          ),
        ]
      : [],
  }) as ICombatUnit;
  const combat = {
    startTime: start,
    endTime: start + 200000,
    units: { [id]: u },
    startInfo: { bracket: "3v3" },
  } as unknown as AtomicArenaCombat;
  return { combat, u };
}
describe("alternative cooldown evidence", () => {
  it("separates an excluded button from no evidence of a spend", () => {
    expect(openingEvidence("no", undefined, null).state).toBe("restricted");
    expect(openingEvidence("unknown", 500, 5000).state).toBe("unknown");
    for (const timer of [undefined, 0, Infinity, NaN])
      expect(openingEvidence("yes", timer, 60000).state).toBe("unknown");
    expect(openingEvidence("yes", 60000, 59999).state).toBe("unknown");
    expect(openingEvidence("yes", 60000, 60000).code).toBe("elapsed");
  });
  it("cannot borrow later timestamps to bridge a gap or extend a timer", () => {
    const lines = ["00.000", "04.001", "10.001", "11.001"].map(
      (s) => stamp(s) + "  SPELL_CAST_SUCCESS",
    );
    const full = historyClock(start, lines);
    expect(full(start + 5000)).toBe(
      historyClock(start, lines.slice(0, 2))(start + 5000),
    );
    expect(full(start + 10001)).toBe(start + 10001);
    expect(full(start + 17001)).toBeNull();
    expect(historyClock(start, [])(start + 71000)).toBeNull();
  });
  it("cannot use a later high-water mark to hide a rollback at death", () => {
    const lines = [
      "00.000",
      "09.964",
      "09.977",
      "09.984",
      "10.006",
      "10.018",
      "09.933",
      "09.979",
      "10.011",
    ].map((s) => stamp(s) + "  SPELL_DAMAGE");
    const clock = historyClock(start, lines);
    expect(clock(start + 9983)).toBe(start + 9977);
    expect(clock(start + 9984)).toBe(start + 9984);
    expect(clock(start + 10017)).toBe(start + 10006);
    expect(clock(start + 10018)).toBe(start + 10018);
  });
  it("matches a timestamp-filtered line scan through duplicate rows, gaps and nested rollbacks", () => {
    let seed = 345;
    const next = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0);
    for (let i = 0; i < 100; i++) {
      const times = Array.from({ length: 18 }, () => (next() % 15) * 2800);
      const clock = historyClock(
        start,
        times.map(
          (t) =>
            stamp(
              String(Math.floor(t / 1000)).padStart(2, "0") +
                "." +
                String(t % 1000).padStart(3, "0"),
            ) + "  SPELL_DAMAGE",
        ),
      );
      for (const ms of new Set(
        times.flatMap((t) => [t - 1, t, t + 1, t + 5999, t + 6000]),
      )) {
        let last = 0,
          since = 0,
          any = false;
        for (const t of times) {
          if (t > ms) continue;
          any = true;
          if (t < last) since = last;
          else {
            if (t - last >= 6000) since = t;
            last = t;
          }
        }
        expect(clock(start + ms)).toBe(
          !any || ms - last >= 6000 ? null : start + since,
        );
      }
    }
  });
  it("requires an elapsed role timer, and vetoes an unpaired trinket aura only from its own timestamp", () => {
    const t = start + HEALER_TRINKET_CD_S * 1000;
    const read = (aura: boolean, when: number) => {
      const { combat, u } = fixture([], aura);
      const cd = makeReplayCooldown(combat, u)(when, "live").find(
        (x) => x.id === "336126",
      );
      return buildActionCooldown(combat, u, () => start)(
        "336126",
        when,
        cd,
        undefined,
      );
    };
    expect(read(false, t - 1).state).toBe("unknown");
    expect(read(false, t).state).toBe("supported");
    expect(read(true, start + 50000)).toEqual(read(false, start + 50000));
    expect(read(true, t).code).toBe("possible-hidden-use");
  });
  it("uses the shared timer only on opt-in without looking forward to later casts", () => {
    const { combat, u } = fixture(["1044", "1044"]);
    const query = (ms: number, extra: boolean) =>
      makeReplayCooldown(
        combat,
        u,
        extra ? (id) => id === "1044" : undefined,
      )(start + ms, "live").find((x) => x.id === "1044");
    expect(query(3001, false)).toBeUndefined();
    expect(query(2999, true)).toBeUndefined();
    expect(query(3001, true)?.pressMs).toBe(start + 3000);
    const one = fixture(["1044"]);
    expect(query(7000, true)).toEqual(
      makeReplayCooldown(
        one.combat,
        one.u,
        () => true,
      )(start + 7000, "live").find((x) => x.id === "1044"),
    );
  });
  it("keeps unknown dynamic recharge and ignores upcoming off-spec actions", () => {
    const { combat, u } = fixture(["1044"]);
    const read = buildActionCooldown(combat, u, () => start);
    expect(read("1044", start + 1000, undefined, undefined).code).toBe(
      "unseen",
    );
    expect(
      read(
        "1044",
        start + 4000,
        {
          id: "1044",
          name: "test",
          kind: "other",
          state: "unknown",
          pressMs: start + 3000,
          readyMs: null,
          variableRecovery: true, basis: "冷却可能提前恢复",
        },
        u.spellCastEvents[0],
      ).code,
    ).toBe("variable");
  });
});

it("does not turn a predicted early lockout into an additional barrier", () => {
  expect(additionalTimerEvidence(false, "waiting")).toMatchObject({
    state: "unknown",
    code: "early-return-unverified",
  });
  expect(additionalTimerEvidence(true, "observed reset")).toMatchObject({
    state: "supported",
    reason: "observed reset",
  });
});

it("retains charge duration instead of the spacing between presses", () => {
  const { combat, u } = fixture(["190784"]);
  const cd = makeReplayCooldown(
    combat,
    u,
    (id) => id === "190784",
  )(start + 4500, "live").find((r) => r.id === "190784");
  expect(cd?.pressMs).toBe(start + 3000);
  // If a charge is available it must be because of an actual extra charge,
  // never because the input spacing of 750ms elapsed.
  if (cd?.readyMs != null) expect(cd.readyMs).toBe(start + 48000);
  expect(cd?.state).not.toBe("ready-modeled");
});

it("preserves a timer only where the default read is already authoritative", () => {
  const { combat, u } = fixture(["1044"]);
  const query = buildActionCooldown(combat, u, () => start);
  const base = {
    id: "1044",
    name: "Freedom",
    kind: "other" as const,
    state: "on-cooldown-modeled",
    pressMs: start + 3000,
    readyMs: start + 28000,
    basis: "modeled",
  };
  expect(query("1044", start + 4500, base, u.spellCastEvents[0]).state).toBe(
    "restricted",
  );
  expect(
    query("1044", start + 4500, undefined, u.spellCastEvents[0]).state,
  ).toBe("unknown");
});

const gate = stamp("00.000") + "  ARENA_MATCH_START,1,42,Rated Solo Shuffle,0";
const actorLine = stamp("00.000") + "  COMBATANT_INFO,Player-1,1";
it("requires the actor in a simultaneous arena opening batch", () => {
  expect([...gateRoster(start, [gate, actorLine])]).toEqual(["Player-1"]);
  for (const lines of [
    [actorLine],
    [gate],
    [gate, actorLine.replace("00.000", "00.100")],
    [gate.replace("Rated Solo Shuffle", "world"), actorLine],
  ]) {
    expect(gateRoster(start, lines).size).toBe(0);
  }
});
it("does not bridge a logging gap or ignore a trinket aura", () => {
  const { combat, u } = fixture([], true);
  const replay = makeReplayCooldown(combat, u);
  const read = (offset: number, lines: string[]) => {
    const t = start + offset;
    const cd = replay(t, "live").find((x) => x.id === "336126");
    return buildActionCooldown(
      { ...combat, rawLines: lines },
      u,
      historyClock(start, lines),
    )("336126", t, cd, undefined);
  };
  const batch = [gate, actorLine];
  expect(read(5000, batch).code).toBe("trinket-gate");
  // The second opening reader independently verifies the supplied log.
  expect(read(6000, batch).state).toBe("unknown");
  expect(
    read(7000, [...batch, stamp("06.001") + "  SPELL_CAST_SUCCESS"]).state,
  ).toBe("unknown");
  expect(
    read(5000, [
      ...batch,
      stamp("02.000") + "  SPELL_CAST_SUCCESS",
      stamp("01.900") + "  SPELL_CAST_SUCCESS",
    ]).state,
  ).toBe("unknown");
  expect(read(60000, batch).code).toBe("possible-hidden-use");
});
it("guards accelerated and companion spells when denying a modeled wait", () => {
  expect(fixedReturnCandidate("1044", "66")).toBe(false);
  expect(fixedReturnCandidate("1044", "65")).toBe(true);
  expect(fixedReturnCandidate("17", "256")).toBe(false);
  expect(fixedReturnCandidate("194509", "256")).toBe(false);
  expect(fixedReturnCandidate("1044", "0")).toBe(false);
});
it("vetoes a sibling charge spend and checks the intended recipient only through query time", () => {
  const { combat, u } = fixture(["204018"]);
  expect(openingConflict(combat, u, "1022", u.id, start + 2999)).toBeNull();
  expect(openingConflict(combat, u, "1022", u.id, start + 3000)).toBe(
    "shared-spend",
  );
  const other = makeUnit("other", {
    auraEvents: [
      makeAuraEvent(
        LogEvent.SPELL_AURA_APPLIED,
        "25771",
        start + 2,
        "other",
        "other",
      ),
    ],
  });
  combat.units[other.id] = other;
  expect(openingConflict(combat, u, "1022", other.id, start + 2)).toBe(
    "lockout",
  );
  expect(openingConflict(combat, u, "1022", u.id, start + 2)).toBeNull();
});
it("separates explicit zero recovery from a missing row, short recovery and talent exceptions", async () => {
  await ensureAnalysisData();
  for (const id of ["2061", "155777", "53600", "132157", "2812"]) {
    const { combat, u } = fixture([id]);
    u.info!.talents = [{ id1: 82717, id2: 103869, count: 1 }];
    const cd = buildActionCooldown(combat, u, () => start);
    const got = cd(id, start + 5000, undefined, u.spellCastEvents[0]);
    if (id === "2061") {
      expect(got.code).toBe("gcd-only");
      expect(
        cd(id, start + 1000, undefined, u.spellCastEvents[0]).code,
      ).not.toBe("gcd-only");
    } else expect(got.code).not.toBe("gcd-only");
  }
});
it("retains GCD evidence without counting a companion as a second button", async () => {
  await ensureAnalysisData();
  for (const delta of [-1, 0, 1]) {
    const { u } = fixture();
    u.spellCastEvents = [
      makeSpellCastEvent("155777", start + 20, u.id, "self", u.id),
      makeSpellCastEvent("774", start + 20 + delta, u.id, "self", u.id),
    ] as ICombatUnit["spellCastEvents"];
    const a = actionHistory(u, start, start + 100);
    expect(a.presses.map((e) => e.spellId)).toEqual(["155777"]);
    expect(a.gcdRows.map((e) => e.timestamp)).toEqual([
      start + 20 + Math.max(0, delta),
    ]);
    u.spellCastEvents.pop();
    expect(actionHistory(u, start, start + 100).gcdRows).toHaveLength(0);
  }
});

it("carries per-cast Guardian Angel and the ally shell spend through to alternatives", async () => {
  await ensureAnalysisData();
  for (const spirit of [true, false]) {
    const id = spirit ? "47788" : "48707";
    const u = makeUnit("owner", {
      spec: spirit
        ? CombatUnitSpec.Priest_Holy
        : CombatUnitSpec.DeathKnight_Unholy,
      class: spirit ? CombatUnitClass.Priest : CombatUnitClass.DeathKnight,
      info: { talents: spirit ? [{ id1: 82636, id2: 128315, count: 1 }] : [] },
      spellCastEvents: [
        makeSpellCastEvent(
          spirit ? id : "410358",
          start + 23812,
          "other",
          "Other",
          "owner",
        ),
      ],
      healOut: spirit
        ? [{ spellId: "48153", timestamp: start + 25147, effectiveAmount: 100 }]
        : [],
    }) as ICombatUnit;
    const combat = {
      ...fixture().combat,
      endTime: start + 230000,
      units: { owner: u, other: makeUnit("other", {}) },
    } as AtomicArenaCombat;
    const read = makeReplayCooldown(combat, u);
    const action = buildActionCooldown(combat, u, () => start);
    function at(t: number) {
      const ms = start + t;
      return action(
        id,
        ms,
        read(ms, "live").find((r) => r.id === id),
        spirit ? u.spellCastEvents[0] : undefined,
        "other",
      );
    }
    expect(at(spirit ? 87937 : 34000)).toMatchObject({
      state: "restricted",
      code: "replay",
    });
    expect(at(210000)).toMatchObject({ state: "supported", code: "replay" });
  }
});

it("keeps the gate clock only for opening metadata ahead of an earlier cleanup", () => {
  const line = (t: string, event: string) => stamp(t) + "  " + event + ",Player-1,0";
  const gate = stamp("00.000") + "  ARENA_MATCH_START,617,42,3v3,1";
  const info = line("00.001", "COMBATANT_INFO");
  const close = line("00.000", "SPELL_AURA_REMOVED");
  const t = start + 1000;
  expect(historyClock(start, [gate, info, info, close, info])(t)).toBe(start);
  expect(historyClock(start, [gate, info, close, line("20.000", "SPELL_HEAL")])(t)).toBe(start);
  for (const rows of [
    [info, close],
    [gate, line("00.003", "COMBATANT_INFO"), close],
    [gate, line("00.001", "SPELL_AURA_REMOVED"), close],
    [gate, line("00.001", "SPELL_CAST_SUCCESS"), info, close],
    [gate, info, line("00.000", "COMBATANT_INFO")],
    [gate, info, line("00.000", "SPELL_AURA_APPLIED")],
    [gate, info, close, line("00.100", "SPELL_HEAL"), line("00.099", "SPELL_CAST_SUCCESS")],
  ]) expect(historyClock(start, rows)(t)).toBeGreaterThan(start);
  expect(historyClock(start, [gate, info, close, line("06.001", "SPELL_HEAL")])(start + 6001))
    .toBe(start + 6001);
});

it("does not borrow the displayed second for an exact recharge query", () => {
  const { combat, u } = fixture(["1044"]);
  const query = buildActionCooldown(combat, u, () => start);
  const base = {
    id: "1044", name: "Freedom", kind: "other" as const,
    state: "ready-modeled", pressMs: start + 3000,
    readyMs: start + 28000, basis: "modeled", returnWithinSlack: true,
  };
  for (const offset of [27500, 27999])
    expect(query("1044", start + offset, base, u.spellCastEvents[0])).toMatchObject({
      state: "unknown", code: "display-slack-only", required: true,
    });
  expect(query("1044", start + 28000, base, u.spellCastEvents[0]).state).toBe("supported");
  expect(query("1044", start + 27500, { ...base, readyMs: null },
    u.spellCastEvents[0]).state).toBe("supported");
});

it("only checks cooldown presses with an in-round preceding millisecond", async () => {
  await ensureAnalysisData();
  const { combat, u } = fixture();
  const id = u.id;
  const raw = ["00.000", "01.000", "01.001"].map((t) =>
    stamp(t) + '  SPELL_CAST_SUCCESS,' + id + ',"P",0x511,0x0,' +
      id + ',"P",0x511,0x0,336126,"Medallion",0x1',
  );
  const rows = [0, 1000, 1001].map((offset, lineIndex) => {
    const cast = makeSpellCastEvent("336126", start + offset, id, "P", id);
    cast.logLine.lineIndex = lineIndex;
    return cast;
  });
  const data = {
    ...combat, endTime: start + 1000, playerId: id, rawLines: raw,
    units: { [id]: { ...u, reaction: CombatUnitReaction.Friendly, spellCastEvents: rows } },
  } as Parameters<typeof collectRoundFacts>[0];
  const results = collectRoundFacts(data, raw, undefined);
  expect(results.facts.filter(([lane]) => lane === "cooldown").map((x) => x[1]))
    .toEqual(["press:1"]);
});

it("can rule out a removed Void Shield during display slack without pricing a charge", () => {
  function at(opts: {
    grant?: number;
    begin?: string;
    kick?: number;
    selfKick?: boolean;
    duplicate?: boolean;
    other?: boolean;
    finish?: number;
    gap?: number;
    press?: number;
    adjusted?: boolean;
    noRemoval?: boolean;
  } = {}) {
    const { combat, u } = fixture(["1253593"]);
    const aura = (type: LogEvent, offset: number) =>
      makeAuraEvent(type, "1253591", start + offset, u.id, u.id, "BUFF");
    u.auraEvents = [
      aura(LogEvent.SPELL_AURA_APPLIED, 1800),
      ...(opts.noRemoval ? [] : [aura(LogEvent.SPELL_AURA_REMOVED, 3001)]),
      ...(opts.grant ? [aura(LogEvent.SPELL_AURA_APPLIED, opts.grant)] : []),
    ] as ICombatUnit["auraEvents"];
    const trigger = (offset: number) =>
      makeSpellCastEvent(opts.begin ?? "8092", start + offset, u.id, "self", u.id);
    if (opts.begin) {
      const begin = trigger(6400);
      begin.logLine.event = LogEvent.SPELL_CAST_START;
      u.castStartEvents = [begin] as ICombatUnit["castStartEvents"];
    }
    if (opts.kick) {
      const kick = makeAuraEvent(LogEvent.SPELL_INTERRUPT, "47528", start + opts.kick, opts.selfKick ? u.id : "enemy", u.id);
      const row = { ...kick, extraSpellId: opts.other ? "2061" : "8092" };
      u.actionIn = (opts.duplicate ? [row, row] : [row]) as ICombatUnit["actionIn"];
    }
    if (opts.finish)
      u.spellCastEvents = [...u.spellCastEvents, trigger(opts.finish)] as ICombatUnit["spellCastEvents"];
    const query = buildActionCooldown(combat, u, () => start + (opts.gap ?? 0));
    const result = query("1253593", start + 8000, {
      id: "17", name: "Shield", kind: "other", state: "ready-modeled",
      pressMs: start + (opts.press ?? 3000), readyMs: start + 8500,
      basis: "modeled", returnWithinSlack: true,
      ...(opts.adjusted && { state: "unknown" as const, uncertainAdjustment: true, readyMs: null, returnWithinSlack: false }),
    }, u.spellCastEvents[0]);
    if (opts.kick && result.code === "override-ended") {
      expect(result.refs).toEqual(expect.arrayContaining([
        "L" + u.castStartEvents![0]!.logLine.lineIndex, "L" + u.actionIn[0]!.logLine.lineIndex,
      ]));
    }
    return result;
  }
  expect(at()).toMatchObject({ state: "restricted", code: "override-ended" });
  expect(at({ adjusted: true })).toMatchObject({ state: "restricted", code: "override-ended" });
  expect(at({ adjusted: true, grant: 7900 }).state).toBe("unknown");
  expect(at({ adjusted: true, noRemoval: true }).state).toBe("unknown");
  expect(at({ adjusted: true, gap: 3100 }).state).toBe("unknown");
  expect(at({ begin: "8092", kick: 7100 }).code).toBe("override-ended");
  expect(at({ begin: "8092", finish: 7200 }).code).toBe("override-ended");
  for (const opts of [
    { grant: 7900 }, { grant: 8000 }, { noRemoval: true }, { gap: 2200 },
    { press: 3001 }, { begin: "8092" }, { begin: "450983" },
    { begin: "8092", kick: 6400 }, { begin: "8092", kick: 8000 },
    { begin: "8092", kick: 7100, other: true },
    { begin: "8092", kick: 7100, duplicate: true },
    { begin: "8092", kick: 7100, selfKick: true },
    { begin: "8092", kick: 7995 },
    { begin: "8092", finish: 7999 }, { begin: "8092", finish: 8200 },
    { finish: 7999 },
  ])
    expect(at(opts)).toMatchObject({ state: "unknown", code: "display-slack-only" });
});

it("checks Hover's button timer even when a second charge is already available", () => {
  const actor = "Player-1", id = "358267", at = start + 3000;
  function inspect(delay: number, opts: {
    active?: boolean;
    opening?: string;
    noRoster?: boolean;
    wrongSide?: boolean;
    wrongSpec?: boolean;
    noLine?: boolean;
    movedTime?: boolean;
    resync?: boolean;
    otherSource?: boolean;
    rate?: string;
    rateAt?: number;
    rateTarget?: string;
    removedAt?: number;
    removedBy?: string;
    removedId?: string;
    augmentation?: boolean;
    ended?: boolean;
    missing?: boolean;
    refresh?: boolean;
    resetAt?: number;
    resetBy?: string;
    gap?: boolean;
    one?: boolean;
    variable?: boolean;
  } = {}) {
    const u = makeUnit(actor, {
      spec: opts.augmentation ? CombatUnitSpec.Evoker_Augmentation : CombatUnitSpec.Evoker_Devastation,
      class: CombatUnitClass.Evoker,
      info: {
        teamId: "1",
        talents: opts.one ? [] : [{ id1: 93352, id2: 115667, count: 1 }],
        pvpTalents: [],
      },
      spellCastEvents: [
        makeSpellCastEvent(id, at, actor, "self", actor),
        ...(opts.resetAt == null ? [] : [makeSpellCastEvent("433874", at + opts.resetAt, actor, "self", opts.resetBy ?? actor)]),
      ],
      auraEvents: [
        ...(opts.resync ? Array.from({ length: 6 }, (_, i) =>
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(i + 1), at, actor, actor, "BUFF"),
        ) : []),
        ...(opts.rate ? [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, opts.rate, at + (opts.rateAt ?? -500),
            actor, opts.rateTarget ?? actor, "BUFF"),
        ] : []),
        ...(opts.removedAt != null ? [
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, opts.removedId ?? opts.rate ?? "375234",
            at + opts.removedAt, opts.removedBy ?? (opts.rate ? actor : "Player-2"), actor, "BUFF"),
        ] : []),
        ...(opts.active || opts.ended ? [
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "375234", at - 1000, "Player-2", actor, "BUFF"),
        ] : []),
        ...(opts.ended ? [
          makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "375234", at - 800, "Player-2", actor, "BUFF"),
        ] : []),
        ...(opts.missing ? [] : [makeAuraEvent(
          opts.refresh ? LogEvent.SPELL_AURA_REFRESH : LogEvent.SPELL_AURA_APPLIED,
          id, at - 2, opts.otherSource ? "other" : actor, actor, "BUFF",
        )]),
      ],
    }) as ICombatUnit;
    if (opts.noLine) delete u.spellCastEvents[0]!.logLine.lineIndex;
    if (opts.movedTime) u.spellCastEvents[0]!.logLine.timestamp++;
    const side = opts.wrongSide ? "0" : "1";
    const spec = opts.wrongSpec ? "1468" : opts.augmentation ? "1473" : "1467";
    const roster = actorLine.replace(",Player-1,1", ",Player-1," + side) +
      "," + "0,".repeat(22) + spec + ",[],(),[],[" + (opts.opening ?? "Player-2,465,1") + "],0,0";
    const combat = {
      rawLines: opts.noRoster ? [gate] : [gate, roster],
      startTime: start, endTime: start + 200000,
      units: { [actor]: u }, startInfo: { bracket: "3v3" },
    } as unknown as AtomicArenaCombat;
    const query = buildActionCooldown(combat, u, () => opts.gap ? at + 1 : start);
    return query(id, at + delay, {
      id, name: "Hover", kind: "other", pressMs: at, readyMs: null, nextPressMs: null,
      state: opts.variable ? "unknown" : "ready-modeled",
      variableRecovery: !!opts.variable, basis: opts.variable ? "冷却可能提前恢复" : "spare charge",
    }, u.spellCastEvents[0]);
  }
  for (const variable of [false, true]) {
    expect(inspect(430, { variable })).toMatchObject({
      state: "restricted", code: "charge-button-recovery",
      refs: expect.arrayContaining(["recovery-ms:1000", "DB2:SpellCooldowns/82567"]),
    });
    expect(inspect(500, { variable }).code).toBe("charge-button-boundary");
    expect(inspect(1000, { variable }).code).toBe(variable ? "variable-prefix-ready" : "replay");
    expect(inspect(300, { variable, augmentation: true }).code).toBe("charge-button-recovery");
    expect(inspect(300, { variable, augmentation: true, rate: "404977" }).code)
      .toBe(variable ? "variable-prefix-ready" : "replay");
  }
  for (const rate of ["404977", "381748", "390148", "431698"]) {
    expect(inspect(300, { rate, rateAt: 300 }).code).toBe("replay");
    expect(inspect(300, { rate, removedAt: -150 }).code).toBe("replay");
    expect(inspect(300, { rate, removedAt: -151 }).code).toBe("charge-button-recovery");
    expect(inspect(300, { rate, removedAt: -151, removedBy: "other" }).code).toBe("replay");
    expect(inspect(300, { rate, removedAt: -151, removedId: "375234" }).code).toBe("replay");
    expect(inspect(300, { rate, removedAt: 301 }).code).toBe("replay");
    expect(inspect(300, { rate, rateAt: 301 }).code).toBe("charge-button-recovery");
    expect(inspect(300, { rate, rateTarget: "other" }).code).toBe("charge-button-recovery");
  }
  expect(inspect(430, { active: true, removedAt: 0 }).code).toBe("replay");
  expect(inspect(430, { active: true, removedAt: -1000 }).code).toBe("replay");
  for (const variable of [false, true]) {
    const opts = { opening: "Player-2,381748,1", variable };
    for (const ms of [350, 430, 849, 850, 999])
      expect(inspect(ms, opts)).toMatchObject({ code: "charge-button-boundary", state: "unknown" });
    expect(inspect(349, opts)).toMatchObject({
      code: "charge-button-recovery", state: "restricted",
      refs: expect.arrayContaining(["earliest-recovery-ms:850", "roster-relative-line:2",
        "DB2:SpellEffect/1012782", "opening-aura:381748/Player-2"]),
    });
    expect(inspect(1000, opts).code).toBe(variable ? "variable-prefix-ready" : "replay");
  }
  expect(inspect(430, { opening: "Player-1,381748" }).state).toBe("unknown");
  expect(inspect(430, { opening: "Player-1,465,1" }).state).toBe("restricted");
  for (const opening of [
    "Player-1,404977,1", "Player-2,375234,1", "Player-2,381748,1,Player-1,390148,1",
    "Player-1,381748,1,Player-2,381748,1",
  ]) expect(inspect(300, { opening }).code).toBe("replay");
  expect(inspect(150).code).toBe("replay");
  expect(inspect(151).code).toBe("charge-button-recovery");
  expect(inspect(499, { ended: true }).code).toBe("charge-button-recovery");
  expect(inspect(500).code).toBe("charge-button-boundary");
  expect(inspect(906).state).toBe("unknown");
  expect(inspect(1000).code).toBe("replay");
  expect(inspect(430, { resetAt: 430, resetBy: "other" }).code).toBe("charge-button-recovery");
  expect(inspect(430, { resetAt: 431 }).code).toBe("charge-button-recovery");
  for (const opts of [
    { active: true }, { resetAt: 430 }, { gap: true }, { one: true },
    { missing: true }, { refresh: true }, { noRoster: true }, { wrongSide: true },
    { noLine: true }, { movedTime: true }, { otherSource: true }, { resync: true },
    { wrongSpec: true }, { opening: "" }, { opening: "malformed" },
  ]) expect(inspect(430, opts).code, JSON.stringify(opts)).toBe("replay");
});

it("does not spend a spare Rogue charge inside the separate button recovery", () => {
  function inspect(id: string, delay: number, opts: {
    missing?: boolean;
    removed?: number;
    gap?: number;
    mismatch?: boolean;
    at?: number;
    source?: string;
    duplicate?: boolean;
    batch?: boolean;
    flags?: number;
    cost?: number;
  } = {}) {
    const at = opts.at ?? 3000;
    const actor = "Player-1";
    const auraId = id === "185313" ? "185422" : id;
    const aura = (event: LogEvent, delta: number) =>
      makeAuraEvent(event, auraId, start + at + delta, opts.source ?? actor, actor, "BUFF");
    const u = makeUnit(actor, {
      spec: CombatUnitSpec.Rogue_Subtlety,
      class: CombatUnitClass.Rogue,
      spellCastEvents: [{
        ...makeSpellCastEvent(id, start + at, actor, "self", actor),
        srcUnitFlags: opts.flags ?? 0,
        powerCosts: opts.cost == null ? [] : [{ type: CombatUnitPowerType.Energy, cost: opts.cost }],
      }],
      auraEvents: [
        ...(opts.batch ? ["196980", "343173", "257506", "393969", "394203"].map(
          (other) => makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, other, start + at, actor, actor, "BUFF"),
        ) : []),
        ...(opts.missing ? [] : [aura(LogEvent.SPELL_AURA_APPLIED, -3)]),
        ...(opts.duplicate ? [aura(LogEvent.SPELL_AURA_REFRESH, 10)] : []),
        ...(opts.removed ? [aura(LogEvent.SPELL_AURA_REMOVED, opts.removed)] : []),
      ],
    }) as ICombatUnit;
    const combat = {
      startTime: start, endTime: start + 200000,
      units: { [actor]: u }, startInfo: { bracket: "3v3" },
    } as unknown as AtomicArenaCombat;
    const query = buildActionCooldown(combat, u, () => start + (opts.gap ?? 0));
    return query(id, start + at + delay, {
      id, name: "ability", kind: "other", state: "ready-modeled", basis: "spare charge",
      pressMs: start + at + (opts.mismatch ? 1 : 0), readyMs: null,
    }, u.spellCastEvents[0]);
  }
  expect(inspect("185313", 2015)).toMatchObject({
    state: "restricted", code: "charge-button-recovery",
    refs: expect.arrayContaining(["recovery-ms:6000", "DB2:SpellCooldowns/69582"]),
  });
  expect(inspect("1966", 357).code).toBe("charge-button-recovery");
  expect(inspect("1966", 500).code).toBe("charge-button-boundary");
  expect(inspect("185313", 5499).code).toBe("charge-button-recovery");
  expect(inspect("185313", 5500).code).toBe("charge-button-boundary");
  expect(inspect("185313", 6000).code).toBe("replay");
  expect(inspect("1966", 1000).code).toBe("replay");
  expect(inspect("185313", 150).code).toBe("replay");
  for (const opts of [
    { missing: true }, { removed: 69 }, { removed: 2015 }, { gap: 2999 },
    { at: 139 }, { mismatch: true }, { source: "other" }, { duplicate: true },
  ]) expect(inspect("185313", 2015, opts).code).toBe("replay");
  expect(inspect("185313", 2015, { removed: 2016 }).code).toBe("charge-button-recovery");
  const local = { batch: true, flags: 0x511, cost: 0 };
  expect(inspect("185313", 504, local).code).toBe("charge-button-recovery");
  expect(inspect("185313", 504, { ...local, flags: 0x512 }).code).toBe("replay");
  expect(inspect("185313", 504, { batch: true, flags: 0x511 }).code).toBe("replay");
  expect(inspect("1966", 357, local).code).toBe("replay");
  expect(inspect("33206", 338).code).toBe("replay");
});

it("does not time a recharge from a spend inside contradictory paid global presses", () => {
  const actor = "Player-1", id = "31224";
  function inspect(
    at: number,
    options: { spent?: number; next?: number; last?: string; free?: boolean } = {},
  ) {
    const cast = (spell: string, t: number, cost: number) => ({
      ...makeSpellCastEvent(spell, start + t, "other", "enemy", actor),
      powerCosts: [{ type: CombatUnitPowerType.Energy, cost }],
    });
    const before = cast("6770", 71, 35);
    const spent = options.spent ?? 90;
    const past = cast(id, spent, 0);
    const middle = cast("408", 110, 25);
    const after = cast(options.last ?? "207777", options.next ?? 116, options.free ? 0 : 15);
    const u = makeUnit(actor, {
      class: CombatUnitClass.Rogue, spec: CombatUnitSpec.Rogue_Subtlety,
      spellCastEvents: [before, past, middle, after],
    }) as ICombatUnit;
    const combat = {
      startTime: start, endTime: start + 200000, units: { [actor]: u },
      startInfo: { bracket: "3v3" },
    } as unknown as AtomicArenaCombat;
    const query = buildActionCooldown(combat, u, () => start);
    return query(id, start + at, {
      id, name: "cloak", kind: "defensive", state: "on-cooldown-modeled",
      basis: "modeled recovery", pressMs: start + spent, readyMs: start + spent + 120000,
    }, u.spellCastEvents[1]);
  }
  expect(inspect(114453)).toMatchObject({ state: "unknown", code: "compressed-spend" });
  expect(inspect(116).code).toBe("replay");
  expect(inspect(117).code).toBe("compressed-spend");
  for (const options of [
    { spent: 70 }, { spent: 117 }, { next: 221 }, { next: 110 },
    { last: "6770" }, { last: "185438" }, { last: "586" }, { free: true },
  ]) expect(inspect(114453, options).code).toBe("replay");
});

it("keeps both later Feints uncertain only when a restated opening spend changes the bank", () => {
  function inspect(t: number, options: {
    effect?: number; source?: string; target?: string; blind?: number; preparation?: number;
    single?: boolean; repeated?: boolean; end?: number; refresh?: boolean; death?: boolean; dispel?: boolean; thin?: boolean;
  } = {}) {
    const actor = "Player-1", enemy = "Player-2";
    const cast = (id: string, at: number) =>
      makeSpellCastEvent(id, start + at, id === "2094" ? enemy : actor, "unit", actor);
    const aura = (id: string, at: number, event = LogEvent.SPELL_AURA_APPLIED) =>
      makeAuraEvent(event, id, start + at, actor, actor, "BUFF");
    const effect = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "2094", start + (options.effect ?? 12300),
      options.source ?? actor, options.target ?? enemy);
    const prep = aura("32727", options.preparation ?? 16999, LogEvent.SPELL_AURA_REMOVED);
    const blind = cast("2094", options.blind ?? 17000);
    const on = aura("1966", 17000);
    const initial = cast("1966", 17000);
    const end = aura("1966", options.end ?? 19300, LogEvent.SPELL_AURA_REMOVED);
    const u = makeUnit(actor, {
      class: CombatUnitClass.Rogue, spec: CombatUnitSpec.Rogue_Assassination,
      info: { talents: options.single ? [] : [{ id1: 90754, id2: 112646, count: 1 }] },
      spellCastEvents: [
        blind, initial, cast("1966", 24000), cast("1966", 34000), cast("1966", 46000),
      ],
      auraEvents: [
        ...(options.thin ? [] : ["8679", "2823", "3408", "381637", "115191"].map((id) => aura(id, 16998))),
        prep, on, aura("1966", 17001),
        ...(options.refresh ? [aura("1966", 18000, LogEvent.SPELL_AURA_REFRESH)] : []), end,
      ],
      deathRecords: options.death ? [{ timestamp: start + 19300, lineIndex: 90 }] : [],
      actionIn: options.dispel ? [{ ...aura("4987", 19300, LogEvent.SPELL_DISPEL), extraSpellId: "1966" }] : [],
    }) as ICombatUnit;
    const combat = {
      startTime: start, endTime: start + 90000, startInfo: { bracket: "3v3" },
      units: { [actor]: u, [enemy]: makeUnit(enemy, { auraEvents: options.repeated ? [effect, effect] : [effect] }) },
    } as unknown as AtomicArenaCombat;
    const at = start + t;
    const read = makeReplayCooldown(combat, u)(at, "live").find((c) => c.id === "1966")!;
    const past = u.spellCastEvents.filter((r) => r.spellId === "1966" && r.timestamp < at).at(-1)!;
    const result = buildActionCooldown(combat, u, () => start)("1966", at, read, past);
    return { result, read, lines: [effect, prep, blind, on, initial, end].map((r) => "L" + r.logLine.lineIndex) };
  }
  for (const t of [45999, 58700]) {
    const { result, lines, read } = inspect(t);
    expect(read.state).toBe("on-cooldown-modeled");
    expect(result).toMatchObject({
      state: "unknown", code: "restated-charge",
      refs: expect.arrayContaining([...lines, "Player-1@" + read.readyMs + "/1966"]),
    });
  }
  for (const options of [
    { effect: 16950 }, { source: "other" }, { target: "other" }, { blind: 16980 },
    { preparation: 16950 }, { end: 23000 }, { end: 45999 }, { refresh: true },
    { single: true }, { repeated: true }, { thin: true }, { dispel: true }, { death: true },
  ]) expect(inspect(45999, options).result.code).toBe("replay");
  expect(inspect(42000).result).toMatchObject({ state: "restricted", code: "replay" });
});

it("回转账本复用同一时钟，不借未来按键，不把可变回转改成就绪", () => {
  const { combat, u } = fixture(["1044", "1044"]);
  const read = buildActionCooldown(combat, u, () => start);
  const before = read.ledgerAt("1044", start + 2999);
  expect(before.trace).toBeUndefined();
  const past = read.ledgerAt("1044", start + 4000);
  expect(past.trace?.spendsMs).toEqual([start + 3000]);
  expect(past.trace?.history.map(e => e.kind)).toEqual(["spend"]);
  expect(past.trace?.modeledNextMs).toBeGreaterThan(start + 4000);
  const one = fixture(["1044"]);
  expect(buildActionCooldown(one.combat, one.u, () => start).ledgerAt("1044", start + 4000)).toEqual(past);
  const replay = makeReplayCooldown(combat, u, () => true);
  const calls: unknown[] = [];
  const observer = { id: "1044", record: (r: unknown) => calls.push(r) };
  for (const mode of ["review", "live"] as const) {
    const plain = replay(start + 4000, mode);
    expect(replay(start + 4000, mode, observer)).toEqual(plain);
    expect(calls).toHaveLength(mode === "review" ? 0 : 1);
  }
});

it("重算旧扣次只用严格前缀，缺失角色和越过回合不补账", () => {
  const { combat, u } = fixture(["1044", "1044"]);
  const one = fixture(["1044"]);
  const at = start + 11000;
  const summary = compareSpend(combat, u.id, "1044", at);
  expect(summary?.priorMs).toEqual([start+3000]);
  expect(summary).toEqual(compareSpend(one.combat, one.u.id, "1044", at));
  expect(compareSpend(combat, "Player-2", "1044", at)).toBeUndefined();
  expect(compareSpend(combat, u.id, "1044", combat.endTime+1)).toBeUndefined();
});
