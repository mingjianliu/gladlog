import { ensureAnalysisData } from "@gladlog/analysis";
import {
  CombatUnitClass,
  CombatUnitReaction,
  CombatUnitSpec,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import {
  makeAdvancedAction,
  makeAuraEvent,
  makeSpellCastEvent,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  type AlternativeConstraint,
  alternativeConstraintStatus,
  analyzeAlternatives,
} from "../scripts/roundState/alternatives";
import type { IContext } from "../scripts/verify/rounds";

beforeAll(async () => {
  await ensureAnalysisData();
}, 60000);

const start = 1789990000000;
const ms = (offset: number) => start + offset;
const ready = (
  key: string,
  state: AlternativeConstraint["state"],
  required = true,
) => ({
  key,
  state,
  required,
  reason: key,
  refs: ["L1"],
});

it("requires a witness for each necessary input and preserves restriction precedence", () => {
  const cooldown = ready("cooldown", "supported");
  const unknown = ready("range", "unknown");
  const block = ready("control", "restricted");
  expect(alternativeConstraintStatus([cooldown, unknown])).toBe("unknown");
  expect(alternativeConstraintStatus([cooldown, unknown, block])).toBe(
    "blocked",
  );
  expect(
    alternativeConstraintStatus([cooldown, ready("path", "unknown", false)]),
  ).toBe("conditional");
});

function arena(canSee: boolean, stunned: boolean) {
  const victim = "Player-1-victim",
    helper = "Player-1-helper",
    enemy = "Player-2-enemy";
  const save = makeSpellCastEvent("33206", ms(3737), victim, "Victim", helper);
  const sameMsDeath = makeSpellCastEvent(
    "33206",
    ms(4000),
    victim,
    "Victim",
    helper,
  );
  const victimHp = [1300, 2200, 2900, 3800].map((t) => ({
    ...makeAdvancedAction(ms(t), 10, 5, 500000, 180000),
    advancedActorId: victim,
  }));
  const healerPos = canSee
    ? [1300, 2200, 2900, 3800].map((t) => ({
        ...makeAdvancedAction(ms(t), 12, 6),
        advancedActorId: helper,
      }))
    : [];
  const units = [
    makeUnit(victim, {
      info: {},
      class: CombatUnitClass.Druid,
      spec: CombatUnitSpec.Druid_Feral,
      advancedActions: victimHp,
      deathRecords: [{ timestamp: ms(4000), lineIndex: 99 }],
      auraEvents: stunned
        ? [
            makeAuraEvent(
              LogEvent.SPELL_AURA_APPLIED,
              "853",
              ms(1900),
              enemy,
              victim,
            ),
            makeAuraEvent(
              LogEvent.SPELL_AURA_REMOVED,
              "853",
              ms(4000),
              enemy,
              victim,
            ),
          ]
        : [],
    }),
    makeUnit(helper, {
      info: {},
      class: CombatUnitClass.Priest,
      spec: CombatUnitSpec.Priest_Discipline,
      advancedActions: healerPos,
      spellCastEvents: [save, sameMsDeath],
    }),
    makeUnit(enemy, { info: {}, reaction: CombatUnitReaction.Hostile }),
  ];
  const legacy = {
    startTime: start,
    endTime: ms(4500),
    startInfo: { bracket: "3v3", zoneId: 0 },
    units: Object.fromEntries(units.map((u) => [u.id, u])),
  };
  const c = {
    legacy,
    logged: legacy,
    start,
    end: ms(4500),
    roundEndAt: ms(4500),
    rawLines: [],
    rawStreams: () => ({ available: false, manaSamples: [], castFailed: [] }),
  } as unknown as IContext;
  return { c, save, helper, victim };
}

it("replays the actual press even when spatial data is missing and excludes the death millisecond", () => {
  const { c, helper, victim, save } = arena(false, false);
  const { windows } = analyzeAlternatives(c);
  expect(windows).toHaveLength(1);
  const w = windows[0]!;
  expect(w).toMatchObject({
    cause: "death",
    targetId: victim,
    fromMs: ms(1000),
    toMs: ms(4000),
  });
  expect(w.actual).toHaveLength(1);
  expect(w.actual[0]).toMatchObject({
    actorId: helper,
    spellId: "33206",
    atMs: ms(3737),
    line: save.logLine.lineIndex,
  });
  const observed = w.options.find(
    (o) => o.actorId === helper && o.spellId === "33206",
  )!;
  expect(observed).toMatchObject({
    status: "observed",
    firstObservedMs: ms(3737),
    firstEvidenceMs: ms(3737),
  });
  expect(observed.constraints).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: "target", state: "supported" }),
      expect.objectContaining({ key: "range", state: "unknown" }),
      expect.objectContaining({ key: "sight", state: "unknown" }),
    ]),
  );
  expect(w.evidence).toMatchObject({
    level: "observed",
    refs: expect.arrayContaining(["L99"]),
  });
  expect(JSON.parse(JSON.stringify(w))).toEqual(w);
});

it("does not invent a walking route under a recorded stun", () => {
  const { c } = arena(true, true);
  const move = analyzeAlternatives(c).windows[0]!.options.find(
    (o) => o.kind === "move",
  )!;
  expect(move).toMatchObject({ status: "hypothesis", firstEvidenceMs: null });
  expect(move.blockingCounts["movement-control"]).toBeGreaterThan(0);
  expect(move.constraints).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: "path", state: "unknown" }),
    ]),
  );
});

it("keeps repeat rejects separate and leaves earlier options untouched", () => {
  const { c, helper } = arena(false, false);
  const initial = analyzeAlternatives(c);
  const original = c.rawStreams();
  const reject = (tSeconds: number) => ({
    tSeconds,
    unitGuid: helper,
    spellId: 33206,
    spellName: "Pain Suppression",
    reason: "Not yet recovered",
  });
  const fresh = analyzeAlternatives({
    ...c,
    rawStreams: () => ({
      ...original,
      available: true,
      castFailed: [reject(4.037), reject(4.038)],
    }),
  });
  expect(fresh.windows).toEqual(initial.windows);
  const counts = fresh.actionChecks!.counts;
  expect(counts["not-ready/repeated"]).toBe(1);
  expect(
    ["unknown", "restricted", "both-clear"].reduce(
      (sum, k) => sum + (counts["not-ready/" + k] ?? 0),
      0,
    ),
  ).toBe(1);
});
