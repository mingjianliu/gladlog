import { ensureAnalysisData } from "@gladlog/analysis";
import * as dispels from "@gladlog/analysis/src/utils/dispelAnalysis";
import { cleanseOpportunitiesForRound, DISPEL_COOLDOWNS_BY_SPELL } from "@gladlog/analysis/src/utils/dispelAnalysis";
import { beforeAll, expect, it, vi } from "vitest";

import { checkNamedRemoval, run } from "../scripts/scan5/cleanseRecovery";
import type { IRoundCtx } from "../scripts/scan5/ctx";

beforeAll(ensureAnalysisData);

const positions = (x = 100) => Array.from({ length: 20 }, (_, i) => ({
  timestamp: (i + 9) * 1000, logLine: { timestamp: (i + 9) * 1000 },
  advancedActorPositionX: x, advancedActorPositionY: 100,
}));

it.each([["64", "475"], ["103", "2782"]])("detects a zero cooldown on spec %s", (spec, id) => {
  const violate = vi.fn();
  const ctx = { menu: "", players: [], owner: { spec }, start: 0, bump: vi.fn(), violate } as unknown as IRoundCtx;
  run(ctx);
  expect(violate).not.toHaveBeenCalled();
  const saved = DISPEL_COOLDOWNS_BY_SPELL.get(id)!;
  try {
    DISPEL_COOLDOWNS_BY_SPELL.set(id, 0);
    run(ctx);
    expect(violate).toHaveBeenCalledWith("curseRemovalBaseCooldown", id, 0, id,
      "base cooldown 0s, expected 8s from DB2");
  } finally {
    DISPEL_COOLDOWNS_BY_SPELL.set(id, saved);
  }
});

it("finds a spent owner button on a teammate's opportunity", () => {
  const violate = vi.fn();
  const owner = { id: "owner", name: "owner", spec: "64", info: { talents: [{ id1: 62116, id2: 80175, count: 1 }] }, advancedActions: positions() };
  const players = [owner, { ...owner, name: "mate", id: "mate" }];
  const ctx = {
    owner,
    players, units: players, legacy: { startTime: 0, endTime: 60000 },
    menu: "- id=missed-cleanse:ally:12 type=missed-cleanse t=11.7s units=ally facts={t=11.7, target=ally, cc=Hex, duration=6.0, ownerDispelSpell=Remove Curse}",
    byName: new Map([["ally", { name: "ally", auraEvents: [], advancedActions: positions() }]]),
    start: 0, bump: vi.fn(), violate,
  } as unknown as IRoundCtx;
  const check = (timeSeconds: number) => checkNamedRemoval(ctx, {
    allyCleanse: [{ timeSeconds, sourceName: "owner", dispelSpellId: "475", dispelKind: "deliberate" }],
    missedCleanseWindows: [{ targetName: "ally", spellName: "Hex", dispelType: "Curse",
      timeSeconds: 11.7, durationSeconds: 6 }],
    lateCleanseWindows: [],
  } as never);
  check(6.7);
  expect(violate).not.toHaveBeenCalled();
  check(6.701);
  expect(violate.mock.calls[0]?.slice(0, 2)).toEqual(["spentOwnerCleanseNamed", "475"]);
});

