import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import {
  type AtomicArenaCombat,
  CombatUnitClass,
  CombatUnitPowerType,
  CombatUnitSpec,
  type IAuraEvent,
  type ISpellEvent,
  LogEvent,
} from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeSpellCastEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { buildActionCooldown } from "../scripts/roundState/actionCooldown";
import { buildIdentityProbe } from "../scripts/roundState/actionIdentity";

const stamp = "12/10/2026 20:10:00.000-8";
const start = parseRawTimestamp(stamp)!;
const actor = "Player-1";
const ally = "Player-2";
const pressMs = start + 3000;
const regular = "17";
const voidId = "1253593";
const carrier = "1253591";
const regularProof = "ordinary-shield-delivered-early";
const voidProof = "shared-shield-delivered-early";

function rawLine<T extends ISpellEvent>(row: T, line: number): T {
  row.logLine.lineIndex = line;
  return row;
}
function aura(
  spell: string,
  delta: number,
  recipient = actor,
  event = LogEvent.SPELL_AURA_APPLIED,
  line = 20,
) {
  return rawLine(makeAuraEvent(event, spell, pressMs + delta, actor, recipient, "BUFF") as IAuraEvent, line);
}
function fixture(isVoid: boolean, self = false, otherSide = false, shadow = false) {
  const selected = self ? actor : ally;
  const team = otherSide ? "1" : "0";
  const payer = makeSpellCastEvent(isVoid ? voidId : regular, pressMs,
    isVoid ? "0000000000000000" : selected, "shield recipient", actor) as ISpellEvent;
  payer.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: shadow ? 25000 : 6500 }];
  rawLine(payer, 12);
  const witness = aura(isVoid ? voidId : regular, isVoid || self ? 0 : 2,
    isVoid ? actor : selected, LogEvent.SPELL_AURA_APPLIED, isVoid || self ? 11 : 14);
  const holder = makeUnit(actor, {
    spec: shadow ? CombatUnitSpec.Priest_Shadow : CombatUnitSpec.Priest_Discipline,
    class: CombatUnitClass.Priest,
    info: { teamId: "0", talents: [shadow ? { id1: 82556, id2: 103834, count: 1 } : { id1: 82593, id2: 103722, count: 1 }], pvpTalents: [] },
    spellCastEvents: [payer],
    auraEvents: isVoid ? [aura(carrier, -1000, actor, LogEvent.SPELL_AURA_APPLIED, 10),
      witness, aura(carrier, 1, actor, LogEvent.SPELL_AURA_REMOVED, 13)] : self ? [witness] : [],
  });
  const recipient = makeUnit(ally, {
    info: { teamId: team },
    auraEvents: isVoid || self ? [] : [witness],
  });
  const combat = {
    units: { [actor]: holder, [ally]: recipient },
    startTime: start,
    endTime: start + 70000,
    rawLines: [stamp + "  ARENA_MATCH_START,572,42,3v3,0",
      stamp + "  COMBATANT_INFO," + actor + ",0,0",
      stamp + "  COMBATANT_INFO," + ally + "," + team + ",0"],
  } as unknown as AtomicArenaCombat;
  return {
    holder, recipient, witness, payer, combat,
    query: (after: number, compressed?: (at: number, now: number) => boolean,
      state = "on-cooldown-modeled", readyMs: number | null = pressMs + 6300,
      since = start) =>
      buildIdentityProbe(combat, holder, compressed)(regular, pressMs + after,
        isVoid ? undefined : payer, isVoid ? "press-identity" : "early-return-unverified", since,
        { state, pressMs, readyMs }),
  };
}

beforeAll(ensureAnalysisData);
const notCompressed = () => false;

it("waits for the whole target batch and requires the independent compression reader", () => {
  const f = fixture(false);
  expect(f.query(2, notCompressed)?.code).not.toBe(regularProof);
  expect(f.query(7, notCompressed)?.code).not.toBe(regularProof);
  expect(f.query(8, notCompressed)).toMatchObject({ state: "restricted", code: regularProof });
  expect(f.query(8)?.code).not.toBe(regularProof);
  expect(f.query(8, () => true)?.code).not.toBe(regularProof);
  expect(f.query(150, notCompressed)?.code).toBe(regularProof);
  expect(f.query(151, notCompressed)?.code).toBe("shared-shield-recovery");
});

