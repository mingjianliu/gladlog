import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { type AtomicArenaCombat, CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { makeUnit } from "../../analysis/test/ported/testHelpers";
import { buildActionReach } from "../scripts/roundState/actionReach";
import { swiftmendRechecks } from "../scripts/roundState/actionSwiftmend";

beforeAll(async () => { await ensureAnalysisData(); });
const start = parseRawTimestamp("11/30/2026 23:41:35.000-5")!;
const at = start + 25000;
const on = LogEvent.SPELL_AURA_APPLIED;
const off = LogEvent.SPELL_AURA_REMOVED;
function event(id: string, ms: number, line: number, type = on) {
  const timestamp = at + ms;
  return {
    srcUnitId: "a", destUnitId: "b", spellId: id, timestamp, auraType: "BUFF",
    logLine: { timestamp, lineIndex: line, event: type },
  };
}
const rows = ["774", "155777", "48438", "8936"].flatMap((id, i) => [
  event(id, -8000 + 2000 * i, 10 + i * 2),
  event(id, -6500 + 2000 * i, 11 + i * 2, off),
]);
const pick = { id1: 82079, id2: 137507, count: 1 };
function check({ auras = rows, since = start as number | null, traits = [pick],
  casts = [] as ReturnType<typeof event>[], heals = [] as ReturnType<typeof event>[],
  spellId = "18562", ms = at, parallel = false } = {}) {
  const a = {
    ...makeUnit("a"), spec: CombatUnitSpec.Druid_Restoration, info: { talents: traits },
    logStatedStartMs: start, spellCastEvents: casts,
  } as unknown as ICombatUnit;
  const b = { ...makeUnit("b"), auraEvents: auras, healIn: heals } as unknown as ICombatUnit;
  const combat = {
    units: { a, b }, startTime: start, endTime: at + 5000, startInfo: { zoneId: "0" },
  } as unknown as AtomicArenaCombat;
  const players = [{ id: "a", side: 0 }, { id: "b", side: 0 }] as Parameters<typeof buildActionReach>[1]["players"];
  const reach = buildActionReach(combat, { players }, () => since);
  const choice = { actorId: "a", targetId: "b", spellId, kind: "heal" };
  if (parallel) {
    const checks = reach.withRecipient(choice, ms, () => [
      { key: "target", state: "supported", code: "direct-friendly-target", refs: [], reason: "friendly" },
      { key: "sight", state: "restricted", code: "obstacle", refs: ["L32"], reason: "obstacle" },
    ]);
    expect(checks.map((c) => c.code)).toEqual(["swiftmend-unconfirmed-recipient", "obstacle"]);
  }
  return reach(choice, ms, true)?.find((g) => g.code?.startsWith("swiftmend-"));
}

describe("Swiftmend recipient prerequisites", () => {
  it("requires explicit closed episodes for all four eligible effects on the proposed recipient", () => {
    expect(check()).toMatchObject({
      state: "restricted", key: "target",
      refs: expect.arrayContaining(["L10", "L11", "L12", "L13", "L14", "L15", "L16", "L17"]),
    });
    expect(check({ auras: [...rows, event("774", 1, 19)] })).toEqual(check());
  });
  it("does not infer absence from missing rows, reordered events, fresh casts or consumption lag", () => {
    for (const options of [
      { auras: [] }, { auras: rows.slice(1) }, { auras: rows.slice(0, -1) },
      { traits: [{ ...pick, id2: 137508 }] },
      { auras: [...rows.slice(0, -1), { ...rows.at(-1)!, destUnitId: "other" }] },
      { auras: [...rows, event("8936", -500, 18)] },
      { auras: [...rows, ...Array.from({ length: 6 }, (_, i) => event(String(i), -220, 20 + i))] },
      { traits: [] }, { since: null }, { since: at - 7800 }, { spellId: "774" },
      { auras: [...rows, event("774", 0, 19)] },
      { auras: [...rows, event("8936", -400, 19, LogEvent.SPELL_AURA_REFRESH)] },
      { auras: [...rows, { ...event("774", -400, 19), srcUnitId: "other" }] },
      { auras: [...rows.slice(0, -1), event("8936", -27, 17, off)] },
      { auras: [...rows.slice(0, -1), event("8936", -500, 15, off)] },
    ]) expect(check(options)).toBeUndefined();
  });
  it("does not reopen a closed target from a cast on another ally or an unpaired tick", () => {
    const other = { ...event("8936", -300, 19, LogEvent.SPELL_CAST_SUCCESS), destUnitId: "other" };
    const tick = event("774", -300, 19, LogEvent.SPELL_PERIODIC_HEAL);
    for (const options of [
      { casts: [other], parallel: true }, { casts: [{ ...other, destUnitId: "b" }] }, { heals: [tick] },
    ]) expect(check(options)).toMatchObject({
      key: "target", state: "unknown", code: "swiftmend-unconfirmed-recipient",
      refs: expect.arrayContaining(["L17", "L19"]),
    });
    expect(check({ casts: [other], ms: at - 301 })?.state).toBe("restricted");
    expect(check({ casts: [other], auras: [...rows, event("8936", -299, 20)] })).toBeUndefined();
  });
  it("only revisits a previously closed target after a fresh matching application", () => {
    const actor = {
      ...makeUnit("a"), spec: CombatUnitSpec.Druid_Restoration, info: { talents: [pick] },
      logStatedStartMs: start, spellCastEvents: [event("774", 172, 19, LogEvent.SPELL_CAST_SUCCESS)],
    } as unknown as ICombatUnit;
    const grant = event("774", 172, 20);
    const times = (extra: typeof rows, samples = [at], end = at + 1000) =>
      swiftmendRechecks(actor, { ...makeUnit("b"), auraEvents: [...rows, ...extra], healIn: [] } as unknown as ICombatUnit,
        samples, end, () => start);
    expect(times([grant])).toEqual([at + 173]);
    expect(times([event("774", 171, 19)])).toEqual([]);
    expect(times([event("8936", 172, 21)])).toEqual([]);
    expect(times([grant], [at - 600])).toEqual([]);
    expect(times([grant], [at], at + 173)).toEqual([]);
    expect(times([{ ...grant, srcUnitId: "other" }])).toEqual([]);
    expect(times([{ ...grant, destUnitId: "other" }])).toEqual([]);
    expect(times([grant, event("774", 172, 21, off)])).toEqual([]);
    expect(times([grant, ...Array.from({ length: 5 }, (_, i) => event(String(i), 172, 21 + i))])).toEqual([]);
  });
});