it("rejects a team accusation across the queued second Purify recharge", () => {
  const violate = vi.fn();
  const owner = { id: "owner", name: "owner", spec: "257", advancedActions: positions(),
    info: { talents: [], pvpTalents: ["196439"] } };
  const ctx = {
    owner, players: [owner], legacy: { startTime: 0, endTime: 60000 },
    menu: "- id=missed-cleanse:ally:10 type=missed-cleanse t=10s units=ally facts={t=10, target=ally, cc=Polymorph, duration=6.0, ownerCanDispel=no, eligibleDispellers=no one on your team}",
    byName: new Map([["ally", { name: "ally", auraEvents: [], advancedActions: positions() }]]),
    start: 0, bump: vi.fn(), violate,
  } as unknown as IRoundCtx;
  const check = (presses: number[], durationSeconds = 6, mass = "absent") => {
    const priest = { ...owner,
      info: mass === "absent" ? owner.info : { talents: [{ id1: 109890, id2: 136157, count: 1 }], pvpTalents: ["196439"] },
      spellCastEvents: mass === "spent" ? [{
        spellId: "32375", srcUnitId: owner.id, timestamp: 5000,
        logLine: { event: "SPELL_CAST_SUCCESS", timestamp: 5000 },
      }] : [],
    };
    checkNamedRemoval({ ...ctx, owner: priest, players: [priest], units: [priest],
      menu: ctx.menu.replace("duration=6.0", "duration=" + durationSeconds.toFixed(1)) }, {
      allyCleanse: presses.map(timeSeconds => ({
        timeSeconds, sourceName: "owner", dispelSpellId: "527", dispelKind: "deliberate",
      })),
      missedCleanseWindows: [{ targetName: "ally", spellId: "118", spellName: "Polymorph",
        dispelType: "Magic", timeSeconds: 10, durationSeconds }],
      lateCleanseWindows: [],
    } as never);
  };
  check([1, 8.5]);
  expect(violate).not.toHaveBeenCalled();
  check([0, 1, 8.5]);
  expect(violate.mock.calls[0]?.[0]).toBe("spentTeamCleanseNamed");
  check([0, 1, 8.5], 6.1);
  expect.soft(violate).toHaveBeenCalledTimes(2);
  check([0, 1, 8.5], 9);
  expect.soft(violate).toHaveBeenCalledTimes(2);
  // ruling 34: a ready Mass Dispel does not carry the accusation
  check([0, 1, 8.5], 6, "ready");
  expect.soft(violate).toHaveBeenCalledTimes(3);
  check([0, 1, 8.5], 6, "spent");
  expect(violate).toHaveBeenCalledTimes(4);
});

it.each([false, true])("accounts for the Imp Lord replacement with a spent permanent Imp: %s", (petOut) => {
  const cast = (srcUnitId: string, spellId: string, timestamp: number) => ({
    srcUnitId, spellId, timestamp, logLine: { event: "SPELL_CAST_SUCCESS", timestamp },
  });
  const unit = (id: string, spec: string) => ({
    id, name: id, spec, advancedActions: positions(), info: { talents: [] }, reaction: 1, spellCastEvents: [],
    auraEvents: [], actionIn: [], actionOut: [], damageIn: [], deathRecords: [],
  });
  const owner = unit("priest", "257");
  const target = unit("ally", "71");
  const petId = ["Pet", "test", "test", "test", "test", "416", "test"].join("-");
  const petCasts = petOut ? [cast(petId, "89808", 19000)] : [];
  const pet = { ...unit(petId, ""), ownerId: "warlock", spellCastEvents: petCasts };
  const check = (summoned: boolean, dead = false) => {
    const warlock = { ...unit("warlock", "266"), petSpellCastEvents: petCasts,
      deathRecords: dead ? [{ timestamp: 18000 }] : [],
      spellCastEvents: summoned ? [cast("warlock", "1276452", 1000)] : [] };
    const players = [owner, warlock, target];
    const units = petOut ? [...players, pet] : players;
    const violate = vi.fn();
    const ctx = {
      owner, players, units, legacy: { startTime: 0, endTime: 60000, units },
      menu: "- id=missed-cleanse:ally:20 type=missed-cleanse t=20s units=ally facts={t=20, target=ally, cc=Polymorph, duration=6.0, ownerCanDispel=no, eligibleDispellers=Demonology Warlock}",
      byName: new Map([[target.name, target]]), start: 0, bump: vi.fn(), violate,
    } as unknown as IRoundCtx;
    if (summoned && !dead) {
      const { removalIds } = cleanseOpportunitiesForRound(
        ctx.players, [], ctx.legacy, petOut ? [pet] as never : [],
      ).activeFor("Magic", ctx.players[2], 20000, 26000);
      expect(removalIds(ctx.players[1])).toEqual(petOut ? ["89808", "132411"] : ["132411"]);
    }
    checkNamedRemoval(ctx, {
      allyCleanse: [{ timeSeconds: 19, sourceName: owner.name, dispelSpellId: "527", dispelKind: "deliberate" }],
      missedCleanseWindows: [{ targetName: target.name, spellId: "118", spellName: "Polymorph",
        dispelType: "Magic", timeSeconds: 20, durationSeconds: 6 }],
      lateCleanseWindows: [],
    } as never);
    return violate.mock.calls.length;
  };
  expect(check(true)).toBe(0);
  expect(check(false)).toBe(1);
  expect(check(true, true)).toBe(1);
});