it("waits for the payer batch after a delivered Void Shield and consumed carrier", () => {
  const f = fixture(true);
  expect(f.query(1, notCompressed)?.code).not.toBe(voidProof);
  expect(f.query(5, notCompressed)?.code).not.toBe(voidProof);
  expect(f.query(6, notCompressed)).toMatchObject({ state: "restricted", code: voidProof });
  expect(f.query(6)?.code).not.toBe(voidProof);
  expect(f.query(6, () => true)?.code).not.toBe(voidProof);
  expect(f.query(150, notCompressed)?.code).toBe(voidProof);
  expect(f.query(151, notCompressed)?.code).toBe("shared-shield-recovery");
});

it("excludes an actual late restatement and an unrelated receipt", () => {
  const f = fixture(false);
  for (let i = 0; i < 5; i++)
    f.recipient.auraEvents.push(aura(String(100 + i), 7, ally, LogEvent.SPELL_AURA_APPLIED, 21 + i));
  expect(f.query(6, notCompressed)?.code).not.toBe(regularProof);
  expect(f.query(8, notCompressed)?.code).not.toBe(regularProof);
  const wrong = fixture(false);
  wrong.witness.srcUnitId = ally;
  expect(wrong.query(8, notCompressed)?.code).not.toBe(regularProof);
  const free = fixture(true);
  free.payer.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: 0 }];
  expect(free.query(6, notCompressed)?.code).not.toBe(voidProof);
  const missing = fixture(true);
  missing.holder.auraEvents.pop();
  expect(missing.query(6, notCompressed)?.code).not.toBe(voidProof);
});

it("does not price a Void Shield within or after a confirmed restatement window", () => {
  const f = fixture(true);
  for (let i = 0; i < 5; i++)
    f.holder.auraEvents.push(aura(String(100 + i), 5, actor, LogEvent.SPELL_AURA_APPLIED, 21 + i));
  expect(f.query(4, notCompressed)?.code).not.toBe(voidProof);
  expect(f.query(6, notCompressed)?.code).not.toBe(voidProof);
});

it.each([false, true])("requires an unexpired modeled timer and complete history (Void: %s)", isVoid => {
  const f = fixture(isVoid);
  const code = isVoid ? voidProof : regularProof;
  expect(f.query(10, notCompressed)?.refs).toContain("continuous-since:" + start);
  expect(f.query(10, notCompressed, "ready-modeled", pressMs + 5000)?.code).not.toBe(code);
  expect(f.query(10, notCompressed, "unknown", null)?.code).not.toBe(code);
  expect(f.query(10, notCompressed, "on-cooldown-modeled", null)?.code).not.toBe(code);
  expect(f.query(10, notCompressed, "on-cooldown-modeled", pressMs + 10)?.code).not.toBe(code);
  expect(f.query(10, notCompressed, "on-cooldown-modeled", pressMs + 11, start + 1)?.code).not.toBe(code);
  expect(f.query(10, notCompressed, "on-cooldown-modeled", pressMs + 11)?.code).toBe(code);
});

it("requires the Void self receipt to be clean in its own restatement interval", () => {
  const f = fixture(true);
  f.witness.timestamp = pressMs - 1;
  f.witness.logLine.timestamp = pressMs - 1;
  expect(f.query(6, notCompressed)?.code).toBe(voidProof);
  for (let i = 0; i < 5; i++)
    f.holder.auraEvents.push(aura(String(105 + i), -6, actor, LogEvent.SPELL_AURA_APPLIED, 22 + i));
  expect(f.query(6, notCompressed)?.code).not.toBe(voidProof);
});

