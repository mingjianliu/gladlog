import { controlApplications } from "@gladlog/analysis/src/utils/controlLifecycle";
import {
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "@gladlog/analysis/test/ported/testHelpers";
import {
  type AtomicArenaCombat,
  CombatResult,
  LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { reviewControl } from "../scripts/roundState/controlReview";
const subject = "player-1";
const source = "enemy-1";
const op = makeUnit(source);
const stun = "853";
const silence = "15487";
const root = "122";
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

describe("historical control text review", () => {
  it("repairs a text duration with one witnessed dispel", () => {
    const refresh = makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, stun, t + 2000);
    const target = makeUnit(subject, {
      auraEvents: [applied(stun, 1000), refresh, removed(stun, 7000)],
      actionIn: [dispel(stun, 3100)],
    });
    const [app] = controlApplications(target);
    const corrected = review(
      target,
      "0:01  [CC ON TEAM]   1(Mage) ← Hammer of Justice (by 2(Paladin)) | 6s",
    );
    expect(corrected.checked).toBe(1);
    expect(corrected.text).toContain("| 2s | dispelled by Purify");
    expect(corrected.evidence[0].rows).toEqual([app]);
  });
  it("replaces the hard-CC analogy on a matched root while retaining reach and duration", () => {
    const unit = makeUnit(subject, {
      auraEvents: [applied(root, 1000), removed(root, 4500)],
    });
    // the pinned reference commit words the count `for 3s`; a prompt
    // rendered since 2026-12-27 `in 3 sampled seconds` — both are read, and
    // the rewrite keeps the line's own wording
    for (const count of ["for 3s", "in 3 sampled seconds"]) {
      const line = `0:01  [ROOT]   Frost Nova (from 2(Mage)) rooted friendly [YOU] 1(Warrior) (melee) for 3.5s — nearest enemy beyond 12yd ${count} — could not attack; this stretch worked like hard CC`;
      const result = review(unit, line);
      expect(result.checked).toBe(1);
      expect(result.text).toContain(
        `for 3.5s — nearest enemy beyond 12yd ${count} — could not attack; movement was restricted by the root`,
      );
      expect(result.evidence[0]).toMatchObject({
        rule: "root-mobility",
        before: line,
      });
    }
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
  it("does not duplicate a success witness on a second review pass", () => {
    const disarm = "236077";
    const sprint = makeSpellCastEvent(
      "2983",
      t + 1800,
      subject,
      subject,
      subject,
    );
    const unit = makeUnit(subject, {
      auraEvents: [applied(disarm, 1000), removed(disarm, 4000)],
      spellCastEvents: [sprint],
    });
    const row = "0:01  [DISARM]   1(Rogue) ← Disarm (by 2(Warrior)) | 3s";
    const once = review(unit, row);
    expect(once.text).toContain(
      "Sprint successfully cast at 0:01 during this disarm",
    );
    const repeated = review(unit, once.text.split("\n").at(-1)!);
    expect(repeated.text).toBe(once.text);
    expect(repeated.evidence).toEqual([]);
  });
});
