import { type ICombatUnit, type ISpellEvent, LogEvent } from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";
import { actionSamples } from "../scripts/roundState/alternatives";

const actor = "Player-test";
const ally = "Player-ally";
const rejuvenation = "774";
const germination = "155777";
const flashHeal = "2061";

function cast(
  spellId: string, timestamp: number, lineIndex: number,
  event = LogEvent.SPELL_CAST_SUCCESS, destUnitId = ally,
): ISpellEvent {
  return {
    spellId, timestamp, srcUnitId: actor, destUnitId,
    logLine: { event, timestamp, lineIndex },
  } as ISpellEvent;
}

function read(successes: ISpellEvent[], starts: ISpellEvent[] = [], sampledAt?: number, auras: ISpellEvent[] = [], attempts: [] | null = []) {
  const advancedActions = sampledAt === undefined ? [] : [{
    advancedActorId: actor,
    logLine: { timestamp: sampledAt, lineIndex: 80 },
  } as ICombatUnit["advancedActions"][number]];
  return buildActionGcd({
    id: actor, spellCastEvents: successes, castStartEvents: starts,
    actionIn: [], auraEvents: auras, healOut: [], advancedActions,
  } as unknown as ICombatUnit, 0, 10_000, attempts);
}

describe("causal log GCD evidence", () => {
  it("cannot combine a released stun with the GCD before a simultaneous Divine Shield", () => {
    const press = cast("642", 3000, 10, LogEvent.SPELL_CAST_SUCCESS, actor);
    const removal = { ...cast("24394", 3000, 8, LogEvent.SPELL_AURA_REMOVED, actor), srcUnitId: "pet" };
    const prior = { id: "24394", source: "pet", fromLine: 3 };
    const query = read([press], [], 2700, [removal]);
    expect(query("82326", 3000, 0).state).toBe("supported");
    const check = (id: string, at: number, before = [prior]) =>
      query.atRelease(id, at, 0, () => before);
    expect(check("82326", 3000)).toMatchObject({
      state: "unknown", required: true, code: "gcd-control-release",
      refs: expect.arrayContaining(["L3", "L8", "L10", actor + "@3000/642"]),
    });
    const later = { ...removal, logLine: { ...removal.logLine, lineIndex: 11 } };
    const reversed = read([press], [], 2700, [later]);
    expect(reversed.atRelease("82326", 3000, 0, () => [prior])).toMatchObject({
      code: "gcd-control-release", refs: expect.arrayContaining(["L3", "L10", "L11"]),
    });
    expect(query.atRelease("82326", 3000, 0, () => [{ ...prior, fromLine: null }]))
      .toEqual(query("82326", 3000, 0));
    expect(check("82326", 3001).code).toBe("gcd-recent-confirmed-press");
    for (const id of ["642", "33206", "264735"])
      expect(check(id, 3000)).toEqual(query(id, 3000, 0));
    for (const before of [[], [{ ...prior, source: "other" }], [{ ...prior, id: "853" }]])
      expect(check("82326", 3000, before)).toEqual(query("82326", 3000, 0));
    for (const [row, aura] of [
      [press, { ...removal, destUnitId: ally }],
      [{ ...press, srcUnitId: ally }, removal],
      [cast("336126", 3000, 10), removal],
      [cast("2061", 3000, 10), removal],
      [cast("642", 3001, 10), removal],
    ] as const) {
      const q = read([row], [], 2700, [aura]);
      expect(q.atRelease("82326", 3000, 0, () => [prior])).toEqual(q("82326", 3000, 0));
    }
  });

  it("keeps an unpriced movement break only for the control it can remove", () => {
    const blink = cast("1953", 3000, 10, LogEvent.SPELL_CAST_SUCCESS, actor);
    const test = (id: string, move = blink, extra: ISpellEvent[] = []) => {
      const removal = { ...cast(id, 3000, 8, LogEvent.SPELL_AURA_REMOVED, actor), srcUnitId: "rogue" };
      const q = read([move, ...extra], [], 2700, [removal]);
      const prior = { id, source: "rogue", fromLine: 3 };
      return q.atRelease("11426", 3000, 0, () => [prior]);
    };
    expect(test("408")).toMatchObject({
      code: "gcd-control-release", state: "unknown", required: true,
      refs: expect.arrayContaining(["L3", "L8", "L10", actor + "@3000/1953"]),
    });
    expect(test("8122").code).toBe("gcd-clear-recorded-history");
    // An unrelated movement success must not hide a later instant in the batch.
    expect(test("8122", blink, [cast("45438", 3000, 11)]).refs).toContain("L11");
    expect(test("408", cast("212653", 3000, 10)).code).toBe("gcd-clear-recorded-history");
    expect(test("408", cast("1953", 3001, 10)).code).toBe("gcd-clear-recorded-history");
  });

  it.each(["2061", "1262763"])("retains a possible second GCD when Surge separates two %s successes", (id) => {
    const bar = cast(id, 1200, 1, LogEvent.SPELL_CAST_START);
    const first = cast(id, 2400, 2);
    const gain = cast("114255", 2404, 3, LogEvent.SPELL_AURA_APPLIED, actor);
    const repeat = cast(id, 2405, 4);
    const q = read([first, repeat], [bar], 2900, [gain]);
    const missing = read([first, repeat], [bar], 2900, [gain], null);
    expect(missing("17", 4005, 0)).toMatchObject({
      state: "unknown", code: "gcd-proc-repeat",
    });
    expect(missing("17", 4006, 0).state).toBe("supported");
    const prior = read([first], [bar], 2900, [gain]);
    expect(q("17", 2405, 0)).toEqual(prior("17", 2405, 0));
    expect(q("17", 2405, 0, 3)).toEqual(prior("17", 2405, 0, 3));
    for (const check of [q("17", 2405, 0, 4), q("17", 3000, 0), q("17", 4005, 0)]) {
      expect(check).toMatchObject({
        state: "unknown", required: true, code: "gcd-proc-repeat",
        refs: expect.arrayContaining(["L1", "L2", "L3", "L4", actor + "@2405/" + id]),
      });
    }
    expect(q.catalogueGap("17", 3000)).toBeUndefined();
    expect(q.nextCheckMs(3000)).toBe(4006);
    expect(q("17", 4006, 0).code).toBe("gcd-clear-recorded-history");
    expect(q("33206", 3000, 0).code).toBe("gcd-off");
    expect(prior("17", 3000, 0).code).toBe("gcd-clear-recorded-history");
    const simultaneous = read([first, cast(id, 2400, 4)], [bar], 2900,
      [cast("114255", 2400, 3, LogEvent.SPELL_AURA_APPLIED, actor)]);
    expect(simultaneous("17", 2400, 0, 3).code).not.toBe("gcd-proc-repeat");
    expect(simultaneous("17", 2400, 0, 4).code).toBe("gcd-proc-repeat");
  });

  it("does not infer a second GCD from ordinary duplicates or an unrelated or expired grant", () => {
    const bar = cast(flashHeal, 1200, 1, LogEvent.SPELL_CAST_START);
    const first = cast(flashHeal, 2400, 2);
    const gain = cast("114255", 2404, 3, LogEvent.SPELL_AURA_APPLIED, actor);
    const repeat = cast(flashHeal, 2405, 6);
    const rows = [first, repeat];
    for (const auras of [
      [],
      [{ ...gain, destUnitId: ally }],
      [{ ...gain, srcUnitId: ally }],
      [{ ...gain, spellId: "17" }],
      [cast("114255", 2399, 3, LogEvent.SPELL_AURA_APPLIED, actor)],
      [cast("114255", 2406, 7, LogEvent.SPELL_AURA_APPLIED, actor)],
      [gain, cast("114255", 2404, 4, LogEvent.SPELL_AURA_REMOVED, actor)],
      [{ ...gain, logLine: { ...gain.logLine, lineIndex: 7 } }],
    ]) {
      expect(read(rows, [bar], 2900, auras)("17", 3000, 0).code).toBe("gcd-clear-recorded-history");
    }
    const nextBar = cast(flashHeal, 2405, 5, LogEvent.SPELL_CAST_START);
    for (const q of [
      read(rows, [], 2900, [gain]),
      read(rows, [bar, nextBar], 2900, [gain]),
      read([first, cast("1262763", 2405, 6)], [bar], 2900, [gain]),
      read([first, cast(flashHeal, 2450, 6)], [bar], 2900, [gain]),
    ]) {
      expect(q("17", 3000, 0).code).toBe("gcd-recent-press");
    }
  });

  it("also guards a self copy after a teammate cast, with an inclusive line cutoff", () => {
    const bar = cast(flashHeal, 1200, 1, LogEvent.SPELL_CAST_START);
    const first = cast(flashHeal, 2400, 3);
    const gain = cast("114255", 2404, 4, LogEvent.SPELL_AURA_APPLIED, actor);
    const repeat = cast(flashHeal, 2900, 5, LogEvent.SPELL_CAST_SUCCESS, actor);
    const q = read([first, repeat], [bar], 3350, [gain]);
    expect(q("17", 2900, 0, 4).code).not.toBe("gcd-proc-repeat");
    expect(q("17", 2900, 0, 5).code).toBe("gcd-proc-repeat");
    expect(q("17", 3500, 0).code).toBe("gcd-proc-repeat");
    const batch = Array.from({ length: 6 }, (_, j) =>
      cast(String(3000 + j), 2901, 6 + j, LogEvent.SPELL_AURA_APPLIED, actor));
    const later = read([first, repeat], [bar], 3350, [gain, ...batch]);
    expect(later("17", 2901, 0).code).toBe("gcd-proc-repeat");
    expect(later("17", 3500, 0).code).not.toBe("gcd-proc-repeat");
    for (const invalid of [
      read([first, { ...repeat, destUnitId: "Pet-3" }], [bar], 3350, [gain]),
      read([first, { ...repeat, timestamp: 2901 }], [bar], 3350, [gain]),
      read([cast(flashHeal, 1750, 2), first, repeat], [bar], 3350, [gain]),
      read([first, repeat], [bar], 3350, [{ ...gain, logLine: {
        ...gain.logLine, event: LogEvent.SPELL_AURA_APPLIED_DOSE,
      } }]),
      read([first, repeat], [bar], 3350, [{ ...gain, logLine: {
        ...gain.logLine, event: LogEvent.SPELL_AURA_REFRESH,
      } }]),
    ]) expect(invalid("17", 3500, 0).code).not.toBe("gcd-proc-repeat");
  });

  it("bounds a logged instant press and honors same-millisecond line order", () => {
    const query = read([cast(rejuvenation, 3_000, 10)]);
    expect(query(rejuvenation, 3_000, 0, 10)).toMatchObject({ state: "unknown" });
    // 774 also has a millisecond-wide companion ambiguity.
    expect(query(rejuvenation, 3_020, 0)).toMatchObject({
      state: "unknown", code: "gcd-recent-confirmed-press", required: true,
      refs: expect.arrayContaining(["L10"]),
    });
    expect(query(rejuvenation, 3_149, 0).code).toBe("gcd-recent-confirmed-press");
    expect(query(rejuvenation, 3_150, 0).code).toBe("gcd-recent-press");
    expect(query(rejuvenation, 3_020, 3_010).state).toBe("unknown");
    expect(query(rejuvenation, 3_000, 0, 9).code).toBe("gcd-missing-history");
    expect(query(rejuvenation, 3_000, 0).code).toBe("gcd-missing-history");
  });

  it("attributes the paired Germination row only once the same-target rows are visible", () => {
    const rows = [cast(germination, 3_000, 10), cast(rejuvenation, 3_000, 11)];
    const query = read(rows);
    expect(query(germination, 3_000, 0, 10).code).toBe("gcd-unknown-button");
    expect(query(germination, 3_000, 0, 11)).toMatchObject({
      state: "unknown", code: "gcd-recent-confirmed-press",
      refs: expect.arrayContaining(["L10", "L11"]),
    });
    expect(read([rows[0]!, cast(rejuvenation, 3_000, 11, LogEvent.SPELL_CAST_SUCCESS, actor)])(
      germination, 3_025, 0,
    ).code).toBe("gcd-unknown-button");
  });

  it("uses a hard cast start only after a matching result and does not restart at completion", () => {
    const query = read(
      [cast(flashHeal, 4_700, 11)],
      [cast(flashHeal, 3_000, 10, LogEvent.SPELL_CAST_START)],
      4_800,
    );
    expect(query(rejuvenation, 3_100, 0).state).toBe("unknown");
    expect(query(rejuvenation, 4_801, 0).code).toBe("gcd-clear-recorded-history");
    const withNewInstant = read(
      [cast(flashHeal, 4_700, 11), cast(flashHeal, 5_100, 12)],
      [cast(flashHeal, 3_000, 10, LogEvent.SPELL_CAST_START)],
      5_050,
    );
    expect(withNewInstant(rejuvenation, 5_101, 0).code).toBe("gcd-recent-press");
  });

  it("uses per-button upper timing, leaving late or broken history unknown", () => {
    const query = read([cast(rejuvenation, 3_000, 10)], [], 4_500);
    expect(query(rejuvenation, 4_599, 0)).toMatchObject({ state: "unknown", required: true });
    expect(query(rejuvenation, 4_601, 0).code).toBe("gcd-clear-recorded-history");
    expect(query(rejuvenation, 4_601, 4_500).code).toBe("gcd-missing-history");
    expect(read([])(rejuvenation, 4_601, null).state).toBe("unknown");
  });

  it("retains catalogue relations and does not let disputed defensive rows deny another press", () => {
    const query = read([cast("264735", 3_000, 10)]);
    expect(query("336126", 3_050, null)).toMatchObject({ state: "supported", code: "gcd-off" });
    expect(query("264735", 3_050, 0).code).toBe("gcd-disputed-button");
    expect(query(rejuvenation, 3_050, 0).state).toBe("unknown");
    expect(query("missing", 3_050, 0).code).toBe("gcd-unknown-button");
  });
});

