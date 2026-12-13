import {
  type AtomicArenaCombat,
  CombatResult,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import {
  controlApplications,
  controlStateAt,
  makeControlPressWitness,
  reviewControl,
} from "../src/utils/controlLifecycle";
import { makeReplayControl } from "../src/utils/replayControl";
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

function review(unit: ReturnType<typeof makeUnit>, line: string) {
  return reviewControl({
    combat: combatOf(unit),
    owner: unit,
    friends: [unit],
    enemies: [op],
    text: `<unit id="1" name="${unit.name}" spec="Mage" role="log owner">\n${line}`,
  });
}

describe("control lifecycle evidence", () => {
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
    expect(controlStateAt([app], target, t + 3000, frostbolt)[0].spell).toBe(
      "restricted",
    );
    expect(controlStateAt([app], target, t + 3100, frostbolt)).toEqual([]);
    const corrected = review(
      target,
      "0:01  [CC ON TEAM]   1(Mage) ← Hammer of Justice (by 2(Paladin)) | 6s",
    );
    expect(corrected.checked).toBe(1);
    expect(corrected.text).toContain("| 2s | dispelled by Purify");
    expect(corrected.evidence[0].rows).toEqual([app]);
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
    const applications = controlApplications(unit);
    const byKind = (spell: string) =>
      Object.fromEntries(
        controlStateAt(applications, unit, t + 1800, spell).map((s) => [
          s.application.kind,
          s.spell,
        ]),
      );
    expect(byKind(frostbolt)).toEqual({
      root: "allowed",
      silence: "restricted",
    });
    expect(byKind("1766")).toEqual({ root: "allowed", silence: "allowed" });
  });

  it("names a break only when the broken row has one attributable open copy", () => {
    const breakRow = makeAuraEvent(
      LogEvent.SPELL_AURA_BROKEN_SPELL,
      root,
      t + 1600,
      "friend-1",
      subject,
    );
    const target = makeUnit(subject, {
      auraEvents: [applied(root, 1000), breakRow, removed(root, 1700)],
    });
    const [application] = controlApplications(target);
    expect(application.closeKind).toBe("broken");
    expect(application.close?.lineIndex).toBe(breakRow.logLine.lineIndex);
  });

  it("replaces the hard-CC analogy on a matched root while retaining reach and duration", () => {
    const unit = makeUnit(subject, {
      auraEvents: [applied(root, 1000), removed(root, 4500)],
    });
    const line =
      "0:01  [ROOT]   Frost Nova (from 2(Mage)) rooted friendly [YOU] 1(Warrior) (melee) for 3.5s — nearest enemy beyond 12yd for 3s — could not attack; this stretch worked like hard CC";
    const result = review(unit, line);
    expect(result.checked).toBe(1);
    expect(result.text).toContain(
      "for 3.5s — nearest enemy beyond 12yd for 3s — could not attack; movement was restricted by the root",
    );
    expect(result.evidence[0]).toMatchObject({
      rule: "root-mobility",
      before: line,
    });
  });

  it("states a successful silence-exempt press with its original row", () => {
    const kick = makeSpellCastEvent("1766", t + 2000, source, source, subject);
    const unit = makeUnit(subject, {
      auraEvents: [applied(silence, 1000), removed(silence, 4000)],
      spellCastEvents: [kick],
    });
    const result = review(
      unit,
      "0:01  [SILENCE]   1(Rogue) ← Silence (by 2(Priest)) | 3s",
    );
    expect(result.checked).toBe(1);
    expect(result.text).toContain(
      "Kick successfully cast at 0:02 during this silence",
    );
    expect(result.evidence[0].rows[1]).toMatchObject({
      ms: t + 2000,
      lineIndex: kick.logLine.lineIndex,
    });
  });

  it("does not assign an end or restrict a specific action with only an opening row", () => {
    const unit = makeUnit(subject, { auraEvents: [applied(silence, 1000)] });
    const [state] = controlStateAt(
      controlApplications(unit),
      unit,
      t + 2000,
      frostbolt,
    );
    expect(state.spell).toBe("unknown");
  });
});

describe("replay control views", () => {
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