it("rejects a pre-round or replaced grant and an earlier family spend", () => {
  const old = fixture(true);
  const grant = old.holder.auraEvents[0]!;
  grant.timestamp = start - 1;
  grant.logLine.timestamp = start - 1;
  expect(old.query(6, notCompressed)?.code).not.toBe(voidProof);
  const reissued = fixture(true);
  reissued.holder.auraEvents.push(aura(carrier, 2, actor, LogEvent.SPELL_AURA_APPLIED, 18));
  expect(reissued.query(6, notCompressed)?.code).not.toBe(voidProof);
  const earlier = fixture(true);
  earlier.holder.spellCastEvents.push(makeSpellCastEvent(regular, pressMs - 800, ally, "earlier spend", actor) as ISpellEvent);
  expect(earlier.query(6, notCompressed)?.code).not.toBe(voidProof);
});

it("matches only a same-instant native self effect or the recorded friendly selected target", () => {
  const self = fixture(false, true);
  expect(self.query(8, notCompressed)?.code).toBe(regularProof);
  self.witness.timestamp = pressMs + 1;
  self.witness.logLine.timestamp = pressMs + 1;
  expect(self.query(8, notCompressed)?.code).not.toBe(regularProof);
  const hostile = fixture(false, false, true);
  expect(hostile.query(8, notCompressed)?.code).not.toBe(regularProof);
  const pet = fixture(false);
  pet.payer.destUnitId = "Pet-1";
  expect(pet.query(8, notCompressed)?.code).not.toBe(regularProof);
  const refresh = fixture(false);
  refresh.witness.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  expect(refresh.query(8, notCompressed)?.code).not.toBe(regularProof);
});

it("只接受提前 1ms 且相邻的本人普通盾施加", () => {
  const f = fixture(false, true);
  f.witness.timestamp = pressMs - 1;
  f.witness.logLine.timestamp = pressMs - 1;
  expect(f.query(5, notCompressed)?.code).not.toBe(regularProof);
  expect(f.query(6, notCompressed)?.code).toBe(regularProof);

  f.witness.timestamp = pressMs - 2;
  f.witness.logLine.timestamp = pressMs - 2;
  expect(f.query(6, notCompressed)?.code).not.toBe(regularProof);
});

it("拒绝不相邻的本人回执及提前出现的队友回执", () => {
  const self = fixture(false, true);
  self.witness.timestamp = pressMs - 1;
  self.witness.logLine.timestamp = pressMs - 1;
  self.witness.logLine.lineIndex = 10;
  expect(self.query(6, notCompressed)?.code).not.toBe(regularProof);

  const ally = fixture(false);
  ally.witness.timestamp = pressMs - 1;
  ally.witness.logLine.timestamp = pressMs - 1;
  expect(ally.query(8, notCompressed)?.code).not.toBe(regularProof);
});

it("提前的本人回执仍要求实付并排除回执所在的重同步批次", () => {
  const f = fixture(false, true);
  f.witness.timestamp = pressMs - 1;
  f.witness.logLine.timestamp = pressMs - 1;
  f.payer.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: 0 }];
  expect(f.query(6, notCompressed)?.code).not.toBe(regularProof);

  f.payer.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: 6500 }];
  for (let i = 0; i < 5; i++)
    f.holder.auraEvents.push(aura(String(105 + i), -6, actor, LogEvent.SPELL_AURA_APPLIED, 22 + i));
  expect(f.query(6, notCompressed)?.code).not.toBe(regularProof);
});

it("暗影只在自己的 25000 法力盾完成回执后判冷却", () => {
  const f = fixture(false, true, false, true);
  f.witness.timestamp = pressMs - 1;
  f.witness.logLine.timestamp = pressMs - 1;
  expect(f.query(6, notCompressed)?.code).toBe(regularProof);
  f.payer.powerCosts = [{ type: CombatUnitPowerType.Mana, cost: 6500 }];
  expect(f.query(6, notCompressed)?.code).not.toBe(regularProof);
  const ally = fixture(false, false, false, true);
  expect(ally.query(7, notCompressed)?.code).not.toBe(regularProof);
  expect(ally.query(8, notCompressed)?.code).toBe(regularProof);
});

