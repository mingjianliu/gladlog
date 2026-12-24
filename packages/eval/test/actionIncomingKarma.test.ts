import type { CastFailedEvent } from "@gladlog/analysis/src/utils/rawStreams";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { type AtomicArenaCombat, CombatUnitSpec, LogEvent } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import {
  makeAdvancedAction, makeAuraEvent, makeDamageEvent, makeSpellCastEvent, makeUnit,
} from "../../analysis/test/ported/testHelpers";
import { buildHostileAnchor } from "../scripts/roundState/actionHostile";

const startRaw = "11/30/2026 20:10:00.000-8";
const batchRaw = "11/30/2026 20:10:02.000-8";
const start = parseRawTimestamp(startRaw)!;
const batch = start + 2000;
const actor = "Player-1";
const enemy = "Player-2";
const bystander = "Player-3";
const id = "122470";
const queryMs = batch + 1;

function line(
  event: string, spell: string, target: string, sampled: string,
  x: number, y: number, yaw: string, flags = "0x548", costs?: number[][],
) {
  return batchRaw + "  " + [
    event, enemy, '"Enemy"', flags, "0", target, '"Monk"', "0x511", "0",
    spell, '"Selected strike"', "0x1", sampled, "0000000000000000",
    "500", "500", ...Array(6).fill("0"),
    costs?.map(c => c[0]).join("|") ?? "0", "0", "0", costs?.map(c => c[1]).join("|") ?? "0",
    x.toFixed(2), y.toFixed(2), "0", yaw, "344",
  ].join(",");
}

function point(unit: string, x: number, y: number, index: number, at = batch) {
  const sample = makeAdvancedAction(at, x, y, 500, 500);
  return {
    ...sample,
    advancedActorId: unit,
    logLine: { ...sample.logLine, lineIndex: index },
  };
}

type Trial = {
  spec?: CombatUnitSpec;
  costs?: number[][];
  rawCosts?: number[][];
  yaw?: string;
  extraYaw?: string;
  zone?: string;
  actorX?: number;
  actorY?: number;
  enemyX?: number;
  enemyY?: number;
  sameSide?: boolean;
  enemyAura?: string;
  actorAura?: string;
  dead?: boolean;
  unconscious?: boolean;
  unsupportedEvent?: boolean;
  overkill?: number;
  newerUnit?: string;
  doubleHit?: boolean;
  doublePress?: boolean;
  castStart?: boolean;
  noGate?: boolean;
  rawSourceFlags?: string;
  movement?: { actor: string; target: string; spell: string; at: number;
               lane?: "cast" | "aura" | "damage" | "actionIn" };
  impactTarget?: string;
  pressTarget?: string;
  pressRawTarget?: string;
  pressRawX?: number;
  damageSpell?: string;
  button?: string;
  impactAt?: number;
  extraVictim?: boolean;
  immuneAt?: number;
  failures?: CastFailedEvent[] | null;
  enabled?: boolean;
};