it("rejects latency that includes the queued recharge", () => {
  const violate = vi.fn();
  const owner = { id: "o", name: "o", advancedActions: positions(), spec: "257", info: { talents: [], pvpTalents: ["196439"] } };
  const check = (durationSeconds: number, latency: number) => checkNamedRemoval({
    owner, players: [owner], units: [owner], legacy: { startTime: 0, endTime: 60000 },
    menu: `- type=missed-cleanse t=10s units=ally facts={cc=Polymorph, latencyS=${latency}}`,
    byName: new Map([["ally", { name: "ally", advancedActions: positions(), auraEvents: [] }]]),
    start: 0, bump: vi.fn(), violate,
  } as unknown as IRoundCtx, {
    allyCleanse: [0, 1, 8.5].map(timeSeconds => ({
      timeSeconds, sourceName: "o", dispelSpellId: "527", dispelKind: "deliberate",
    })),
    missedCleanseWindows: [],
    lateCleanseWindows: [{ targetName: "ally", spellId: "118", spellName: "Polymorph",
      dispelType: "Magic", timeSeconds: 10, durationSeconds }],
  } as never);
  check(9, 3);
  expect(violate).not.toHaveBeenCalled();
  check(9, 9);
  check(6.1, 6);
  expect(violate.mock.calls.map(c => c[0])).toEqual(["cleanseLatency", "cleanseLatency"]);
});

it("rejects a pooled team exemption even when it suppressed the whole menu", () => {
  const violate = vi.fn();
  const owner = { id: "o", name: "o", spec: "270", info: {} };
  const check = (dispelSpellId: string) => {
    const summary = vi.spyOn(dispels, "reconstructDispelSummary").mockReturnValue({
      allyCleanse: [{ timeSeconds: 8, sourceName: "o", dispelSpellId, dispelKind: "deliberate" }],
      missedCleanseWindows: [{ targetName: "ally", spellId: "118", spellName: "Polymorph",
        dispelType: "Magic", timeSeconds: 10, durationSeconds: 6, cleanseWasOnCD: true }],
      lateCleanseWindows: [],
    } as never);
    try {
      run({
        owner, players: [owner], units: [owner], legacy: { startTime: 0, endTime: 60000 },
        menu: "", byName: new Map([["ally", { name: "ally", auraEvents: [], advancedActions: positions() }]]),
        start: 0, bump: vi.fn(), violate,
      } as unknown as IRoundCtx);
    } finally {
      summary.mockRestore();
    }
  };
  check("115450");
  expect(violate).not.toHaveBeenCalled();
  check("115310");
  expect(violate.mock.calls.map(c => c[0])).toEqual(["falseTeamCleanseExemption"]);
});

it("catches a late accusation when the early reach sweep is negative", () => {
  const violate = vi.fn();
  const unit = (name: string, x: number) => ({
    id: name, name, spec: "257", info: { talents: [] },
    advancedActions: [10, 11, 12, 13].map(t => ({
      timestamp: t * 1000, logLine: { timestamp: t * 1000 }, advancedActorPositionX: x, advancedActorPositionY: 100,
    })),
  });
  const owner = unit("o", 100);
  const check = (x: number, late = true) => checkNamedRemoval({
    owner, players: [owner], units: [owner], legacy: { startTime: 0, endTime: 60000 },
    menu: late ? "- type=missed-cleanse t=10s units=ally facts={cc=Polymorph, latencyS=5}"
      : "- type=missed-cleanse t=10s units=ally facts={cc=Polymorph, ownerDispelSpell=Purify}",
    byName: new Map([["ally", unit("ally", x)]]),
    start: 0, bump: vi.fn(), violate,
  } as unknown as IRoundCtx, {
    allyCleanse: [], missedCleanseWindows: [{ targetName: "ally", spellId: "118", spellName: "Polymorph",
      dispelType: "Magic", timeSeconds: 10, durationSeconds: 5 }],
    lateCleanseWindows: [{ targetName: "ally", spellId: "118", spellName: "Polymorph",
      dispelType: "Magic", timeSeconds: 10, durationSeconds: 5 }],
  } as never);
  check(110);
  expect(violate).not.toHaveBeenCalled();
  check(180);
  expect(violate.mock.calls.map(c => c[0])).toEqual(["lateCleanseReach"]);
  violate.mockClear();
  check(180, false);
  expect(violate.mock.calls.map(c => c[0])).toEqual(["spentTeamCleanseNamed", "spentOwnerCleanseNamed"]);
});
