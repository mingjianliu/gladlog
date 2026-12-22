import {
  type AtomicArenaCombat,
  CombatResult,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { analyzePlayerCCAndTrinket } from "../src/utils/ccTrinketAnalysis";
import {
  controlApplications,
  controlRestrictsSpell,
  makeControlPressWitness,
} from "../src/utils/controlLifecycle";
import { outgoingCcChainsWithDrHistory } from "../src/utils/outgoingCcChains";
import { makeReplayControl } from "../src/utils/replayControl";
import { roundState } from "../src/utils/roundState";
import {
  makeAuraEvent,
  makeInterruptEvent,
  makeSpellCastEvent,
  makeUnit,
} from "./ported/testHelpers";

const subject = "player-1";
const source = "enemy-1";
const op = makeUnit(source);
const stun = "853";
const silence = "15487";
const root = "122";
const frostbolt = "116";
const t = 1_800_000_000_000;

const applied = (id: string, at: number, caster = source) =>
  makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, t + at, caster, subject);
const removed = (id: string, at: number, caster = source) =>
  makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, id, t + at, caster, subject);
const dispel = (id: string, at: number) => {
  const row = makeSpellCastEvent("527", t + at, subject, subject, "friend-1");
  return {
    ...row,
    extraSpellId: id,
    logLine: { ...row.logLine, event: LogEvent.SPELL_DISPEL },
  };
};

