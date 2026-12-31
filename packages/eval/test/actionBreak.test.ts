import { ensureAnalysisData } from "@gladlog/analysis";
import { LogEvent } from "@gladlog/parser-compat";
import { beforeAll, expect, it } from "vitest";

import { makeAuraEvent, makeUnit } from "../../analysis/test/ported/testHelpers";
import { breakLedger } from "../scripts/roundState/actionBreak";

beforeAll(async () => { await ensureAnalysisData(); }, 60000);
const present = { sampleMs: 999, sampleLine: 6, controls: [] };
const open = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", 900);
const close = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", 950);
function ledger(...rows: ReturnType<typeof makeAuraEvent>[]) {
  return breakLedger(makeUnit("player-1", { auraEvents: rows }), 0, {}, true);
}

it("requires uninterrupted history and current actor evidence before excluding a removal", () => {
  const { clearAt } = ledger();
  expect(clearAt(1000, 0, present)).toEqual(["history:0", "L6"]);
  for (const since of [null, 1]) expect(clearAt(1000, since, present)).toBeUndefined();
  for (const changes of [{ sampleLine: null }, { sampleMs: null }, { sampleMs: -1 },
    { sampleMs: 1100 }, { controls: [{}] }])
    expect(clearAt(1000, 0, { ...present, ...changes })).toBeUndefined();
  expect(clearAt(40000, 0, present)).toBeUndefined();
});

it("never uses a future removal to clear an open, stale or boundary control", () => {
  const record = ledger(close, open);
  expect(record.observations).toEqual([900]);
  for (const ms of [900, 949, 950])
    expect(record.clearAt(ms, 0, { ...present, sampleMs: ms })).toBeUndefined();
  expect(record.clearAt(1000, 0, present)).toContain("L" + close.logLine.lineIndex);
  expect(ledger(open).clearAt(50000, 0, { ...present, sampleMs: 49999 })).toBeUndefined();
  expect(record.clearAt(899, 0, { ...present, sampleMs: 800 }))
    .toEqual(ledger().clearAt(899, 0, { ...present, sampleMs: 800 }));
});

it("retains unresolved duplicate or concurrent sources, including refresh-only starts", () => {
  const copy = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", 901);
  const other = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", 902, "enemy-2");
  const refresh = makeAuraEvent(LogEvent.SPELL_AURA_REFRESH, "853", 960);
  for (const l of [ledger(open, copy, close), ledger(open, other, close), ledger(refresh)])
    expect(l.clearAt(1000, 0, present)).toBeUndefined();
});

it("does not confuse a break hit with the holder's named removal", () => {
  const hit = makeAuraEvent(LogEvent.SPELL_AURA_BROKEN_SPELL, "853", 920);
  const other = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", 945, "enemy-2");
  const early = { ...present, sampleMs: 930 };
  expect(ledger(open, hit).clearAt(940, 0, early)).toBeUndefined();
  expect(ledger(open, hit, close).clearAt(940, 0, early)).toBeUndefined();
  expect(ledger(open, hit, other).clearAt(1000, 0, present)).toBeUndefined();
  expect(ledger(open, hit, close).clearAt(1000, 0, present)).toContain("L" + close.logLine.lineIndex);
});

it("isolates movement-only roots without dismissing an unresolved cast control", () => {
  const root = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "122", 800);
  const actor = { ...present, controls: [{ id: "122", fromLine: root.logLine.lineIndex }] };
  const only = ledger(root);
  expect(only.clearAt(1000, 0, actor)).toBeUndefined();
  expect(only.rootsOnlyAt(1000, 0, actor)).toContain("root:L" + root.logLine.lineIndex);
  expect(only.rootsOnlyAt(1000, 0, present)).toBeDefined();
  expect(only.rootsOnlyAt(1000, 0, { ...actor, controls: [{ id: "853" }] })).toBeUndefined();
  expect(only.rootsOnlyAt(1000, 1, actor)).toBeUndefined();
  expect(only.rootsOnlyAt(799, 0, { ...present, sampleMs: 700 })).toBeUndefined();
  expect(ledger(root, open, close).rootsOnlyAt(1000, 0, actor)).toBeDefined();
  expect(ledger(root, open).rootsOnlyAt(1000, 0, actor)).toBeUndefined();
  expect(ledger(root, open, close).rootsOnlyAt(950, 0, { ...actor, sampleMs: 940 })).toBeUndefined();
});

it("remembers lengthening at landing through the possible tail, even after Roar ends", () => {
  const aura = (id: string, at: number, line: number, end = false) => {
    const r = makeAuraEvent(end ? LogEvent.SPELL_AURA_REMOVED : LogEvent.SPELL_AURA_APPLIED,
      id, at);
    r.logLine.lineIndex = line;
    return r;
  };
  const roar = aura("406971", 500, 1);
  const sleep = aura("360806", 1000, 2);
  const removed = aura("406971", 5000, 3, true);
  const close = aura("360806", 8300, 4, true);
  const read = ledger(roar, sleep, removed, close);
  expect(read.extendedAt(7000)).toEqual([]);
  expect(read.extendedAt(7302)).toMatchObject([{ id: "360806", refs: ["L2", "L1"] }]);
  expect(read.extendedAt(8301)).toEqual([]);
  // …and the log's own delay in writing the expiry
  expect(ledger(roar, sleep).extendedAt(8801)).toMatchObject([{ late: true, refs: ["L2"] }]);
  expect(ledger(roar, sleep).extendedAt(8901)).toEqual([]);
  expect(ledger(sleep, aura("406971", 1200, 3)).extendedAt(7302)).toEqual([]);
  expect(ledger(roar, aura("406971", 700, 3, true), sleep).extendedAt(7302)).toEqual([]);
});