describe("actor and button scoped sampling", () => {
  const zone = {
    actorId: actor, targetId: ally, spellId: "51052",
    kind: "defensive" as const, label: "Anti-Magic Zone",
  };

  it("finds a short GCD opening whether or not a different cooldown recovers in it", () => {
    // 12.1.7 replay, shifted by 110s. Death Coil successes bracket a
    // gap entirely between two scans. A shell recovery used to mask it.
    const gcd = read([cast("47541", 2431, 1), cast("47541", 4312, 2)], [], 3990);
    const grid = [2500, 3000, 3500, 4000, 4500];
    const available = (ms: number) => gcd(zone.spellId, ms, 0).state === "supported";
    expect(grid.some(available)).toBe(false);
    expect(available(4031)).toBe(false);
    expect(available(4032)).toBe(true);
    for (const readyMs of [4093, 4200, null]) {
      const times = actionSamples(grid, 5000, zone, [zone],
        () => [{ id: "48707", readyMs }], gcd.nextCheckMs);
      expect(times.filter(available)).toEqual([4032]);
    }
    expect(grid).toEqual([2500, 3000, 3500, 4000, 4500]);
  });

  it("rechecks the prefix at expiry even if a new press closed the opening", () => {
    const gcd = read([cast("47541", 2431, 1), cast("47541", 4011, 2)], [], 3990);
    expect(gcd.nextCheckMs(4000)).toBe(4032);
    expect(gcd(zone.spellId, 4032, 0).state).toBe("unknown");
    expect(gcd.nextCheckMs(4032)).toBe(5612);
  });

  it("shares an instant recovery only with its own actor's break chain", () => {
    const trinket = { ...zone, spellId: "336126", kind: "break-control" as const };
    const shell = { ...zone, spellId: "48707", targetId: actor };
    const other = { ...zone, spellId: "33206", actorId: ally };
    const times = (button: typeof trinket | typeof shell) =>
      actionSamples([1000], 1500, button, [trinket, shell, other], () => [
        { id: trinket.spellId, readyMs: 1100 },
        { id: shell.spellId, readyMs: 1200 },
        { id: other.spellId, readyMs: 1300 },
        { id: shell.spellId, readyMs: 1500 },
      ], () => null);
    expect(times(trinket)).toEqual([1000, 1100, 1200]);
    expect(times(shell)).toEqual([1000, 1200]);
  });
});