function combatOf(unit: ReturnType<typeof makeUnit>): AtomicArenaCombat {
  return {
    dataType: "ArenaMatch",
    startTime: t,
    endTime: t + 60_000,
    units: { [subject]: unit, [source]: op },
    startInfo: { bracket: "2v2", zoneId: "1", isRanked: true },
    playerId: subject,
    playerTeamId: null,
    result: CombatResult.Win,
    winningTeamId: null,
    rawLines: [],
    durationInSeconds: 60,
    hasAdvancedLogging: true,
    timezone: "UTC",
    wowVersion: "retail",
  };
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("control lifecycle evidence", () => {
  it("keeps dispel evidence review-only and removes the correct player's blocker", () => {
    const target = makeUnit(subject, {
      auraEvents: [applied(stun, 1000), removed(stun, 7000)],
      actionIn: [dispel(stun, 3100)],
    });
    const r = roundState(combatOf(target), [target], [op]);
    const review = r.at(3, "review");
    expect(review.facts(subject).control.active).toMatchObject([
      { id: stun, from: t + 1000, source, to: t + 3100 },
    ]);
    expect(review.facts(source).control.active).toEqual([]);
    expect(review.canPress(subject, frostbolt, source).state).toBe("restricted");
    expect(r.at(3, "live").facts(subject).control.active).toMatchObject([
      { id: stun, to: null, toLine: null },
    ]);
    expect(r.at(3.1, "review").facts(subject).control.active).toEqual([]);
    expect(() => review.facts("absent")).toThrow();
  });

  it("keeps the opening through refresh and records an unambiguous dispel", () => {
    const refresh = makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, stun, t + 2000);
    const target = makeUnit(subject, {
      auraEvents: [applied(stun, 1000), refresh, removed(stun, 7000)],
      actionIn: [dispel(stun, 3100)],
    });
    const [app] = controlApplications(target);
    expect(app.opening.ms).toBe(t + 1000);
    expect(app.refreshes.map((e) => e.ms)).toEqual([t + 2000]);
    expect(app.closeKind).toBe("dispelled");
    expect(app.close?.ms).toBe(t + 3100);
    const read = makeReplayControl(combatOf(target), target, [op]);
    expect(read(t + 3000, "review").controls.map((c) => c.id)).toEqual([stun]);
    expect(controlRestrictsSpell(stun, target, frostbolt, true)).toBe(true);
    expect(read(t + 3100, "review").controls).toEqual([]);
  });

  it("uses the broken aura id even when a BROKEN_SPELL row names a second spell", () => {
    const broken = makeAuraEvent(
      LogEvent.SPELL_AURA_BROKEN_SPELL,
      stun,
      t + 3000,
      source,
      subject,
    );
    const unit = makeUnit(subject, {
      auraEvents: [
        applied(stun, 1000),
        applied(root, 1200),
        { ...broken, extraSpellId: root },
      ],
    });
    const [brokenStun, stillRooted] = controlApplications(unit);
    expect(brokenStun.closeKind).toBe("broken");
    expect(brokenStun.close?.ms).toBe(t + 3000);
    expect(stillRooted.close).toBeUndefined();
  });

  it("keeps a dispel with competing same-spell sources unresolved", () => {
    const unit = makeUnit(subject, {
      auraEvents: [
        applied(stun, 1000),
        applied(stun, 1200, "enemy-2"),
        removed(stun, 5000),
      ],
      actionIn: [dispel(stun, 2100)],
    });
    expect(
      controlApplications(unit).map((app) => [app.close, app.uncertainAt?.ms]),
    ).toEqual([
      [undefined, t + 2100],
      [undefined, t + 2100],
    ]);
  });

  it("lets an ordinary spell cast under a root and a physical spell cast under a silence", () => {
    const unit = makeUnit(subject, {
      auraEvents: [
        applied(root, 1000),
        applied(silence, 1000),
        removed(silence, 3000),
        removed(root, 4000),
      ],
    });
    const active = makeReplayControl(combatOf(unit), unit, [op])(
      t + 1800,
      "review",
    ).controls;
    const restricted = (spell: string) =>
      Object.fromEntries(
        active.map(({ id }) => [
          id,
          controlRestrictsSpell(id, unit, spell, true),
        ]),
      );
    expect(restricted(frostbolt)).toEqual({ [root]: false, [silence]: true });
    expect(restricted("1766")).toEqual({ [root]: false, [silence]: false });
  });

  it("uses the matching named removal as the review boundary after a break", () => {
    const breakRow = makeAuraEvent(
      LogEvent.SPELL_AURA_BROKEN_SPELL,
      root,
      t + 1600,
      "friend-1",
      subject,
    );
    const removal = removed(root, 1700);
    const target = makeUnit(subject, {
      auraEvents: [applied(root, 1000), breakRow, removal],
    });
    const [application] = controlApplications(target);
    expect(application.closeKind).toBe("broken");
    expect(application.close?.lineIndex).toBe(removal.logLine.lineIndex);
    const at = makeReplayControl(combatOf(target), target, [op]);
    expect(at(t + 1699, "review").controls[0]).toMatchObject({
      id: root,
      to: t + 1700,
      toLine: removal.logLine.lineIndex,
    });
    expect(at(t + 1700, "review").controls).toEqual([]);
    expect(at(t + 1699, "live").controls).toEqual([]);
  });

  it("keeps a hit with overlapping same-spell sources unresolved", () => {
    const other = "enemy-2";
    const first = applied(root, 1000);
    const second = applied(root, 1200, other);
    const breakRow = makeAuraEvent(
      LogEvent.SPELL_AURA_BROKEN_SPELL,
      root,
      t + 1600,
      "friend-1",
      subject,
    );
    const intervening = makeAuraEvent(
      LogEvent.SPELL_AURA_APPLIED,
      "17",
      t + 1650,
      "friend-1",
      subject,
      "BUFF",
    );
    const target = makeUnit(subject, {
      auraEvents: [
        first,
        second,
        breakRow,
        intervening,
        removed(root, 1700, source),
        removed(root, 2400, other),
      ],
    });
    expect(
      controlApplications(target).map((row) => ({
        source: row.opening.source,
        uncertainAt: row.uncertainAt?.lineIndex,
        end: row.close,
      })),
    ).toEqual([
      { source, uncertainAt: breakRow.logLine.lineIndex, end: undefined },
      {
        source: other,
        uncertainAt: breakRow.logLine.lineIndex,
        end: undefined,
      },
    ]);
  });

  it("keeps a separate open source when the next raw row names the removed copy", () => {
    const other = "enemy-2";
    const first = applied(root, 1000);
    const second = applied(root, 1200, other);
    const broken = makeAuraEvent(
      LogEvent.SPELL_AURA_BROKEN_SPELL,
      root,
      t + 1600,
      "friend-1",
      subject,
    );
    const firstOff = removed(root, 1601, source);
    const secondOff = removed(root, 2300, other);
    const target = makeUnit(subject, {
      auraEvents: [first, second, broken, firstOff, secondOff],
    });
    const at = makeReplayControl(combatOf(target), target, [op]);
    expect(at(t + 1600, "review").controls.map((row) => row.source)).toEqual([
      source,
      other,
    ]);
    expect(at(t + 1601, "review").controls.map((row) => row.source)).toEqual([
      other,
    ]);
    expect(at(t + 1600, "live").controls).toEqual([]);
  });

  it("keeps a control end unknown with only an opening row", () => {
    const unit = makeUnit(subject, { auraEvents: [applied(silence, 1000)] });
    const frame = makeReplayControl(combatOf(unit), unit, [op])(
      t + 2000,
      "review",
    );
    expect(frame.controls).toMatchObject([{ id: silence, to: null }]);
    expect(controlApplications(unit)[0].close).toBeUndefined();
  });
});

