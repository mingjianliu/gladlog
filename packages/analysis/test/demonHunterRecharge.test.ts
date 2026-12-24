import { CombatUnitClass as Class, CombatUnitSpec as Spec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { canonicalSpellId, chargeHistoryAt } from "../src/utils/cooldowns";
import { indexRecharge, recoveryEffects } from "../src/utils/replayRecharge";
import { makeAuraEvent, makeDamageEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);
const start = Date.UTC(2026, 11, 14);
const id = "Player-1";
const huntTalent = { id1: 110116, id2: 136617, count: 1 };
const havocTalent = { id1: 94912, id2: 117509, count: 1 };

function fixture(spec = Spec.DemonHunter_Devourer, selected = true) {
  const own = (button: string, ms: number, source = id) =>
    makeSpellCastEvent(button, start + ms, "Player-2", "Enemy", source) as unknown as ICombatUnit["spellCastEvents"][number];
  const active = own(spec === Spec.DemonHunter_Havoc ? "200166" : "1221150", 5000);
  const unit = makeUnit(id, {
    class: Class.DemonHunter,
    spec,
    info: {
      specId: Number(spec),
      equipment: [], pvpTalents: [],
      talents: selected ? [spec === Spec.DemonHunter_Havoc ? havocTalent : huntTalent] : [],
    },
    spellCastEvents: [active],
  });
  const read = (target: string, ms: number, line?: number, canonical = canonicalSpellId) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start, canonical)(target)?.(
      [start + 2000, start + 3000], start + ms, 2, [], [], 90, line,
    )?.evidence ?? [];
  return { unit, active, own, read };
}

it("崩灭之星只回恶魔追击与掠食者尾迹的同一层，保留原始行和在途进度", () => {
  const { active, read } = fixture();
  const line = active.logLine.lineIndex!;
  expect(read("1246167", 5005)).toEqual([]);
  expect(read("1246167", 5006, line)).toEqual([]);
  expect(read("1246167", 5006, line + 1)).toMatchObject([
    { kind: "refund", source: "452415", lines: [line] },
  ]);
  const result = chargeHistoryAt([2, 3], 90, 2, 5.007, {
    reductions: recoveryEffects(read("1246167", 5007), start),
  });
  expect(result.charges).toBe(1);
  expect(result.nextRecharge).toBe(92);
  expect(read("1246167", 5007, undefined, id => id)).toEqual([]);
  expect(read("1259431", 5007)).toEqual([]);
  expect(read("1245483", 5007)).toEqual([]);
});

it("浩劫主动恶魔变形才重置真实献祭光环池的两层", () => {
  const f = fixture(Spec.DemonHunter_Havoc);
  const evidence = f.read("427917", 5006);
  expect(evidence).toMatchObject([{ kind: "reset", source: "452409", lines: [f.active.logLine.lineIndex] }]);
  const result = chargeHistoryAt([2, 3], 90, 2, 5.007, {
    reductions: recoveryEffects(evidence, start),
  });
  expect(result.charges).toBe(2);
  expect(result.nextRecharge).toBe(Infinity);
  expect(f.read("198013", 5006)).toEqual([]);
  f.unit.spellCastEvents = [f.own("162264", 5000)];
  expect(f.read("427917", 5006)).toEqual([]);
});

it("无选中天赋、他人施放和重报不调整耗用中的时钟", () => {
  expect(fixture(Spec.DemonHunter_Devourer, false).read("1246167", 5010)).toEqual([]);
  const f = fixture();
  f.unit.spellCastEvents = [f.own("1221150", 5000, "Player-2")];
  expect(f.read("1246167", 5010)).toEqual([]);
  f.unit.spellCastEvents = [f.active, f.own("1221150", 5001)];
  expect(f.read("1246167", 5010)).toHaveLength(1);
  f.unit.auraEvents = Array.from({ length: 6 }, (_, i) =>
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, String(910000 + i), start + 5004, id, id, "BUFF"),
  ) as typeof f.unit.auraEvents;
  expect(f.read("1246167", 5010)).toEqual([]);
});

