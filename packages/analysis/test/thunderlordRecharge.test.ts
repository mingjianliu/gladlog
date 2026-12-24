import { CombatUnitSpec as Spec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { ensureAnalysisData } from "../src/data/ensure";
import { indexRecharge, recoveryEffects } from "../src/utils/replayRecharge";
import { makeAuraEvent, makeDamageEvent, makeSpellCastEvent, makeUnit } from "./ported/testHelpers";

beforeAll(ensureAnalysisData);
const id = "Player-1";
const start = Date.UTC(2026, 11, 14);
const cast = (spell: string, ms: number) => makeSpellCastEvent(spell, start + ms, "Enemy-1", "Enemy", id);
function hit(spell: string, ms: number, target: string, source = id) {
  const row = makeDamageEvent(start + ms, 100, target);
  row.srcUnitId = source;
  row.spellId = spell;
  return row;
}

function fixture(selected = true) {
  const shout = cast("1160", 2000);
  const clap = cast("6343", 4200);
  const first = hit("6343", 4200, "Enemy-1");
  const duplicate = hit("6343", 4200, "Enemy-1");
  const second = hit("6343", 4201, "Enemy-2");
  const third = hit("6343", 4202, "Enemy-3");
  const fourth = hit("6343", 4203, "Enemy-4");
  const automatic = hit("435222", 4400, "Enemy-1");
  const blast = cast("435222", 6000);
  const absorbed = hit("435222", 6001, "Enemy-1");
  absorbed.missType = "ABSORB";
  absorbed.logLine.event = LogEvent.SPELL_MISSED;
  const immune = hit("435222", 6001, "Enemy-2");
  immune.missType = "IMMUNE";
  immune.logLine.event = LogEvent.SPELL_MISSED;
  const ally = hit("435222", 6001, "Enemy-3", "Player-2");
  const late = hit("435222", 6301, "Enemy-4");
  const unit = makeUnit(id, {
    spec: Spec.Warrior_Protection,
    info: { specId: 73, equipment: [], pvpTalents: [],
      talents: selected ? [{ id1: 90308, id2: 112162, count: 1 }] : [] },
    spellCastEvents: [shout, clap, blast],
    damageOut: [first, duplicate, second, third, fourth, automatic, ally, late],
  });
  unit.missesOut = [absorbed, immune] as unknown as ICombatUnit["missesOut"];
  const read = (ms: number, line?: number, presses = [start + 2000]) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start)("1160")?.(
      presses, start + ms, 1, [], [], 30, line,
    )?.evidence ?? [];
  return { first, clap, second, third, blast, absorbed, read };
}

it("本人雷霆一击与雷霆轰击逐目标减秒，保留施放和命中原始行", () => {
  const f = fixture();
  expect(f.read(4200, f.first.logLine.lineIndex)).toEqual([]);
  expect(f.read(4200, f.second.logLine.lineIndex)).toMatchObject([
    { source: "385840", seconds: 1.5, lines: [f.clap.logLine.lineIndex, f.first.logLine.lineIndex] },
  ]);
  expect(f.read(6500).map(e => e.lines)).toEqual([
    [f.clap.logLine.lineIndex, f.first.logLine.lineIndex],
    [f.clap.logLine.lineIndex, f.second.logLine.lineIndex],
    [f.clap.logLine.lineIndex, f.third.logLine.lineIndex],
    [f.blast.logLine.lineIndex, f.absorbed.logLine.lineIndex],
  ]);
});

it("没有天赋或已消耗的挫志怒吼时保留原模型", () => {
  expect(fixture(false).read(6500)).toEqual([]);
  expect(fixture().read(6500, undefined, [])).toEqual([]);
});

const buff = (spell: string, ms: number, event = LogEvent.SPELL_AURA_APPLIED) =>
  makeAuraEvent(event, spell, start + ms, id, id, "BUFF");

function slam(spell = "6572", delay = 0) {
  const press = cast("23922", 2000);
  const mark = buff("224324", 3900);
  const auto = spell === "236282";
  const trigger = auto ? hit(spell, 3900 + delay, "Enemy-1") : cast(spell, 3900 + delay);
  const spells = auto ? [press] : [press, trigger];
  const hits = auto ? [trigger] : [];
  const buffs = [mark];
  const unit = makeUnit(id, {
    spec: Spec.Warrior_Protection,
    info: { specId: 73, equipment: [], pvpTalents: [], talents: [
      { id1: 90303, id2: 112157, count: 1 }, { id1: 90297, id2: 112151, count: 1 },
    ] },
    spellCastEvents: spells, damageOut: hits, auraEvents: buffs,
  });
  const read = (ms = 4100, line?: number, paid = [start + 2000]) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start)("23922")?.(
      paid, start + ms, 1, [], [], 9, line,
    )?.evidence ?? [];
  return { press, mark, trigger, unit, spells, hits, buffs, read };
}