describe("replay control views", () => {
  it("keeps an unresolved second cast start in live without borrowing its future completion", () => {
    const castRow = (at: number, event: LogEvent) => {
      const row = makeSpellCastEvent(
        frostbolt,
        t + at,
        source,
        source,
        subject,
      );
      row.logLine.event = event;
      return row;
    };
    const first = castRow(1000, LogEvent.SPELL_CAST_START);
    const firstEnd = castRow(2000, LogEvent.SPELL_CAST_SUCCESS);
    const second = castRow(2500, LogEvent.SPELL_CAST_START);
    const secondEnd = castRow(3300, LogEvent.SPELL_CAST_SUCCESS);
    const replay = (includeFuture: boolean) => {
      const unit = makeUnit(subject, {
        castStartEvents: [second, first],
        spellCastEvents: includeFuture ? [firstEnd, secondEnd] : [firstEnd],
      });
      return makeReplayControl(combatOf(unit), unit, [op]);
    };
    const pending = replay(false);
    const completed = replay(true);
    const at = t + 2600;
    expect(completed(at, "live")).toEqual(pending(at, "live"));
    expect(pending(at, "live").castEvidence).toMatchObject({
      basis: "bar",
      from: t + 2500,
      line: second.logLine.lineIndex,
      to: null,
    });
    expect(pending(at, "review").castEvidence).toBeNull();
    expect(completed(at, "review").castEvidence).toMatchObject({
      basis: "bar",
      from: t + 2500,
      line: second.logLine.lineIndex,
      to: t + 3300,
      endLine: secondEnd.logLine.lineIndex,
    });
  });

  it("shows a current control and DR without revealing an upcoming removal", () => {
    const a = applied(stun, 1000);
    const pending = makeUnit(subject, { auraEvents: [a] });
    const end = removed(stun, 2100);
    const closed = makeUnit(subject, { auraEvents: [a, end] });
    const live = makeReplayControl(combatOf(closed), closed, [op]);
    const prefix = makeReplayControl(combatOf(pending), pending, [op]);
    expect(live(t + 1500, "live")).toEqual(prefix(t + 1500, "live"));
    expect(live(t + 1500, "live").controls[0]).toMatchObject({
      id: stun,
      from: t + 1000,
      to: null,
      source,
    });
    expect(live(t + 1500, "live").dr.Stun).toBe("50%");
    expect(live(t + 1500, "live").controls[0]).toMatchObject({
      fromLine: a.logLine.lineIndex,
      toLine: null,
    });
    expect(live(t + 1500, "review").controls[0]).toMatchObject({
      to: t + 2100,
      toLine: end.logLine.lineIndex,
    });
    expect(live(t + 1500, "live").drEvidence?.Stun).toMatchObject({
      from: t + 1000,
      line: a.logLine.lineIndex,
    });
    expect(live(t + 2100, "live").controls).toEqual([]);
  });

  it("resets review DR from the diminished estimate only when the final removal is missing", () => {
    const song = "198909";
    const opening = [
      applied("2094", 1000),
      removed("2094", 4000),
      applied(song, 10_000),
    ];
    const read = (auraEvents: typeof opening, endTime = t + 60_000) => {
      const u = makeUnit(subject, { auraEvents });
      return makeReplayControl({ ...combatOf(u), endTime }, u, [op]);
    };
    const missing = read(opening);
    const closed = read([...opening, removed(song, 14_000)]);
    const afterRound = read([...opening, removed(song, 35_000)], t + 34_000);
    expect(missing(t + 32_999, "review").dr.Disorient).toBe("Immune");
    expect(missing(t + 33_000, "review").dr.Disorient).toBe("Full");
    expect(afterRound(t + 33_000, "review").dr.Disorient).toBe("Immune");
    expect(closed(t + 33_000, "review").dr.Disorient).toBe("Immune");
    expect(closed(t + 34_000, "review").dr.Disorient).toBe("Full");
    expect(closed(t + 11_500, "live")).toEqual(missing(t + 11_500, "live"));
  });

  it("uses a settled missing removal before classifying the next same-family landing", () => {
    const song = "198909";
    const scream = "8122";
    const unit = makeUnit(subject, {
      auraEvents: [
        applied("2094", 1123),
        removed("2094", 4007),
        applied(song, 10_847),
        applied(scream, 33_847),
        removed(scream, 39_847),
      ],
    });
    const combat = combatOf(unit);
    const incoming = analyzePlayerCCAndTrinket(unit, [op], combat).ccInstances;
    const [chain] = outgoingCcChainsWithDrHistory([op], [unit], combat);
    for (const history of [incoming, chain.applications]) {
      const estimated = history.find((a) => a.spellId === song);
      const logged = history.find((a) => a.spellId === scream);
      expect(estimated?.durationSeconds).toBe(3);
      expect(estimated?.drInfo?.level).toBe("50%");
      expect(logged?.durationSeconds).toBe(6);
      expect(logged?.drInfo?.level).toBe("Full");
    }
    const replay = makeReplayControl(combat, unit, [op]);
    expect(replay(t + 33_846, "review").dr.Disorient).toBe("Immune");
    expect(replay(t + 33_847, "review").dr.Disorient).toBe("50%");
  });

  it("cites the ordered same-millisecond refresh that spent a review DR tier", () => {
    const a = applied(stun, 1000);
    const refresh = makeAuraEvent(
      LogEvent.SPELL_AURA_REFRESH,
      stun,
      t + 1000,
      source,
      subject,
    );
    const u = makeUnit(subject, {
      auraEvents: [a, refresh, removed(stun, 3000)],
    });
    const read = makeReplayControl(combatOf(u), u, [op]);
    expect(read(t + 1_000, "review").dr.Stun).toBe("Immune");
    expect(read(t + 1_000, "review").drEvidence?.Stun).toEqual({
      spellId: stun,
      from: t + 1_000,
      line: refresh.logLine.lineIndex,
    });
    expect(read(t + 1_000, "review").controls[0]?.fromLine).toBe(
      a.logLine.lineIndex,
    );
  });

  it("scopes the lock to its school and does not surface the next successful cast early", () => {
    const cast = makeSpellCastEvent(
      frostbolt,
      t + 3200,
      source,
      source,
      subject,
    );
    const start = makeSpellCastEvent(
      frostbolt,
      t + 1000,
      source,
      source,
      subject,
    );
    start.logLine.event = LogEvent.SPELL_CAST_START;
    const unit = makeUnit(subject, {
      castStartEvents: [start],
      spellCastEvents: [cast],
      actionIn: [
        makeInterruptEvent("1766", "Kick", frostbolt, "Frostbolt", t + 1400),
      ],
    });
    const state = makeReplayControl(combatOf(unit), unit, [op]);
    expect(state(t + 1250, "live").casting).toBe("Frostbolt");
    expect(state(t + 1250, "review").casting).toBe("Frostbolt");
    expect(state(t + 1250, "live").castEvidence).toMatchObject({
      line: start.logLine.lineIndex,
      from: t + 1000,
      to: null,
    });
    expect(state(t + 1250, "review").castEvidence?.to).toBe(t + 1400);
    expect(state(t + 1500, "review").casting).toBeNull();
    expect(state(t + 1500, "live").casting).toBeNull();
    expect(state(t + 1500, "live").locks[0]).toMatchObject({
      id: "1766",
      school: "Frost",
    });
    expect(state(t + 1500, "live").locks[0].to).toBeGreaterThan(t + 3200);
    expect(state(t + 1500, "review").locks[0].to).toBe(t + 3200);
    expect(state(t + 3200, "live").locks).toEqual([]);
    const replay = roundState(combatOf(unit), [unit], [op]);
    const live = replay.at(1.25, "live").facts(subject);
    expect(live.cast).toMatchObject({ id: frostbolt, from: t + 1000, to: null });
    expect(replay.at(1.25, "review").facts(subject).cast?.to).toBe(t + 1400);
    expect(replay.at(1.4, "review").facts(subject).cast).toBeNull();
    expect(replay.at(1.5, "review").facts(subject).control.locks[0]?.to).toBe(t + 3200);
    expect(replay.at(1.5, "live").facts(subject).control.locks[0]?.to).toBeGreaterThan(t + 3200);
    expect(replay.at(3.2, "live").facts(subject).control.locks).toEqual([]);
    expect(live.cast?.to).toBeNull();
  });
});