it("永恒狩猎只确认本人死亡横扫消耗后的一层", () => {
  const spec = Spec.DemonHunter_Havoc;
  const gain = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "1271092", start + 2500, id, id, "BUFF");
  const press = makeSpellCastEvent("210152", start + 4500, "Enemy-1", "Enemy", id);
  const spent = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "1271092", start + 5000, id, id, "BUFF");
  const unit = makeUnit(id, {
    class: Class.DemonHunter, spec,
    info: { specId: Number(spec), talents: [{ id1: 110427, id2: 137047, count: 1 }] },
    auraEvents: [gain, spent], spellCastEvents: [press],
  });
  const read = (target: string, line?: number, time = 5006) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start, canonicalSpellId)(target)?.(
      [press.timestamp], start + time, 1, [], [], 12, line,
    )?.evidence ?? [];
  expect(read("210152", spent.logLine.lineIndex)).toEqual([]);
  expect(read("210152", spent.logLine.lineIndex + 1)).toMatchObject([{
    kind: "refund", source: "1270901",
    lines: [gain.logLine.lineIndex, press.logLine.lineIndex, spent.logLine.lineIndex],
  }]);
  expect(read("188499")).toEqual([]);
  spent.srcUnitId = "Other";
  expect(read("210152")).toEqual([]);
  spent.srcUnitId = id;
  press.timestamp = press.logLine.timestamp = start + 10_000;
  spent.timestamp = spent.logLine.timestamp = start + 10_500;
  expect(read("210152", undefined, 10_506)).toEqual([]);
});

it("崩灭之星在同源同目标直接命中后只给虚空之刃池减十秒", () => {
  const spec = Spec.DemonHunter_Devourer;
  const press = makeSpellCastEvent("1221150", start + 4500, "Enemy-1", "Enemy", id);
  const hit = makeDamageEvent(start + 4510, 100, "Enemy-1");
  hit.srcUnitId = id;
  hit.spellId = "1221162";
  const cleave = makeDamageEvent(start + 4511, 100, "Enemy-2");
  cleave.srcUnitId = id;
  cleave.spellId = "1221162";
  const duplicate = makeDamageEvent(start + 4511, 100, "Enemy-1");
  duplicate.srcUnitId = id;
  duplicate.spellId = "1221162";
  const unit = makeUnit(id, {
    class: Class.DemonHunter, spec,
    info: { specId: Number(spec), talents: [{ id1: 110173, id2: 136698, count: 1 }] },
    spellCastEvents: [press], damageOut: [hit, cleave, duplicate],
  });
  const read = (target: string, line?: number) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start, canonicalSpellId)(target)?.(
      [start + 3000], start + 4600, 1, [], [], 30, line,
    )?.evidence ?? [];
  expect(read("1245412", hit.logLine.lineIndex)).toEqual([]);
  expect(read("1245412")).toMatchObject([{
    kind: "talent", source: "1272422", seconds: 10, lines: [press.logLine.lineIndex, hit.logLine.lineIndex],
  }]);
  expect(read("1226019")).toEqual([]);
  unit.damageOut = [cleave] as ICombatUnit["damageOut"];
  expect(read("1245412")).toEqual([]);
});

function violentFixture(launchDelay = 3000) {
  const at = start + 5000;
  const aura = (spell: string, event: LogEvent, ms = at) =>
    makeAuraEvent(event, spell, ms, id, id, "BUFF");
  const stack = aura("1225789", LogEvent.SPELL_AURA_APPLIED_DOSE, at - 100);
  const first = aura("473671", LogEvent.SPELL_ENERGIZE);
  const second = aura("473671", LogEvent.SPELL_ENERGIZE);
  const spent = aura("1225789", LogEvent.SPELL_AURA_REMOVED);
  const form = aura("1217607", LogEvent.SPELL_AURA_APPLIED);
  const launch = makeSpellCastEvent("1246167", at + launchDelay, "Player-2", "Enemy", id);
  if (launchDelay <= -100) launch.logLine.lineIndex = stack.logLine.lineIndex - 1;
  const impact = makeSpellCastEvent("1246169", at + launchDelay + 200, "Player-2", "Enemy", id);
  const hit = makeDamageEvent(at + launchDelay + 200, 100, "Player-2");
  hit.srcUnitId = id;
  hit.spellId = "1246169";
  const unit = makeUnit(id, {
    class: Class.DemonHunter, spec: Spec.DemonHunter_Devourer,
    info: { specId: 1480, talents: [
      { id1: 110115, id2: 136622, count: 1 },
      { id1: 107340, id2: 132282, count: 1 },
      { id1: 108727, id2: 134280, count: 1 },
    ] },
    auraEvents: [stack, spent, form], actionOut: [first, second],
    spellCastEvents: [launch, impact], damageOut: [hit],
  });
  const read = (target: string, end: number, line?: number) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start, canonicalSpellId)(target)?.(
      [start + 2000, start + 3000], start + end, 2, [], [], 30, line,
    )?.evidence ?? [];
  return { unit, read, first, second, spent, form, stack, launch, impact, hit };
}