it.each(["236282", "6572", "6343", "435222", "281000"])(
  "盾猛独立重置提示和触发 %s 均可见后仅修正回顾估算", spell => {
    const f = slam(spell, spell === "236282" ? 15 : 1);
    const line = f.trigger.logLine.lineIndex;
    expect(f.read(4100, line)).toEqual([]);
    expect(f.read(3905)).toEqual([]);
    expect(f.read(4100, undefined, [])).toEqual([]);
    const proof = f.read(4100, line + 1);
    expect(proof).toMatchObject([{ kind: "reset", estimateOnly: true, source: "224324",
      lines: [f.press.logLine.lineIndex, f.mark.logLine.lineIndex, line] }]);
    expect(recoveryEffects(proof, start)).toEqual([]);
    expect(recoveryEffects(proof, start, true)).toHaveLength(1);
    // Seeing a later use neither establishes nor invalidates the earlier receipt.
    f.spells.push(cast("23922", 5010));
    f.buffs.push(buff("224324", 5010, LogEvent.SPELL_AURA_REMOVED));
    expect(f.read(5100, undefined, [start + 2000, start + 5010])).toEqual(proof);
  },
);

it("单独按键、同名盾猛光环、异源和重报都不能作重置凭证", () => {
  for (const mutate of [
    (f: ReturnType<typeof slam>) => { f.unit.auraEvents.length = 0; },
    (f: ReturnType<typeof slam>) => { f.mark.spellId = "23922"; },
    (f: ReturnType<typeof slam>) => { f.mark.srcUnitId = "other"; },
    (f: ReturnType<typeof slam>) => { f.mark.destUnitId = "other"; },
    (f: ReturnType<typeof slam>) => { f.mark.logLine.event = LogEvent.SPELL_AURA_REFRESH; },
    (f: ReturnType<typeof slam>) => { f.buffs.push(buff("224324", 3901)); },
    (f: ReturnType<typeof slam>) => {
      for (let i = 0; i < 5; i++) f.buffs.push(buff(String(i), 3903));
    },
    (f: ReturnType<typeof slam>) => { f.unit.info!.talents = []; },
    (f: ReturnType<typeof slam>) => { f.trigger.srcUnitId = "other"; },
    (f: ReturnType<typeof slam>) => { f.unit.spellCastEvents.pop(); },
    (f: ReturnType<typeof slam>) => { f.trigger.logLine.lineIndex = f.mark.logLine.lineIndex - 1; },
    (f: ReturnType<typeof slam>) => { f.mark.logLine.timestamp--; },
    (f: ReturnType<typeof slam>) => { f.hits.push(hit("236282", 3920, "Enemy-1")); },
    (f: ReturnType<typeof slam>) => { f.spells.push(cast("6343", 3901)); },
    (f: ReturnType<typeof slam>) => { f.buffs.push(buff("437121", 3900)); },
    (f: ReturnType<typeof slam>) => { f.spells.push(cast("23922", 3900)); },
  ]) {
    const f = slam();
    mutate(f);
    expect(f.read()).toEqual([]);
  }
  expect(slam("236282", 51).read()).toEqual([]);
  expect(slam("6572", 6).read()).toEqual([]);
});

function burst(first = "23881", delay = 25) {
  const gain = buff("437121", 1500);
  const press = cast(first, 2000);
  const damage = hit(first, 2001, "Enemy-1");
  const drop = buff("437121", 2000 + delay, LogEvent.SPELL_AURA_REMOVED_DOSE);
  drop.amount = 1;
  const spells = [press], hits = [damage], buffs = [gain, drop];
  const unit = makeUnit(id, {
    spec: Spec.Warrior_Fury,
    info: { specId: 72, equipment: [], pvpTalents: [], talents: [{ id1: 94807, id2: 117404, count: 1 }] },
    spellCastEvents: spells, damageOut: hits, auraEvents: buffs,
  });
  const read = (ms = 2200, line?: number, payments = [start + 2000]) =>
    indexRecharge(unit, unit, unit.spellCastEvents, start)("23881")?.(
      payments, start + ms, 1, [], [], 4.5, line,
    );
  const second = (at: number) => {
    const next = first === "23881" ? "335096" : "23881";
    spells.push(cast(next, at));
    hits.push(hit(next, at + 1, "Enemy-1"));
    buffs.push(buff("437121", at + 20, LogEvent.SPELL_AURA_REMOVED));
  };
  return { unit, gain, press, damage, drop, spells, hits, buffs, read, second };
}