it("provides exact source-paired legal action evidence to the timeline", () => {
  const cast = makeSpellCastEvent("1766", t + 1800, source, source, subject);
  const unit = makeUnit(subject, {
    auraEvents: [applied(silence, 1000), removed(silence, 4000)],
    spellCastEvents: [cast],
  });
  const find = makeControlPressWitness(unit);
  const match = {
    spellId: silence,
    sourceId: source,
    fromMs: t + 1000,
    toMs: t + 4000,
  };
  expect(find(match)).toMatchObject({
    spellId: "1766",
    lineIndex: cast.logLine.lineIndex,
  });
  expect(find({ ...match, sourceId: "another-caster" })).toBeUndefined();
  expect(find({ ...match, toMs: t + 1600 })).toBeUndefined();
});

it("passes over a passive success row when choosing a witness", () => {
  const disarm = "236077";
  const proc = makeSpellCastEvent(
    "1250385",
    t + 1750,
    subject,
    subject,
    subject,
  );
  const sprint = makeSpellCastEvent(
    "2983",
    t + 1800,
    subject,
    subject,
    subject,
  );
  const unit = makeUnit(subject, {
    auraEvents: [applied(disarm, 1000), removed(disarm, 4000)],
    spellCastEvents: [proc, sprint],
  });
  const expected = makeControlPressWitness(unit)({
    spellId: disarm,
    sourceId: source,
    fromMs: t + 1000,
    toMs: t + 4000,
  });
  expect(expected?.spellId).toBe("2983");
});