function teamDelivery() {
  const f = fixture(true);
  const second = "Player-3";
  f.holder.auraEvents = f.holder.auraEvents.filter(e => e !== f.witness);
  const firstEffect = aura(voidId, 2, ally, LogEvent.SPELL_AURA_APPLIED, 14);
  const secondEffect = aura(voidId, 2, second, LogEvent.SPELL_AURA_APPLIED, 15);
  f.recipient.auraEvents = [firstEffect];
  f.combat.units[second] = makeUnit(second, {
    info: { teamId: "0" },
    auraEvents: [secondEffect],
  });
  f.combat.rawLines = [...f.combat.rawLines!, stamp + "  COMBATANT_INFO," + second + ",0,0"];
  return { ...f, firstEffect, secondEffect, second };
}

it("uses both friendly direct receipts when Void Shield does not reach the caster", () => {
  const f = teamDelivery();
  expect(f.query(7, notCompressed)?.code).not.toBe(voidProof);
  expect(f.query(8, notCompressed)).toMatchObject({
    state: "restricted",
    code: voidProof,
    refs: expect.arrayContaining(["L12", "L13", "L14", "L15"]),
  });
  expect(f.query(8, () => true)?.code).not.toBe(voidProof);
});

it("rejects single, hostile, copied, out-of-batch and unrelated team receipts", () => {
  const edits: Array<(f: ReturnType<typeof teamDelivery>) => unknown> = [
    f => f.recipient.auraEvents.pop(),
    f => (f.combat.rawLines = [...f.combat.rawLines!.slice(0, -1),
      stamp + "  COMBATANT_INFO," + f.second + ",1,0"]),
    f => (f.firstEffect.spellId = "1300009"),
    f => (f.secondEffect.logLine.lineIndex = 21),
    f => (f.secondEffect.srcUnitId = ally),
    f => (f.secondEffect.destUnitId = ally),
    f => (f.secondEffect.logLine.timestamp += 1),
  ];
  for (const edit of edits) {
    const f = teamDelivery();
    edit(f);
    expect(f.query(43, notCompressed)?.code).not.toBe(voidProof);
  }
});

it("retains one spent pool across the last Void Shield removal before the first ordinary cast", () => {
  const { combat, holder } = fixture(true);
  const query = buildActionCooldown(combat, holder, () => start);
  const at = pressMs + 1000;
  const ordinary = query(regular, at, undefined, undefined);
  expect(ordinary).toMatchObject({ state: "restricted", code: "shared-shield-recovery" });
  expect(ordinary.refs).toEqual(expect.arrayContaining(["shared:17", "L12", actor + "@" + pressMs + "/" + voidId]));
  expect(query(regular, pressMs + 10, undefined, undefined).code).toBe(voidProof);
  expect(query(regular, pressMs + 10000, undefined, undefined).state).not.toBe("supported");
  expect(query.ledgerAt(regular, at)).toEqual(query.ledgerAt(voidId, at));
});

it("the first ordinary spend also blocks a newly granted Void Shield without granting ownership", () => {
  const { combat, holder } = fixture(false);
  holder.auraEvents.push(aura(carrier, 100, actor, LogEvent.SPELL_AURA_APPLIED, 15));
  const query = buildActionCooldown(combat, holder, () => start);
  expect(query(voidId, pressMs + 1000, undefined, undefined))
    .toMatchObject({ state: "restricted", code: "shared-shield-recovery" });
  expect(query(voidId, pressMs + 10000, undefined, undefined).state).not.toBe("supported");
});

it("requires a unique prior spend in uninterrupted history, not just a grant or an alias", () => {
  for (const mode of ["gap", "foreign", "duplicate", "missing-line", "grant", "tie", "future"]) {
    const { combat, holder, payer } = fixture(true);
    if (mode === "foreign") payer.srcUnitId = ally;
    if (mode === "duplicate") holder.spellCastEvents.push(payer);
    if (mode === "missing-line") delete payer.logLine.lineIndex;
    if (mode === "grant") holder.spellCastEvents = [];
    const query = buildActionCooldown(combat, holder, () => mode === "gap" ? pressMs + 1 : start);
    const at = pressMs + (mode === "future" ? -1 : mode === "tie" ? 0 : 1000);
    const result = query(regular, at, undefined, undefined);
    expect(result.code, mode).not.toBe("shared-shield-recovery");
    expect(result.code, mode).not.toBe(voidProof);
  }
});
