import {
  type AtomicArenaCombat, CombatUnitPowerType, type ICombatUnit, type ISpellEvent, LogEvent,
} from "@gladlog/parser-compat";
import { describe, expect, it } from "vitest";

import { buildActionGcd } from "../scripts/roundState/actionGcd";
import { recoverySamples, sampleRecovery } from "../scripts/roundState/actionGcdFloor";

const actor = "Player-1";
const target = "Player-2";
const press = Date.UTC(2026, 11, 5, 1, 7, 14);
const start = press - 5000;
function fixture({
  owner = actor, flags = "0x511", spec = "256", id = "32379", cost = 1250,
  gain = "", parent = "", duplicateGain = false, gainSource = actor, gainOffset = 1,
  receipt = false, delay = 1, twin = false, wrongTarget = false, periodic = false, empty = false,
  crowded = false, bar = false, rawId = "", holy = 0, rawCost = "", stalled = false, nonGlobal = false, toll = false, dest = target, rawActor = actor, interrupted = false,
} = {}) {
  const raw = `12/4/2026 20:07:14.000-5  SPELL_CAST_SUCCESS,${rawActor},nil,${flags},0x0,${dest},nil,0x548,0x0,${rawId || id},Test,32,${actor},0000000000000000,1026131,1094920,351,4258,1031,2920,0,0,${holy ? "9|0,4|5652,5|273000," + holy + "|" : "0,5652,273000,"}${rawCost || cost},-2038.41,6666.87,0,1.1882,344`;
  const cast = (spellId: string, timestamp: number, lineIndex: number, event = LogEvent.SPELL_CAST_SUCCESS) => ({
    srcUnitId: actor, destUnitId: dest, spellId, timestamp,
    powerCosts: [...(holy ? [{ type: CombatUnitPowerType.HolyPower, cost: holy }] : []), { type: CombatUnitPowerType.Mana, cost }],
    logLine: { timestamp, lineIndex, event },
  }) as ISpellEvent;
  const unit = {
    id: actor, spec, actionIn: interrupted ? [{
      destUnitId: actor, logLine: { event: LogEvent.SPELL_INTERRUPT, timestamp: press + 40, lineIndex: 16 },
    }] : [],
    spellCastEvents: [...(toll ? [cast("375576", press - 3000, 0)] : []), ...(crowded ? [cast("589", press - 200, 1)] : []), cast(id, press, 15), ...(nonGlobal ? [cast("586", press + 90, 16)] : [])],
    castStartEvents: bar ? [cast(id, press - 1000, 1, LogEvent.SPELL_CAST_START)] : [],
    auraEvents: [], healOut: [],
    advancedActions: [{ advancedActorId: actor, logLine: { timestamp: press, lineIndex: 15 } }],
  } as unknown as ICombatUnit;
  const history = Array.from({ length: 15 }, (_, i) => {
    const t = i * 100 + 12500 - (stalled && i < 14 ? 1 : 0);
    return `12/4/2026 20:07:${(t / 1000).toFixed(3)}-5  SPELL_AURA_APPLIED`;
  });
  const lines = [...history, raw];
  if (parent) unit.spellCastEvents.unshift(cast(parent, press - 1100, 4));
  if (gain) {
    const line = raw.replace("SPELL_CAST_SUCCESS," + actor, "SPELL_ENERGIZE," + gainSource)
      .replace("," + target + ",", "," + actor + ",").replace("14.000", "13.999");
    // Keep the preceding 100 ms sample and index the gain immediately before success.
    lines.splice(15, 0, line + "," + gain);
    unit.spellCastEvents.at(-1)!.logLine.lineIndex = 16;
    const energy = { ...cast(id, press - 1, 16 - gainOffset, LogEvent.SPELL_ENERGIZE), destUnitId: actor };
    unit.actionOut = duplicateGain ? [energy, energy] : [energy];
  }
  if (receipt) {
    const event = id === "527" ? LogEvent.SPELL_DISPEL : LogEvent.SPELL_DAMAGE;
    const suffix = id === "527" ? ",118,Polymorph,64,DEBUFF" :
      ",1011,1011,-1,32,0,0,0,nil,nil,nil";
    const hits = Array.from({ length: twin ? 2 : 1 }, () => {
      const hit = raw.replace("14.000", "14." + String(delay).padStart(3, "0"))
        .replace("SPELL_CAST_SUCCESS", periodic ? "SPELL_PERIODIC_DAMAGE" : event)
        .replace("," + target + ",", wrongTarget ? ",Player-3," : "," + target + ",");
      lines.push((id === "527" ? hit.split(",").slice(0, 12).join(",") : hit) + (empty ? suffix.replace(/^,\d+/, ",0") : suffix));
      return cast(id, press + delay, lines.length - 1, event);
    });
    if (id === "527") unit.actionOut = hits;
    else unit.damageOut = hits as unknown as ICombatUnit["damageOut"];
  }
  const combat = { playerId: owner, rawLines: lines } as AtomicArenaCombat;
  return buildActionGcd(unit, start, press + 6000, [], combat);
}
describe("global recovery minimum for immediate execution", () => {
  it("bounds an ordinary paid foreground instant, without asserting queue state or readiness", () => {
    const read = fixture();
    for (const dt of [6, 449, 649]) {
      expect(read("186263", press + dt, start)).toMatchObject({
        state: "restricted", code: "gcd-local-minimum", required: true,
        refs: expect.arrayContaining(["L15", actor + "@" + press + "/32379"]),
        floor: { untilMs: press + 650, trigger: "32379", line: 15 },
      });
    }
    for (const dt of [0, 5, 650, 749, 750])
      expect(read("186263", press + dt, start).state).not.toBe("restricted");
    expect(read("586", press + 449, start).state).toBe("supported");
    expect(read("186263", press + 449, start, 1).state).not.toBe("restricted");
    expect(read("186263", press + 449, null).state).toBe("unknown");
  });
  it.each([
    { spec: "256", id: "527", cost: 3250, candidate: "47540" },
    { spec: "267", id: "445468", cost: 3750, candidate: "17962" },
  ])("requires an independent direct receipt for $id", args => {
    const valid = { ...args, receipt: true };
    const read = fixture(valid);
    for (const dt of [6, 649]) {
      expect(read(args.candidate, press + dt, start)).toMatchObject({
        state: "restricted", code: "gcd-local-minimum", refs: expect.arrayContaining(["L15", "L16"]),
        floor: { untilMs: press + 650, trigger: args.id },
      });
    }
    for (const delay of [0, 5]) expect(fixture({ ...valid, delay })(args.candidate, press + 6, start).state).toBe("restricted");
    for (const dt of [5, 650]) expect(read(args.candidate, press + dt, start).state).toBe("unknown");
    for (const change of [{ receipt: false }, { delay: 6 }, { twin: true }, { wrongTarget: true },
      { periodic: true }, { empty: true }, { owner: target }, { cost: 0 }, { spec: "65" }, { stalled: true },
      { crowded: true }, { interrupted: true }, { nonGlobal: true }])
      expect(fixture({ ...valid, ...change })(args.candidate, press + 449, start).state).not.toBe("restricted");
  });
  it("binds a generator to a self gain, a distinct success and a direct hit without reusing triggered attacks", () => {
    const blade = { spec: "70", id: "184575", cost: 0, gain: "1.0000,0.0000,9,5", receipt: true };
    const read = fixture(blade);
    expect(read("20271", press + 6, start)).toMatchObject({
      state: "restricted", code: "gcd-local-minimum", refs: expect.arrayContaining(["L15", "L16", "L17"]),
      floor: { trigger: "184575", gainLine: 15, line: 16, deliveryLine: 17, untilMs: press + 650 },
    });
    expect(read("20271", press + 650, start).state).toBe("unknown");
    expect(fixture({ ...blade, gain: "2.0000,0.0000,9,5" })("20271", press + 649, start).state).toBe("restricted");
    for (const change of [{ gain: "" }, { gain: "0.0000,1.0000,9,5" }, { gain: "1.0000,0.0000,0,5" },
      { gain: "1.0000,1.0000,9,5" }, { gain: "1.0000,0.0000,9,4" }, { duplicateGain: true },
      { gainOffset: 0 }, { gainOffset: 2 }, { gainSource: target }, { gain: "1x,0,9,5" },
      { parent: "24275" }, { parent: "375576" }, { cost: 1 }, { wrongTarget: true }, { twin: true },
      { receipt: false }, { periodic: true }, { spec: "65" }, { owner: target }, { rawActor: target },
      { id: "24275" }, { stalled: true }, { dest: actor }])
      expect(fixture({ ...blade, ...change })("20271", press + 449, start).state).not.toBe("restricted");
  });
  it("requires both nominal costs on a paladin spender and a matching raw receipt", () => {
    const paid = { spec: "65", id: "85673", cost: 1500, holy: 3 };
    expect(fixture(paid)("1022", press + 449, start).state).toBe("restricted");
    for (const change of [{ dest: actor }, { holy: 2 }, { holy: 0 }, { cost: 0 }, { rawCost: "0" }])
      expect(fixture({ ...paid, ...change })("1022", press + 449, start).state).not.toBe("restricted");
  });
  it("rejects observer clocks, ambiguous batches, partial history and unverified spell variants", () => {
    for (const args of [
      { spec: "70", id: "1044", cost: 3500, dest: actor },
      { spec: "70", id: "20271", cost: 1500, toll: true },
      { stalled: true }, { rawActor: target }, { dest: "Creature-1" }, { nonGlobal: true },
      { spec: "270", id: "467307", cost: 3125 },
      { owner: target }, { flags: "0x512" }, { rawId: "589" }, { cost: 0 }, { cost: 250 },
      { crowded: true }, { bar: true }, { interrupted: true }, { spec: "65" },
      { spec: "264", id: "204336", cost: 2950 }, { id: "47540", cost: 3200 },
    ]) expect(fixture(args)("186263", press + 449, start).state).not.toBe("restricted");
    expect(fixture({ interrupted: true })("186263", press + 39, start).state).toBe("restricted");
  });
});