describe("live cast interruption on actual hard control", () => {
  const start = (at: number, line: number) => {
    const row = makeSpellCastEvent("5782", t + at, source);
    return { ...row, logLine: { ...row.logLine, event: LogEvent.SPELL_CAST_START, lineIndex: line } };
  };
  function read(events: ReturnType<typeof applied>[], starts = [start(1000, 1)]) {
    const target = makeUnit(subject, { auraEvents: events, castStartEvents: starts });
    return makeReplayControl(combatOf(target), target, [op], []);
  }
  it.each([LogEvent.SPELL_AURA_BROKEN, LogEvent.SPELL_AURA_BROKEN_SPELL])(
    "does not attribute %s to the next caster of the same control", kind => {
      const other = "enemy-2";
      const rows = [
        applied("118", 100), makeAuraEvent(kind, "118", t + 500, other, subject),
        removed("118", 505), applied("118", 1100, other),
      ];
      rows.forEach((r, i) => { r.logLine.lineIndex = i === 3 ? 5 : i + 1; });
      const replay = read(rows, [start(1000, 4)]);
      expect(replay(t + 1099, "live").castEvidence?.id).toBe("5782");
      expect(replay(t + 1101, "live").castEvidence).toBeNull();
    },
  );
  it("cuts Fear on Cyclone landing, without reviving it after removal or cutting the next bar", () => {
    const land = applied("33786", 1175);
    land.logLine.lineIndex = 2;
    const replay = read([land, removed("33786", 1200)], [start(1000, 1), start(1400, 8)]);
    expect(replay(t + 1174, "live").castEvidence?.id).toBe("5782");
    expect(replay(t + 1176, "live").castEvidence).toBeNull();
    expect(replay(t + 1300, "live").castEvidence).toBeNull();
    expect(replay(t + 1410, "live").castEvidence?.line).toBe(8);
  });
  it("respects raw line order and rejects a root, miss, refresh, or restated aura", () => {
    const land = applied(stun, 1000);
    land.logLine.lineIndex = 2;
    expect(read([land])(t + 1010, "live").castEvidence).toBeNull();
    expect(read([land], [start(1000, 3)])(t + 1010, "live").castEvidence).not.toBeNull();
    const unknown = applied(stun, 1000);
    delete unknown.logLine.lineIndex;
    for (const events of [
      [unknown], [applied(root, 1050)], [applied(silence, 1050)],
      [makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, stun, t + 1050)],
      [makeAuraEvent(LogEvent.SPELL_MISSED, stun, t + 1050)],
      [removed(stun, 1049), applied(stun, 1050)],
      [applied(stun, 1050), ...Array.from({ length: 5 }, (_, i) => applied(String(80000 + i), 1050))],
    ]) expect(read(events)(t + 1100, "live").castEvidence).not.toBeNull();
  });
});