it("虚空形态入场只为回顾时钟返一层，保留第二层进度及正式口径", () => {
  const f = violentFixture();
  for (const id of ["1241937", "1245412"]) {
    expect(f.read(id, 5005)).toEqual([]);
    expect(f.read(id, 5006, f.form.logLine.lineIndex)).toEqual([]);
    const events = f.read(id, 5006, f.form.logLine.lineIndex + 1);
    expect(events).toMatchObject([{ kind: "refund", estimateOnly: true, source: "452409",
      lines: [f.stack, f.first, f.second, f.spent, f.form].map(x => x.logLine.lineIndex) }]);
    expect(recoveryEffects(events, start)).toEqual([]);
    expect(chargeHistoryAt([2, 3], 30, 2, 6, { reductions: recoveryEffects(events, start, true) }))
      .toMatchObject({ charges: 1, nextRecharge: 32 });
  }
  expect(f.read("1245483", 5006)).toEqual([]);
  f.first.srcUnitId = "Player-3";
  expect(f.read("1241937", 5006)).toEqual([]);
  f.first.srcUnitId = id;
  f.form.logLine.event = LogEvent.SPELL_AURA_REFRESH;
  expect(f.read("1241937", 5006)).toEqual([]);
  f.form.logLine.event = LogEvent.SPELL_AURA_APPLIED;
  f.stack.spellId = "1217607";
  f.stack.logLine.event = LogEvent.SPELL_AURA_APPLIED;
  expect(f.read("1241937", 5006)).toEqual([]);
});

it("入场后独立追击不能撤回入场返层，主目标命中后才另返一层", () => {
  for (const spell of ["1246167", "1259431"]) {
    const f = violentFixture(1000);
    f.launch.spellId = spell;
    const entry = f.read("1241937", 5006);
    expect(entry).toMatchObject([{ source: "452409", atMs: start + 5000, estimateOnly: true }]);
    expect(f.read("1241937", 6000)).toEqual(entry);
    expect(f.read("1241937", 6205)).toEqual(entry);
    const both = f.read("1241937", 6206);
    expect(both).toMatchObject([...entry, { source: "452409", atMs: start + 6200, estimateOnly: true }]);
    expect(recoveryEffects(both, start)).toEqual([]);
    expect(chargeHistoryAt([2, 3], 30, 2, 6.206, { reductions: recoveryEffects(both, start, true) }))
      .toMatchObject({ charges: 2 });
    expect(f.read("1245412", 6206)).toEqual(f.read("1245412", 5006));
  }
});

it("先追击后入场与同批冲突仍否决，批次过后孤立冲击也不能撤回入场", () => {
  for (const delta of [-2500, -100, 0, 5]) {
    const f = violentFixture(delta);
    if (delta === -2500) f.unit.spellCastEvents.pop();
    expect(f.read("1241937", 6000)).toEqual([]);
  }
  const f = violentFixture(6);
  expect(f.read("1241937", 5206)).toMatchObject([{ atMs: start + 5000 }]);
  expect(f.read("1241937", 5212)).toMatchObject([{ atMs: start + 5000 }, { atMs: start + 5206 }]);
  f.unit.spellCastEvents.shift();
  expect(f.read("1241937", 5212)).toMatchObject([{ atMs: start + 5000 }]);
});

it("恶魔追击与掠食者尾迹按唯一发射、主目标冲击及紧邻直伤计一次", () => {
  for (const launch of ["1246167", "1259431"]) {
    const f = violentFixture();
    f.unit.auraEvents = [];
    f.launch.spellId = launch;
    expect(f.read("1241937", 8206, f.hit.logLine.lineIndex)).toEqual([]);
    expect(f.read("1241937", 8205)).toEqual([]);
    expect(f.read("1241937", 8206)).toMatchObject([{ kind: "refund", estimateOnly: true,
      source: "452409", lines: [f.launch, f.impact, f.hit].map(x => x.logLine.lineIndex) }]);
    expect(f.read("1245412", 8206)).toEqual([]);
    f.hit.destUnitId = "Player-3";
    expect(f.read("1241937", 8206)).toEqual([]);
    f.hit.destUnitId = "Player-2";
    f.unit.spellCastEvents.unshift(f.unit.spellCastEvents[0]!);
    expect(f.read("1241937", 8206)).toEqual([]);
  }
});

it("暴烈转化与虚空突进同时选中时，原崩灭之星减秒仍按原回执生效", () => {
  const f = violentFixture();
  f.unit.info!.talents!.push({ id1: 110173, id2: 136698, count: 1 });
  f.launch.spellId = "1221150";
  f.hit.spellId = "1221162";
  expect(f.read("1245412", 8300)).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: "452409", estimateOnly: true }),
    expect.objectContaining({ source: "1272422", seconds: 10 }),
  ]));
});
