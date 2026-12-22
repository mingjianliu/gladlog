import { ensureAnalysisData } from "@gladlog/analysis";
import inventory from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";
import { packRecovery } from "@gladlog/analysis/src/utils/packRecovery";
import type { RechargeTrace } from "@gladlog/analysis/src/utils/replayCooldown";
import { type AtomicArenaCombat, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

beforeAll(async () => { await ensureAnalysisData(); });

function sample() {
  const start = 1796097478343, id = "Player-one", stamp = "11/30/2026 19:57:58.343-8";
  const stats = Array<number>(22).fill(0);
  const row = (spellId: string, ms: number, lineIndex: number, event: LogEvent) => ({
    srcUnitId: id, destUnitId: id, spellId, timestamp: start + ms,
    logLine: { event, timestamp: start + ms, lineIndex },
  });
  const gain = row("472325", 2000, 3, LogEvent.SPELL_AURA_APPLIED);
  const cmd = row("34026", 4406, 5, LogEvent.SPELL_CAST_SUCCESS);
  const drop = row("472325", 4406, 6, LogEvent.SPELL_AURA_REMOVED);
  const casts = [row("217200", 3000, 4, LogEvent.SPELL_CAST_SUCCESS), cmd,
    row("217200", 5820, 7, LogEvent.SPELL_CAST_SUCCESS)];
  const auras = [gain, drop];
  const unit = { id, spec: "253", logClockOffsetMs: 0, spellCastEvents: casts, auraEvents: auras,
    info: { teamId: "0", statValues: stats, talents: [{ id1: 94985, id2: 117582, count: 1 }] },
  } as unknown as ICombatUnit;
  const combat = { startTime: start, endTime: start + 60000, units: { [id]: unit },
    rawLines: [stamp + "  ARENA_MATCH_START,572,42,3v3,0",
      stamp + "  COMBATANT_INFO," + id + ",0," + stats.join(",") + ",253,[(94985,117582,1)],(),[],[],0,0"],
  } as unknown as AtomicArenaCombat;
  const trace = { id: "217200", capacity: 2, startMs: start, atMs: start + 14236,
    recoverySeconds: 17.24, spendsMs: [start + 3000, start + 5820], resetsMs: [], credits: [],
    modeledCharges: 0, modeledNextMs: start + 20240 } as unknown as RechargeTrace;
  return { start, row, gain, cmd, drop, trace, combat, unit, casts, auras,
    read: (since = start) => packRecovery(combat, unit, trace, since) };
}

it("首个倒刺射击后的消费在第二次扣次后仍有效，三档仅供对账", () => {
  const { read, trace } = sample();
  expect(read()).toMatchObject({ baselineMs: 6004, tooltipMs: 2004, simulationMs: 4,
    receipts: [{ lines: [3, 5, 6], aura: "472325" }] });
  expect(trace.modeledCharges).toBe(0);
  expect(trace.adjustments).toBeUndefined();
});

it("不能用后续移除、重报、另一人或不唯一的命令证明消费", () => {
  for (const change of ["future", "resync", "owner", "duplicate", "reversed", "orphan", "refresh", "collision"]) {
    const { row, drop, cmd, casts, auras, read, trace } = sample();
    if (change === "future") trace.atMs = drop.timestamp - 1;
    if (change === "resync") for (let n = 0; n < 6; n++) auras.push(row("17", 4409, 10+n, LogEvent.SPELL_AURA_APPLIED));
    if (change === "owner") drop.srcUnitId = "other";
    if (change === "duplicate") casts.push({ ...cmd });
    if (change === "reversed") drop.logLine.lineIndex = 4;
    if (change === "orphan") auras.shift();
    if (change === "refresh") auras.splice(1, 0, row("472325", 4000, 4, LogEvent.SPELL_AURA_REFRESH));
    if (change === "collision") casts.push(row("217200", 4406, 8, LogEvent.SPELL_CAST_SUCCESS));
    expect(read(), change).toBeUndefined();
  }
});

it("名册缺失、历史截断、计时不符及已计入同源减免均停止试算", () => {
  const { start, read, trace } = sample();
  expect(read(start + 2100)).toBeUndefined();
  trace.modeledNextMs!++;
  expect(read()).toBeUndefined();
  trace.modeledNextMs!--;
  trace.adjustments = [{ kind: "talent", source: "472358", seconds: 0, atMs: start + 4406, lines: [3,5,6] }];
  expect(read()).toBeUndefined();
  trace.adjustments = [];
  const missing = sample();
  missing.combat.rawLines = [];
  expect(missing.read()).toBeUndefined();
});

it("前次配对成功也不能掩盖后来缺失的消费证据", () => {
  const { auras, casts, row, read } = sample();
  auras.push(row("472324", 7000, 8, LogEvent.SPELL_AURA_APPLIED),
    row("472324", 8000, 9, LogEvent.SPELL_AURA_REFRESH),
    row("472324", 9000, 11, LogEvent.SPELL_AURA_REMOVED));
  casts.push(row("34026", 9000, 10, LogEvent.SPELL_CAST_SUCCESS));
  expect(read()).toBeUndefined();
  auras.splice(3, 1);
  expect(read()?.receipts).toHaveLength(2);
});

it("同一命令按不同野兽各计一次，未来移除不影响当前结果", () => {
  const { auras, row, read, cmd, drop, casts } = sample();
  casts[2]!.logLine.lineIndex = 14;
  cmd.logLine.lineIndex = 11;
  drop.logLine.lineIndex = 12;
  auras.splice(1, 0, row("471878", 3200, 9, LogEvent.SPELL_AURA_APPLIED));
  auras.push(row("471878", 4410, 13, LogEvent.SPELL_AURA_REMOVED),
    row("472324", 16000, 19, LogEvent.SPELL_AURA_REMOVED));
  expect(read()).toMatchObject({ tooltipMs: 0, simulationMs: 0,
    receipts: [{ lines: [3, 11, 12] }, { lines: [9, 11, 13] }] });
});

it.each(["missing", "overwrite", "refresh"])("存在命令但回执缺失时不拼接历史 %s", mode => {
  const { row, auras, casts, read } = sample();
  auras.push(row("472324", 7000, 8, LogEvent.SPELL_AURA_APPLIED));
  expect(read()).toBeDefined();
  casts.push(row("34026", 8000, 9, LogEvent.SPELL_CAST_SUCCESS));
  if (mode !== "missing") {
    auras.push(row("472324", 8500, 10, mode === "refresh" ? LogEvent.SPELL_AURA_REFRESH : LogEvent.SPELL_AURA_APPLIED));
    casts.push(row("34026", 9000, 11, LogEvent.SPELL_CAST_SUCCESS));
    auras.push(row("472324", 9010, 12, LogEvent.SPELL_AURA_REMOVED));
  }
  expect(read()).toBeUndefined();
});

it("同版技能表的两种口径分别对应 4 秒和 6 秒", () => {
  expect(inventory._meta.build).toBe("12.1.7.71319");
  for (const [id, basePoints] of [["1190445", 4000], ["1190446", 6000]] as const) {
    expect(inventory.rows.find(r => r.rowId === id)).toMatchObject({ spellId: "472358", pvpMultiplier: 1, basePoints });
  }
});