it("a control at its full length is a possible tail until its removal, at most 100 ms", () => {
  const read = ledger(makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", 1000),
    makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, "853", 6014));
  const late = (ms: number, l = read) => l.extendedAt(ms).map((t) => t.late);
  expect([6000, 6001, 6013, 6014].map((ms) => late(ms))).toEqual([[], [true], [true], []]);
  const open = ledger(makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", 1000));
  expect([6100, 6101].map((ms) => late(ms, open))).toEqual([[true], []]);
  expect(read.tailEdges).toMatchObject({ through: [6000, 6100], at: [6014] });
});

it("the product's own reading has neither the removal's delay nor a tail without a line", () => {
  const product = (...rows: ReturnType<typeof makeAuraEvent>[]) =>
    breakLedger(makeUnit("player-1", { auraEvents: rows }), 0);
  const stun = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "853", 1000);
  expect(product(stun).extendedAt(6001)).toEqual([]);
  const roar = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "406971", 500);
  const sleep = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "360806", 1000);
  roar.logLine.lineIndex = 1;
  sleep.logLine.lineIndex = 2;
  expect(product(roar, sleep).extendedAt(7302)).toMatchObject([{ id: "360806", refs: ["L2", "L1"] }]);
  roar.logLine.lineIndex = sleep.logLine.lineIndex = undefined;
  expect(product(roar, sleep).extendedAt(7302)).toEqual([]);
});

it("reads the same tail in an archive whose rows carry no line number", () => {
  const bare = (event: LogEvent, id: string, at: number) => {
    const row = makeAuraEvent(event, id, at);
    row.logLine.lineIndex = undefined;
    return row;
  };
  const late = (l: ReturnType<typeof ledger>, ms: number) => l.extendedAt(ms);
  const read = ledger(bare(LogEvent.SPELL_AURA_APPLIED, "853", 1000),
    bare(LogEvent.SPELL_AURA_REMOVED, "853", 6014));
  expect(late(read, 6013)).toMatchObject([{ id: "853", late: true, refs: [] }]);
  expect([6000, 6014].map((ms) => late(read, ms))).toEqual([[], []]);
  // a Roar row of the landing's own millisecond: which came first is unknown,
  // so it may have lengthened the control, whichever list position it has
  const roar = bare(LogEvent.SPELL_AURA_APPLIED, "406971", 1000);
  const sleep = bare(LogEvent.SPELL_AURA_APPLIED, "360806", 1000);
  for (const rows of [[roar, sleep], [sleep, roar]])
    expect(late(ledger(...rows), 7302)).toMatchObject([{ id: "360806", late: false, refs: [] }]);
  expect(late(ledger(sleep, bare(LogEvent.SPELL_AURA_APPLIED, "406971", 1001)), 7302)).toEqual([]);
});

it("an unnumbered row settles nothing about the order of the numbered ones", () => {
  const row = (event: LogEvent, id: string, line?: number) => {
    const r = makeAuraEvent(event, id, 1000);
    r.logLine.lineIndex = line;
    return r;
  };
  const { SPELL_AURA_APPLIED: ON, SPELL_AURA_REMOVED: OFF } = LogEvent;
  const long = (...rows: ReturnType<typeof row>[]) =>
    ledger(...rows).extendedAt(7302).length > 0;
  const sleep = row(ON, "360806", 10);
  const after = row(ON, "406971", 11);
  const before = row(ON, "406971", 9);
  const pain = row(ON, "589");
  expect(long(sleep, after)).toBe(false);
  expect(long(before, sleep)).toBe(true);
  // not a Roar row, not this landing
  expect(long(pain, sleep, after)).toBe(false);
  expect(long(before, pain, sleep)).toBe(true);
  // a Roar of unknown place may have come first; one that only ends may not
  expect(long(sleep, row(ON, "406971"))).toBe(true);
  expect(long(row(OFF, "406971"), sleep, after)).toBe(false);
  expect(long(before, row(OFF, "406971"), sleep)).toBe(true);
  // …nor say it had ended by the landing, if it was on before
  const early = makeAuraEvent(ON, "406971", 500);
  early.logLine.lineIndex = 1;
  expect(long(early, row(ON, "589", 4), sleep, row(OFF, "406971"))).toBe(true);
  expect(long(early, row(OFF, "406971", 9), sleep)).toBe(false);
  expect(long(early, row(OFF, "406971", 9), pain, sleep)).toBe(false);
  // the landing itself has no place
  expect(long(row(ON, "360806"), after)).toBe(true);
});

it.each(["51514", "8122", "360806", "3355", "118"])("uses a unique broken hard control %s only after the break", (id) => {
  const application = makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, 700);
  const hit = makeAuraEvent(LogEvent.SPELL_AURA_BROKEN_SPELL, id, 999, "breaker");
  const removed = makeAuraEvent(LogEvent.SPELL_AURA_REMOVED, id, 1000);
  for (const rows of [[application, hit], [application, hit, removed]]) {
    const q = ledger(...rows);
    expect(q.clearAt(999, 0, present)).toBeUndefined();
    expect(q.clearAt(1000, 0, present)).toContain("L" + hit.logLine.lineIndex);
  }
  for (const extra of [
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, 900, "other"),
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, id, 1000),
    makeAuraEvent(LogEvent.SPELL_AURA_APPLIED, "408", 800),
  ]) expect(ledger(application, hit, extra).clearAt(1000, 0, present)).toBeUndefined();
  expect(ledger(application).clearAt(1000, 0, present)).toBeUndefined();
});