it.each(["23881", "335096"])("能量爆发按 %s 的真实消费和主目标命中逐次重置，保留两次扣次", first => {
  const f = burst(first);
  expect(f.read(2030)?.evidence ?? []).toEqual([]);
  expect(f.read(2200, f.drop.logLine.lineIndex)?.evidence ?? []).toEqual([]);
  const proof = f.read(2031, f.drop.logLine.lineIndex + 1)?.evidence;
  expect(proof).toMatchObject([{ kind: "reset", source: "437121", atMs: start + 2025, estimateOnly: true,
    lines: [f.gain, f.press, f.damage, f.drop].map(r => r.logLine.lineIndex) }]);
  f.second(3400);
  const paid = [start + 2000, start + 3400];
  const both = f.read(3450, undefined, paid)!;
  expect(both.paid).toEqual(paid);
  expect(both.evidence).toHaveLength(2);
  expect(both.evidence[0]).toEqual(proof![0]);
  expect(both.evidence[1]).toMatchObject({ kind: "reset", source: "437121", atMs: start + 3420, estimateOnly: true });
  expect(recoveryEffects(both.evidence, start)).toEqual([]);
  expect(recoveryEffects(both.evidence, start, true)).toHaveLength(2);
});

it("能量爆发不凭到期、刷新、错目标、同毫秒或缺失的交付返层", () => {
  for (const mutate of [
    (f: ReturnType<typeof burst>) => { f.gain.srcUnitId = "other"; },
    (f: ReturnType<typeof burst>) => { f.gain.logLine.event = LogEvent.SPELL_AURA_REFRESH; },
    (f: ReturnType<typeof burst>) => { f.drop.logLine.event = LogEvent.SPELL_AURA_REMOVED; },
    (f: ReturnType<typeof burst>) => { f.drop.amount = 2; },
    (f: ReturnType<typeof burst>) => { f.unit.info!.talents = []; },
    (f: ReturnType<typeof burst>) => { f.unit.damageOut.length = 0; },
    (f: ReturnType<typeof burst>) => { f.damage.destUnitId = "enemy-2"; },
    (f: ReturnType<typeof burst>) => { f.damage.srcUnitId = "other"; },
    (f: ReturnType<typeof burst>) => { f.damage.logLine.lineIndex = f.drop.logLine.lineIndex + 1; },
    (f: ReturnType<typeof burst>) => { f.spells.push(cast("335096", 2000)); },
    (f: ReturnType<typeof burst>) => { f.buffs.push(buff("437121", 2025, LogEvent.SPELL_AURA_REFRESH)); },
    (f: ReturnType<typeof burst>) => {
      for (let i = 0; i < 6; i++) f.buffs.push(buff(String(i), 2026));
    },
  ]) {
    const f = burst();
    mutate(f);
    expect(f.read()?.evidence ?? []).toEqual([]);
  }
  for (const delay of [0, 51]) expect(burst("23881", delay).read()?.evidence ?? []).toEqual([]);
  for (const at of [2200, 16490]) {
    const f = burst();
    f.second(at);
    expect(f.read(at + 50, undefined, [start + 2000, start + at])?.evidence).toHaveLength(1);
  }
});

it("消费前经重报失去连续证据，截止行之后的死亡不得反推", () => {
  const f = burst();
  const death = buff("999", 2025, LogEvent.UNIT_DIED).logLine;
  f.unit.deathRecords.push(death);
  expect(f.read(2200, death.lineIndex)?.evidence).toHaveLength(1);
  expect(f.read(2200, death.lineIndex + 1)?.evidence ?? []).toEqual([]);
  const g = burst();
  for (let i = 0; i < 6; i++) g.buffs.push(buff(String(i), 1700));
  expect(g.read()?.evidence ?? []).toEqual([]);
});

it("排除能量爆发旧消费和同批竞争的盾猛，不能复用旧提示", () => {
  const f = slam();
  const prior = buff("437121", 2018, LogEvent.SPELL_AURA_REMOVED_DOSE);
  prior.amount = 1;
  f.buffs.unshift(prior);
  expect(f.read()).toEqual([]);
  const g = slam();
  g.buffs.unshift(buff("224324", 2600));
  expect(g.read()).toEqual([]);
  const h = slam();
  for (let i = 0; i < 6; i++) h.buffs.push(buff(String(i), 2700));
  expect(h.read()).toEqual([]);
});