function trial({
  spec, costs, rawCosts = costs, yaw = "0.0000", extraYaw, zone = "1505", actorX = -2060, actorY = 6655,
  enemyX = -2055, enemyY = 6655, impactTarget = actor, sameSide, enemyAura, actorAura,
  dead, unconscious, unsupportedEvent, overkill, newerUnit, doubleHit, doublePress,
  castStart, noGate, rawSourceFlags, movement,
  pressTarget = actor, pressRawTarget = actor, pressRawX = enemyX, damageSpell = "100780",
  button = "100780", impactAt = batch, extraVictim, immuneAt, failures = [],
  enabled = true,
}: Trial = {}) {
  const rawLines = [
    startRaw + (noGate ? "  MISSING_GATE" : "  ARENA_MATCH_START," + zone + ",42,3v3,0"),
    startRaw + "  COMBATANT_INFO," + actor + ",0",
    startRaw + "  COMBATANT_INFO," + enemy + "," + (sameSide ? "0" : "1"),
    line("SPELL_CAST_SUCCESS", button, pressRawTarget, enemy, pressRawX, enemyY, "0.0000", rawSourceFlags, rawCosts),
    line("SPELL_DAMAGE", damageSpell, impactTarget, actor, actorX, actorY, yaw),
  ];
  const monkPoints = [point(actor, actorX, actorY, 4)];
  const enemyPoints = [point(enemy, enemyX, enemyY, 3)];
  if (extraYaw !== undefined) {
    rawLines.push(line("SPELL_DAMAGE", damageSpell, actor, actor, actorX, actorY, extraYaw));
    monkPoints.push(point(actor, actorX, actorY, 5));
  }
  const attack = makeSpellCastEvent(button, batch, pressTarget, "Monk", enemy);
  attack.logLine.lineIndex = 3;
  if (costs) attack.powerCosts = costs.map(([type, cost]) => ({ type, cost }));
  const damageRow = makeDamageEvent(impactAt, 4, impactTarget);
  damageRow.logLine.lineIndex = 4;
  if (unsupportedEvent) damageRow.logLine.event = LogEvent.SPELL_PERIODIC_DAMAGE;
  if (newerUnit === actor) monkPoints.push(point(actor, actorX, actorY, 6, queryMs));
  if (newerUnit === enemy) enemyPoints.push(point(enemy, enemyX, enemyY, 6, queryMs));
  const damage = {
    ...damageRow, overkill,
    srcUnitId: enemy,
    spellId: damageSpell,
  };
  const from = (unit: string) => movement?.actor === unit && (!movement.lane || movement.lane === "cast")
    ? [makeSpellCastEvent(movement.spell, movement.at, movement.target, "Moved", movement.actor)]
    : [];
  const onto = (unit: string) => movement?.target === unit && movement.lane === "actionIn"
    ? [makeSpellCastEvent(movement.spell, movement.at, movement.target, "Moved", movement.actor)]
    : [];
  const displacementAura = (unit: string) => movement?.target === unit && movement.lane === "aura"
    ? [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, movement.spell, movement.at, movement.actor, unit)]
    : [];
  const displacementDamage = (unit: string) => movement?.target === unit && movement.lane === "damage"
    ? [{ ...makeDamageEvent(movement.at, 80, unit), spellId: movement.spell, srcUnitId: movement.actor }]
    : [];
  const monk = makeUnit(actor, {
    spec: CombatUnitSpec.Monk_Windwalker,
    info: { teamId: "0" },
    advancedActions: monkPoints,
    damageIn: [...(doubleHit ? [damage, damage] : [damage]), ...displacementDamage(actor)],
    spellCastEvents: from(actor),
    actionIn: onto(actor),
    castStartEvents: castStart ? [makeSpellCastEvent("116670", batch, actor, "Monk", actor)] : [],
    auraEvents: [...displacementAura(actor), ...(actorAura === undefined ? [] :
      [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, actorAura, batch, enemy, actor)])],
    deathRecords: dead ? [{ timestamp: batch, event: LogEvent.UNIT_DIED }] : [],
    unconsciousRecords: unconscious ? [{timestamp:queryMs,event:LogEvent.UNIT_DIED,parameters:[]}] : [],
  });
  const foe = makeUnit(enemy, {
    ...(spec && { spec }),
    info: { teamId: sameSide ? "0" : "1" },
    advancedActions: enemyPoints,
    spellCastEvents: [...(doublePress ? [attack, attack] : [attack]), ...from(enemy)],
    actionIn: onto(enemy),
    damageIn: displacementDamage(enemy),
    auraEvents: [...displacementAura(enemy), ...(enemyAura !== undefined ?
      [makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, enemyAura, batch, enemy, enemy)] :
      immuneAt === undefined ? [] : [
      makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "642", immuneAt, enemy, enemy),
    ])],
  });
  const other = makeUnit(bystander, {
    info: { teamId: "0" },
    damageIn: extraVictim ? [{ ...damage, destUnitId: bystander }] : [],
    spellCastEvents: from(bystander),
  });
  const combat = {
    rawLines, startTime: start, endTime: start + 20000, startInfo: { zoneId: zone },
    units: { [actor]: monk, [enemy]: foe, [bystander]: other },
  } as unknown as AtomicArenaCombat;
  return buildHostileAnchor(combat, monk, failures, enabled);
}

it("offers a forward observed opponent only immediately after the complete incoming batch", () => {
  for (const [button, effectRow] of [["100780", "108857"], ["193315", "283619"]]) {
    const q = trial({ button, damageSpell: button });
    expect(q.times(id, batch - 1, queryMs + 2)).toEqual([queryMs]);
    expect(q.at(id, batch)).toBeUndefined();
    expect(q.at(id, queryMs + 1)).toBeUndefined();
    expect(q.at("115203", queryMs)).toBeUndefined();
    expect(q.at(id, queryMs)).toMatchObject({
      state: "supported", code: "observed-nearby-attacker", key: "target",
      refs: expect.arrayContaining(["L3", "L4", "DB2:SpellEffect/" + effectRow]),
    });
  }
});