it("samples the shield's own expanded timer including its instant allowance", () => {
  const shield = {
    actorId: actor, targetId: ally, spellId: "17",
    kind: "defensive" as const, label: "Shield",
  };
  const samples = (core: { id: string; readyMs: number | null }[]) =>
    actionSamples([158500], 159500, shield, [shield], () => core,
      () => null, undefined, (id) => id === "17" ? 159156 : null);
  expect(samples([{ id: "other", readyMs: 158962 }])).toEqual([
    158500, 158656, 159156,
  ]);
  // An explicitly uncertain core timer cannot fall through to another model.
  expect(samples([{ id: "17", readyMs: null }])).toEqual([158500]);
});

it("reports the catalogue lag separately from actual readiness", () => {
  const q = read([cast(rejuvenation, 3000, 10), cast(rejuvenation, 4650, 11)]);
  expect(q.catalogueGap(flashHeal, 3000)).toBeUndefined();
  expect(q.catalogueGap(flashHeal, 4501)).toEqual({
    spellId: rejuvenation, startMs: 3000, nativeMs: 1500, atMs: 4501, line: 10, kind: "instant",
  });
  expect(q(flashHeal, 4501, 0).state).toBe("unknown");
  expect(q.catalogueGap(flashHeal, 4601)).toBeUndefined();
  expect(q.catalogueGap("missing", 4700)).toBeUndefined();
});