describe("global recovery sampling", () => {
  it("preserves the original witness when the later query becomes unknown", () => {
    const read = fixture();
    const at = press + 449;
    const expire = press + 650;
    const evaluate = (atMs: number) => ({ atMs, constraints: [read("186263", atMs, start)] });
    const points = sampleRecovery([at], expire + 1, evaluate);
    expect(points.map(p => p.atMs)).toEqual([at, expire]);
    expect(points[1]!.constraints[0]!.state).toBe("unknown");
    expect(recoverySamples(points)).toEqual([{ atMs: at, trigger: "32379", fromMs: press, line: 15, untilMs: expire }]);
    expect(sampleRecovery([at], expire, evaluate)).toHaveLength(1);
  });
  it("rechecks successive deadlines once and keeps chronological order", () => {
    const points = sampleRecovery([0, 200, 1400], 1401, atMs => ({
      atMs, constraints: atMs >= 1300 ? [] : [{
        floor: { fromMs: atMs < 650 ? 0 : 650, trigger: "17", line: 3, untilMs: atMs < 650 ? 650 : 1300 },
      }],
    }));
    expect(points.map(p => p.atMs)).toEqual([0, 200, 650, 1300, 1400]);
  });
});

it("re-evaluates nested checks once without attaching their timers to the break", () => {
  const points = sampleRecovery([100, 400], 800, atMs => ({
    atMs, constraints: [], followUpChecks: atMs === 100 ? [400, 400, 800] : [401],
  }));
  expect(points.map(p => p.atMs)).toEqual([100, 400, 401]);
  expect(recoverySamples(points)).toEqual([]);
});