it("requires original facing and rejects the half-plane boundary or disagreeing samples", () => {
  expect(trial({ yaw: "1.5500" }).at(id, queryMs)?.state).toBe("supported");
  expect(trial({ extraYaw: "0.0000" }).at(id, queryMs)?.state).toBe("supported");
  for (const options of [
    { yaw: "1.5708" }, { yaw: "3.1416" }, { yaw: "" }, { extraYaw: "0.0200" },
  ])
    expect(trial(options).at(id, queryMs)).toBeUndefined();
});

it("requires matching selected victim, spell, range and raw timestamps", () => {
  for (const options of [
    { pressRawTarget: bystander }, { pressRawX: -2056 }, { pressTarget: bystander }, { impactTarget: bystander },
    { extraVictim: true }, { impactAt: batch + 1 }, { damageSpell: "53", button: "193315" },
    { enemyX: -2040 },
  ])
    expect(trial(options).at(id, queryMs)).toBeUndefined();
});

it("retains refusals, immune batches and a disabled or missing attempt source", () => {
  function fail(at: number, unitGuid = actor): CastFailedEvent {
    return {
      tSeconds: (at - start) / 1000, unitGuid, spellId: 122470,
      spellName: "Touch of Karma", reason: "Target needs to be in front of you.",
    };
  }
  for (const options of [
    { failures: [fail(batch)] }, { failures: [fail(queryMs)] },
    { failures: null }, { enabled: false }, { immuneAt: batch }, { immuneAt: queryMs },
  ])
    expect(trial(options).at(id, queryMs)).toBeUndefined();
  for (const failure of [fail(batch - 1), fail(queryMs + 1), fail(batch, enemy)])
    expect(trial({ failures: [failure] }).at(id, queryMs)?.state).toBe("supported");
  expect(trial({ failures: [fail(queryMs)] }).times(id, queryMs, queryMs + 1)).toEqual([queryMs]);
  expect(trial({ immuneAt: queryMs + 1 }).at(id, queryMs)?.state).toBe("supported");
});


it("distinguishes logged +Y from its mirror and from exchanged X/Y axes", () => {
  const north = { enemyX: -2060, enemyY: 6660 };
  expect(trial({ ...north, yaw: "1.5708" }).at(id, queryMs)?.state).toBe("supported");
  expect(trial({ ...north, yaw: "4.7124" }).at(id, queryMs)).toBeUndefined();
  expect(trial({ ...north, yaw: "0.0000" }).at(id, queryMs)).toBeUndefined();
  const diagonal = { enemyX: -2056, enemyY: 6658 };
  expect(trial({ ...diagonal, yaw: "2.1900" }).at(id, queryMs)?.state).toBe("supported");
  expect(trial({ ...diagonal, yaw: "2.2150" }).at(id, queryMs)).toBeUndefined();
});

it("fixes a replayed incoming Sinister Strike using the original asymmetric coordinates and heading", () => {
  // 12.1.7 arena 980, original impact-batch relative lines 3900/3901.
  const real = {
    zone: "980", actorX: -10716.00, actorY: 442.92,
    enemyX: -10716.31, enemyY: 446.20, button: "193315", damageSpell: "193315",
    yaw: "1.9528",
  };
  expect(trial(real).at(id, queryMs)?.state).toBe("supported");
  expect(trial({ ...real, enemyY: 439.64 }).at(id, queryMs)).toBeUndefined();
  expect(trial({ ...real, enemyX: -10712.72, enemyY: 442.61 }).at(id, queryMs)).toBeUndefined();
});

it("keeps the forward half-plane for an independent actual Karma success", () => {
  // e30833a6, absolute lines 94950/94951. The coordinates and Monk
  // heading below are from the real successful cast and its recipient.
  const archived = {
    zone: "1504", actorX: 1466.74, actorY: 1277.02,
    enemyX: 1467.10, enemyY: 1278.78, yaw: "2.3596",
  };
  expect(trial(archived).at(id, queryMs)?.state).toBe("supported");
  expect(trial({ ...archived, enemyY: 1275.26 }).at(id, queryMs)).toBeUndefined();
  expect(trial({ ...archived, enemyX: 1468.50, enemyY: 1277.38 }).at(id, queryMs)).toBeUndefined();
});