describe("separate control effects and protective auras", () => {
  it("keeps the existing silence through either blessing and closes Kidney Shot only on removal", () => {
    for (const blessing of ["1022", "204018"]) {
      const target = makeUnit(subject, {
        auraEvents: [
          applied("408", 100), applied(silence, 200),
          ...(blessing === "1022" ? [removed("408", 500)] : []),
          makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, blessing, t + 500, "paladin", subject, "BUFF"),
          removed(silence, 1430),
        ],
      });
      const read = makeReplayControl(combatOf(target), target, [op], []);
      const ids = (ms: number) => read(t + ms, "live").controls.map(c => c.id);
      expect(ids(499)).toEqual(["408", silence]);
      expect(ids(501)).toEqual(blessing === "1022" ? [silence] : ["408", silence]);
      expect(ids(1429)).toContain(silence);
      expect(ids(1431)).not.toContain(silence);
    }
  });

  it("does not invent a new control from an immune event or the next venom after Spider Venom dispel", () => {
    const target = makeUnit(subject, {
      auraEvents: [
        applied("356727", 100),
        makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "204018", t + 300, "paladin", subject, "BUFF"),
        ...[silence, "5782", "118"].map(id => makeAuraEvent(LogEvent.SPELL_MISSED, id, t + 400)),
      ],
      actionIn: [dispel("356727", 500)],
    });
    const read = makeReplayControl(combatOf(target), target, [op], []);
    expect(read(t + 499, "live").controls.map(c => c.id)).toEqual(["356727"]);
    for (const ms of [501, 3101]) expect(read(t + ms, "live").controls).toEqual([]);
  });
});