it("retains unknown with allegiance, death, obstacle, conflicting impact and sample controls", () => {
  const blocked = { actorX: -2056, actorY: 6623.5, enemyX: -2038, enemyY: 6623.5 };
  expect(trial({ ...blocked, actorY: 6630, enemyY: 6630 }).at(id, queryMs)?.state).toBe("supported");
  for (const options of [
    { sameSide: true }, { enemyAura: "605" }, { actorAura: "605" }, { enemyAura: "11327" },
    { rawSourceFlags: "0x1148" }, { dead: true }, { unconscious: true }, blocked, { zone: "0" },
    { newerUnit: actor }, { newerUnit: enemy }, { doublePress: true }, { doubleHit: true },
    { castStart: true }, { overkill: 1 }, { unsupportedEvent: true }, { noGate: true },
  ]) expect(trial(options).at(id, queryMs)).toBeUndefined();
});


it("withholds the witness when either endpoint has an additional same-batch teleport", () => {
  for (const [unit, spell] of [[actor, "119996"], [enemy, "1953"]]) {
    for (const at of [batch, queryMs])
      expect(trial({ movement: { actor:unit, target:unit, spell, at } }).at(id, queryMs)).toBeUndefined();
    expect(trial({ movement: { actor:unit, target:unit, spell, at:queryMs+1 } }).at(id, queryMs)?.state)
      .toBe("supported");
  }
});

it("uses pulls and displacement only to withhold support in the visible batch", () => {
  for (const unit of [actor, enemy]) {
    const links: Array<["cast" | "actionIn" | "damage" | "aura", string]> = [
      ["cast", "73325"], ["cast", "370665"], ["actionIn", "49576"],
      ["damage", "132469"], ["aura", "61391"],
    ];
    for (const [lane,spell] of links) {
      const move = { actor:bystander, target:unit, spell, lane };
      for (const at of [batch, queryMs])
        expect(trial({ movement:{ ...move, at } }).at(id, queryMs)).toBeUndefined();
      expect(trial({ movement:{ ...move, at:queryMs+1 } }).at(id, queryMs)?.state).toBe("supported");
      expect(trial({ movement:{ ...move, at:batch, target:bystander } }).at(id, queryMs)?.state)
        .toBe("supported");
    }
  }
  expect(trial({ movement:{ actor:bystander, target:actor, spell:"774", at:batch } }).at(id, queryMs)?.state)
    .toBe("supported");
});

it("同一直接攻击要有匹配的专精、实付、原始受害者和近距样本，绝不推断转火", () => {
  const cases: [CombatUnitSpec, string, number[][], string][] = [
    [CombatUnitSpec.Paladin_Retribution, "383328", [[9, 3]], "1015174"],
    [CombatUnitSpec.Rogue_Subtlety, "196819", [[3, 35], [4, 7]], "288959"],
    [CombatUnitSpec.Rogue_Assassination, "32645", [[3, 35], [4, 5]], "22420"],
    [CombatUnitSpec.Druid_Feral, "5221", [[3, 40]], "1859"],
    [CombatUnitSpec.DeathKnight_Unholy, "85948", [[5, 2]], "87374"],
  ];
  for (const [spec, button, costs, effect] of cases) {
    const args = { spec, button, costs, damageSpell: button };
    const check = trial(args);
    expect(check.at(id, queryMs)).toMatchObject({
      code: "observed-nearby-attacker",
      refs: expect.arrayContaining(["DB2:SpellEffect/" + effect, "L3", "L4"]),
    });
    expect(check.at(id, queryMs + 1)).toBeUndefined();
    for (const edit of [
      { rawCosts: [[0, 0]] }, { costs: [] }, { costs: [[0, 0]] }, { costs: [[0, 3]] }, { costs: [...costs, ...costs] },
      { costs: costs.map(([type]) => [type!, 0]) }, { spec: CombatUnitSpec.Monk_Windwalker },
      { extraVictim: true }, { doublePress: true }, { yaw: "3.1416" }, { pressRawTarget: bystander },
      { impactAt: batch + 1 }, { immuneAt: queryMs }, { failures: null },
    ]) expect(trial({ ...args, ...edit }).at(id, queryMs)).toBeUndefined();
  }
  // Shadowstrike can move the attacker. A melee range and payment are insufficient.
  expect(trial({ spec: CombatUnitSpec.Rogue_Subtlety, button: "185438", damageSpell: "185438",
    costs: [[3, 50]] }).at(id, queryMs)).toBeUndefined();
});
